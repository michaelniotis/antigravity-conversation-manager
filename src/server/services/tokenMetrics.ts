import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ContextCurvePoint,
  ConversationEntry,
  ConversationTokenDetail,
  CustomizationBudgetSnapshot,
  CustomizationTokenItem,
  ModelPricingRate,
  ModelTokenBreakdown,
  PluginCustomizationSummary,
  ProjectSummary,
  TokenMetricsOverview,
  ToolUsageMetric,
} from '../../shared/types.js';
import { createSqliteBackup, type GeminiPaths } from '../paths.js';
import { getProjectArtifactsSubdir } from './projectArtifacts.js';
import {
  DEFAULT_CUSTOMIZATIONS_BUDGET,
  DEFAULT_MODEL_PRICING_RATES,
  DEFAULT_RULES_BUDGET,
  PluginStateStore,
} from '../state.js';

const CACHE_SCHEMA_VERSION = 1;
const COMPACTION_DROP_THRESHOLD = 50_000;
const MAX_CURVE_POINTS = 40;
export const LITELLM_PRICING_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const PRICING_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

interface LiteLlmModelEntry {
  input_cost_per_token?: number;
  output_cost_per_token?: number;
}

const PRICING_CATALOG_CANDIDATES: Array<{
  pattern: string;
  litellmKeys: string[];
}> = [
  { pattern: 'flash-lite', litellmKeys: ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'] },
  { pattern: '3.8-flash-cyber', litellmKeys: ['gemini-3.8-flash-cyber'] },
  { pattern: '3.8-flash', litellmKeys: ['gemini-3.8-flash', 'gemini-flash-latest'] },
  { pattern: 'hydrogen', litellmKeys: ['gemini-4-hydrogen', 'gemini-3.8-flash-cyber', 'gemini-3.5-flash'] },
  { pattern: 'flash', litellmKeys: ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3-flash-preview'] },
  { pattern: 'pro', litellmKeys: ['gemini-pro-latest', 'gemini-3.1-pro-preview', 'gemini-2.5-pro'] },
  { pattern: 'claude-sonnet', litellmKeys: ['claude-sonnet-4-5', 'claude-3-7-sonnet-20250219', 'claude-3-5-sonnet-20241022'] },
  { pattern: 'claude-opus', litellmKeys: ['claude-opus-4-7', 'claude-opus-4-6', 'claude-opus-4-5-20251101'] },
  { pattern: 'claude-haiku', litellmKeys: ['claude-haiku-4-5', 'claude-3-5-haiku-20241022'] },
];

export function parseLiteLlmPricingCatalog(
  catalog: Record<string, LiteLlmModelEntry>,
): ModelPricingRate[] {
  const rates: ModelPricingRate[] = [];
  for (const spec of PRICING_CATALOG_CANDIDATES) {
    let matched: LiteLlmModelEntry | undefined;
    for (const k of spec.litellmKeys) {
      const entry = catalog[k];
      if (
        entry &&
        typeof entry.input_cost_per_token === 'number' &&
        Number.isFinite(entry.input_cost_per_token) &&
        entry.input_cost_per_token > 0
      ) {
        matched = entry;
        break;
      }
    }
    const fallback = DEFAULT_MODEL_PRICING_RATES.find((d) => d.pattern === spec.pattern);
    if (matched) {
      const inUsd = Number((matched.input_cost_per_token! * 1_000_000).toFixed(4));
      const outUsd = Number(
        (((matched.output_cost_per_token ?? matched.input_cost_per_token! * 4) * 1_000_000)).toFixed(4),
      );
      rates.push({
        pattern: spec.pattern,
        inputPerMillionUsd: inUsd,
        outputPerMillionUsd: outUsd,
        thinkingPerMillionUsd: outUsd,
      });
    } else if (fallback) {
      rates.push({ ...fallback });
    }
  }
  const flashRate = rates.find((r) => r.pattern === 'flash') ?? DEFAULT_MODEL_PRICING_RATES[DEFAULT_MODEL_PRICING_RATES.length - 1];
  rates.push({
    pattern: '*',
    inputPerMillionUsd: flashRate.inputPerMillionUsd,
    outputPerMillionUsd: flashRate.outputPerMillionUsd,
    thinkingPerMillionUsd: flashRate.thinkingPerMillionUsd ?? flashRate.outputPerMillionUsd,
  });
  return rates;
}

interface CachedModelRaw {
  llmCalls: number;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
}

interface CachedDbEntry {
  schemaVersion: number;
  mtimeMs: number;
  size: number;
  llmCalls: number;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  peakContextTokens: number;
  latestContextTokens: number;
  compactions: number;
  totalLatencyMs: number;
  models: Record<string, CachedModelRaw>;
  toolCalls: number;
  toolErrors: number;
  tools: Record<string, { calls: number; errors: number }>;
  contextCurve: ContextCurvePoint[];
}

interface TokenMetricsCacheFile {
  version: number;
  entries: Record<string, CachedDbEntry>;
}

function decodeVarint(buf: Buffer, pos: number): [number, number] {
  let result = 0n;
  let shift = 0n;
  let cur = pos;
  while (cur < buf.length && shift <= 63n) {
    const b = BigInt(buf[cur++]);
    result |= (b & 0x7fn) << shift;
    if ((b & 0x80n) === 0n) break;
    shift += 7n;
  }
  return [Number(result), cur];
}

function iterProtoFields(
  buf: Buffer,
  visitor: (field: number, wireType: number, varintVal: number, slice: Buffer | null) => void,
): void {
  let pos = 0;
  while (pos < buf.length) {
    const [tag, afterTag] = decodeVarint(buf, pos);
    pos = afterTag;
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (field <= 0 || wire > 5) break;
    if (wire === 0) {
      const [v, afterVal] = decodeVarint(buf, pos);
      pos = afterVal;
      visitor(field, wire, v, null);
    } else if (wire === 1) {
      if (pos + 8 > buf.length) break;
      pos += 8;
    } else if (wire === 5) {
      if (pos + 4 > buf.length) break;
      pos += 4;
    } else if (wire === 2) {
      const [len, afterLen] = decodeVarint(buf, pos);
      pos = afterLen;
      if (len < 0 || pos + len > buf.length) break;
      const slice = buf.subarray(pos, pos + len);
      pos += len;
      visitor(field, wire, 0, slice);
    } else {
      break;
    }
  }
}

function downsampleCurve(points: ContextCurvePoint[], maxPoints = MAX_CURVE_POINTS): ContextCurvePoint[] {
  if (points.length <= maxPoints) return points;
  const keepIndices = new Set<number>([0, points.length - 1]);
  for (let i = 0; i < points.length; i++) {
    if (points[i].compacted) {
      if (i > 0) keepIndices.add(i - 1);
      keepIndices.add(i);
    }
  }
  const stride = (points.length - 1) / Math.max(1, maxPoints - 1);
  for (let slot = 0; slot < maxPoints; slot++) {
    keepIndices.add(Math.round(slot * stride));
  }
  return Array.from(keepIndices)
    .sort((a, b) => a - b)
    .slice(0, maxPoints + 8)
    .map((idx) => points[idx]);
}

function parseConversationDb(dbPath: string, mtimeMs: number, size: number): CachedDbEntry | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const modelEnumToName = new Map<number, string>();

    try {
      const genRows = db.prepare('SELECT data FROM gen_metadata').all() as Array<{ data?: Uint8Array }>;
      for (const row of genRows) {
        if (!row.data || row.data.length === 0) continue;
        iterProtoFields(Buffer.from(row.data), (f, _w, _v, sl) => {
          if (f === 3 && sl) {
            let mEnum: number | null = null;
            let mName: string | null = null;
            iterProtoFields(sl, (sf, sw, sv, ssl) => {
              if (sf === 1 && sw === 0) mEnum = sv;
              if (sf === 28 && ssl) mName = ssl.toString('utf8').trim();
            });
            if (mEnum !== null && mName) {
              modelEnumToName.set(mEnum, mName);
            } else if (mName && !modelEnumToName.size) {
              modelEnumToName.set(0, mName);
            }
          }
        });
      }
    } catch {
      // ignore DBs without gen_metadata
    }

    let llmCalls = 0;
    let promptTokens = 0;
    let outputTokens = 0;
    let thinkingTokens = 0;
    let peakContextTokens = 0;
    let latestContextTokens = 0;
    let compactions = 0;
    let totalLatencyMs = 0;
    let prevPrompt = 0;
    let toolCalls = 0;
    let toolErrors = 0;
    const models: Record<string, CachedModelRaw> = {};
    const tools: Record<string, { calls: number; errors: number }> = {};
    const rawCurve: ContextCurvePoint[] = [];

    const stepRows = db
      .prepare('SELECT idx, metadata, error_details FROM steps WHERE metadata IS NOT NULL ORDER BY idx ASC')
      .all() as Array<{ idx: number; metadata?: Uint8Array; error_details?: Uint8Array | null }>;

    for (const row of stepRows) {
      if (!row.metadata || row.metadata.length === 0) continue;
      const hasErr = Boolean(row.error_details && row.error_details.length > 0);
      iterProtoFields(Buffer.from(row.metadata), (f, _w, _v, sl) => {
        if (f === 4 && sl) {
          let toolName = '';
          iterProtoFields(sl, (tf, _tw, _tv, tsl) => {
            if (tf === 2 && tsl) toolName = tsl.toString('utf8').trim();
          });
          if (toolName) {
            toolCalls++;
            if (hasErr) toolErrors++;
            const rec = (tools[toolName] ??= { calls: 0, errors: 0 });
            rec.calls++;
            if (hasErr) rec.errors++;
          }
        } else if (f === 9 && sl) {
          let mEnum = 0;
          let latency = 0;
          let combinedOut = 0;
          let pTok = 0;
          let oTok = 0;
          let tTok = 0;
          iterProtoFields(sl, (lf, lw, lv) => {
            if (lw !== 0) return;
            if (lf === 1) mEnum = lv;
            else if (lf === 2) latency = lv;
            else if (lf === 3) combinedOut = lv;
            else if (lf === 5) pTok = lv;
            else if (lf === 9) oTok = lv;
            else if (lf === 10) tTok = lv;
          });
          if (oTok === 0 && tTok === 0 && combinedOut > 0) {
            oTok = combinedOut;
          }

          llmCalls++;
          promptTokens += pTok;
          outputTokens += oTok;
          thinkingTokens += tTok;
          totalLatencyMs += latency;
          if (pTok > peakContextTokens) peakContextTokens = pTok;

          let compacted = false;
          if (prevPrompt - pTok > COMPACTION_DROP_THRESHOLD) {
            compactions++;
            compacted = true;
          }
          if (pTok > 0) {
            latestContextTokens = pTok;
            prevPrompt = pTok;
            rawCurve.push({
              stepIndex: Number(row.idx),
              promptTokens: pTok,
              ...(compacted ? { compacted: true } : {}),
            });
          }

          const modelName =
            modelEnumToName.get(mEnum) ??
            modelEnumToName.get(0) ??
            (mEnum > 0 ? `model-${mEnum}` : 'unknown');
          const mRec = (models[modelName] ??= {
            llmCalls: 0,
            promptTokens: 0,
            outputTokens: 0,
            thinkingTokens: 0,
          });
          mRec.llmCalls++;
          mRec.promptTokens += pTok;
          mRec.outputTokens += oTok;
          mRec.thinkingTokens += tTok;
        }
      });
    }

    return {
      schemaVersion: CACHE_SCHEMA_VERSION,
      mtimeMs,
      size,
      llmCalls,
      promptTokens,
      outputTokens,
      thinkingTokens,
      peakContextTokens,
      latestContextTokens,
      compactions,
      totalLatencyMs,
      models,
      toolCalls,
      toolErrors,
      tools,
      contextCurve: downsampleCurve(rawCurve),
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close failures
    }
  }
}

export function estimateModelUsd(
  model: string,
  promptTokens: number,
  outputTokens: number,
  thinkingTokens: number,
  rates: ModelPricingRate[],
): number {
  const lower = model.toLowerCase();
  const matched =
    rates.find((r) => r.pattern !== '*' && lower.includes(r.pattern.toLowerCase())) ??
    rates.find((r) => r.pattern === '*') ??
    DEFAULT_MODEL_PRICING_RATES[DEFAULT_MODEL_PRICING_RATES.length - 1];
  const thinkRate = matched.thinkingPerMillionUsd ?? matched.outputPerMillionUsd;
  const usd =
    (promptTokens / 1_000_000) * matched.inputPerMillionUsd +
    (outputTokens / 1_000_000) * matched.outputPerMillionUsd +
    (thinkingTokens / 1_000_000) * thinkRate;
  return Number(usd.toFixed(4));
}

function estimateTokensFromChars(chars: number): number {
  return chars <= 0 ? 0 : Math.ceil(chars / 4);
}

function parseSkillSummaryFromFile(filePath: string, fallbackName: string): {
  name: string;
  description: string;
  chars: number;
} {
  const raw = fs.readFileSync(filePath, 'utf8');
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) {
    const snippet = raw.slice(0, 240);
    return { name: fallbackName, description: snippet, chars: fallbackName.length + snippet.length };
  }
  const fm = fmMatch[1];
  const nameMatch = fm.match(/^name:\s*["']?(.+?)["']?\s*$/m);
  const name = nameMatch ? nameMatch[1].trim() : fallbackName;

  // Handle single-line or multiline block scalar descriptions in frontmatter
  let description = '';
  const inlineDesc = fm.match(/^description:\s*(?![>|][-+]?\s*$)(.+)$/m);
  if (inlineDesc) {
    description = inlineDesc[1].replace(/^["']|["']$/g, '').trim();
  } else {
    const blockMatch = fm.match(/^description:\s*[>|][-+]?\r?\n((?:[ \t]+.*\r?\n?)*)/m);
    if (blockMatch) {
      description = blockMatch[1].replace(/\s+/g, ' ').trim();
    }
  }
  return {
    name,
    description,
    chars: name.length + description.length + 14,
  };
}

function walkSkillFiles(dir: string, depth = 0): string[] {
  if (depth > 3 || !fs.existsSync(dir)) return [];
  const results: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) {
      try {
        isDir = fs.statSync(full).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;
    const skillMd = path.join(full, 'SKILL.md');
    if (fs.existsSync(skillMd)) {
      results.push(skillMd);
    } else {
      results.push(...walkSkillFiles(full, depth + 1));
    }
  }
  return results;
}

function walkMarkdownFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isFile() && /\.(md|txt)$/i.test(e.name)) out.push(full);
    }
  } catch {
    // ignore unreadable directory
  }
  return out;
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function csvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[,"\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export class TokenMetricsService {
  private readonly cachePath: string;
  private readonly pricingCachePath: string;

  constructor(
    private readonly paths: GeminiPaths,
    private readonly state: PluginStateStore,
  ) {
    this.cachePath = path.join(state.dataDir, 'token-metrics-cache.json');
    this.pricingCachePath = path.join(state.dataDir, 'pricing-cache.json');
  }

  async syncPricingOnline(
    force = false,
    fetchImpl: typeof fetch = fetch,
  ): Promise<{
    synced: boolean;
    source: string;
    syncedAt: string | null;
    rates: ModelPricingRate[];
    error?: string;
  }> {
    const cfg = this.state.getConfig();
    if (!force && cfg.pricingSource === 'custom') {
      return {
        synced: false,
        source: cfg.pricingSource,
        syncedAt: cfg.pricingSyncedAt ?? null,
        rates: cfg.modelPricingRates ?? DEFAULT_MODEL_PRICING_RATES,
      };
    }

    const cached = readJsonSafe<{ syncedAt?: string; rates?: ModelPricingRate[]; source?: string }>(
      this.pricingCachePath,
      {},
    );
    const cacheAge = cached.syncedAt ? Date.now() - Date.parse(cached.syncedAt) : Number.POSITIVE_INFINITY;
    if (!force && cached.rates?.length && cacheAge < PRICING_CACHE_TTL_MS) {
      const next = this.state.saveConfig({
        modelPricingRates: cached.rates,
        pricingSource: cached.source ?? 'litellm-online',
        pricingSyncedAt: cached.syncedAt ?? null,
      });
      return {
        synced: true,
        source: next.pricingSource ?? 'litellm-online',
        syncedAt: next.pricingSyncedAt ?? null,
        rates: next.modelPricingRates ?? cached.rates,
      };
    }

    try {
      const resp = await fetchImpl(LITELLM_PRICING_URL, {
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} fetching ${LITELLM_PRICING_URL}`);
      }
      const catalog = (await resp.json()) as Record<string, LiteLlmModelEntry>;
      const rates = parseLiteLlmPricingCatalog(catalog);
      const syncedAt = new Date().toISOString();
      const source = 'litellm-online';

      try {
        fs.mkdirSync(this.state.dataDir, { recursive: true });
        fs.writeFileSync(
          this.pricingCachePath,
          JSON.stringify({ source, syncedAt, url: LITELLM_PRICING_URL, rates }, null, 2),
          'utf8',
        );
      } catch {
        // non-fatal cache write failure
      }

      const saved = this.state.saveConfig({
        modelPricingRates: rates,
        pricingSource: source,
        pricingSyncedAt: syncedAt,
      });
      return {
        synced: true,
        source: saved.pricingSource ?? source,
        syncedAt: saved.pricingSyncedAt ?? syncedAt,
        rates: saved.modelPricingRates ?? rates,
      };
    } catch (err) {
      return {
        synced: false,
        source: cfg.pricingSource ?? 'builtin-verified',
        syncedAt: cfg.pricingSyncedAt ?? null,
        rates: cfg.modelPricingRates ?? DEFAULT_MODEL_PRICING_RATES,
        error: (err as Error).message,
      };
    }
  }

  async ensureLivePricing(): Promise<void> {
    if (process.env.VITEST) return;
    const cfg = this.state.getConfig();
    if (cfg.pricingSource === 'custom') return;
    const age = cfg.pricingSyncedAt
      ? Date.now() - Date.parse(cfg.pricingSyncedAt)
      : Number.POSITIVE_INFINITY;
    if (!cfg.pricingSyncedAt || age >= PRICING_CACHE_TTL_MS) {
      await this.syncPricingOnline(false);
    }
  }

  private loadCache(): TokenMetricsCacheFile {
    const raw = readJsonSafe<Partial<TokenMetricsCacheFile>>(this.cachePath, {});
    if (raw.version === CACHE_SCHEMA_VERSION && raw.entries && typeof raw.entries === 'object') {
      return { version: CACHE_SCHEMA_VERSION, entries: raw.entries };
    }
    return { version: CACHE_SCHEMA_VERSION, entries: {} };
  }

  private saveCache(cache: TokenMetricsCacheFile): void {
    try {
      fs.mkdirSync(this.state.dataDir, { recursive: true });
      const tmp = `${this.cachePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache), 'utf8');
      fs.renameSync(tmp, this.cachePath);
    } catch {
      // non-fatal cache write failure
    }
  }

  private findDbPath(conversationId: string): string | null {
    const candidates = [
      path.join(this.paths.conversationsDir, `${conversationId}.db`),
      path.join(this.paths.cliConversationsDir, `${conversationId}.db`),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  scanCustomizationBudget(workspacePath?: string | null): CustomizationBudgetSnapshot {
    const pluginCfg = this.state.getConfig();
    const rulesLimit = pluginCfg.tokenRulesBudget ?? DEFAULT_RULES_BUDGET;
    const otherLimit = pluginCfg.tokenCustomizationsBudget ?? DEFAULT_CUSTOMIZATIONS_BUDGET;

    const globalConfigPath = path.join(this.paths.configDir, 'config.json');
    const globalCfg = readJsonSafe<{
      plugins?: Record<string, { enabled?: boolean; installedFrom?: { id?: string; version?: string } }>;
    }>(globalConfigPath, {});

    const items: CustomizationTokenItem[] = [];
    const seenSkillNames = new Set<string>();
    const pluginSummaries = new Map<string, PluginCustomizationSummary>();

    const ensurePluginSummary = (pluginId: string): PluginCustomizationSummary => {
      let cur = pluginSummaries.get(pluginId);
      if (!cur) {
        const meta = globalCfg.plugins?.[pluginId];
        cur = {
          pluginId,
          enabled: meta?.enabled !== false,
          installedFromId: meta?.installedFrom?.id,
          version: meta?.installedFrom?.version,
          ruleTokens: 0,
          skillTokens: 0,
          mcpTokens: 0,
          totalTokens: 0,
          itemCount: 0,
        };
        pluginSummaries.set(pluginId, cur);
      }
      return cur;
    };

    const addRuleFile = (
      filePath: string,
      name: string,
      source: 'builtin' | 'plugin' | 'global' | 'workspace',
      enabled: boolean,
      pluginId?: string,
    ) => {
      if (!fs.existsSync(filePath)) return;
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) return;
        const text = fs.readFileSync(filePath, 'utf8');
        const est = estimateTokensFromChars(text.length);
        items.push({
          id: `rule:${source}:${filePath}`,
          category: 'rules',
          name,
          source,
          pluginId,
          filePath,
          bytes: stat.size,
          estimatedTokens: est,
          enabled,
          truncatedRisk: est > 3000,
        });
        if (pluginId) {
          const ps = ensurePluginSummary(pluginId);
          ps.ruleTokens += est;
          ps.totalTokens += est;
          ps.itemCount++;
        }
      } catch {
        // ignore unreadable rule file
      }
    };

    const addSkillFile = (
      filePath: string,
      source: 'builtin' | 'plugin' | 'global' | 'workspace',
      enabled: boolean,
      pluginId?: string,
    ) => {
      try {
        const stat = fs.statSync(filePath);
        const fallback = path.basename(path.dirname(filePath));
        const parsed = parseSkillSummaryFromFile(filePath, fallback);
        const est = estimateTokensFromChars(parsed.chars);
        if (pluginId) {
          const ps = ensurePluginSummary(pluginId);
          ps.skillTokens += est;
          ps.totalTokens += est;
          ps.itemCount++;
        }
        if (!enabled) return;
        const dedupKey = parsed.name.toLowerCase();
        if (seenSkillNames.has(dedupKey)) return;
        seenSkillNames.add(dedupKey);
        items.push({
          id: `skill:${source}:${dedupKey}`,
          category: 'skills',
          name: parsed.name,
          source,
          pluginId,
          filePath,
          bytes: stat.size,
          estimatedTokens: est,
          enabled: true,
        });
      } catch {
        // ignore malformed SKILL.md
      }
    };

    // 1. Workspace customizations (highest priority)
    const cleanWs = workspacePath?.trim() ? path.resolve(workspacePath.trim()) : null;
    if (cleanWs && fs.existsSync(cleanWs)) {
      addRuleFile(path.join(cleanWs, 'GEMINI.md'), 'Workspace GEMINI.md', 'workspace', true);
      addRuleFile(path.join(cleanWs, 'AGENTS.md'), 'Workspace AGENTS.md', 'workspace', true);
      for (const dir of ['.agents', '.agent', '.gemini']) {
        for (const rf of walkMarkdownFiles(path.join(cleanWs, dir, 'rules'))) {
          addRuleFile(rf, `${dir}/${path.basename(rf)}`, 'workspace', true);
        }
        for (const sf of walkSkillFiles(path.join(cleanWs, dir, 'skills'))) {
          addSkillFile(sf, 'workspace', true);
        }
        for (const af of walkMarkdownFiles(path.join(cleanWs, dir, 'agents'))) {
          try {
            const st = fs.statSync(af);
            const raw = fs.readFileSync(af, 'utf8');
            items.push({
              id: `subagent:workspace:${af}`,
              category: 'subagents',
              name: path.basename(af, path.extname(af)),
              source: 'workspace',
              filePath: af,
              bytes: st.size,
              estimatedTokens: estimateTokensFromChars(Math.min(400, raw.length)),
              enabled: true,
            });
          } catch {
            // ignore
          }
        }
      }
      const wsMcp = path.join(cleanWs, '.gemini', 'mcp_config.json');
      if (fs.existsSync(wsMcp)) {
        const cfg = readJsonSafe<{ mcpServers?: Record<string, unknown> }>(wsMcp, {});
        for (const [srvName, srvDef] of Object.entries(cfg.mcpServers ?? {})) {
          const jsonLen = JSON.stringify(srvDef ?? {}).length;
          items.push({
            id: `mcp:workspace:${srvName}`,
            category: 'mcp',
            name: srvName,
            source: 'workspace',
            filePath: wsMcp,
            bytes: jsonLen,
            estimatedTokens: Math.max(40, estimateTokensFromChars(jsonLen)),
            enabled: true,
          });
        }
      }
    }

    // 2. Installed Plugins (~/.gemini/config/plugins/*)
    if (fs.existsSync(this.paths.pluginsDir)) {
      try {
        for (const entry of fs.readdirSync(this.paths.pluginsDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const pluginId = entry.name;
          const pDir = path.join(this.paths.pluginsDir, pluginId);
          const ps = ensurePluginSummary(pluginId);

          for (const rf of walkMarkdownFiles(path.join(pDir, 'rules'))) {
            addRuleFile(rf, `${pluginId}/${path.basename(rf)}`, 'plugin', ps.enabled, pluginId);
          }
          for (const sf of walkSkillFiles(path.join(pDir, 'skills'))) {
            addSkillFile(sf, 'plugin', ps.enabled, pluginId);
          }
          const mcpFile = path.join(pDir, 'mcp_config.json');
          if (fs.existsSync(mcpFile)) {
            const mcpJson = readJsonSafe<{ mcpServers?: Record<string, unknown> }>(mcpFile, {});
            for (const [srvName, srvDef] of Object.entries(mcpJson.mcpServers ?? {})) {
              const jsonLen = JSON.stringify(srvDef ?? {}).length;
              const est = Math.max(45, estimateTokensFromChars(jsonLen));
              ps.mcpTokens += est;
              ps.totalTokens += est;
              ps.itemCount++;
              if (ps.enabled) {
                items.push({
                  id: `mcp:plugin:${pluginId}:${srvName}`,
                  category: 'mcp',
                  name: `${pluginId}:${srvName}`,
                  source: 'plugin',
                  pluginId,
                  filePath: mcpFile,
                  bytes: jsonLen,
                  estimatedTokens: est,
                  enabled: true,
                });
              }
            }
          }
        }
      } catch {
        // ignore unreadable plugins dir
      }
    }

    // 3. Global ~/.gemini rules, skills, ~/.agents/skills, mcp_config.json
    addRuleFile(path.join(this.paths.geminiRoot, 'GEMINI.md'), 'Global GEMINI.md', 'global', true);
    addRuleFile(path.join(this.paths.geminiRoot, 'AGENTS.md'), 'Global AGENTS.md', 'global', true);
    for (const rDir of [
      path.join(this.paths.geminiRoot, 'rules'),
      path.join(this.paths.configDir, 'rules'),
    ]) {
      for (const rf of walkMarkdownFiles(rDir)) {
        addRuleFile(rf, `Global ${path.basename(rf)}`, 'global', true);
      }
    }

    const globalSkillDirs = [
      this.paths.globalSkillsDir,
      path.join(this.paths.geminiRoot, 'skills'),
      path.join(path.dirname(this.paths.geminiRoot), '.agents', 'skills'),
    ];
    for (const sDir of globalSkillDirs) {
      for (const sf of walkSkillFiles(sDir)) {
        addSkillFile(sf, 'global', true);
      }
    }

    const globalMcpPath = path.join(this.paths.configDir, 'mcp_config.json');
    if (fs.existsSync(globalMcpPath)) {
      const mcpJson = readJsonSafe<{ mcpServers?: Record<string, unknown> }>(globalMcpPath, {});
      for (const [srvName, srvDef] of Object.entries(mcpJson.mcpServers ?? {})) {
        const jsonLen = JSON.stringify(srvDef ?? {}).length;
        items.push({
          id: `mcp:global:${srvName}`,
          category: 'mcp',
          name: srvName,
          source: 'global',
          filePath: globalMcpPath,
          bytes: jsonLen,
          estimatedTokens: Math.max(45, estimateTokensFromChars(jsonLen)),
          enabled: true,
        });
      }
    }

    // 4. Built-in skills (~/.gemini/antigravity/builtin/skills) & core subagents baseline
    for (const sf of walkSkillFiles(path.join(this.paths.antigravityDir, 'builtin', 'skills'))) {
      addSkillFile(sf, 'builtin', true);
    }
    const builtinSubagents = ['research', 'browser', 'image-generator', 'self'];
    for (const sa of builtinSubagents) {
      items.push({
        id: `subagent:builtin:${sa}`,
        category: 'subagents',
        name: sa,
        source: 'builtin',
        filePath: this.paths.antigravityDir,
        bytes: 110,
        estimatedTokens: 28,
        enabled: true,
      });
    }

    const enabledItems = items.filter((i) => i.enabled);
    const rulesTokens = enabledItems
      .filter((i) => i.category === 'rules')
      .reduce((s, i) => s + i.estimatedTokens, 0);
    const skillsTokens = enabledItems
      .filter((i) => i.category === 'skills' && i.source !== 'builtin')
      .reduce((s, i) => s + i.estimatedTokens, 0);
    const subagentsTokens = enabledItems
      .filter((i) => i.category === 'subagents')
      .reduce((s, i) => s + i.estimatedTokens, 0);
    const mcpTokens = enabledItems
      .filter((i) => i.category === 'mcp')
      .reduce((s, i) => s + i.estimatedTokens, 0);
    const otherTotalTokens = skillsTokens + subagentsTokens + mcpTokens;

    const warnings: string[] = [];
    if (rulesTokens > rulesLimit) {
      warnings.push(
        `Rules budget exceeded (${rulesTokens.toLocaleString()} / ${rulesLimit.toLocaleString()} tokens). Large rules risk demotion to path pointers.`,
      );
    } else if (rulesTokens > rulesLimit * 0.75) {
      warnings.push(
        `Rules budget at ${Math.round((rulesTokens / rulesLimit) * 100)}% (${rulesTokens.toLocaleString()} / ${rulesLimit.toLocaleString()}).`,
      );
    }
    if (otherTotalTokens > otherLimit) {
      warnings.push(
        `Other Customizations budget exceeded (${otherTotalTokens.toLocaleString()} / ${otherLimit.toLocaleString()} tokens). Disable unused plugins below to recover space.`,
      );
    } else if (otherTotalTokens > otherLimit * 0.75) {
      warnings.push(
        `Other Customizations at ${Math.round((otherTotalTokens / otherLimit) * 100)}% (${otherTotalTokens.toLocaleString()} / ${otherLimit.toLocaleString()}).`,
      );
    }

    const plugins = Array.from(pluginSummaries.values()).sort(
      (a, b) => Number(b.enabled) - Number(a.enabled) || b.totalTokens - a.totalTokens,
    );

    return {
      workspacePath: cleanWs,
      rulesLimit,
      otherLimit,
      rulesTokens,
      skillsTokens,
      subagentsTokens,
      mcpTokens,
      otherTotalTokens,
      items: items.sort((a, b) => b.estimatedTokens - a.estimatedTokens),
      plugins,
      warnings,
    };
  }

  getOverview(
    projects: ProjectSummary[],
    conversations: ConversationEntry[],
    opts?: { workspacePath?: string | null; forceRescan?: boolean },
  ): TokenMetricsOverview {
    const t0 = Date.now();
    const cfg = this.state.getConfig();
    const rates = cfg.modelPricingRates ?? DEFAULT_MODEL_PRICING_RATES;
    const cache = opts?.forceRescan
      ? { version: CACHE_SCHEMA_VERSION, entries: {} }
      : this.loadCache();

    let cacheHits = 0;
    let cacheMisses = 0;
    let cacheDirty = Boolean(opts?.forceRescan);

    const byModelAgg = new Map<string, ModelTokenBreakdown>();
    const toolAgg = new Map<string, ToolUsageMetric>();
    const convDetails: ConversationTokenDetail[] = [];

    let totalLlmCalls = 0;
    let totalPromptTokens = 0;
    let totalOutputTokens = 0;
    let totalThinkingTokens = 0;
    let peakContextTokens = 0;
    let totalCompactions = 0;
    let totalLatencyMs = 0;
    let totalToolCalls = 0;
    let totalToolErrors = 0;
    let totalEstimatedUsd = 0;

    for (const conv of conversations) {
      const dbPath = this.findDbPath(conv.id);
      if (!dbPath) continue;
      let stat: fs.Stats;
      try {
        stat = fs.statSync(dbPath);
      } catch {
        continue;
      }

      const cached = cache.entries[conv.id];
      let parsed: CachedDbEntry | null = null;
      if (
        cached &&
        cached.schemaVersion === CACHE_SCHEMA_VERSION &&
        cached.mtimeMs === stat.mtimeMs &&
        cached.size === stat.size
      ) {
        parsed = cached;
        cacheHits++;
      } else {
        parsed = parseConversationDb(dbPath, stat.mtimeMs, stat.size);
        if (parsed) {
          cache.entries[conv.id] = parsed;
          cacheMisses++;
          cacheDirty = true;
        }
      }

      if (!parsed || (parsed.llmCalls === 0 && parsed.toolCalls === 0)) continue;

      const modelBreakdowns: Record<string, ModelTokenBreakdown> = {};
      let convUsd = 0;
      let primaryModel: string | null = null;
      let topModelCalls = -1;

      for (const [mName, mRaw] of Object.entries(parsed.models)) {
        const usd = estimateModelUsd(mName, mRaw.promptTokens, mRaw.outputTokens, mRaw.thinkingTokens, rates);
        convUsd += usd;
        if (mRaw.llmCalls > topModelCalls) {
          topModelCalls = mRaw.llmCalls;
          primaryModel = mName;
        }
        modelBreakdowns[mName] = {
          model: mName,
          llmCalls: mRaw.llmCalls,
          promptTokens: mRaw.promptTokens,
          outputTokens: mRaw.outputTokens,
          thinkingTokens: mRaw.thinkingTokens,
          estimatedUsd: usd,
        };
        const gm = byModelAgg.get(mName) ?? {
          model: mName,
          llmCalls: 0,
          promptTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          estimatedUsd: 0,
        };
        gm.llmCalls += mRaw.llmCalls;
        gm.promptTokens += mRaw.promptTokens;
        gm.outputTokens += mRaw.outputTokens;
        gm.thinkingTokens += mRaw.thinkingTokens;
        gm.estimatedUsd = Number((gm.estimatedUsd + usd).toFixed(4));
        byModelAgg.set(mName, gm);
      }

      for (const [tName, tStats] of Object.entries(parsed.tools)) {
        const curT = toolAgg.get(tName) ?? { name: tName, calls: 0, errors: 0 };
        curT.calls += tStats.calls;
        curT.errors += tStats.errors;
        toolAgg.set(tName, curT);
      }

      convUsd = Number(convUsd.toFixed(4));
      const avgLatencyMs = parsed.llmCalls > 0 ? Math.round(parsed.totalLatencyMs / parsed.llmCalls) : 0;

      totalLlmCalls += parsed.llmCalls;
      totalPromptTokens += parsed.promptTokens;
      totalOutputTokens += parsed.outputTokens;
      totalThinkingTokens += parsed.thinkingTokens;
      if (parsed.peakContextTokens > peakContextTokens) peakContextTokens = parsed.peakContextTokens;
      totalCompactions += parsed.compactions;
      totalLatencyMs += parsed.totalLatencyMs;
      totalToolCalls += parsed.toolCalls;
      totalToolErrors += parsed.toolErrors;
      totalEstimatedUsd += convUsd;

      convDetails.push({
        conversationId: conv.id,
        title: conv.title,
        projectId: conv.projectId,
        projectName: conv.projectName,
        updatedAt: conv.updatedAt,
        llmCalls: parsed.llmCalls,
        promptTokens: parsed.promptTokens,
        outputTokens: parsed.outputTokens,
        thinkingTokens: parsed.thinkingTokens,
        totalGeneratedTokens: parsed.outputTokens + parsed.thinkingTokens,
        peakContextTokens: parsed.peakContextTokens,
        latestContextTokens: parsed.latestContextTokens,
        compactions: parsed.compactions,
        totalLatencyMs: parsed.totalLatencyMs,
        avgLatencyMs,
        models: modelBreakdowns,
        primaryModel,
        estimatedUsd: convUsd,
        toolCalls: parsed.toolCalls,
        toolErrors: parsed.toolErrors,
        contextCurve: parsed.contextCurve,
      });
    }

    if (cacheDirty) {
      this.saveCache(cache);
    }

    // Default workspace for customization check: explicitly selected workspace or first non-virtual project
    const defaultWs =
      opts?.workspacePath ??
      projects.find((p) => !p.isVirtual && p.workspacePaths.length > 0)?.workspacePaths[0] ??
      null;
    const customizationBudget = this.scanCustomizationBudget(defaultWs);

    convDetails.sort(
      (a, b) =>
        b.promptTokens + b.totalGeneratedTokens - (a.promptTokens + a.totalGeneratedTokens),
    );

    const byModel = Array.from(byModelAgg.values()).sort(
      (a, b) => b.promptTokens + b.outputTokens - (a.promptTokens + a.outputTokens),
    );
    const topTools = Array.from(toolAgg.values())
      .sort((a, b) => b.calls - a.calls)
      .slice(0, 20);

    return {
      generatedAt: new Date().toISOString(),
      cacheHits,
      cacheMisses,
      scanDurationMs: Date.now() - t0,
      pricingSource: cfg.pricingSource ?? 'builtin-verified',
      pricingSyncedAt: cfg.pricingSyncedAt ?? null,
      rulesBudget: cfg.tokenRulesBudget ?? DEFAULT_RULES_BUDGET,
      customizationsBudget: cfg.tokenCustomizationsBudget ?? DEFAULT_CUSTOMIZATIONS_BUDGET,
      totalLlmCalls,
      totalPromptTokens,
      totalOutputTokens,
      totalThinkingTokens,
      peakContextTokens,
      totalCompactions,
      avgLatencyMs: totalLlmCalls > 0 ? Math.round(totalLatencyMs / totalLlmCalls) : 0,
      totalToolCalls,
      totalToolErrors,
      totalEstimatedUsd: Number(totalEstimatedUsd.toFixed(4)),
      byModel,
      topTools,
      customizationBudget,
      conversations: convDetails,
    };
  }

  annotateProjectsAndConversations(
    projects: ProjectSummary[],
    conversations: ConversationEntry[],
    overview: TokenMetricsOverview,
  ): void {
    const byConv = new Map<string, ConversationTokenDetail>();
    const byProject = new Map<
      string,
      {
        promptTokens: number;
        outputTokens: number;
        thinkingTokens: number;
        peakContextTokens: number;
        llmCalls: number;
        compactions: number;
        estimatedUsd: number;
      }
    >();

    for (const cd of overview.conversations) {
      byConv.set(cd.conversationId, cd);
      const cur = byProject.get(cd.projectId) ?? {
        promptTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        peakContextTokens: 0,
        llmCalls: 0,
        compactions: 0,
        estimatedUsd: 0,
      };
      cur.promptTokens += cd.promptTokens;
      cur.outputTokens += cd.outputTokens;
      cur.thinkingTokens += cd.thinkingTokens;
      if (cd.peakContextTokens > cur.peakContextTokens) cur.peakContextTokens = cd.peakContextTokens;
      cur.llmCalls += cd.llmCalls;
      cur.compactions += cd.compactions;
      cur.estimatedUsd = Number((cur.estimatedUsd + cd.estimatedUsd).toFixed(4));
      byProject.set(cd.projectId, cur);
    }

    for (const c of conversations) {
      const m = byConv.get(c.id);
      if (m) {
        c.tokenMetrics = {
          promptTokens: m.promptTokens,
          outputTokens: m.outputTokens,
          thinkingTokens: m.thinkingTokens,
          peakContextTokens: m.peakContextTokens,
          llmCalls: m.llmCalls,
          compactions: m.compactions,
          avgLatencyMs: m.avgLatencyMs,
          primaryModel: m.primaryModel,
          estimatedUsd: m.estimatedUsd,
        };
      }
    }

    for (const p of projects) {
      const m = byProject.get(p.id);
      if (m) {
        p.tokenMetrics = m;
      }
    }
  }

  setPluginEnabled(pluginId: string, enabled: boolean): { pluginId: string; enabled: boolean } {
    const cleanId = pluginId.trim();
    if (!cleanId || !/^[a-zA-Z0-9._-]+$/.test(cleanId)) {
      throw new Error(`Invalid plugin ID: "${pluginId}"`);
    }
    const pluginDir = path.join(this.paths.pluginsDir, cleanId);
    if (!fs.existsSync(pluginDir)) {
      throw new Error(`Plugin not found in plugins directory: ${cleanId}`);
    }

    const configPath = path.join(this.paths.configDir, 'config.json');
    const cfg = readJsonSafe<Record<string, unknown>>(configPath, {});
    const plugins =
      cfg.plugins && typeof cfg.plugins === 'object'
        ? (cfg.plugins as Record<string, Record<string, unknown>>)
        : {};
    plugins[cleanId] = {
      ...(plugins[cleanId] ?? {}),
      enabled,
    };
    cfg.plugins = plugins;

    if (fs.existsSync(configPath)) {
      createSqliteBackup(configPath, 5);
    } else {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
    }
    const tmp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, configPath);

    return { pluginId: cleanId, enabled };
  }

  exportReport(
    overview: TokenMetricsOverview,
    format: 'csv' | 'json',
    saveToVault = true,
    workspacePath?: string | null,
  ): { format: 'csv' | 'json'; content: string; savedPath: string | null } {
    let content = '';
    if (format === 'json') {
      content = JSON.stringify(overview, null, 2);
    } else {
      const header = [
        'conversationId',
        'title',
        'projectId',
        'projectName',
        'primaryModel',
        'llmCalls',
        'promptTokens',
        'outputTokens',
        'thinkingTokens',
        'peakContextTokens',
        'compactions',
        'avgLatencyMs',
        'toolCalls',
        'toolErrors',
        'estimatedUsd',
        'updatedAt',
      ].join(',');
      const lines = [header];
      for (const c of overview.conversations) {
        lines.push(
          [
            csvCell(c.conversationId),
            csvCell(c.title),
            csvCell(c.projectId),
            csvCell(c.projectName),
            csvCell(c.primaryModel),
            csvCell(c.llmCalls),
            csvCell(c.promptTokens),
            csvCell(c.outputTokens),
            csvCell(c.thinkingTokens),
            csvCell(c.peakContextTokens),
            csvCell(c.compactions),
            csvCell(c.avgLatencyMs),
            csvCell(c.toolCalls),
            csvCell(c.toolErrors),
            csvCell(c.estimatedUsd),
            csvCell(c.updatedAt),
          ].join(','),
        );
      }
      content = lines.join('\n');
    }

    let savedPath: string | null = null;
    if (saveToVault) {
      const cfg = this.state.getConfig();
      const useProjectArtifacts =
        (cfg.routeBackupsAndExportsToProject ?? true) &&
        Boolean(workspacePath && fs.existsSync(workspacePath));
      const exportsDir = useProjectArtifacts
        ? getProjectArtifactsSubdir(workspacePath!, 'exports')
        : path.join(cfg.vaultRoot, 'exports');
      fs.mkdirSync(exportsDir, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      savedPath = path.join(exportsDir, `token-metrics-${ts}.${format}`);
      fs.writeFileSync(savedPath, content, 'utf8');
    }

    return { format, content, savedPath };
  }
}
