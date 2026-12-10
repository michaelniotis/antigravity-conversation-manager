import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ArchivedManifestRecord,
  BackupRecord,
  CustomDirectoryEntry,
  CustomDirectoryRole,
  ModelPricingRate,
  PluginConfig,
} from '../shared/types.js';

export const DEFAULT_RULES_BUDGET = 20000;
export const DEFAULT_CUSTOMIZATIONS_BUDGET = 20000;
export const DEFAULT_MODEL_PRICING_RATES: ModelPricingRate[] = [
  { pattern: 'flash-lite', inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5, thinkingPerMillionUsd: 2.5 },
  { pattern: '3.8-flash-cyber', inputPerMillionUsd: 1.5, outputPerMillionUsd: 7.5, thinkingPerMillionUsd: 7.5 },
  { pattern: '3.8-flash', inputPerMillionUsd: 0.75, outputPerMillionUsd: 3.75, thinkingPerMillionUsd: 3.75 },
  { pattern: 'hydrogen', inputPerMillionUsd: 1.5, outputPerMillionUsd: 7.5, thinkingPerMillionUsd: 7.5 },
  { pattern: 'flash', inputPerMillionUsd: 0.75, outputPerMillionUsd: 3.75, thinkingPerMillionUsd: 3.75 },
  { pattern: 'pro', inputPerMillionUsd: 2.0, outputPerMillionUsd: 12.0, thinkingPerMillionUsd: 12.0 },
  { pattern: 'claude-sonnet', inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0, thinkingPerMillionUsd: 15.0 },
  { pattern: 'claude-opus', inputPerMillionUsd: 5.0, outputPerMillionUsd: 25.0, thinkingPerMillionUsd: 25.0 },
  { pattern: 'claude-haiku', inputPerMillionUsd: 0.8, outputPerMillionUsd: 4.0, thinkingPerMillionUsd: 4.0 },
  { pattern: '*', inputPerMillionUsd: 0.75, outputPerMillionUsd: 3.75, thinkingPerMillionUsd: 3.75 },
];

function sanitizePositiveInt(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? Math.round(val) : Number.NaN;
  return Number.isFinite(n) && n >= 1000 && n <= 10_000_000 ? n : fallback;
}

function sanitizePricingRates(raw: unknown): ModelPricingRate[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_MODEL_PRICING_RATES.map((r) => ({ ...r }));
  }
  const out: ModelPricingRate[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<ModelPricingRate>;
    const pattern = typeof rec.pattern === 'string' ? rec.pattern.trim() : '';
    const inp = Number(rec.inputPerMillionUsd);
    const outRate = Number(rec.outputPerMillionUsd);
    const thinkRate = rec.thinkingPerMillionUsd !== undefined ? Number(rec.thinkingPerMillionUsd) : outRate;
    if (!pattern || !Number.isFinite(inp) || inp < 0 || !Number.isFinite(outRate) || outRate < 0) continue;
    out.push({
      pattern,
      inputPerMillionUsd: inp,
      outputPerMillionUsd: outRate,
      thinkingPerMillionUsd: Number.isFinite(thinkRate) && thinkRate >= 0 ? thinkRate : outRate,
    });
  }
  return out.length > 0 ? out : DEFAULT_MODEL_PRICING_RATES.map((r) => ({ ...r }));
}
import { getDefaultBackupRoot, getDefaultProjectsRoot, getDefaultVaultRoot } from './paths.js';

const VALID_CUSTOM_ROLES = new Set<CustomDirectoryRole>([
  'storage',
  'workspace',
  'backups',
  'archive',
  'custom',
]);

function sanitizeCustomDirectories(raw: unknown): CustomDirectoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CustomDirectoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<CustomDirectoryEntry>;
    const rawPath = typeof rec.path === 'string' ? rec.path.trim() : '';
    if (!rawPath) continue;
    const resolved = path.resolve(rawPath);
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const role: CustomDirectoryRole =
      typeof rec.role === 'string' && VALID_CUSTOM_ROLES.has(rec.role as CustomDirectoryRole)
        ? (rec.role as CustomDirectoryRole)
        : 'custom';
    out.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `dir-${out.length + 1}`,
      label:
        typeof rec.label === 'string' && rec.label.trim()
          ? rec.label.trim()
          : path.basename(resolved) || resolved,
      path: resolved,
      role,
      scanOnDashboard: typeof rec.scanOnDashboard === 'boolean' ? rec.scanOnDashboard : true,
    });
  }
  return out;
}

export interface ManagedLinkRecord {
  name: string;
  scope: 'global' | 'workspace';
  scopePath: string;
  linkPath: string;
  vaultSkillPath: string;
  createdAt: string;
}

export function resolveDataDir(argv: string[] = process.argv): string {
  const flag = argv.find((arg) => arg.startsWith('--data-dir='));
  if (flag) {
    const val = flag.slice('--data-dir='.length).trim();
    if (val) return path.resolve(val);
  }
  if (process.env.PLUGIN_DATA) {
    return path.resolve(process.env.PLUGIN_DATA);
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'conversation-manager');
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(dir, `${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tempPath, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tempPath, filePath);
}

export class PluginStateStore {
  public readonly dataDir: string;
  private readonly configPath: string;
  private readonly linksPath: string;
  private readonly manifestPath: string;
  private readonly backupsPath: string;
  private readonly reboundPath: string;
  private readonly deletedPath: string;

  constructor(dataDir: string = resolveDataDir()) {
    this.dataDir = path.resolve(dataDir);
    this.configPath = path.join(this.dataDir, 'config.json');
    this.linksPath = path.join(this.dataDir, 'links-index.json');
    this.manifestPath = path.join(this.dataDir, 'archive-manifest.json');
    this.backupsPath = path.join(this.dataDir, 'backups-manifest.json');
    this.reboundPath = path.join(this.dataDir, 'rebound-projects.json');
    this.deletedPath = path.join(this.dataDir, 'deleted-conversations.json');
  }

  getConfig(): PluginConfig {
    const defaultVault = getDefaultVaultRoot();
    const defaults: PluginConfig = {
      geminiRoot: undefined,
      vaultRoot: defaultVault,
      projectsRoot: getDefaultProjectsRoot(defaultVault),
      backupRoot: getDefaultBackupRoot(defaultVault),
      defaultArchiveMode: 'move_index',
      workspaceBookmarks: [],
      writeArchivedMarkers: true,
      customDirectories: [],
    };
    const stored = readJsonSafe<Partial<PluginConfig>>(this.configPath, {});
    const resolvedVault = stored.vaultRoot ? path.resolve(stored.vaultRoot) : defaults.vaultRoot;
    const storedGemini =
      typeof stored.geminiRoot === 'string' && stored.geminiRoot.trim()
        ? path.resolve(stored.geminiRoot.trim())
        : undefined;
    return {
      geminiRoot: storedGemini,
      vaultRoot: resolvedVault,
      projectsRoot: stored.projectsRoot
        ? path.resolve(stored.projectsRoot)
        : getDefaultProjectsRoot(resolvedVault),
      backupRoot: stored.backupRoot
        ? path.resolve(stored.backupRoot)
        : getDefaultBackupRoot(resolvedVault),
      defaultArchiveMode: stored.defaultArchiveMode ?? defaults.defaultArchiveMode,
      workspaceBookmarks: Array.isArray(stored.workspaceBookmarks)
        ? stored.workspaceBookmarks.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : defaults.workspaceBookmarks,
      writeArchivedMarkers:
        typeof stored.writeArchivedMarkers === 'boolean'
          ? stored.writeArchivedMarkers
          : defaults.writeArchivedMarkers,
      customDirectories: sanitizeCustomDirectories(stored.customDirectories),
      tokenRulesBudget: sanitizePositiveInt(stored.tokenRulesBudget, DEFAULT_RULES_BUDGET),
      tokenCustomizationsBudget: sanitizePositiveInt(
        stored.tokenCustomizationsBudget,
        DEFAULT_CUSTOMIZATIONS_BUDGET,
      ),
      modelPricingRates: sanitizePricingRates(stored.modelPricingRates),
      pricingSource:
        typeof stored.pricingSource === 'string' && stored.pricingSource.trim()
          ? stored.pricingSource.trim()
          : 'builtin-verified',
      pricingSyncedAt:
        typeof stored.pricingSyncedAt === 'string' ? stored.pricingSyncedAt : null,
      routeBackupsAndExportsToProject:
        typeof stored.routeBackupsAndExportsToProject === 'boolean'
          ? stored.routeBackupsAndExportsToProject
          : true,
    };
  }

  saveConfig(patch: Partial<PluginConfig>): PluginConfig {
    const current = this.getConfig();
    const nextGemini =
      patch.geminiRoot !== undefined
        ? patch.geminiRoot.trim()
          ? path.resolve(patch.geminiRoot.trim())
          : undefined
        : current.geminiRoot;
    const nextBookmarks =
      patch.workspaceBookmarks !== undefined
        ? Array.from(
            new Set(
              patch.workspaceBookmarks
                .map((b) => b.trim())
                .filter(Boolean)
                .map((b) => path.resolve(b)),
            ),
          )
        : current.workspaceBookmarks;
    const next: PluginConfig = {
      geminiRoot: nextGemini,
      vaultRoot: patch.vaultRoot?.trim() ? path.resolve(patch.vaultRoot.trim()) : current.vaultRoot,
      projectsRoot: patch.projectsRoot?.trim()
        ? path.resolve(patch.projectsRoot.trim())
        : current.projectsRoot,
      backupRoot: patch.backupRoot?.trim() ? path.resolve(patch.backupRoot.trim()) : current.backupRoot,
      defaultArchiveMode: patch.defaultArchiveMode ?? current.defaultArchiveMode,
      workspaceBookmarks: nextBookmarks,
      writeArchivedMarkers: patch.writeArchivedMarkers ?? current.writeArchivedMarkers,
      customDirectories:
        patch.customDirectories !== undefined
          ? sanitizeCustomDirectories(patch.customDirectories)
          : current.customDirectories,
      tokenRulesBudget:
        patch.tokenRulesBudget !== undefined
          ? sanitizePositiveInt(patch.tokenRulesBudget, current.tokenRulesBudget ?? DEFAULT_RULES_BUDGET)
          : current.tokenRulesBudget ?? DEFAULT_RULES_BUDGET,
      tokenCustomizationsBudget:
        patch.tokenCustomizationsBudget !== undefined
          ? sanitizePositiveInt(
              patch.tokenCustomizationsBudget,
              current.tokenCustomizationsBudget ?? DEFAULT_CUSTOMIZATIONS_BUDGET,
            )
          : current.tokenCustomizationsBudget ?? DEFAULT_CUSTOMIZATIONS_BUDGET,
      modelPricingRates:
        patch.modelPricingRates !== undefined
          ? sanitizePricingRates(patch.modelPricingRates)
          : current.modelPricingRates ?? DEFAULT_MODEL_PRICING_RATES,
      pricingSource:
        patch.pricingSource !== undefined
          ? patch.pricingSource
          : patch.modelPricingRates !== undefined
            ? 'custom'
            : current.pricingSource ?? 'builtin-verified',
      pricingSyncedAt:
        patch.pricingSyncedAt !== undefined ? patch.pricingSyncedAt : current.pricingSyncedAt ?? null,
      routeBackupsAndExportsToProject:
        patch.routeBackupsAndExportsToProject !== undefined
          ? patch.routeBackupsAndExportsToProject
          : current.routeBackupsAndExportsToProject ?? true,
    };
    writeJsonAtomic(this.configPath, next);
    return next;
  }

  getLinksIndex(): ManagedLinkRecord[] {
    const list = readJsonSafe<ManagedLinkRecord[]>(this.linksPath, []);
    return Array.isArray(list) ? list : [];
  }

  upsertLinkRecord(record: ManagedLinkRecord): void {
    const list = this.getLinksIndex().filter(
      (item) => item.linkPath.toLowerCase() !== record.linkPath.toLowerCase(),
    );
    list.push(record);
    writeJsonAtomic(this.linksPath, list);
  }

  removeLinkRecord(linkPath: string): void {
    const normalized = path.resolve(linkPath).toLowerCase();
    const list = this.getLinksIndex().filter(
      (item) => path.resolve(item.linkPath).toLowerCase() !== normalized,
    );
    writeJsonAtomic(this.linksPath, list);
  }

  getArchiveManifest(): ArchivedManifestRecord[] {
    const list = readJsonSafe<ArchivedManifestRecord[]>(this.manifestPath, []);
    return Array.isArray(list) ? list : [];
  }

  appendArchiveRecords(records: ArchivedManifestRecord[]): void {
    const existing = this.getArchiveManifest();
    const byId = new Map(existing.map((r) => [r.id, r]));
    for (const r of records) {
      byId.set(r.id, r);
    }
    writeJsonAtomic(this.manifestPath, Array.from(byId.values()));
  }

  markArchiveRestored(recordId: string): ArchivedManifestRecord | null {
    const existing = this.getArchiveManifest();
    let updated: ArchivedManifestRecord | null = null;
    const next = existing.map((item) => {
      if (item.id === recordId) {
        updated = { ...item, restoredAt: new Date().toISOString(), sourceStillExists: true };
        return updated;
      }
      return item;
    });
    if (updated) {
      writeJsonAtomic(this.manifestPath, next);
    }
    return updated;
  }

  getBackups(): BackupRecord[] {
    const list = readJsonSafe<BackupRecord[]>(this.backupsPath, []);
    return Array.isArray(list) ? list : [];
  }

  appendBackupRecord(record: BackupRecord): void {
    const existing = this.getBackups().filter((r) => r.id !== record.id);
    existing.unshift(record);
    writeJsonAtomic(this.backupsPath, existing);
  }

  replaceBackups(records: BackupRecord[]): void {
    writeJsonAtomic(this.backupsPath, records);
  }

  getReboundProjects(): Record<string, string> {
    const map = readJsonSafe<Record<string, string>>(this.reboundPath, {});
    return map && typeof map === 'object' ? map : {};
  }

  getReboundProject(conversationId: string): string | null {
    const map = this.getReboundProjects();
    return typeof map[conversationId] === 'string' ? map[conversationId] : null;
  }

  setReboundProject(conversationId: string, projectId: string): void {
    const map = this.getReboundProjects();
    map[conversationId] = projectId;
    writeJsonAtomic(this.reboundPath, map);
  }

  removeReboundProject(conversationId: string): void {
    this.removeReboundProjects([conversationId]);
  }

  removeReboundProjects(conversationIds: string[]): void {
    const map = this.getReboundProjects();
    let changed = false;
    for (const id of conversationIds) {
      if (id in map) {
        delete map[id];
        changed = true;
      }
    }
    if (changed) {
      writeJsonAtomic(this.reboundPath, map);
    }
  }

  getDeletedConversations(): string[] {
    const list = readJsonSafe<string[]>(this.deletedPath, []);
    return Array.isArray(list) ? list : [];
  }

  addDeletedConversation(conversationId: string): void {
    this.addDeletedConversations([conversationId]);
  }

  addDeletedConversations(conversationIds: string[]): void {
    const set = new Set(this.getDeletedConversations());
    for (const id of conversationIds) {
      set.add(id);
    }
    writeJsonAtomic(this.deletedPath, Array.from(set));
  }
}
