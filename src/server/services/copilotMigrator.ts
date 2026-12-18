import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import type {
  ConversationEntry,
  CopilotDeliveryMode,
  CopilotMigrationFileAction,
  CopilotMigrationOptions,
  CopilotMigrationResult,
  CopilotOutputPackage,
  CopilotTargetPlatform,
  CopilotToolCallDetail,
  VsCodeDetectionResult,
  VsCodeMatchKind,
  VsCodeOpenFolderResult,
  VsCodeWorkspaceMatch,
} from '../../shared/types.js';
import {
  createSqliteBackup,
  folderUriToPath,
  type GeminiPaths,
  slugifyProjectName,
} from '../paths.js';
import type { PluginStateStore } from '../state.js';
import type { ProjectsConversationsService } from './projectsConversations.js';
import { getProjectArtifactsSubdir } from './projectArtifacts.js';

const execFileAsync = promisify(execFile);

const DELIMITER_START = '<!-- ANTIGRAVITY-MIGRATION:START -->';
const DELIMITER_END = '<!-- ANTIGRAVITY-MIGRATION:END -->';
const COPILOT_STUDIO_MAX_CHARS = 7800;
const M365_TRANSCRIPT_CHUNK_BYTES = 380 * 1024;

const HEAVY_DIRS = new Set([
  'node_modules',
  '.git',
  '.artifacts',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  'target',
  '.next',
]);

const MEDIA_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.bmp',
  '.pdf',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RawTranscriptStep {
  stepIndex: number;
  source: string;
  type: string;
  createdAt: string | null;
  content: string;
  toolCalls: Array<{ name: string; args?: Record<string, unknown> }>;
}

interface NormalizedTurn {
  index: number;
  userText: string;
  assistantMarkdown: string;
  timestampMs: number;
  toolNames: string[];
}

interface NormalizedArtifact {
  name: string;
  sourcePath: string;
  relativePath: string;
  isMarkdown: boolean;
  isMedia: boolean;
  bytes: number;
}

interface NormalizedConversation {
  id: string;
  sessionUuid: string;
  title: string;
  projectId: string;
  projectName: string;
  workspacePath: string | null;
  source: string;
  tags: string[];
  createdAtMs: number;
  updatedAtMs: number;
  preview: string;
  turns: NormalizedTurn[];
  artifacts: NormalizedArtifact[];
  hadTranscript: boolean;
}

interface NormalizedRuleOrWorkflow {
  name: string;
  slug: string;
  sourcePath: string;
  content: string;
}

interface NormalizedSkill {
  name: string;
  sourceDir: string;
  skillMdContent: string;
  files: Array<{ relativePath: string; sourcePath: string; bytes: number }>;
}

interface NormalizedMigrationBundle {
  bundleTitle: string;
  bundleSlug: string;
  projectId: string | null;
  projectName: string;
  workspacePath: string | null;
  conversations: NormalizedConversation[];
  rules: NormalizedRuleOrWorkflow[];
  skills: NormalizedSkill[];
  workflows: NormalizedRuleOrWorkflow[];
  warnings: string[];
  tempDirsToClean: string[];
}

interface PlannedTextFile {
  relativePath: string;
  absolutePath: string;
  category: CopilotMigrationFileAction['category'];
  content: string;
  mergeMode?: 'delimited_copilot_instructions';
}

interface PlannedCopyFile {
  relativePath: string;
  absolutePath: string;
  sourcePath: string;
  category: CopilotMigrationFileAction['category'];
  bytes: number;
  rewriteLinksForM365?: boolean;
}

function getTarExecutable(): string {
  if (process.platform === 'win32') {
    const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (fs.existsSync(sysTar)) return sysTar;
    return 'tar.exe';
  }
  return 'tar';
}

function normalizePathKey(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function toPosixRelative(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '');
}

function safeTimestampMs(raw?: string | null, fallback = Date.now()): number {
  if (!raw) return fallback;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function deterministicUuidFromSeed(seed: string): string {
  if (UUID_RE.test(seed)) return seed.toLowerCase();
  const hex = crypto.createHash('sha256').update(seed).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0')}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

function stripYamlFrontmatter(md: string): { frontmatter: string | null; body: string } {
  const match = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { frontmatter: null, body: md };
  }
  return {
    frontmatter: match[1],
    body: md.slice(match[0].length),
  };
}

function cleanAntigravityLinksForM365(md: string): string {
  return md.replace(
    /\[([^\]]+)\]\(file:\/\/\/[^)]+\)/gi,
    (_m, label: string) => `\`${label}\``,
  );
}

function makeBackupCopy(targetPath: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${targetPath}.bak-${stamp}`;
  fs.copyFileSync(targetPath, backupPath);
  return backupPath;
}

function mergeDelimitedMarkdown(existingContent: string, newBlockBody: string): string {
  const wrapped = `${DELIMITER_START}\n${newBlockBody.trim()}\n${DELIMITER_END}`;
  const startIdx = existingContent.indexOf(DELIMITER_START);
  const endIdx = existingContent.indexOf(DELIMITER_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existingContent.slice(0, startIdx).trimEnd();
    const after = existingContent.slice(endIdx + DELIMITER_END.length).trimStart();
    const parts = [before, wrapped, after].filter((p) => p.length > 0);
    return `${parts.join('\n\n')}\n`;
  }
  const trimmed = existingContent.trimEnd();
  if (!trimmed) return `${wrapped}\n`;
  return `${trimmed}\n\n${wrapped}\n`;
}

function formatToolCalls(
  toolCalls: Array<{ name: string; args?: Record<string, unknown> }>,
  detail: CopilotToolCallDetail,
): string {
  if (!toolCalls.length || detail === 'omit') return '';
  if (detail === 'concise') {
    const counts = new Map<string, number>();
    for (const tc of toolCalls) {
      const name = tc.name || 'tool';
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const items = Array.from(counts.entries()).map(([name, count]) =>
      count > 1 ? `\`${name}\` (${count})` : `\`${name}\``,
    );
    return `> *Tools used: ${items.join(', ')}*`;
  }
  const blocks = toolCalls.map((tc) => {
    const argsJson = JSON.stringify(tc.args ?? {}, null, 2);
    const clipped = argsJson.length > 1500 ? `${argsJson.slice(0, 1500)}\n... [truncated]` : argsJson;
    return `<details>\n<summary>Tool: <code>${tc.name || 'tool'}</code></summary>\n\n\`\`\`json\n${clipped}\n\`\`\`\n</details>`;
  });
  return blocks.join('\n\n');
}

export function pairStepsIntoTurns(
  steps: RawTranscriptStep[],
  toolDetail: CopilotToolCallDetail,
  fallbackContext?: { title: string; preview: string; artifactNames: string[]; createdAtMs: number },
): NormalizedTurn[] {
  const turns: NormalizedTurn[] = [];
  let currentUserText: string | null = null;
  let currentTimestampMs = fallbackContext?.createdAtMs ?? Date.now();
  let responseParts: string[] = [];
  let toolNames: string[] = [];

  const flushTurn = () => {
    if (currentUserText === null && responseParts.length === 0) return;
    const userText =
      (currentUserText ?? '').trim() ||
      `Context continuation for "${fallbackContext?.title || 'Antigravity Session'}"`;
    const assistantMarkdown =
      responseParts.filter((p) => p.trim().length > 0).join('\n\n').trim() ||
      '*(No assistant text recorded for this step.)*';
    turns.push({
      index: turns.length + 1,
      userText,
      assistantMarkdown,
      timestampMs: currentTimestampMs,
      toolNames: Array.from(new Set(toolNames)),
    });
    currentUserText = null;
    responseParts = [];
    toolNames = [];
  };

  for (const step of steps) {
    const srcUpper = (step.source || '').toUpperCase();
    const stepMs = safeTimestampMs(step.createdAt, currentTimestampMs);
    const trimmedContent = (step.content || '').trim();
    const isUser =
      srcUpper === 'USER' ||
      srcUpper === 'HUMAN' ||
      step.type?.toUpperCase().includes('USER_INPUT');

    if (isUser) {
      if (currentUserText !== null || responseParts.length > 0) {
        flushTurn();
      }
      currentUserText = trimmedContent || '(Empty user message)';
      currentTimestampMs = stepMs;
      continue;
    }

    if (currentUserText === null) {
      currentUserText = `Antigravity session start: ${fallbackContext?.title || 'Conversation'}`;
      currentTimestampMs = stepMs;
    }
    if (trimmedContent) {
      responseParts.push(trimmedContent);
    }
    if (step.toolCalls.length > 0) {
      for (const tc of step.toolCalls) {
        if (tc.name) toolNames.push(tc.name);
      }
      const formattedTools = formatToolCalls(step.toolCalls, toolDetail);
      if (formattedTools) {
        responseParts.push(formattedTools);
      }
    }
  }

  flushTurn();

  if (turns.length === 0 && fallbackContext) {
    const artifactBullet =
      fallbackContext.artifactNames.length > 0
        ? `\n\nIncluded Brain Artifacts:\n${fallbackContext.artifactNames.map((a) => `- \`${a}\``).join('\n')}`
        : '';
    turns.push({
      index: 1,
      userText: `Import context from Antigravity conversation "${fallbackContext.title}".`,
      assistantMarkdown: `${fallbackContext.preview || 'Migrated Antigravity conversation metadata and brain artifacts (no transcript.jsonl was stored on disk).'}${artifactBullet}`,
      timestampMs: fallbackContext.createdAtMs,
      toolNames: [],
    });
  }

  return turns;
}

export function parseTranscriptJsonl(filePath: string): RawTranscriptStep[] {
  if (!fs.existsSync(filePath)) return [];
  const rawLines = fs
    .readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  const steps: RawTranscriptStep[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    try {
      const obj = JSON.parse(rawLines[i]) as {
        step_index?: number;
        source?: string;
        type?: string;
        created_at?: string;
        content?: string;
        tool_calls?: Array<{ name?: string; args?: Record<string, unknown> }>;
      };
      steps.push({
        stepIndex: typeof obj.step_index === 'number' ? obj.step_index : i,
        source: obj.source || 'MODEL',
        type: obj.type || 'GENERIC',
        createdAt: obj.created_at || null,
        content: typeof obj.content === 'string' ? obj.content : '',
        toolCalls: (obj.tool_calls ?? []).map((t) => ({
          name: t.name || 'unknown',
          args: t.args,
        })),
      });
    } catch {
      // ignore malformed JSONL line
    }
  }
  return steps;
}

export function parseExportedMarkdownFile(filePath: string): {
  title: string;
  conversationId: string;
  projectId: string;
  projectName: string;
  workspacePath: string | null;
  tags: string[];
  updatedAt: string | null;
  steps: RawTranscriptStep[];
  referencedArtifactPaths: string[];
} {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);

  let title = path.basename(filePath, path.extname(filePath));
  let conversationId = deterministicUuidFromSeed(path.resolve(filePath));
  let projectId = 'markdown-import';
  let projectName = 'Imported Markdown';
  let workspacePath: string | null = null;
  const tags: string[] = [];
  let updatedAt: string | null = null;
  const referencedArtifactPaths: string[] = [];

  for (const line of lines) {
    if (line.startsWith('# ') && title === path.basename(filePath, path.extname(filePath))) {
      title = line.slice(2).trim();
      continue;
    }
    const idMatch = line.match(/^- \*\*Conversation ID\*\*:\s*`?([^`]+)`?/i);
    if (idMatch) conversationId = idMatch[1].trim();
    const projMatch = line.match(/^- \*\*Project\*\*:\s*(.+?)\s*\(`([^`]+)`\)/i);
    if (projMatch) {
      projectName = projMatch[1].trim();
      projectId = projMatch[2].trim();
    }
    const wsMatch = line.match(/^- \*\*Workspace\*\*:\s*`([^`]+)`/i);
    if (wsMatch) workspacePath = wsMatch[1].trim();
    const updMatch = line.match(/^- \*\*Updated\*\*:\s*(.+)$/i);
    if (updMatch && updMatch[1].trim().toLowerCase() !== 'unknown') {
      updatedAt = updMatch[1].trim();
    }
    const tagsMatch = line.match(/^- \*\*Tags\*\*:\s*(.+)$/i);
    if (tagsMatch) {
      for (const tok of tagsMatch[1].split(/\s+/)) {
        const clean = tok.replace(/^#/, '').trim();
        if (clean) tags.push(clean);
      }
    }
    const artMatch = line.match(/^- `[^`]+`\s*\((.+)\)\s*$/);
    if (artMatch && fs.existsSync(artMatch[1].trim())) {
      referencedArtifactPaths.push(artMatch[1].trim());
    }
  }

  // Parse Antigravity exportConversationMarkdown headings:
  // ### Step #0 — USER (USER_INPUT) · 2026-...
  const stepHeaderRe = /^###\s+Step\s+#(\d+)\s+[—-]\s+([A-Za-z0-9_-]+)(?:\s+\(([^)]+)\))?(?:\s*[·•-]\s*(.+))?$/;
  const steps: RawTranscriptStep[] = [];
  let activeStep: RawTranscriptStep | null = null;
  let bodyBuf: string[] = [];

  const flushActive = () => {
    if (!activeStep) return;
    const textLines: string[] = [];
    for (const bl of bodyBuf) {
      const toolMatch = bl.match(/^\*\*Tool calls\*\*:\s*(.+)$/i);
      if (toolMatch) {
        const names = Array.from(toolMatch[1].matchAll(/`([^`]+)`/g)).map((m) => m[1]);
        for (const n of names) {
          activeStep.toolCalls.push({ name: n });
        }
      } else {
        textLines.push(bl);
      }
    }
    activeStep.content = textLines.join('\n').trim();
    steps.push(activeStep);
    activeStep = null;
    bodyBuf = [];
  };

  for (const line of lines) {
    const m = line.match(stepHeaderRe);
    if (m) {
      flushActive();
      activeStep = {
        stepIndex: Number(m[1]),
        source: m[2].trim(),
        type: (m[3] || 'GENERIC').trim(),
        createdAt: m[4]?.trim() || updatedAt,
        content: '',
        toolCalls: [],
      };
      continue;
    }
    if (activeStep) {
      bodyBuf.push(line);
    }
  }
  flushActive();

  // Fallback for generic Markdown transcripts using ## User / ## Assistant headings
  if (steps.length === 0) {
    const genericHeaderRe = /^#{2,3}\s+(User|Human|Assistant|Model|Copilot|AI)\b(.*)$/i;
    let genActive: RawTranscriptStep | null = null;
    let genBuf: string[] = [];
    const flushGen = () => {
      if (!genActive) return;
      genActive.content = genBuf.join('\n').trim();
      if (genActive.content) steps.push(genActive);
      genActive = null;
      genBuf = [];
    };
    for (const line of lines) {
      const gm = line.match(genericHeaderRe);
      if (gm) {
        flushGen();
        const role = gm[1].toLowerCase();
        genActive = {
          stepIndex: steps.length,
          source: role === 'user' || role === 'human' ? 'USER' : 'MODEL',
          type: 'MARKDOWN_SECTION',
          createdAt: updatedAt,
          content: '',
          toolCalls: [],
        };
        continue;
      }
      if (genActive) genBuf.push(line);
    }
    flushGen();
  }

  // Final fallback: treat entire Markdown document as a single context handoff turn
  if (steps.length === 0 && raw.trim().length > 0) {
    steps.push(
      {
        stepIndex: 0,
        source: 'USER',
        type: 'MARKDOWN_IMPORT',
        createdAt: updatedAt,
        content: `Imported Markdown document: ${title}`,
        toolCalls: [],
      },
      {
        stepIndex: 1,
        source: 'MODEL',
        type: 'MARKDOWN_IMPORT',
        createdAt: updatedAt,
        content: raw.trim(),
        toolCalls: [],
      },
    );
  }

  return {
    title,
    conversationId,
    projectId,
    projectName,
    workspacePath,
    tags,
    updatedAt,
    steps,
    referencedArtifactPaths,
  };
}

function collectBrainArtifacts(
  brainDir: string | null,
  includeMedia: boolean,
): NormalizedArtifact[] {
  if (!brainDir || !fs.existsSync(brainDir)) return [];
  const results: NormalizedArtifact[] = [];

  const walk = (dir: string, relBase: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'browser_sandbox' || entry.name === 'browser_evidence') {
        continue;
      }
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      let st: fs.Stats;
      try {
        st = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full, rel);
      } else if (st.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        const isMarkdown = ext === '.md';
        const isMedia = MEDIA_EXTENSIONS.has(ext);
        if (isMarkdown || (includeMedia && isMedia)) {
          results.push({
            name: entry.name,
            sourcePath: full,
            relativePath: rel,
            isMarkdown,
            isMedia,
            bytes: st.size,
          });
        }
      }
    }
  };

  walk(brainDir, '');
  return results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

function collectWorkspaceCustomizations(workspacePath: string | null): {
  rules: NormalizedRuleOrWorkflow[];
  skills: NormalizedSkill[];
  workflows: NormalizedRuleOrWorkflow[];
} {
  const rules: NormalizedRuleOrWorkflow[] = [];
  const skills: NormalizedSkill[] = [];
  const workflows: NormalizedRuleOrWorkflow[] = [];

  if (!workspacePath || !fs.existsSync(workspacePath)) {
    return { rules, skills, workflows };
  }

  const seenRuleSlugs = new Set<string>();
  const collectMdDir = (dir: string, dest: NormalizedRuleOrWorkflow[], prefix = '') => {
    if (!fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        collectMdDir(full, dest, prefix ? `${prefix}-${entry.name}` : entry.name);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        try {
          const content = fs.readFileSync(full, 'utf8');
          const base = path.basename(entry.name, path.extname(entry.name));
          const slug = slugifyProjectName(prefix ? `${prefix}-${base}` : base).toLowerCase();
          if (seenRuleSlugs.has(`${dest === rules ? 'r' : 'w'}:${slug}`)) continue;
          seenRuleSlugs.add(`${dest === rules ? 'r' : 'w'}:${slug}`);
          dest.push({ name: base, slug, sourcePath: full, content });
        } catch {
          // ignore unreadable rule file
        }
      }
    }
  };

  for (const relRuleDir of ['.agent/rules', '.agents/rules']) {
    collectMdDir(path.join(workspacePath, relRuleDir), rules);
  }
  for (const rootRuleFile of ['GEMINI.md', 'AGENTS.md', 'CLAUDE.md']) {
    const full = path.join(workspacePath, rootRuleFile);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const slug = slugifyProjectName(path.basename(rootRuleFile, '.md')).toLowerCase();
      if (!seenRuleSlugs.has(`r:${slug}`)) {
        seenRuleSlugs.add(`r:${slug}`);
        try {
          rules.push({
            name: rootRuleFile,
            slug,
            sourcePath: full,
            content: fs.readFileSync(full, 'utf8'),
          });
        } catch {
          // ignore
        }
      }
    }
  }

  for (const relWorkflowDir of ['.agent/workflows', '.agents/workflows']) {
    collectMdDir(path.join(workspacePath, relWorkflowDir), workflows);
  }

  const seenSkillNames = new Set<string>();
  for (const relSkillDir of ['.agent/skills', '.agents/skills']) {
    const baseDir = path.join(workspacePath, relSkillDir);
    if (!fs.existsSync(baseDir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(baseDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const skillDir = path.join(baseDir, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(skillDir).isDirectory();
        } catch {
          isDir = false;
        }
      }
      if (!isDir) continue;
      const skillMdPath = path.join(skillDir, 'SKILL.md');
      if (!fs.existsSync(skillMdPath)) continue;
      const skillSlug = slugifyProjectName(entry.name);
      if (seenSkillNames.has(skillSlug.toLowerCase())) continue;
      seenSkillNames.add(skillSlug.toLowerCase());

      const files: NormalizedSkill['files'] = [];
      const walkSkill = (dir: string, relBase: string) => {
        for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
          if (HEAVY_DIRS.has(item.name)) continue;
          const full = path.join(dir, item.name);
          const rel = relBase ? `${relBase}/${item.name}` : item.name;
          let st: fs.Stats;
          try {
            st = fs.statSync(full);
          } catch {
            continue;
          }
          if (st.isDirectory()) {
            walkSkill(full, rel);
          } else if (st.isFile()) {
            files.push({ relativePath: rel, sourcePath: full, bytes: st.size });
          }
        }
      };
      try {
        walkSkill(skillDir, '');
        skills.push({
          name: skillSlug,
          sourceDir: skillDir,
          skillMdContent: fs.readFileSync(skillMdPath, 'utf8'),
          files,
        });
      } catch {
        // ignore unreadable skill
      }
    }
  }

  return { rules, skills, workflows };
}

function collectWorkspaceCopyFiles(
  workspacePath: string,
  destRoot: string,
): PlannedCopyFile[] {
  const results: PlannedCopyFile[] = [];
  if (!fs.existsSync(workspacePath)) return results;

  const walk = (dir: string, relBase: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (HEAVY_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      let st: fs.Stats;
      try {
        st = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full, rel);
      } else if (st.isFile()) {
        const relOut = `workspace/${rel}`;
        results.push({
          relativePath: relOut,
          absolutePath: path.join(destRoot, ...relOut.split('/')),
          sourcePath: full,
          category: 'workspace',
          bytes: st.size,
        });
      }
    }
  };

  walk(workspacePath, '');
  return results;
}

export function buildVsCodeCopilotSessionJson(
  conv: NormalizedConversation,
  requesterUsername: string,
): Record<string, unknown> {
  return {
    version: 3,
    sessionId: conv.sessionUuid,
    creationDate: conv.createdAtMs,
    lastMessageDate: conv.updatedAtMs,
    initialLocation: 'panel',
    requesterUsername,
    responderUsername: 'GitHub Copilot',
    responderAvatarIconUri: { id: 'copilot' },
    isImported: false,
    customTitle: conv.title,
    requests: conv.turns.map((turn, idx) => ({
      requestId: `request_${conv.sessionUuid.slice(0, 8)}_${idx + 1}`,
      timestamp: turn.timestampMs,
      message: {
        text: turn.userText,
        parts: [
          {
            range: { start: 0, endExclusive: turn.userText.length },
            text: turn.userText,
            kind: 'text',
          },
        ],
      },
      variableData: {
        variables: [],
      },
      response: [
        {
          kind: 'markdownContent',
          value: {
            value: turn.assistantMarkdown,
          },
        },
      ],
      result: {
        metadata: {
          migratedFrom: 'antigravity',
          sourceConversationId: conv.id,
          projectName: conv.projectName,
        },
      },
    })),
  };
}

function buildCopilotInstructionsBlock(bundle: NormalizedMigrationBundle): string {
  const lines: string[] = [
    `# Antigravity Project Context — ${bundle.projectName}`,
    '',
    `> Migrated from Google Antigravity on ${new Date().toISOString().slice(0, 10)}.`,
    '',
    '## Migrated Conversations & Handoff Artifacts',
    `- **Conversations migrated**: ${bundle.conversations.length}`,
    `- **Workspace rules imported**: ${bundle.rules.length} (see \`.github/instructions/\`)`,
    `- **Skills imported**: ${bundle.skills.length} (see \`.github/skills/\`)`,
    `- **Workflows converted to prompts**: ${bundle.workflows.length} (see \`.github/prompts/\`)`,
    '- **Handoff & Brain Plans**: See `.copilot-handoff/COPILOT_HANDOFF.md` and `.copilot-handoff/artifacts/` for architecture plans and walkthroughs.',
    '',
  ];

  if (bundle.conversations.length > 0) {
    lines.push('### Key Sessions');
    for (const conv of bundle.conversations.slice(0, 20)) {
      const tagStr = conv.tags.length > 0 ? ` [${conv.tags.join(', ')}]` : '';
      lines.push(`- **${conv.title}**${tagStr} — ${conv.turns.length} turn(s), ${conv.artifacts.length} artifact(s)`);
    }
    if (bundle.conversations.length > 20) {
      lines.push(`- *...and ${bundle.conversations.length - 20} additional session(s).*`);
    }
    lines.push('');
  }

  if (bundle.rules.length > 0) {
    lines.push('### Core Rules Summary');
    for (const rule of bundle.rules.slice(0, 10)) {
      const { body } = stripYamlFrontmatter(rule.content);
      const firstNonEmpty = body
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0 && !l.startsWith('#'));
      lines.push(`- **${rule.name}**: ${firstNonEmpty ? firstNonEmpty.slice(0, 160) : `See \`.github/instructions/${rule.slug}.instructions.md\``}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}

function buildVsCodeHandoffMarkdown(
  bundle: NormalizedMigrationBundle,
  chatSessionRelPaths: string[],
  injectedIntoVsCode: boolean,
): string {
  const lines: string[] = [
    `# GitHub Copilot Handoff — ${bundle.bundleTitle}`,
    '',
    `- **Migrated At**: ${new Date().toISOString()}`,
    `- **Project**: ${bundle.projectName}`,
    `- **Conversations**: ${bundle.conversations.length}`,
    `- **Rules / Skills / Prompts**: ${bundle.rules.length} / ${bundle.skills.length} / ${bundle.workflows.length}`,
    '',
    '## How to Load Your Chats in VS Code GitHub Copilot',
    '',
  ];

  if (injectedIntoVsCode) {
    lines.push(
      '1. **Direct Injection Complete**: Your sessions were written into VS Code `workspaceStorage/chatSessions/` and indexed in `state.vscdb`. Reopen this workspace in VS Code to see them in the Copilot Chat sidebar.',
      '2. **Portable Fallback**: If any session does not appear automatically, run **`Chat: Import Chat...`** from the Command Palette (`Ctrl+Shift+P`) and pick any `.copilot-chat.json` file below:',
    );
  } else {
    lines.push(
      '1. Open this project folder in **Visual Studio Code** with **GitHub Copilot Chat** installed.',
      '2. Press `Ctrl+Shift+P` (or `Cmd+Shift+P` on macOS) and run **`Chat: Import Chat...`**.',
      '3. Select any `.copilot-chat.json` session file listed below:',
    );
  }

  lines.push('');
  for (const p of chatSessionRelPaths) {
    lines.push(`- \`${p}\``);
  }
  lines.push(
    '',
    '## Customizations & Artifacts',
    '- Repository-wide instructions: `.github/copilot-instructions.md`',
    '- Path-specific rules: `.github/instructions/*.instructions.md`',
    '- Skills: `.github/skills/<name>/SKILL.md`',
    '- Reusable prompts: `.github/prompts/*.prompt.md`',
    '- Antigravity brain plans & walkthroughs: `.copilot-handoff/artifacts/`',
    '',
  );
  return lines.join('\n');
}

export function buildCopilotStudioInstructions(bundle: NormalizedMigrationBundle): string {
  const header = [
    `# Copilot Studio System Instructions — ${bundle.projectName}`,
    '',
    '## Role & Grounding Policy',
    `You are an assistant grounded in the migrated Antigravity project "${bundle.projectName}".`,
    '- Always prioritize the uploaded Markdown knowledge files (`01_HANDOFF_BRIEF.md`, `knowledge/transcripts/`, `knowledge/artifacts/`, and `knowledge/rules_and_skills/`) when answering questions about architecture, prior decisions, or implementation status.',
    '- Cite the specific document or conversation title when referencing historical decisions.',
    '- If a detail is not present in the uploaded knowledge files, state that clearly instead of guessing.',
    '',
    '## Scope Overview',
    `- Project: ${bundle.projectName}`,
    `- Conversations included: ${bundle.conversations.length}`,
    `- Rules / Skills / Workflows included: ${bundle.rules.length} / ${bundle.skills.length} / ${bundle.workflows.length}`,
    '',
  ].join('\n');

  const sections: string[] = [header];

  if (bundle.rules.length > 0) {
    sections.push('## Key Project Rules & Constraints\n');
    for (const rule of bundle.rules) {
      const { body } = stripYamlFrontmatter(rule.content);
      const compact = body.trim().replace(/\n{3,}/g, '\n\n');
      sections.push(`### ${rule.name}\n${compact.slice(0, 900)}\n`);
    }
  }

  if (bundle.conversations.length > 0) {
    sections.push('## Migrated Conversation Index\n');
    for (const conv of bundle.conversations.slice(0, 25)) {
      sections.push(`- **${conv.title}** (${conv.turns.length} turns, ${conv.artifacts.length} artifacts)`);
    }
    sections.push('');
  }

  let combined = sections.join('\n').trim();
  if (combined.length > COPILOT_STUDIO_MAX_CHARS) {
    const suffix = '\n\n*(Truncated to fit Copilot Studio 8,000-character system instruction limit. See uploaded `knowledge/rules_and_skills/` for full details.)*';
    combined = `${combined.slice(0, COPILOT_STUDIO_MAX_CHARS - suffix.length).trimEnd()}${suffix}`;
  }
  return `${combined}\n`;
}

function buildM365HandoffBrief(
  bundle: NormalizedMigrationBundle,
  transcriptFiles: string[],
  artifactFiles: string[],
  ruleFiles: string[],
): string {
  const lines: string[] = [
    `# Microsoft 365 Copilot & Copilot Studio Handoff — ${bundle.bundleTitle}`,
    '',
    `- **Migrated From**: Google Antigravity`,
    `- **Generated At**: ${new Date().toISOString()}`,
    `- **Project**: ${bundle.projectName}`,
    `- **Conversations**: ${bundle.conversations.length}`,
    `- **Transcript Documents**: ${transcriptFiles.length}`,
    `- **Artifact Documents**: ${artifactFiles.length}`,
    `- **Rules / Skills / Workflows**: ${ruleFiles.length}`,
    '',
    '## Quick Upload Checklist',
    '### Option A: Microsoft 365 Copilot Notebooks',
    '1. Open **Microsoft 365 Copilot** → **Notebooks** → create or open a Notebook.',
    '2. Add `01_HANDOFF_BRIEF.md` plus the Markdown files under `knowledge/` (or sync this folder to **OneDrive / SharePoint** and reference it).',
    '3. Paste the **Starter Prompt** below to ground the Notebook.',
    '',
    '### Option B: Microsoft Copilot Studio Agent',
    '1. Open your agent in **Copilot Studio** → **Instructions** and paste `00_COPILOT_STUDIO_INSTRUCTIONS.md` (already sized under the 8,000-character limit).',
    '2. Go to **Knowledge** → **Add knowledge** → upload the `.md` files from `knowledge/` (or link a SharePoint library synced with this folder).',
    '',
    '## Ready-to-Paste Starter Prompt',
    '```text',
    `Review the attached Antigravity handoff brief and knowledge documents for "${bundle.projectName}". Summarize the current project architecture, completed milestones, and open next steps, then confirm you are ready to continue this work.`,
    '```',
    '',
    '## Included Conversations',
  ];

  for (const conv of bundle.conversations) {
    lines.push(
      `- **${conv.title}** (\`${conv.id.slice(0, 8)}\`) — ${conv.turns.length} turn(s), ${conv.artifacts.length} artifact(s)`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

export function chunkM365TranscriptMarkdown(
  conv: NormalizedConversation,
  maxBytes = M365_TRANSCRIPT_CHUNK_BYTES,
): Array<{ suffix: string; content: string }> {
  const headerBase = [
    `# ${conv.title}`,
    '',
    `- **Conversation ID**: \`${conv.id}\``,
    `- **Project**: ${conv.projectName}`,
    `- **Updated**: ${new Date(conv.updatedAtMs).toISOString()}`,
    `- **Turns**: ${conv.turns.length}`,
    conv.tags.length > 0 ? `- **Tags**: ${conv.tags.map((t) => `#${t}`).join(' ')}` : '',
    '',
  ]
    .filter(Boolean)
    .join('\n');

  const turnBlocks = conv.turns.map((turn) => {
    const ts = new Date(turn.timestampMs).toISOString();
    return [
      `## Turn ${turn.index} (${ts})`,
      '',
      '### User',
      cleanAntigravityLinksForM365(turn.userText),
      '',
      '### Assistant',
      cleanAntigravityLinksForM365(turn.assistantMarkdown),
      '',
    ].join('\n');
  });

  const chunks: string[] = [];
  let current = `${headerBase}\n`;

  for (const block of turnBlocks) {
    const candidateBytes = Buffer.byteLength(current + block, 'utf8');
    if (candidateBytes > maxBytes && current.trim() !== headerBase.trim()) {
      chunks.push(current.trimEnd() + '\n');
      current = `${headerBase}\n`;
    }
    if (Buffer.byteLength(current + block, 'utf8') > maxBytes && block.length > maxBytes) {
      // Split an individual huge turn cleanly
      const sliceSize = Math.max(4096, Math.floor(maxBytes * 0.75));
      for (let pos = 0; pos < block.length; pos += sliceSize) {
        chunks.push(`${headerBase}\n${block.slice(pos, pos + sliceSize)}\n`);
      }
      current = `${headerBase}\n`;
    } else {
      current += `${block}\n`;
    }
  }

  if (current.trim() !== headerBase.trim() || chunks.length === 0) {
    chunks.push(current.trimEnd() + '\n');
  }

  if (chunks.length === 1) {
    return [{ suffix: '', content: chunks[0] }];
  }

  return chunks.map((chunk, i) => {
    const partNum = String(i + 1).padStart(2, '0');
    const partBanner = `> **Part ${i + 1} of ${chunks.length}**\n\n`;
    return {
      suffix: `_part${partNum}`,
      content: `${partBanner}${chunk}`,
    };
  });
}

export class CopilotMigratorService {
  constructor(
    private readonly paths: GeminiPaths,
    private readonly state: PluginStateStore,
    private readonly projectsService: ProjectsConversationsService,
  ) {}

  async isVsCodeRunning(): Promise<boolean> {
    try {
      if (process.platform === 'win32') {
        const { stdout } = await execFileAsync(
          'tasklist.exe',
          ['/FO', 'CSV', '/NH'],
          { windowsHide: true, timeout: 4000 },
        );
        return /"(Code|Code - Insiders)\.exe"/i.test(stdout);
      }
      const { stdout } = await execFileAsync('pgrep', ['-f', 'Visual Studio Code|code-insiders'], {
        timeout: 3000,
      });
      return stdout.trim().length > 0;
    } catch {
      return false;
    }
  }

  getDefaultVsCodeUserDirs(): Array<{ edition: 'stable' | 'insiders'; userDir: string }> {
    const dirs: Array<{ edition: 'stable' | 'insiders'; userDir: string }> = [];
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
      dirs.push(
        { edition: 'stable', userDir: path.join(appData, 'Code', 'User') },
        { edition: 'insiders', userDir: path.join(appData, 'Code - Insiders', 'User') },
      );
    } else if (process.platform === 'darwin') {
      const appSupport = path.join(os.homedir(), 'Library', 'Application Support');
      dirs.push(
        { edition: 'stable', userDir: path.join(appSupport, 'Code', 'User') },
        { edition: 'insiders', userDir: path.join(appSupport, 'Code - Insiders', 'User') },
      );
    } else {
      const cfgHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
      dirs.push(
        { edition: 'stable', userDir: path.join(cfgHome, 'Code', 'User') },
        { edition: 'insiders', userDir: path.join(cfgHome, 'Code - Insiders', 'User') },
      );
    }
    return dirs;
  }

  getDefaultVsCodeStorageRoots(): Array<{ edition: 'stable' | 'insiders'; root: string }> {
    return this.getDefaultVsCodeUserDirs().map((d) => ({
      edition: d.edition,
      root: path.join(d.userDir, 'workspaceStorage'),
    }));
  }

  async findVsCodeCli(): Promise<string | null> {
    if (process.platform === 'win32') {
      const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
      const candidates = [
        path.join(localApp, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'),
        path.join(localApp, 'Programs', 'Microsoft VS Code', 'Code.exe'),
        path.join(programFiles, 'Microsoft VS Code', 'bin', 'code.cmd'),
        path.join(programFiles, 'Microsoft VS Code', 'Code.exe'),
        path.join(localApp, 'Programs', 'Microsoft VS Code Insiders', 'bin', 'code-insiders.cmd'),
        path.join(localApp, 'Programs', 'Microsoft VS Code Insiders', 'Code - Insiders.exe'),
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
      try {
        const { stdout } = await execFileAsync('where.exe', ['code'], {
          windowsHide: true,
          timeout: 3000,
        });
        const first = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(Boolean);
        if (first && fs.existsSync(first)) return first;
      } catch {
        // not on PATH
      }
      return null;
    }

    for (const cmd of ['code', 'code-insiders']) {
      try {
        const { stdout } = await execFileAsync('which', [cmd], { timeout: 3000 });
        const found = stdout.trim().split(/\r?\n/)[0];
        if (found && fs.existsSync(found)) return found;
      } catch {
        // try next
      }
    }
    return null;
  }

  private resolveCustomVsCodeRoot(customPath: string): {
    workspaceStorageDir: string;
    globalStorageDir: string | null;
  } {
    const resolved = path.resolve(customPath.trim());
    const base = path.basename(resolved).toLowerCase();
    if (base === 'workspacestorage') {
      const parentGlobal = path.join(path.dirname(resolved), 'globalStorage');
      return {
        workspaceStorageDir: resolved,
        globalStorageDir: fs.existsSync(parentGlobal) ? parentGlobal : null,
      };
    }
    if (base === 'user' || fs.existsSync(path.join(resolved, 'workspaceStorage'))) {
      return {
        workspaceStorageDir: path.join(resolved, 'workspaceStorage'),
        globalStorageDir: path.join(resolved, 'globalStorage'),
      };
    }
    // User Data root (e.g. portable data/user-data or --user-data-dir)
    const nestedUser = path.join(resolved, 'User');
    if (fs.existsSync(nestedUser)) {
      return {
        workspaceStorageDir: path.join(nestedUser, 'workspaceStorage'),
        globalStorageDir: path.join(nestedUser, 'globalStorage'),
      };
    }
    return {
      workspaceStorageDir: resolved,
      globalStorageDir: null,
    };
  }

  private parseCodeWorkspaceFolders(codeWorkspaceFile: string): string[] {
    if (!fs.existsSync(codeWorkspaceFile)) return [];
    try {
      const raw = fs.readFileSync(codeWorkspaceFile, 'utf8');
      const cleaned = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/,\s*([}\]])/g, '$1');
      const obj = JSON.parse(cleaned) as { folders?: Array<{ path?: string; uri?: string }> };
      const baseDir = path.dirname(codeWorkspaceFile);
      const out: string[] = [];
      for (const f of obj.folders ?? []) {
        if (f.uri) {
          const p = folderUriToPath(f.uri);
          if (p) out.push(path.resolve(p));
        } else if (f.path) {
          out.push(path.resolve(baseDir, f.path));
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  private inspectChatSessionsDir(dirPath: string): {
    count: number;
    format: 'jsonl' | 'json';
    latestMtimeMs: number;
  } {
    if (!fs.existsSync(dirPath)) {
      return { count: 0, format: 'jsonl', latestMtimeMs: 0 };
    }
    try {
      const files = fs
        .readdirSync(dirPath, { withFileTypes: true })
        .filter((e) => e.isFile() && (e.name.endsWith('.json') || e.name.endsWith('.jsonl')));
      let jsonlCount = 0;
      let jsonCount = 0;
      let latestMtimeMs = 0;
      for (const f of files) {
        if (f.name.endsWith('.jsonl')) jsonlCount += 1;
        else jsonCount += 1;
        try {
          const mt = fs.statSync(path.join(dirPath, f.name)).mtimeMs;
          if (mt > latestMtimeMs) latestMtimeMs = mt;
        } catch {
          // ignore
        }
      }
      return {
        count: files.length,
        format: jsonlCount === 0 && jsonCount > 0 ? 'json' : 'jsonl',
        latestMtimeMs,
      };
    } catch {
      return { count: 0, format: 'jsonl', latestMtimeMs: 0 };
    }
  }

  async detectVsCodeWorkspaces(
    workspacePath?: string,
    overrideOrOpts?:
      | Array<{ edition: 'stable' | 'insiders' | 'custom'; root: string; globalStorageDir?: string }>
      | {
          customUserDataDir?: string;
          overrideRoots?: Array<{
            edition: 'stable' | 'insiders' | 'custom';
            root: string;
            globalStorageDir?: string;
          }>;
        },
  ): Promise<VsCodeDetectionResult> {
    const overrideRoots = Array.isArray(overrideOrOpts)
      ? overrideOrOpts
      : overrideOrOpts?.overrideRoots;
    const customUserDataDir = Array.isArray(overrideOrOpts)
      ? undefined
      : overrideOrOpts?.customUserDataDir?.trim();

    const vsCodeRunning = overrideRoots ? false : await this.isVsCodeRunning();
    const vsCodeCliPath = overrideRoots ? null : await this.findVsCodeCli();

    const scanTargets: Array<{
      edition: 'stable' | 'insiders' | 'custom';
      workspaceStorageDir: string;
      globalStorageDir: string | null;
    }> = [];

    if (overrideRoots) {
      for (const r of overrideRoots) {
        const inferredGlobal = path.join(path.dirname(r.root), 'globalStorage');
        scanTargets.push({
          edition: r.edition,
          workspaceStorageDir: r.root,
          globalStorageDir:
            r.globalStorageDir ?? (fs.existsSync(inferredGlobal) ? inferredGlobal : null),
        });
      }
    } else {
      for (const d of this.getDefaultVsCodeUserDirs()) {
        scanTargets.push({
          edition: d.edition,
          workspaceStorageDir: path.join(d.userDir, 'workspaceStorage'),
          globalStorageDir: path.join(d.userDir, 'globalStorage'),
        });
      }
    }

    if (customUserDataDir) {
      const resolvedCustom = this.resolveCustomVsCodeRoot(customUserDataDir);
      scanTargets.unshift({
        edition: 'custom',
        workspaceStorageDir: resolvedCustom.workspaceStorageDir,
        globalStorageDir: resolvedCustom.globalStorageDir,
      });
    }

    const normalizedTarget = workspacePath?.trim() ? normalizePathKey(workspacePath.trim()) : null;
    const matches: VsCodeWorkspaceMatch[] = [];
    const scannedRoots: string[] = [];
    const seenStorageDirs = new Set<string>();

    for (const target of scanTargets) {
      const rootKey = normalizePathKey(target.workspaceStorageDir);
      if (fs.existsSync(target.workspaceStorageDir) && !scannedRoots.includes(target.workspaceStorageDir)) {
        scannedRoots.push(target.workspaceStorageDir);
      }

      if (fs.existsSync(target.workspaceStorageDir)) {
        let entries: fs.Dirent[] = [];
        try {
          entries = fs.readdirSync(target.workspaceStorageDir, { withFileTypes: true });
        } catch {
          entries = [];
        }

        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const storageDir = path.join(target.workspaceStorageDir, entry.name);
          const dirKey = normalizePathKey(storageDir);
          if (seenStorageDirs.has(dirKey)) continue;
          const wsJsonPath = path.join(storageDir, 'workspace.json');
          if (!fs.existsSync(wsJsonPath)) continue;

          try {
            const parsed = JSON.parse(fs.readFileSync(wsJsonPath, 'utf8')) as {
              folder?: string;
              workspace?: string;
            };
            const uri = parsed.folder || parsed.workspace || '';
            if (!uri) continue;

            const isMultiRoot = Boolean(!parsed.folder && parsed.workspace);
            const wsLocalPath = folderUriToPath(uri);
            const workspaceFolderPaths = isMultiRoot
              ? this.parseCodeWorkspaceFolders(wsLocalPath)
              : wsLocalPath
                ? [wsLocalPath]
                : [];

            let matchKind: VsCodeMatchKind = 'other_workspace';
            if (normalizedTarget) {
              if (wsLocalPath && normalizePathKey(wsLocalPath) === normalizedTarget) {
                matchKind = 'exact_match';
              } else if (
                workspaceFolderPaths.some((fp) => normalizePathKey(fp) === normalizedTarget)
              ) {
                matchKind = isMultiRoot ? 'multi_root_match' : 'exact_match';
              }
            }

            const chatSessionsDir = path.join(storageDir, 'chatSessions');
            const stateDbPath = path.join(storageDir, 'state.vscdb');
            const chatInfo = this.inspectChatSessionsDir(chatSessionsDir);
            let lastModifiedMs = chatInfo.latestMtimeMs;
            for (const f of [stateDbPath, wsJsonPath]) {
              try {
                const mt = fs.statSync(f).mtimeMs;
                if (mt > lastModifiedMs) lastModifiedMs = mt;
              } catch {
                // ignore
              }
            }

            seenStorageDirs.add(dirKey);
            matches.push({
              id: `${target.edition}:${entry.name}`,
              edition: target.edition,
              matchKind,
              storageDir,
              chatSessionsDir,
              stateDbPath,
              workspaceUri: uri,
              workspacePath: wsLocalPath,
              workspaceFolderPaths,
              isMultiRoot,
              isGlobalWindow: false,
              hasExistingSessions: chatInfo.count > 0,
              existingSessionCount: chatInfo.count,
              sessionFileFormat: chatInfo.format,
              lastModifiedMs,
              vsCodeRunning,
            });
          } catch {
            // ignore malformed workspace.json
          }
        }
      }

      // Also detect VS Code Global / Empty Window storage (globalStorage/emptyWindowChatSessions)
      if (target.globalStorageDir && fs.existsSync(target.globalStorageDir)) {
        const globalKey = `global:${normalizePathKey(target.globalStorageDir)}`;
        if (!seenStorageDirs.has(globalKey)) {
          const stateDbPath = path.join(target.globalStorageDir, 'state.vscdb');
          const storageJsonPath = path.join(target.globalStorageDir, 'storage.json');
          if (fs.existsSync(stateDbPath) || fs.existsSync(storageJsonPath)) {
            const chatSessionsDir = path.join(target.globalStorageDir, 'emptyWindowChatSessions');
            const chatInfo = this.inspectChatSessionsDir(chatSessionsDir);
            let lastModifiedMs = chatInfo.latestMtimeMs;
            try {
              if (fs.existsSync(stateDbPath)) {
                lastModifiedMs = Math.max(lastModifiedMs, fs.statSync(stateDbPath).mtimeMs);
              }
            } catch {
              // ignore
            }
            seenStorageDirs.add(globalKey);
            matches.push({
              id: `${target.edition}:global-empty-window`,
              edition: target.edition,
              matchKind: 'global_empty_window',
              storageDir: target.globalStorageDir,
              chatSessionsDir,
              stateDbPath,
              workspaceUri: 'vscode://empty-window',
              workspacePath: '',
              workspaceFolderPaths: [],
              isMultiRoot: false,
              isGlobalWindow: true,
              hasExistingSessions: chatInfo.count > 0,
              existingSessionCount: chatInfo.count,
              sessionFileFormat: chatInfo.format,
              lastModifiedMs,
              vsCodeRunning,
            });
          }
        }
      }
      void rootKey;
    }

    const kindRank: Record<VsCodeMatchKind, number> = {
      exact_match: 0,
      multi_root_match: 1,
      other_workspace: 2,
      global_empty_window: 3,
    };

    matches.sort((a, b) => {
      if (kindRank[a.matchKind] !== kindRank[b.matchKind]) {
        return kindRank[a.matchKind] - kindRank[b.matchKind];
      }
      if (a.edition !== b.edition) {
        if (a.edition === 'custom') return -1;
        if (b.edition === 'custom') return 1;
        return a.edition === 'stable' ? -1 : 1;
      }
      if (b.existingSessionCount !== a.existingSessionCount) {
        return b.existingSessionCount - a.existingSessionCount;
      }
      return b.lastModifiedMs - a.lastModifiedMs;
    });

    const exactMatchCount = matches.filter(
      (m) => m.matchKind === 'exact_match' || m.matchKind === 'multi_root_match',
    ).length;
    const totalWorkspaceCount = matches.filter((m) => !m.isGlobalWindow).length;

    return {
      matches,
      exactMatchCount,
      totalWorkspaceCount,
      vsCodeRunning,
      vsCodeCliPath,
      scannedRoots,
    };
  }

  async openFolderInVsCode(
    folderPath: string,
    customUserDataDir?: string,
  ): Promise<VsCodeOpenFolderResult> {
    const resolved = path.resolve(folderPath.trim());
    if (!fs.existsSync(resolved)) {
      throw new Error(`Target folder does not exist on disk: ${resolved}`);
    }
    const cliPath = await this.findVsCodeCli();
    if (!cliPath) {
      const detection = await this.detectVsCodeWorkspaces(resolved, { customUserDataDir });
      return {
        launched: false,
        cliPath: null,
        detection,
        message:
          'Could not locate VS Code CLI (code / Code.exe). Open the folder manually in Visual Studio Code, then click Rescan.',
      };
    }

    const args = ['--new-window', resolved];
    const isCmd = cliPath.toLowerCase().endsWith('.cmd') || cliPath.toLowerCase().endsWith('.bat');
    const child = isCmd
      ? spawn('cmd.exe', ['/c', cliPath, ...args], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        })
      : spawn(cliPath, args, {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
    child.unref();

    // Poll briefly so VS Code has a chance to register workspaceStorage/<hash>
    let detection = await this.detectVsCodeWorkspaces(resolved, { customUserDataDir });
    for (let attempt = 0; attempt < 4 && detection.exactMatchCount === 0; attempt += 1) {
      await new Promise((r) => setTimeout(r, 800));
      detection = await this.detectVsCodeWorkspaces(resolved, { customUserDataDir });
    }

    return {
      launched: true,
      cliPath,
      detection,
      message:
        detection.exactMatchCount > 0
          ? `Opened "${resolved}" in VS Code and detected its new workspaceStorage folder. Close VS Code before injecting into state.vscdb.`
          : `Launched VS Code for "${resolved}". Once the folder finishes loading in VS Code, click Rescan (then close VS Code before direct injection).`,
    };
  }

  private async loadSourceBundle(options: CopilotMigrationOptions): Promise<NormalizedMigrationBundle> {
    const toolDetail: CopilotToolCallDetail = options.toolCallDetail ?? 'concise';
    const includeArtifacts = options.includeBrainArtifacts !== false;
    const includeMedia = Boolean(options.includeMedia);
    const convertCustomizations = options.convertCustomizations !== false;
    const warnings: string[] = [];
    const tempDirsToClean: string[] = [];

    const buildNormConv = (
      conv: ConversationEntry,
      transcriptPathOverride?: string | null,
      brainDirOverride?: string | null,
    ): NormalizedConversation => {
      const brainDir = brainDirOverride !== undefined ? brainDirOverride : conv.brainPath;
      const artifacts = includeArtifacts ? collectBrainArtifacts(brainDir, includeMedia) : [];
      const transcriptPath =
        transcriptPathOverride !== undefined
          ? transcriptPathOverride
          : this.projectsService.findTranscriptPath(conv.id);
      const rawSteps = transcriptPath ? parseTranscriptJsonl(transcriptPath) : [];
      const createdAtMs = safeTimestampMs(conv.createdAt, safeTimestampMs(conv.updatedAt));
      const updatedAtMs = safeTimestampMs(conv.updatedAt, createdAtMs);
      const turns = pairStepsIntoTurns(rawSteps, toolDetail, {
        title: conv.title,
        preview: conv.preview,
        artifactNames: artifacts.map((a) => a.relativePath),
        createdAtMs,
      });
      if (rawSteps.length === 0) {
        warnings.push(
          `Conversation "${conv.title}" (${conv.id.slice(0, 8)}) has no transcript.jsonl; synthesized a handoff turn from metadata & ${artifacts.length} brain artifact(s).`,
        );
      }
      return {
        id: conv.id,
        sessionUuid: deterministicUuidFromSeed(conv.id),
        title: conv.title || conv.id,
        projectId: conv.projectId,
        projectName: conv.projectName || 'Unassigned',
        workspacePath: conv.workspacePath,
        source: conv.source,
        tags: conv.tags ?? [],
        createdAtMs,
        updatedAtMs,
        preview: conv.preview || '',
        turns,
        artifacts,
        hadTranscript: rawSteps.length > 0,
      };
    };

    if (options.sourceKind === 'conversation') {
      if (!options.targetId?.trim()) {
        throw new Error('targetId (conversation ID) is required when sourceKind is "conversation".');
      }
      const { conversations } = await this.projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const conv = conversations.find((c) => c.id === options.targetId!.trim());
      if (!conv) {
        throw new Error(`Conversation not found: ${options.targetId}`);
      }
      const custom = convertCustomizations
        ? collectWorkspaceCustomizations(conv.workspacePath)
        : { rules: [], skills: [], workflows: [] };
      return {
        bundleTitle: conv.title,
        bundleSlug: slugifyProjectName(conv.title).slice(0, 48),
        projectId: conv.projectId,
        projectName: conv.projectName,
        workspacePath: conv.workspacePath,
        conversations: [buildNormConv(conv)],
        ...custom,
        warnings,
        tempDirsToClean,
      };
    }

    if (options.sourceKind === 'conversations_bulk') {
      const ids = Array.from(new Set((options.conversationIds ?? []).map((s) => s.trim()).filter(Boolean)));
      if (ids.length === 0) {
        throw new Error('conversationIds must contain at least one conversation ID.');
      }
      const { conversations } = await this.projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const selected = ids
        .map((id) => conversations.find((c) => c.id === id))
        .filter((c): c is ConversationEntry => Boolean(c));
      if (selected.length === 0) {
        throw new Error('None of the specified conversationIds were found.');
      }
      const firstWs = selected.find((c) => c.workspacePath)?.workspacePath ?? null;
      const firstProj = selected[0];
      const custom = convertCustomizations
        ? collectWorkspaceCustomizations(firstWs)
        : { rules: [], skills: [], workflows: [] };
      return {
        bundleTitle: `${firstProj.projectName} (${selected.length} conversations)`,
        bundleSlug: slugifyProjectName(`${firstProj.projectName}-bulk-${selected.length}`).slice(0, 48),
        projectId: firstProj.projectId,
        projectName: firstProj.projectName,
        workspacePath: firstWs,
        conversations: selected.map((c) => buildNormConv(c)),
        ...custom,
        warnings,
        tempDirsToClean,
      };
    }

    if (options.sourceKind === 'project') {
      if (!options.targetId?.trim()) {
        throw new Error('targetId (project ID) is required when sourceKind is "project".');
      }
      const { projects, conversations } = await this.projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const proj = projects.find((p) => p.id === options.targetId!.trim());
      if (!proj) {
        throw new Error(`Project not found: ${options.targetId}`);
      }
      const includeArchived = Boolean(options.includeArchived);
      const includeGarbage = Boolean(options.includeGarbageStubs);
      const includeSubagents = Boolean(options.includeSubagents);

      const projConvs = conversations.filter((c) => {
        if (c.projectId !== proj.id) return false;
        if (!includeGarbage && (c.isGarbageStub || c.isGhost)) return false;
        if (!includeArchived && c.archived) return false;
        if (!includeSubagents && c.parentConversationId) return false;
        return true;
      });

      const wsPath = proj.workspacePaths[0] ?? null;
      const custom = convertCustomizations
        ? collectWorkspaceCustomizations(wsPath)
        : { rules: [], skills: [], workflows: [] };

      if (projConvs.length === 0) {
        warnings.push(
          `Project "${proj.name}" had 0 matching conversations under current filters; exporting project customizations and handoff brief.`,
        );
      }

      return {
        bundleTitle: proj.name,
        bundleSlug: slugifyProjectName(proj.name).slice(0, 48),
        projectId: proj.id,
        projectName: proj.name,
        workspacePath: wsPath,
        conversations: projConvs.map((c) => buildNormConv(c)),
        ...custom,
        warnings,
        tempDirsToClean,
      };
    }

    if (options.sourceKind === 'backup_archive') {
      const archivePath = options.sourceFilePath?.trim();
      if (!archivePath || !fs.existsSync(archivePath)) {
        throw new Error(`Backup archive not found: ${archivePath || '(empty path)'}`);
      }
      const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-copilot-import-'));
      tempDirsToClean.push(extractDir);
      const tarBin = getTarExecutable();
      await execFileAsync(tarBin, ['-x', '-f', archivePath, '-C', extractDir], {
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
      });

      const manifestPath = path.join(extractDir, 'backup-manifest.json');
      const manifest = fs.existsSync(manifestPath)
        ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
            kind?: 'conversation' | 'project';
            projectId?: string;
            projectName?: string;
            conversationId?: string;
            title?: string;
          })
        : {};

      const normConvs: NormalizedConversation[] = [];
      const loadExtractedConvDir = (convDir: string) => {
        const metaPath = path.join(convDir, 'conversation.json');
        const brainDir = path.join(convDir, 'brain');
        const transcriptPath = path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl');
        let meta: Partial<ConversationEntry> = {};
        if (fs.existsSync(metaPath)) {
          try {
            meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<ConversationEntry>;
          } catch {
            // ignore
          }
        }
        const convId = meta.id || path.basename(convDir) || crypto.randomUUID();
        const convEntry: ConversationEntry = {
          id: convId,
          source: meta.source || 'antigravity',
          projectId: meta.projectId || manifest.projectId || 'backup-import',
          projectName: meta.projectName || manifest.projectName || 'Backup Import',
          workspacePath: meta.workspacePath || null,
          title: meta.title || manifest.title || convId,
          preview: meta.preview || '',
          tags: meta.tags || [],
          archived: Boolean(meta.archived),
          pinned: Boolean(meta.pinned),
          starred: Boolean(meta.starred),
          runState: meta.runState || 'RUN_STATE_IDLE',
          stepCount: meta.stepCount || 0,
          createdAt: meta.createdAt || null,
          updatedAt: meta.updatedAt || null,
          brainPath: fs.existsSync(brainDir) ? brainDir : null,
          brainBytes: meta.brainBytes || 0,
          recordingBytes: meta.recordingBytes || 0,
          dbBytes: meta.dbBytes || 0,
          totalBytes: meta.totalBytes || 0,
          hasTranscript: fs.existsSync(transcriptPath),
          artifactCount: meta.artifactCount || 0,
        };
        normConvs.push(
          buildNormConv(
            convEntry,
            fs.existsSync(transcriptPath) ? transcriptPath : null,
            fs.existsSync(brainDir) ? brainDir : null,
          ),
        );
      };

      const multiConvsDir = path.join(extractDir, 'conversations');
      if (fs.existsSync(path.join(extractDir, 'conversation.json'))) {
        loadExtractedConvDir(extractDir);
      } else if (fs.existsSync(multiConvsDir)) {
        for (const entry of fs.readdirSync(multiConvsDir, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            loadExtractedConvDir(path.join(multiConvsDir, entry.name));
          }
        }
      }

      const extractedWs = path.join(extractDir, 'workspace');
      const liveWs = normConvs.find((c) => c.workspacePath && fs.existsSync(c.workspacePath))?.workspacePath ?? null;
      const wsForCustom = fs.existsSync(extractedWs) ? extractedWs : liveWs;
      const custom = convertCustomizations
        ? collectWorkspaceCustomizations(wsForCustom)
        : { rules: [], skills: [], workflows: [] };

      const bundleTitle =
        manifest.projectName ||
        manifest.title ||
        normConvs[0]?.title ||
        path.basename(archivePath, path.extname(archivePath));

      return {
        bundleTitle,
        bundleSlug: slugifyProjectName(bundleTitle).slice(0, 48),
        projectId: manifest.projectId || normConvs[0]?.projectId || null,
        projectName: manifest.projectName || normConvs[0]?.projectName || bundleTitle,
        workspacePath: options.targetWorkspacePath?.trim() || liveWs,
        conversations: normConvs,
        ...custom,
        warnings,
        tempDirsToClean,
      };
    }

    if (options.sourceKind === 'markdown_export') {
      const mdPath = options.sourceFilePath?.trim();
      if (!mdPath || !fs.existsSync(mdPath)) {
        throw new Error(`Exported Markdown file not found: ${mdPath || '(empty path)'}`);
      }
      const parsed = parseExportedMarkdownFile(mdPath);
      const updatedMs = safeTimestampMs(parsed.updatedAt, fs.statSync(mdPath).mtimeMs);
      const artifacts: NormalizedArtifact[] = [];
      if (includeArtifacts) {
        for (const refPath of parsed.referencedArtifactPaths) {
          try {
            const st = fs.statSync(refPath);
            if (st.isFile()) {
              artifacts.push({
                name: path.basename(refPath),
                sourcePath: refPath,
                relativePath: path.basename(refPath),
                isMarkdown: refPath.toLowerCase().endsWith('.md'),
                isMedia: MEDIA_EXTENSIONS.has(path.extname(refPath).toLowerCase()),
                bytes: st.size,
              });
            }
          } catch {
            // ignore missing referenced artifact
          }
        }
      }

      const turns = pairStepsIntoTurns(parsed.steps, toolDetail, {
        title: parsed.title,
        preview: '',
        artifactNames: artifacts.map((a) => a.relativePath),
        createdAtMs: updatedMs,
      });

      const normConv: NormalizedConversation = {
        id: parsed.conversationId,
        sessionUuid: deterministicUuidFromSeed(parsed.conversationId),
        title: parsed.title,
        projectId: parsed.projectId,
        projectName: parsed.projectName,
        workspacePath: parsed.workspacePath,
        source: 'markdown_export',
        tags: parsed.tags,
        createdAtMs: updatedMs,
        updatedAtMs: updatedMs,
        preview: turns[0]?.userText.slice(0, 200) || '',
        turns,
        artifacts,
        hadTranscript: parsed.steps.length > 0,
      };

      const targetWs = options.targetWorkspacePath?.trim() || parsed.workspacePath;
      const custom = convertCustomizations
        ? collectWorkspaceCustomizations(targetWs)
        : { rules: [], skills: [], workflows: [] };

      return {
        bundleTitle: parsed.title,
        bundleSlug: slugifyProjectName(parsed.title).slice(0, 48),
        projectId: parsed.projectId,
        projectName: parsed.projectName,
        workspacePath: targetWs,
        conversations: [normConv],
        ...custom,
        warnings,
        tempDirsToClean,
      };
    }

    throw new Error(`Unsupported sourceKind: ${String(options.sourceKind)}`);
  }

  private resolveOutputDir(
    options: CopilotMigrationOptions,
    bundle: NormalizedMigrationBundle,
    deliveryMode: CopilotDeliveryMode,
  ): string {
    if (options.outputDir?.trim()) {
      return path.resolve(options.outputDir.trim());
    }
    const targetWs = options.targetWorkspacePath?.trim() || bundle.workspacePath;
    if (
      options.targetPlatform === 'vscode_copilot' &&
      !options.useGlobalEmptyWindow &&
      (deliveryMode === 'direct_workspace' || deliveryMode === 'direct_vscode_storage') &&
      targetWs
    ) {
      return path.resolve(targetWs);
    }

    const cfg = this.state.getConfig();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const platformTag = options.targetPlatform === 'vscode_copilot' ? 'vscode-copilot' : 'm365-copilot';
    const folderName = `${bundle.bundleSlug}_${platformTag}_${stamp}`;

    const useProjectArtifacts =
      (cfg.routeBackupsAndExportsToProject ?? true) &&
      Boolean(targetWs && fs.existsSync(targetWs));

    if (useProjectArtifacts && targetWs) {
      return path.join(getProjectArtifactsSubdir(targetWs, 'exports'), 'copilot', folderName);
    }
    return path.join(cfg.backupRoot, 'copilot-exports', folderName);
  }

  private injectSessionsIntoVsCode(
    target: {
      storageDir: string;
      chatSessionsDir: string;
      stateDbPath: string;
      isGlobalWindow: boolean;
      sessionFileFormat: 'jsonl' | 'json';
    },
    sessions: Array<{
      sessionUuid: string;
      title: string;
      lastMessageDate: number;
      sessionObj: Record<string, unknown>;
      jsonText: string;
    }>,
    dryRun: boolean,
  ): {
    actions: CopilotMigrationFileAction[];
    injectedCount: number;
    stateDbBackupPath: string | null;
    warnings: string[];
  } {
    const actions: CopilotMigrationFileAction[] = [];
    const warnings: string[] = [];
    const { chatSessionsDir, stateDbPath, isGlobalWindow, sessionFileFormat } = target;
    const relFolder = isGlobalWindow ? 'emptyWindowChatSessions' : 'chatSessions';
    let stateDbBackupPath: string | null = null;
    let injectedCount = 0;

    for (const sess of sessions) {
      const ext = sessionFileFormat === 'jsonl' ? 'jsonl' : 'json';
      const payloadText =
        sessionFileFormat === 'jsonl'
          ? `${JSON.stringify({ kind: 0, v: sess.sessionObj })}\n`
          : sess.jsonText;
      const destFile = path.join(chatSessionsDir, `${sess.sessionUuid}.${ext}`);
      const exists = fs.existsSync(destFile);
      let backupPath: string | undefined;
      if (!dryRun) {
        fs.mkdirSync(chatSessionsDir, { recursive: true });
        if (exists) {
          backupPath = makeBackupCopy(destFile);
        }
        fs.writeFileSync(destFile, payloadText, 'utf8');
        injectedCount += 1;
      }
      actions.push({
        relativePath: `${relFolder}/${sess.sessionUuid}.${ext}`,
        absolutePath: destFile,
        action: exists ? 'overwrite_with_backup' : 'create',
        category: 'chat_session',
        bytesEstimate: Buffer.byteLength(payloadText, 'utf8'),
        backupPath,
      });
    }

    if (fs.existsSync(stateDbPath)) {
      if (!dryRun && sessions.length > 0) {
        stateDbBackupPath = createSqliteBackup(stateDbPath, 5);
        const db = new DatabaseSync(stateDbPath);
        try {
          db.exec('BEGIN IMMEDIATE;');
          const row = db
            .prepare(`SELECT value FROM ItemTable WHERE key = 'chat.ChatSessionStore.index'`)
            .get() as { value?: string | Uint8Array } | undefined;

          interface IndexStore {
            version: number;
            entries: Record<string, Record<string, unknown>>;
          }

          let parsedIndex: IndexStore = { version: 1, entries: {} };
          if (row?.value) {
            const rawStr =
              typeof row.value === 'string'
                ? row.value
                : Buffer.from(row.value).toString('utf8');
            try {
              const obj = JSON.parse(rawStr) as Partial<IndexStore>;
              parsedIndex = {
                version: typeof obj.version === 'number' ? obj.version : 1,
                entries: obj.entries && typeof obj.entries === 'object' ? { ...obj.entries } : {},
              };
            } catch {
              warnings.push('Existing chat.ChatSessionStore.index JSON was unreadable; created fresh index while keeping .bak snapshot.');
            }
          }

          for (const sess of sessions) {
            parsedIndex.entries[sess.sessionUuid] = {
              sessionId: sess.sessionUuid,
              title: sess.title,
              lastMessageDate: sess.lastMessageDate,
              isImported: false,
              initialLocation: 'panel',
              isEmpty: false,
            };
          }

          db.prepare(
            `INSERT INTO ItemTable (key, value) VALUES ('chat.ChatSessionStore.index', ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          ).run(JSON.stringify(parsedIndex));
          db.exec('COMMIT;');
          try {
            db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          } catch {
            // ignore non-WAL databases
          }
        } catch (err) {
          try {
            db.exec('ROLLBACK;');
          } catch {
            // ignore
          }
          throw err;
        } finally {
          db.close();
        }
      }
      actions.push({
        relativePath: `${isGlobalWindow ? 'globalStorage/' : ''}state.vscdb (chat.ChatSessionStore.index)`,
        absolutePath: stateDbPath,
        action: 'inject_sqlite',
        category: 'chat_session',
        bytesEstimate: 512 * sessions.length,
        backupPath: stateDbBackupPath ?? undefined,
      });
    } else {
      warnings.push(
        `VS Code state.vscdb not found at ${stateDbPath}; wrote ${relFolder}/*.${sessionFileFormat} only. Use "Chat: Import Chat..." in VS Code if sessions do not auto-index.`,
      );
    }

    return { actions, injectedCount, stateDbBackupPath, warnings };
  }

  async exportOrMigrate(
    options: CopilotMigrationOptions,
    internalHooks?: {
      vsCodeStorageRoots?: Array<{
        edition: 'stable' | 'insiders' | 'custom';
        root: string;
        globalStorageDir?: string;
      }>;
    },
  ): Promise<CopilotMigrationResult> {
    const dryRun = Boolean(options.dryRun);
    const targetPlatform: CopilotTargetPlatform = options.targetPlatform;
    const deliveryMode: CopilotDeliveryMode =
      targetPlatform === 'm365_copilot' ? 'portable_export' : options.deliveryMode;
    const useGlobalWindow =
      targetPlatform === 'vscode_copilot' &&
      deliveryMode === 'direct_vscode_storage' &&
      Boolean(options.useGlobalEmptyWindow);
    const outputPackage: CopilotOutputPackage =
      deliveryMode === 'portable_export' ? (options.outputPackage ?? 'folder') : 'folder';

    const bundle = await this.loadSourceBundle(options);

    try {
      const outputDir = this.resolveOutputDir(options, bundle, deliveryMode);
      const isDirectWorkspace =
        targetPlatform === 'vscode_copilot' &&
        !useGlobalWindow &&
        (deliveryMode === 'direct_workspace' || deliveryMode === 'direct_vscode_storage');
      const requesterUsername =
        options.requesterUsername?.trim() || os.userInfo().username || 'user';

      const textFiles: PlannedTextFile[] = [];
      const copyFiles: PlannedCopyFile[] = [];
      const warnings = [...bundle.warnings];
      const nextSteps: string[] = [];
      const vsCodeSessionsToInject: Array<{
        sessionUuid: string;
        title: string;
        lastMessageDate: number;
        sessionObj: Record<string, unknown>;
        jsonText: string;
      }> = [];

      let handoffFilePath: string | null = null;
      let totalTurns = 0;
      let totalArtifacts = 0;

      if (targetPlatform === 'vscode_copilot') {
        const chatSessionsBaseRel = isDirectWorkspace
          ? '.copilot-handoff/chat-sessions'
          : 'chat-sessions';
        const chatSessionRelPaths: string[] = [];

        for (const conv of bundle.conversations) {
          totalTurns += conv.turns.length;
          const slug = slugifyProjectName(conv.title).slice(0, 48);
          const sessionRel = `${chatSessionsBaseRel}/${slug}_${conv.id.slice(0, 8)}.copilot-chat.json`;
          const sessionObj = buildVsCodeCopilotSessionJson(conv, requesterUsername);
          const jsonText = `${JSON.stringify(sessionObj, null, 2)}\n`;
          chatSessionRelPaths.push(sessionRel);
          textFiles.push({
            relativePath: sessionRel,
            absolutePath: path.join(outputDir, ...sessionRel.split('/')),
            category: 'chat_session',
            content: jsonText,
          });
          vsCodeSessionsToInject.push({
            sessionUuid: conv.sessionUuid,
            title: conv.title,
            lastMessageDate: conv.updatedAtMs,
            sessionObj,
            jsonText,
          });

          for (const art of conv.artifacts) {
            totalArtifacts += 1;
            const artRel = `.copilot-handoff/artifacts/${slug}_${conv.id.slice(0, 8)}/${toPosixRelative(art.relativePath)}`;
            copyFiles.push({
              relativePath: artRel,
              absolutePath: path.join(outputDir, ...artRel.split('/')),
              sourcePath: art.sourcePath,
              category: 'artifact',
              bytes: art.bytes,
            });
          }
        }

        // .github/copilot-instructions.md (non-destructive delimited merge when direct)
        const instructionsBody = buildCopilotInstructionsBlock(bundle);
        const instructionsRel = '.github/copilot-instructions.md';
        textFiles.push({
          relativePath: instructionsRel,
          absolutePath: path.join(outputDir, ...instructionsRel.split('/')),
          category: 'instructions',
          content: `${DELIMITER_START}\n${instructionsBody}\n${DELIMITER_END}\n`,
          mergeMode: 'delimited_copilot_instructions',
        });

        // .github/instructions/*.instructions.md
        for (const rule of bundle.rules) {
          const { frontmatter, body } = stripYamlFrontmatter(rule.content);
          const hasApplyTo = frontmatter && /applyTo\s*:/i.test(frontmatter);
          const finalContent = hasApplyTo
            ? rule.content
            : `---\napplyTo: "**"\ndescription: "Migrated from Antigravity rule: ${rule.name}"\n---\n\n${body.trim()}\n`;
          const rel = `.github/instructions/${rule.slug}.instructions.md`;
          textFiles.push({
            relativePath: rel,
            absolutePath: path.join(outputDir, ...rel.split('/')),
            category: 'instructions',
            content: finalContent,
          });
        }

        // .github/skills/<name>/...
        for (const skill of bundle.skills) {
          for (const f of skill.files) {
            const rel = `.github/skills/${skill.name}/${toPosixRelative(f.relativePath)}`;
            copyFiles.push({
              relativePath: rel,
              absolutePath: path.join(outputDir, ...rel.split('/')),
              sourcePath: f.sourcePath,
              category: 'skill',
              bytes: f.bytes,
            });
          }
        }

        // .github/prompts/*.prompt.md
        for (const wf of bundle.workflows) {
          const { frontmatter, body } = stripYamlFrontmatter(wf.content);
          const hasMode = frontmatter && /mode\s*:/i.test(frontmatter);
          const finalContent = hasMode
            ? wf.content
            : `---\nmode: "agent"\ndescription: "Migrated from Antigravity workflow: ${wf.name}"\n---\n\n${body.trim()}\n`;
          const rel = `.github/prompts/${wf.slug}.prompt.md`;
          textFiles.push({
            relativePath: rel,
            absolutePath: path.join(outputDir, ...rel.split('/')),
            category: 'prompt',
            content: finalContent,
          });
        }

        if (
          options.includeWorkspaceCopy &&
          !isDirectWorkspace &&
          bundle.workspacePath &&
          fs.existsSync(bundle.workspacePath)
        ) {
          copyFiles.push(...collectWorkspaceCopyFiles(bundle.workspacePath, outputDir));
        }

        const handoffRel = '.copilot-handoff/COPILOT_HANDOFF.md';
        handoffFilePath = path.join(outputDir, ...handoffRel.split('/'));
        textFiles.push({
          relativePath: handoffRel,
          absolutePath: handoffFilePath,
          category: 'manifest',
          content: buildVsCodeHandoffMarkdown(
            bundle,
            chatSessionRelPaths,
            deliveryMode === 'direct_vscode_storage',
          ),
        });

        nextSteps.push(
          'Open the project folder in Visual Studio Code with GitHub Copilot Chat enabled.',
          'VS Code automatically loads `.github/copilot-instructions.md`, `.github/instructions/`, `.github/skills/`, and `.github/prompts/`.',
          deliveryMode === 'direct_vscode_storage'
            ? 'Reopen VS Code to view the injected sessions in Copilot Chat (or use Command Palette -> "Chat: Import Chat..." on `.copilot-handoff/chat-sessions/*.copilot-chat.json` as fallback).'
            : 'Run Command Palette (`Ctrl+Shift+P`) -> **`Chat: Import Chat...`** and pick any `.copilot-chat.json` file in `chat-sessions/`.',
        );
      } else {
        // Microsoft 365 Copilot / Copilot Studio Knowledge Package
        const transcriptRelPaths: string[] = [];
        const artifactRelPaths: string[] = [];
        const ruleRelPaths: string[] = [];

        for (const conv of bundle.conversations) {
          totalTurns += conv.turns.length;
          const slug = slugifyProjectName(conv.title).slice(0, 44);
          const chunks = chunkM365TranscriptMarkdown(conv);
          for (const chunk of chunks) {
            const rel = `knowledge/transcripts/${slug}_${conv.id.slice(0, 8)}${chunk.suffix}.md`;
            transcriptRelPaths.push(rel);
            textFiles.push({
              relativePath: rel,
              absolutePath: path.join(outputDir, ...rel.split('/')),
              category: 'knowledge',
              content: chunk.content,
            });
          }

          for (const art of conv.artifacts) {
            totalArtifacts += 1;
            const artRel = `knowledge/artifacts/${slug}_${conv.id.slice(0, 8)}/${toPosixRelative(art.relativePath)}`;
            artifactRelPaths.push(artRel);
            copyFiles.push({
              relativePath: artRel,
              absolutePath: path.join(outputDir, ...artRel.split('/')),
              sourcePath: art.sourcePath,
              category: 'artifact',
              bytes: art.bytes,
              rewriteLinksForM365: art.isMarkdown,
            });
          }
        }

        for (const rule of bundle.rules) {
          const { body } = stripYamlFrontmatter(rule.content);
          const rel = `knowledge/rules_and_skills/rule_${rule.slug}.md`;
          ruleRelPaths.push(rel);
          textFiles.push({
            relativePath: rel,
            absolutePath: path.join(outputDir, ...rel.split('/')),
            category: 'knowledge',
            content: `# Project Rule: ${rule.name}\n\n${cleanAntigravityLinksForM365(body.trim())}\n`,
          });
        }
        for (const skill of bundle.skills) {
          const { body } = stripYamlFrontmatter(skill.skillMdContent);
          const rel = `knowledge/rules_and_skills/skill_${skill.name}.md`;
          ruleRelPaths.push(rel);
          textFiles.push({
            relativePath: rel,
            absolutePath: path.join(outputDir, ...rel.split('/')),
            category: 'knowledge',
            content: `# Skill: ${skill.name}\n\n${cleanAntigravityLinksForM365(body.trim())}\n`,
          });
        }
        for (const wf of bundle.workflows) {
          const { body } = stripYamlFrontmatter(wf.content);
          const rel = `knowledge/rules_and_skills/workflow_${wf.slug}.md`;
          ruleRelPaths.push(rel);
          textFiles.push({
            relativePath: rel,
            absolutePath: path.join(outputDir, ...rel.split('/')),
            category: 'knowledge',
            content: `# Workflow: ${wf.name}\n\n${cleanAntigravityLinksForM365(body.trim())}\n`,
          });
        }

        const studioInstructions = buildCopilotStudioInstructions(bundle);
        const studioRel = '00_COPILOT_STUDIO_INSTRUCTIONS.md';
        textFiles.push({
          relativePath: studioRel,
          absolutePath: path.join(outputDir, studioRel),
          category: 'instructions',
          content: studioInstructions,
        });

        const briefRel = '01_HANDOFF_BRIEF.md';
        handoffFilePath = path.join(outputDir, briefRel);
        textFiles.push({
          relativePath: briefRel,
          absolutePath: handoffFilePath,
          category: 'manifest',
          content: buildM365HandoffBrief(
            bundle,
            transcriptRelPaths,
            artifactRelPaths,
            ruleRelPaths,
          ),
        });

        const manifestRel = 'manifest.json';
        textFiles.push({
          relativePath: manifestRel,
          absolutePath: path.join(outputDir, manifestRel),
          category: 'manifest',
          content: `${JSON.stringify(
            {
              format: 'm365-copilot-knowledge-package',
              version: '1.0',
              generatedAt: new Date().toISOString(),
              projectName: bundle.projectName,
              conversationsConverted: bundle.conversations.length,
              turnsConverted: totalTurns,
              instructionsCharCount: studioInstructions.length,
              transcriptFiles: transcriptRelPaths,
              artifactFiles: artifactRelPaths,
              ruleFiles: ruleRelPaths,
            },
            null,
            2,
          )}\n`,
        });

        nextSteps.push(
          'For **Microsoft 365 Copilot Notebooks**: upload `01_HANDOFF_BRIEF.md` and the `.md` files in `knowledge/` (or point Output Path at a synced OneDrive/SharePoint folder).',
          'For **Microsoft Copilot Studio**: paste `00_COPILOT_STUDIO_INSTRUCTIONS.md` into System Instructions (auto-capped under 8,000 chars) and upload `knowledge/` under Knowledge.',
        );
      }

      // Build planned actions & optionally execute writes
      const plannedFiles: CopilotMigrationFileAction[] = [];
      const stagingDir =
        !dryRun && outputPackage === 'zip'
          ? fs.mkdtempSync(path.join(os.tmpdir(), 'agy-copilot-zip-'))
          : null;
      if (stagingDir) {
        bundle.tempDirsToClean.push(stagingDir);
      }
      const writeBaseDir = stagingDir ?? outputDir;

      for (const tf of textFiles) {
        const finalTarget = path.join(writeBaseDir, ...tf.relativePath.split('/'));
        const existsAtFinal = !stagingDir && fs.existsSync(tf.absolutePath);
        const action: CopilotMigrationFileAction['action'] =
          existsAtFinal && tf.mergeMode === 'delimited_copilot_instructions'
            ? 'merge'
            : existsAtFinal
              ? 'overwrite_with_backup'
              : 'create';

        let backupPath: string | undefined;
        if (!dryRun) {
          fs.mkdirSync(path.dirname(finalTarget), { recursive: true });
          if (action === 'merge') {
            backupPath = makeBackupCopy(finalTarget);
            const existing = fs.readFileSync(finalTarget, 'utf8');
            const body = tf.content
              .replace(DELIMITER_START, '')
              .replace(DELIMITER_END, '')
              .trim();
            fs.writeFileSync(finalTarget, mergeDelimitedMarkdown(existing, body), 'utf8');
          } else {
            if (action === 'overwrite_with_backup') {
              backupPath = makeBackupCopy(finalTarget);
            }
            fs.writeFileSync(finalTarget, tf.content, 'utf8');
          }
        }

        plannedFiles.push({
          relativePath: tf.relativePath,
          absolutePath: tf.absolutePath,
          action,
          category: tf.category,
          bytesEstimate: Buffer.byteLength(tf.content, 'utf8'),
          backupPath,
        });
      }

      for (const cf of copyFiles) {
        const finalTarget = path.join(writeBaseDir, ...cf.relativePath.split('/'));
        const existsAtFinal = !stagingDir && fs.existsSync(cf.absolutePath);
        const action: CopilotMigrationFileAction['action'] = existsAtFinal
          ? 'overwrite_with_backup'
          : 'create';

        let backupPath: string | undefined;
        if (!dryRun) {
          fs.mkdirSync(path.dirname(finalTarget), { recursive: true });
          if (action === 'overwrite_with_backup') {
            backupPath = makeBackupCopy(finalTarget);
          }
          if (cf.rewriteLinksForM365) {
            const rawMd = fs.readFileSync(cf.sourcePath, 'utf8');
            fs.writeFileSync(finalTarget, cleanAntigravityLinksForM365(rawMd), 'utf8');
          } else {
            fs.copyFileSync(cf.sourcePath, finalTarget);
          }
        }

        plannedFiles.push({
          relativePath: cf.relativePath,
          absolutePath: cf.absolutePath,
          action,
          category: cf.category,
          bytesEstimate: cf.bytes,
          backupPath,
        });
      }

      // Optional VS Code workspaceStorage / globalStorage injection
      let vsCodeInjectedSessions = 0;
      let vsCodeStateDbBackupPath: string | null = null;
      if (targetPlatform === 'vscode_copilot' && deliveryMode === 'direct_vscode_storage') {
        const targetWs = options.targetWorkspacePath?.trim() || bundle.workspacePath || outputDir;
        const detected = await this.detectVsCodeWorkspaces(targetWs, {
          customUserDataDir: options.vsCodeUserDataDir,
          overrideRoots: internalHooks?.vsCodeStorageRoots,
        });
        if (detected.vsCodeRunning) {
          warnings.push(
            'Visual Studio Code appears to be running. Close VS Code before applying direct workspaceStorage injection so state.vscdb is not overwritten by VS Code on exit.',
          );
        }

        let resolvedTarget: {
          storageDir: string;
          chatSessionsDir: string;
          stateDbPath: string;
          isGlobalWindow: boolean;
          sessionFileFormat: 'jsonl' | 'json';
        } | null = null;

        const explicitStorageDir = options.vsCodeStorageDir?.trim();
        if (explicitStorageDir) {
          const matched = detected.matches.find(
            (m) => normalizePathKey(m.storageDir) === normalizePathKey(explicitStorageDir),
          );
          if (matched) {
            resolvedTarget = {
              storageDir: matched.storageDir,
              chatSessionsDir: matched.chatSessionsDir,
              stateDbPath: matched.stateDbPath,
              isGlobalWindow: matched.isGlobalWindow,
              sessionFileFormat: matched.sessionFileFormat,
            };
          } else {
            const isGlobal =
              Boolean(options.useGlobalEmptyWindow) ||
              path.basename(explicitStorageDir).toLowerCase() === 'globalstorage';
            const chatDir = path.join(
              explicitStorageDir,
              isGlobal ? 'emptyWindowChatSessions' : 'chatSessions',
            );
            resolvedTarget = {
              storageDir: explicitStorageDir,
              chatSessionsDir: chatDir,
              stateDbPath: path.join(explicitStorageDir, 'state.vscdb'),
              isGlobalWindow: isGlobal,
              sessionFileFormat: this.inspectChatSessionsDir(chatDir).format,
            };
          }
        } else if (useGlobalWindow) {
          const globalMatch = detected.matches.find((m) => m.isGlobalWindow);
          if (globalMatch) {
            resolvedTarget = {
              storageDir: globalMatch.storageDir,
              chatSessionsDir: globalMatch.chatSessionsDir,
              stateDbPath: globalMatch.stateDbPath,
              isGlobalWindow: true,
              sessionFileFormat: globalMatch.sessionFileFormat,
            };
          }
        } else {
          const exactMatch = detected.matches.find(
            (m) => m.matchKind === 'exact_match' || m.matchKind === 'multi_root_match',
          );
          if (exactMatch) {
            resolvedTarget = {
              storageDir: exactMatch.storageDir,
              chatSessionsDir: exactMatch.chatSessionsDir,
              stateDbPath: exactMatch.stateDbPath,
              isGlobalWindow: false,
              sessionFileFormat: exactMatch.sessionFileFormat,
            };
          }
        }

        if (!resolvedTarget) {
          warnings.push(
            `No VS Code workspaceStorage hash matches "${targetWs}" yet (found ${detected.totalWorkspaceCount} other VS Code workspace(s)). Click "Open in VS Code & Rescan", pick a detected VS Code workspace/Global Window, or import the portable .copilot-chat.json via "Chat: Import Chat...".`,
          );
        } else {
          const formatOverride = options.vsCodeSessionFormat;
          const finalFormat: 'jsonl' | 'json' =
            formatOverride === 'jsonl' || formatOverride === 'json'
              ? formatOverride
              : resolvedTarget.sessionFileFormat;
          const inj = this.injectSessionsIntoVsCode(
            { ...resolvedTarget, sessionFileFormat: finalFormat },
            vsCodeSessionsToInject,
            dryRun,
          );
          plannedFiles.push(...inj.actions);
          vsCodeInjectedSessions = inj.injectedCount;
          vsCodeStateDbBackupPath = inj.stateDbBackupPath;
          warnings.push(...inj.warnings);
        }
      }

      // Optional .zip compression for portable exports
      let archivePath: string | null = null;
      if (outputPackage === 'zip') {
        archivePath = `${outputDir}.zip`;
        if (!dryRun && stagingDir) {
          fs.mkdirSync(path.dirname(archivePath), { recursive: true });
          if (fs.existsSync(archivePath)) {
            fs.rmSync(archivePath, { force: true });
          }
          const tarBin = getTarExecutable();
          await execFileAsync(tarBin, ['-a', '-c', '-f', archivePath, '-C', stagingDir, '.'], {
            windowsHide: true,
            maxBuffer: 16 * 1024 * 1024,
          });
          const st = fs.statSync(archivePath);
          if (st.size === 0) {
            throw new Error(`Generated Copilot export zip is empty: ${archivePath}`);
          }
        }
        handoffFilePath = archivePath;
      }

      return {
        dryRun,
        sourceKind: options.sourceKind,
        targetPlatform,
        deliveryMode,
        outputPackage,
        outputPath: archivePath ?? outputDir,
        archivePath,
        handoffFilePath,
        conversationsConverted: bundle.conversations.length,
        turnsConverted: totalTurns,
        artifactsCopied: totalArtifacts,
        customizationsConverted: {
          rules: bundle.rules.length,
          skills: bundle.skills.length,
          workflows: bundle.workflows.length,
        },
        vsCodeInjectedSessions,
        vsCodeStateDbBackupPath,
        plannedFiles,
        warnings,
        nextSteps,
      };
    } finally {
      for (const tmp of bundle.tempDirsToClean) {
        try {
          fs.rmSync(tmp, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }
}
