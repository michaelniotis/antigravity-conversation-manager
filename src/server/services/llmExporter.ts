import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  ConversationEntry,
  LlmExportFormat,
  LlmExportOptions,
  LlmExportPackage,
  LlmExportPlannedFile,
  LlmExportResult,
} from '../../shared/types.js';
import { slugifyProjectName } from '../paths.js';
import type { ProjectsConversationsService } from './projectsConversations.js';

const execFileAsync = promisify(execFile);

const MAX_COPYABLE_BYTES = 512 * 1024;
const SKIP_BRAIN_DIRS = new Set(['browser_sandbox', 'browser_evidence']);

export interface RawTranscriptStep {
  stepIndex: number;
  source: string;
  type: string;
  createdAt: string | null;
  content: string;
  toolCalls: Array<{ name: string; args?: Record<string, unknown> }>;
}

export interface NormalizedTurn {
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
  content: string;
  bytes: number;
}

interface NormalizedConversation {
  id: string;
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

interface NormalizedContextDoc {
  name: string;
  slug: string;
  content: string;
}

interface NormalizedExportBundle {
  bundleTitle: string;
  bundleSlug: string;
  projectId: string | null;
  projectName: string;
  workspacePath: string | null;
  workspacePaths?: string[];
  conversations: NormalizedConversation[];
  rules: NormalizedContextDoc[];
  skills: NormalizedContextDoc[];
  workflows: NormalizedContextDoc[];
  warnings: string[];
  tempDirsToClean: string[];
}

interface PlannedTextFile {
  relativePath: string;
  category: LlmExportPlannedFile['category'];
  content: string;
}

function getTarExecutable(): string {
  if (process.platform === 'win32') {
    const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (fs.existsSync(sysTar)) return sysTar;
    return 'tar.exe';
  }
  return 'tar';
}

function safeTimestampMs(raw?: string | null, fallback = Date.now()): number {
  if (!raw) return fallback;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function estimateTokensFromBytes(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.ceil(bytes / 4);
}

export function stripYamlFrontmatter(md: string): { frontmatter: string | null; body: string } {
  const match = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { frontmatter: null, body: md };
  }
  return {
    frontmatter: match[1],
    body: md.slice(match[0].length),
  };
}

function safeSlug(raw: string, maxLen = 48): string {
  const sliced = slugifyProjectName(raw).slice(0, maxLen).replace(/[-_.]+$/, '');
  return sliced || 'export';
}

function findPreferredConversation(
  conversations: ConversationEntry[],
  id: string,
): ConversationEntry | undefined {
  let fallback: ConversationEntry | undefined;
  for (const c of conversations) {
    if (c.id !== id) continue;
    if (c.source === 'antigravity') return c;
    if (!fallback || (fallback.source === 'orphan' && c.source === 'antigravity-cli')) {
      fallback = c;
    }
  }
  return fallback;
}

export function cleanAntigravityLinks(md: string): string {
  return md
    .replace(/!\[([^\]]*)\]\(file:\/\/\/[^)]+\)/gi, (_m, alt: string) =>
      alt.trim() ? `[Image: ${alt.trim()}]` : '[Image]',
    )
    .replace(/\[([^\]]+)\]\(file:\/\/\/[^)]+\)/gi, (_m, label: string) => {
      const cleanedLabel = label.trim().replace(/^`+|`+$/g, '').trim() || 'local-file';
      return `\`${cleanedLabel}\``;
    })
    .replace(/(`?)file:\/\/\/[^\s)>\]"'`]+(\1)/gi, (match: string, tick: string) => {
      const uri = tick ? match.slice(1, -1) : match;
      const trailingMatch = uri.match(/[.,;:!?]+$/);
      const trailing = trailingMatch ? trailingMatch[0] : '';
      const cleanUri = trailing ? uri.slice(0, -trailing.length) : uri;
      const stripped = cleanUri.replace(/^file:\/\/\//i, '').replace(/#.*$/, '');
      let decoded = stripped;
      try {
        decoded = decodeURIComponent(stripped);
      } catch {
        // keep undecoded string if percent-encoding is malformed
      }
      const base = decoded.split(/[\\/]/).filter(Boolean).pop() || 'local-file';
      return `\`${base}\`${trailing}`;
    });
}

function makeBackupCopy(targetPath: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${targetPath}.bak-${stamp}`;
  fs.copyFileSync(targetPath, backupPath);
  return backupPath;
}

function formatToolSummary(toolCalls: Array<{ name: string; args?: Record<string, unknown> }>): string {
  if (!toolCalls.length) return '';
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

export function pairStepsIntoTurns(
  steps: RawTranscriptStep[],
  includeToolSummaries: boolean,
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
      `Context continuation for "${fallbackContext?.title || 'Conversation'}"`;
    const assistantMarkdown =
      responseParts.filter((p) => p.trim().length > 0).join('\n\n').trim() ||
      '*(No assistant text recorded for this turn.)*';
    turns.push({
      index: turns.length + 1,
      userText: cleanAntigravityLinks(userText),
      assistantMarkdown: cleanAntigravityLinks(assistantMarkdown),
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
      srcUpper.startsWith('USER_') ||
      step.type?.toUpperCase().includes('USER_INPUT');

    if (isUser) {
      if (currentUserText !== null || responseParts.length > 0) {
        flushTurn();
      }
      currentUserText = trimmedContent || '(Empty user message)';
      currentTimestampMs = stepMs;
      continue;
    }

    if (
      !trimmedContent &&
      (step.toolCalls.length === 0 || (!includeToolSummaries && currentUserText === null))
    ) {
      continue;
    }

    if (currentUserText === null) {
      currentUserText = `Session start: ${fallbackContext?.title || 'Conversation'}`;
      currentTimestampMs = stepMs;
    }
    if (trimmedContent) {
      responseParts.push(trimmedContent);
    }
    if (step.toolCalls.length > 0) {
      for (const tc of step.toolCalls) {
        if (tc.name) toolNames.push(tc.name);
      }
      if (includeToolSummaries) {
        const formatted = formatToolSummary(step.toolCalls);
        if (formatted) responseParts.push(formatted);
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
      userText: `Context summary for conversation "${fallbackContext.title}".`,
      assistantMarkdown: cleanAntigravityLinks(
        `${fallbackContext.preview || 'Exported conversation metadata and brain artifacts (no transcript.jsonl was stored on disk).'}${artifactBullet}`,
      ),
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
      } | null;
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        continue;
      }
      const rawTools = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
      steps.push({
        stepIndex: typeof obj.step_index === 'number' ? obj.step_index : i,
        source: typeof obj.source === 'string' && obj.source ? obj.source : 'MODEL',
        type: typeof obj.type === 'string' && obj.type ? obj.type : 'GENERIC',
        createdAt: typeof obj.created_at === 'string' ? obj.created_at : null,
        content: typeof obj.content === 'string' ? obj.content : '',
        toolCalls: rawTools
          .filter((t): t is { name?: string; args?: Record<string, unknown> } =>
            Boolean(t && typeof t === 'object'),
          )
          .map((t) => ({
            name: typeof t.name === 'string' && t.name ? t.name : 'unknown',
            args: t.args,
          })),
      });
    } catch {
      // ignore malformed JSONL line
    }
  }
  return steps;
}

function collectBrainMarkdownArtifacts(brainDir: string | null): NormalizedArtifact[] {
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
      if (entry.name.startsWith('.') || SKIP_BRAIN_DIRS.has(entry.name)) {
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
      } else if (st.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        try {
          const raw = fs.readFileSync(full, 'utf8');
          const cleaned = cleanAntigravityLinks(raw).trim();
          results.push({
            name: entry.name,
            sourcePath: full,
            relativePath: rel,
            content: cleaned,
            bytes: Buffer.byteLength(cleaned, 'utf8'),
          });
        } catch {
          // ignore unreadable markdown artifact
        }
      }
    }
  };

  walk(brainDir, '');
  return results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

function collectProjectRulesAndSkills(workspacePathsInput: string | null | Array<string | null | undefined>): {
  rules: NormalizedContextDoc[];
  skills: NormalizedContextDoc[];
  workflows: NormalizedContextDoc[];
} {
  const rules: NormalizedContextDoc[] = [];
  const skills: NormalizedContextDoc[] = [];
  const workflows: NormalizedContextDoc[] = [];

  const rawPaths = Array.isArray(workspacePathsInput) ? workspacePathsInput : [workspacePathsInput];
  const uniqueWorkspaces = Array.from(
    new Set(
      rawPaths
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .map((p) => path.resolve(p))
        .filter((p) => fs.existsSync(p)),
    ),
  );
  if (uniqueWorkspaces.length === 0) {
    return { rules, skills, workflows };
  }

  const seenDocKeys = new Set<string>();
  const seenSkillNames = new Set<string>();

  const collectMdDir = (
    dir: string,
    dest: NormalizedContextDoc[],
    kindPrefix: 'r' | 'w',
    namePrefix = '',
    visitedDirs: Set<string> = new Set(),
  ) => {
    if (!fs.existsSync(dir)) return;
    let realDir = dir;
    try {
      realDir = fs.realpathSync(dir).toLowerCase();
    } catch {
      return;
    }
    if (visitedDirs.has(realDir)) return;
    visitedDirs.add(realDir);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (!isDir && !isFile && entry.isSymbolicLink()) {
        try {
          const st = fs.statSync(full);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) {
        collectMdDir(
          full,
          dest,
          kindPrefix,
          namePrefix ? `${namePrefix}-${entry.name}` : entry.name,
          visitedDirs,
        );
      } else if (isFile && entry.name.toLowerCase().endsWith('.md')) {
        try {
          const raw = fs.readFileSync(full, 'utf8');
          const { body } = stripYamlFrontmatter(raw);
          const cleaned = cleanAntigravityLinks(body).trim();
          if (!cleaned) continue;
          const base = path.basename(entry.name, path.extname(entry.name));
          const slug = slugifyProjectName(namePrefix ? `${namePrefix}-${base}` : base).toLowerCase();
          const key = `${kindPrefix}:${slug}`;
          if (seenDocKeys.has(key)) continue;
          seenDocKeys.add(key);
          dest.push({ name: base, slug, content: cleaned });
        } catch {
          // ignore unreadable rule/workflow file
        }
      }
    }
  };

  for (const workspacePath of uniqueWorkspaces) {
    for (const relRuleDir of ['.agent/rules', '.agents/rules']) {
      collectMdDir(path.join(workspacePath, relRuleDir), rules, 'r');
    }
    for (const rootRuleFile of ['GEMINI.md', 'AGENTS.md', 'CLAUDE.md']) {
      const full = path.join(workspacePath, rootRuleFile);
      if (fs.existsSync(full)) {
        try {
          if (!fs.statSync(full).isFile()) continue;
          const slug = slugifyProjectName(path.basename(rootRuleFile, '.md')).toLowerCase();
          if (seenDocKeys.has(`r:${slug}`)) continue;
          const raw = fs.readFileSync(full, 'utf8');
          const { body } = stripYamlFrontmatter(raw);
          const cleaned = cleanAntigravityLinks(body).trim();
          if (!cleaned) continue;
          seenDocKeys.add(`r:${slug}`);
          rules.push({ name: rootRuleFile, slug, content: cleaned });
        } catch {
          // ignore unreadable root rule file
        }
      }
    }

    for (const relWorkflowDir of ['.agent/workflows', '.agents/workflows']) {
      collectMdDir(path.join(workspacePath, relWorkflowDir), workflows, 'w');
    }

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
        const skillSlug = slugifyProjectName(entry.name).toLowerCase();
        if (seenSkillNames.has(skillSlug)) continue;
        try {
          const raw = fs.readFileSync(skillMdPath, 'utf8');
          const { body } = stripYamlFrontmatter(raw);
          const cleaned = cleanAntigravityLinks(body).trim();
          if (!cleaned) continue;
          seenSkillNames.add(skillSlug);
          skills.push({
            name: entry.name,
            slug: skillSlug,
            content: cleaned,
          });
        } catch {
          // ignore unreadable skill
        }
      }
    }
  }

  return { rules, skills, workflows };
}

function buildGenericHandoffHeader(
  bundle: NormalizedExportBundle,
  totals: { turns: number; artifacts: number },
  exportedAtIso: string,
  includedFiles?: string[],
): string {
  const lines: string[] = [
    `# LLM Context Handoff — ${bundle.bundleTitle}`,
    '',
    '> Exported from Antigravity for use with any third-party LLM (ChatGPT, Claude, Gemini, NotebookLM, local models, etc.).',
    '',
    '## Instructions for the Receiving LLM',
    `- You are continuing work on **${bundle.projectName}** using the exported project context, plans/artifacts, and conversation history provided here.`,
    '- Ground your answers in the included documents and conversation turns. Cite specific conversation titles or artifact names when referencing prior decisions.',
    '- If a detail is not present in this export, state that clearly instead of guessing.',
    '',
    '## Export Summary',
    `- **Project**: ${bundle.projectName}`,
    ...(bundle.workspacePaths && bundle.workspacePaths.length > 1
      ? [`- **Project Folders (${bundle.workspacePaths.length})**: ${bundle.workspacePaths.map((p) => `\`${p}\``).join(', ')}`]
      : bundle.workspacePath
        ? [`- **Workspace Folder**: \`${bundle.workspacePath}\``]
        : []),
    `- **Exported At**: ${exportedAtIso}`,
    `- **Conversations**: ${bundle.conversations.length}`,
    `- **Total Turns**: ${totals.turns}`,
    `- **Brain Plans & Artifacts**: ${totals.artifacts}`,
    `- **Project Rules / Skills / Workflows**: ${bundle.rules.length} / ${bundle.skills.length} / ${bundle.workflows.length}`,
    '',
  ];

  if (bundle.conversations.length > 0) {
    lines.push('## Included Conversations');
    for (const conv of bundle.conversations) {
      const tagStr = conv.tags.length > 0 ? ` [${conv.tags.map((t) => `#${t}`).join(' ')}]` : '';
      lines.push(
        `- **${conv.title}** (\`${conv.id.slice(0, 8)}\`)${tagStr} — ${conv.turns.length} turn(s), ${conv.artifacts.length} artifact(s)`,
      );
    }
    lines.push('');
  }

  if (includedFiles && includedFiles.length > 0) {
    lines.push('## Included Files');
    for (const f of includedFiles) {
      lines.push(`- \`${f}\``);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}

function formatConversationMarkdown(
  conv: NormalizedConversation,
  opts: { headingLevel: 1 | 3; includeArtifactsInline: boolean },
): string {
  const hMain = opts.headingLevel === 1 ? '#' : '###';
  const hTurn = opts.headingLevel === 1 ? '##' : '####';
  const hArt = opts.headingLevel === 1 ? '###' : '#####';
  const lines: string[] = [
    `${hMain} ${conv.title}`,
    '',
    `- **Conversation ID**: \`${conv.id}\``,
    `- **Project**: ${conv.projectName}`,
    `- **Updated**: ${new Date(conv.updatedAtMs).toISOString()}`,
    `- **Turns**: ${conv.turns.length}`,
  ];
  if (conv.tags.length > 0) {
    lines.push(`- **Tags**: ${conv.tags.map((t) => `#${t}`).join(' ')}`);
  }
  lines.push('');

  for (const turn of conv.turns) {
    const ts = new Date(turn.timestampMs).toISOString();
    lines.push(
      `${hTurn} Turn ${turn.index} (${ts})`,
      '',
      '**User:**',
      turn.userText,
      '',
      '**Assistant:**',
      turn.assistantMarkdown,
      '',
    );
  }

  if (opts.includeArtifactsInline && conv.artifacts.length > 0) {
    lines.push(`${hTurn} Brain Plans & Artifacts`, '');
    for (const art of conv.artifacts) {
      lines.push(`${hArt} Artifact: ${art.relativePath}`, '', art.content, '');
    }
  }

  return `${lines.join('\n').trim()}\n`;
}

export class LlmExporterService {
  constructor(private readonly projectsService: ProjectsConversationsService) {}

  private async loadSourceBundle(options: LlmExportOptions): Promise<NormalizedExportBundle> {
    const includeBrainArtifacts = options.includeBrainArtifacts !== false;
    const includeProjectRules = options.includeProjectRules !== false;
    const includeToolSummaries = Boolean(options.includeToolSummaries);
    const warnings: string[] = [];
    const tempDirsToClean: string[] = [];

    const buildNormConv = (
      conv: ConversationEntry,
      transcriptPathOverride?: string | null,
      brainDirOverride?: string | null,
    ): NormalizedConversation => {
      const brainDir = brainDirOverride !== undefined ? brainDirOverride : conv.brainPath;
      const artifacts = includeBrainArtifacts ? collectBrainMarkdownArtifacts(brainDir) : [];
      const brainTranscriptCandidate = brainDir
        ? path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl')
        : null;
      const transcriptPath =
        transcriptPathOverride !== undefined
          ? transcriptPathOverride
          : brainTranscriptCandidate && fs.existsSync(brainTranscriptCandidate)
            ? brainTranscriptCandidate
            : this.projectsService.findTranscriptPath(conv.id);
      const rawSteps = transcriptPath ? parseTranscriptJsonl(transcriptPath) : [];
      const createdAtMs = safeTimestampMs(conv.createdAt, safeTimestampMs(conv.updatedAt));
      const updatedAtMs = safeTimestampMs(conv.updatedAt, createdAtMs);
      const turns = pairStepsIntoTurns(rawSteps, includeToolSummaries, {
        title: conv.title,
        preview: conv.preview,
        artifactNames: artifacts.map((a) => a.relativePath),
        createdAtMs,
      });
      if (rawSteps.length === 0) {
        warnings.push(
          `Conversation "${conv.title}" (${conv.id.slice(0, 8)}) has no transcript.jsonl; included metadata & ${artifacts.length} brain artifact(s).`,
        );
      }
      return {
        id: conv.id,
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
      const targetId = options.targetId?.trim();
      if (!targetId) {
        throw new Error('targetId (conversation ID) is required when sourceKind is "conversation".');
      }
      const { projects, conversations } = await this.projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const conv = findPreferredConversation(conversations, targetId);
      if (!conv) {
        throw new Error(`Conversation not found: ${targetId}`);
      }
      const parentProject = projects.find((p) => p.id === conv.projectId);
      const convWorkspaces =
        parentProject && parentProject.workspacePaths.length > 0
          ? parentProject.workspacePaths
          : conv.workspacePath
            ? [conv.workspacePath]
            : [];
      const rulesBundle = includeProjectRules
        ? collectProjectRulesAndSkills(convWorkspaces)
        : { rules: [], skills: [], workflows: [] };
      return {
        bundleTitle: conv.title,
        bundleSlug: safeSlug(conv.title, 48),
        projectId: conv.projectId,
        projectName: conv.projectName,
        workspacePath: convWorkspaces[0] ?? conv.workspacePath,
        workspacePaths: convWorkspaces,
        conversations: [buildNormConv(conv)],
        ...rulesBundle,
        warnings,
        tempDirsToClean,
      };
    }

    if (options.sourceKind === 'conversations_bulk') {
      const ids = Array.from(
        new Set((options.conversationIds ?? []).map((s) => s.trim()).filter(Boolean)),
      );
      if (ids.length === 0) {
        throw new Error('conversationIds must contain at least one conversation ID.');
      }
      const { conversations } = await this.projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const selected: ConversationEntry[] = [];
      const missingIds: string[] = [];
      for (const id of ids) {
        const match = findPreferredConversation(conversations, id);
        if (match) selected.push(match);
        else missingIds.push(id);
      }
      if (selected.length === 0) {
        throw new Error('None of the specified conversationIds were found.');
      }
      if (missingIds.length > 0) {
        warnings.push(
          `${missingIds.length} requested conversation ID(s) were not found and skipped: ${missingIds.slice(0, 5).join(', ')}.`,
        );
      }
      const uniqueProjectNames = Array.from(
        new Set(selected.map((c) => c.projectName || 'Unassigned')),
      );
      const uniqueWorkspaces = selected.map((c) => c.workspacePath).filter(Boolean);
      const firstWs = uniqueWorkspaces[0] ?? null;
      const firstProj = selected[0];
      const isMultiProject = uniqueProjectNames.length > 1;
      const effectiveProjectName = isMultiProject ? 'Multiple Projects' : firstProj.projectName;
      const rulesBundle = includeProjectRules
        ? collectProjectRulesAndSkills(uniqueWorkspaces)
        : { rules: [], skills: [], workflows: [] };
      return {
        bundleTitle: isMultiProject
          ? `Selected Conversations (${selected.length})`
          : `${firstProj.projectName} (${selected.length} conversations)`,
        bundleSlug: isMultiProject
          ? safeSlug(`selected-conversations-${selected.length}`, 48)
          : safeSlug(`${firstProj.projectName}-bulk-${selected.length}`, 48),
        projectId: isMultiProject ? null : firstProj.projectId,
        projectName: effectiveProjectName,
        workspacePath: firstWs,
        conversations: selected.map((c) => buildNormConv(c)),
        ...rulesBundle,
        warnings,
        tempDirsToClean,
      };
    }

    if (options.sourceKind === 'project') {
      const targetId = options.targetId?.trim();
      if (!targetId) {
        throw new Error('targetId (project ID) is required when sourceKind is "project".');
      }
      const { projects, conversations } = await this.projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const proj = projects.find((p) => p.id === targetId);
      if (!proj) {
        throw new Error(`Project not found: ${targetId}`);
      }
      const includeArchived = Boolean(options.includeArchived);
      const includeSubagents = Boolean(options.includeSubagents);

      const projConvsById = new Map<string, ConversationEntry>();
      for (const c of conversations) {
        if (c.projectId !== proj.id) continue;
        if (c.isGarbageStub || c.isGhost) continue;
        if (!includeArchived && c.archived) continue;
        if (!includeSubagents && c.parentConversationId) continue;
        const existing = projConvsById.get(c.id);
        if (
          !existing ||
          (existing.source !== 'antigravity' &&
            (c.source === 'antigravity' ||
              (existing.source === 'orphan' && c.source === 'antigravity-cli')))
        ) {
          projConvsById.set(c.id, c);
        }
      }
      const projConvs = Array.from(projConvsById.values());

      const allWsPaths = proj.workspacePaths;
      const wsPath = allWsPaths[0] ?? null;
      const rulesBundle = includeProjectRules
        ? collectProjectRulesAndSkills(allWsPaths)
        : { rules: [], skills: [], workflows: [] };

      if (projConvs.length === 0) {
        warnings.push(
          `Project "${proj.name}" has 0 matching conversations under current filters; exporting available project rules and summary.`,
        );
      }

      return {
        bundleTitle: proj.name,
        bundleSlug: safeSlug(proj.name, 48),
        projectId: proj.id,
        projectName: proj.name,
        workspacePath: wsPath,
        workspacePaths: allWsPaths,
        conversations: projConvs.map((c) => buildNormConv(c)),
        ...rulesBundle,
        warnings,
        tempDirsToClean,
      };
    }

    if (options.sourceKind === 'backup_archive') {
      const archivePath = options.sourceFilePath?.trim();
      if (!archivePath || !fs.existsSync(archivePath)) {
        throw new Error(`Backup archive not found: ${archivePath || '(empty path)'}`);
      }
      const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-llm-export-src-'));
      tempDirsToClean.push(extractDir);
      try {
        const tarBin = getTarExecutable();
        try {
          await execFileAsync(tarBin, ['-x', '-f', archivePath, '-C', extractDir], {
            windowsHide: true,
            maxBuffer: 32 * 1024 * 1024,
          });
        } catch (tarErr) {
          if (process.platform !== 'win32' && /\.zip$/i.test(archivePath)) {
            await execFileAsync('unzip', ['-q', archivePath, '-d', extractDir], {
              maxBuffer: 32 * 1024 * 1024,
            });
          } else {
            throw tarErr;
          }
        }

        const manifestPath = path.join(extractDir, 'backup-manifest.json');
        let manifest: {
          kind?: 'conversation' | 'project';
          projectId?: string;
          projectName?: string;
          conversationId?: string;
          title?: string;
        } = {};
        if (fs.existsSync(manifestPath)) {
          try {
            manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as typeof manifest;
          } catch {
            warnings.push('Could not parse backup-manifest.json inside archive; using fallback metadata.');
          }
        }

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
              // ignore unreadable conversation.json
            }
          }
          if (meta.isGarbageStub || meta.isGhost) {
            return;
          }
          const convId = meta.id || path.basename(convDir) || crypto.randomUUID();
          const convEntry: ConversationEntry = {
            id: convId,
            source: meta.source || 'antigravity',
            projectId: meta.projectId || manifest.projectId || 'backup-import',
            projectName: meta.projectName || manifest.projectName || 'Backup Archive',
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
          normConvs.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.title.localeCompare(b.title));
        }

        if (normConvs.length === 0) {
          warnings.push(
            `No Antigravity conversations were found inside backup archive "${path.basename(archivePath)}"; verify this is a Conversation Manager backup.`,
          );
        }

        const extractedWs = path.join(extractDir, 'workspace');
        const liveWs =
          normConvs.find((c) => c.workspacePath && fs.existsSync(c.workspacePath))?.workspacePath ??
          null;
        const wsForRules = fs.existsSync(extractedWs) ? extractedWs : liveWs;
        const rulesBundle = includeProjectRules
          ? collectProjectRulesAndSkills(wsForRules)
          : { rules: [], skills: [], workflows: [] };

        const archiveBaseName = path
          .basename(archivePath)
          .replace(/\.(tar\.gz|tgz|zip)$/i, '');
        const bundleTitle =
          manifest.projectName || manifest.title || normConvs[0]?.title || archiveBaseName;

        return {
          bundleTitle,
          bundleSlug: safeSlug(bundleTitle, 48),
          projectId: manifest.projectId || normConvs[0]?.projectId || null,
          projectName: manifest.projectName || normConvs[0]?.projectName || bundleTitle,
          workspacePath: liveWs,
          conversations: normConvs,
          ...rulesBundle,
          warnings,
          tempDirsToClean,
        };
      } catch (err) {
        try {
          fs.rmSync(extractDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup error
        }
        throw err;
      }
    }

    throw new Error(`Unsupported sourceKind: ${String(options.sourceKind)}`);
  }

  async exportForLlm(options: LlmExportOptions): Promise<LlmExportResult> {
    const rawOutputDir = options.outputDir?.trim();
    if (!rawOutputDir) {
      throw new Error('Destination folder (outputDir) is required.');
    }
    const outputDir = path.resolve(rawOutputDir);
    if (fs.existsSync(outputDir) && !fs.statSync(outputDir).isDirectory()) {
      throw new Error(`Destination folder path points to an existing file, not a directory: ${outputDir}`);
    }
    const dryRun = Boolean(options.dryRun);
    const format: LlmExportFormat = options.format ?? 'single_markdown';
    const outputPackage: LlmExportPackage = options.outputPackage ?? 'folder';
    const includeHandoffHeader = options.includeHandoffHeader !== false;
    const includeToolSummaries = Boolean(options.includeToolSummaries);

    const bundle = await this.loadSourceBundle(options);
    const exportedAtIso = new Date().toISOString();

    try {
      const totalTurns = bundle.conversations.reduce((sum, c) => sum + c.turns.length, 0);
      const totalArtifacts = bundle.conversations.reduce((sum, c) => sum + c.artifacts.length, 0);
      const textFiles: PlannedTextFile[] = [];
      let copyableText: string | null = null;
      let primaryRelPath: string | null = null;

      if (format === 'single_markdown') {
        const sections: string[] = [];
        if (includeHandoffHeader) {
          sections.push(
            buildGenericHandoffHeader(
              bundle,
              { turns: totalTurns, artifacts: totalArtifacts },
              exportedAtIso,
            ),
          );
        } else {
          sections.push(
            [
              `# ${bundle.bundleTitle}`,
              '',
              `- **Project**: ${bundle.projectName}`,
              `- **Exported At**: ${exportedAtIso}`,
              `- **Conversations**: ${bundle.conversations.length}`,
            ].join('\n'),
          );
        }

        if (bundle.rules.length > 0 || bundle.skills.length > 0 || bundle.workflows.length > 0) {
          const ruleParts: string[] = ['## Project Rules, Skills & Workflows', ''];
          for (const r of bundle.rules) {
            ruleParts.push(`### Rule: ${r.name}`, '', r.content, '');
          }
          for (const s of bundle.skills) {
            ruleParts.push(`### Skill: ${s.name}`, '', s.content, '');
          }
          for (const w of bundle.workflows) {
            ruleParts.push(`### Workflow: ${w.name}`, '', w.content, '');
          }
          sections.push(ruleParts.join('\n').trim());
        }

        if (bundle.conversations.length > 0) {
          const convParts: string[] = ['## Conversations', ''];
          for (const conv of bundle.conversations) {
            convParts.push(
              formatConversationMarkdown(conv, {
                headingLevel: 3,
                includeArtifactsInline: true,
              }).trim(),
              '',
              '---',
              '',
            );
          }
          sections.push(convParts.join('\n').replace(/\n---\n*$/, '').trim());
        }

        const content = `${sections.join('\n\n---\n\n').trim()}\n`;
        const rel = `${bundle.bundleSlug}_llm-export.md`;
        primaryRelPath = rel;
        textFiles.push({ relativePath: rel, category: 'export', content });
        if (Buffer.byteLength(content, 'utf8') <= MAX_COPYABLE_BYTES) {
          copyableText = content;
        }
      } else if (format === 'flat_markdown') {
        const usedNames = new Set<string>();
        const uniqueFlat = (baseName: string): string => {
          if (!usedNames.has(baseName.toLowerCase())) {
            usedNames.add(baseName.toLowerCase());
            return baseName;
          }
          const ext = path.extname(baseName);
          const stem = baseName.slice(0, baseName.length - ext.length);
          let n = 2;
          while (usedNames.has(`${stem}_${n}${ext}`.toLowerCase())) n += 1;
          const next = `${stem}_${n}${ext}`;
          usedNames.add(next.toLowerCase());
          return next;
        };

        const bodyFiles: PlannedTextFile[] = [];
        const padWidth = Math.max(2, String(bundle.conversations.length).length);

        for (let i = 0; i < bundle.conversations.length; i += 1) {
          const conv = bundle.conversations[i];
          const convSlug = safeSlug(conv.title, 40);
          const convArtPrefix = safeSlug(conv.title, 22);
          const numPrefix = String(i + 1).padStart(padWidth, '0');
          const convRel = uniqueFlat(`01_chat_${numPrefix}_${convSlug}_${conv.id.slice(0, 8)}.md`);
          bodyFiles.push({
            relativePath: convRel,
            category: 'transcript',
            content: formatConversationMarkdown(conv, {
              headingLevel: 1,
              includeArtifactsInline: false,
            }),
          });

          for (const art of conv.artifacts) {
            const artSlug = safeSlug(
              art.relativePath.replace(/\.md$/i, '').replace(/[\\/]/g, '_'),
              48,
            );
            const artRel = uniqueFlat(`02_artifact_${convArtPrefix}_${artSlug}.md`);
            bodyFiles.push({
              relativePath: artRel,
              category: 'artifact',
              content: `# Artifact: ${art.relativePath}\n\n- **Conversation**: ${conv.title}\n- **Project**: ${conv.projectName}\n\n${art.content}\n`,
            });
          }
        }

        for (const r of bundle.rules) {
          const rel = uniqueFlat(`03_rule_${r.slug}.md`);
          bodyFiles.push({
            relativePath: rel,
            category: 'rules',
            content: `# Project Rule: ${r.name}\n\n${r.content}\n`,
          });
        }
        for (const s of bundle.skills) {
          const rel = uniqueFlat(`03_skill_${s.slug}.md`);
          bodyFiles.push({
            relativePath: rel,
            category: 'rules',
            content: `# Project Skill: ${s.name}\n\n${s.content}\n`,
          });
        }
        for (const w of bundle.workflows) {
          const rel = uniqueFlat(`03_workflow_${w.slug}.md`);
          bodyFiles.push({
            relativePath: rel,
            category: 'rules',
            content: `# Project Workflow: ${w.name}\n\n${w.content}\n`,
          });
        }

        if (includeHandoffHeader) {
          const overviewRel = uniqueFlat('00_HANDOFF_OVERVIEW.md');
          const overviewContent = `${buildGenericHandoffHeader(
            bundle,
            { turns: totalTurns, artifacts: totalArtifacts },
            exportedAtIso,
            bodyFiles.map((f) => f.relativePath),
          )}\n`;
          textFiles.push({
            relativePath: overviewRel,
            category: 'handoff',
            content: overviewContent,
          });
          primaryRelPath = overviewRel;
        } else {
          primaryRelPath = bodyFiles[0]?.relativePath ?? null;
        }
        textFiles.push(...bodyFiles);
        if (textFiles.length === 0) {
          const fallbackRel = '00_EXPORT_SUMMARY.md';
          textFiles.push({
            relativePath: fallbackRel,
            category: 'handoff',
            content: `# ${bundle.bundleTitle}\n\n- **Project**: ${bundle.projectName}\n- **Exported At**: ${exportedAtIso}\n- **Conversations**: 0\n`,
          });
          primaryRelPath = fallbackRel;
        }
      } else {
        // Structured JSON (.json)
        const handoffText = includeHandoffHeader
          ? buildGenericHandoffHeader(
              bundle,
              { turns: totalTurns, artifacts: totalArtifacts },
              exportedAtIso,
            )
          : null;

        const payload = {
          schema: 'antigravity-llm-export/v1',
          exportedAt: exportedAtIso,
          sourceKind: options.sourceKind,
          project: {
            id: bundle.projectId,
            name: bundle.projectName,
            ...(bundle.workspacePaths && bundle.workspacePaths.length > 0
              ? { workspacePaths: bundle.workspacePaths }
              : {}),
          },
          handoffInstructions: handoffText,
          summary: {
            conversations: bundle.conversations.length,
            turns: totalTurns,
            artifacts: totalArtifacts,
            rules: bundle.rules.length,
            skills: bundle.skills.length,
            workflows: bundle.workflows.length,
          },
          projectContext: {
            rules: bundle.rules.map((r) => ({ name: r.name, content: r.content })),
            skills: bundle.skills.map((s) => ({ name: s.name, content: s.content })),
            workflows: bundle.workflows.map((w) => ({ name: w.name, content: w.content })),
          },
          conversations: bundle.conversations.map((conv) => ({
            id: conv.id,
            title: conv.title,
            projectName: conv.projectName,
            tags: conv.tags,
            createdAt: new Date(conv.createdAtMs).toISOString(),
            updatedAt: new Date(conv.updatedAtMs).toISOString(),
            turns: conv.turns.map((t) => ({
              index: t.index,
              timestamp: new Date(t.timestampMs).toISOString(),
              user: t.userText,
              assistant: t.assistantMarkdown,
              ...(includeToolSummaries ? { toolsUsed: t.toolNames } : {}),
            })),
            artifacts: conv.artifacts.map((a) => ({
              name: a.name,
              relativePath: a.relativePath,
              content: a.content,
            })),
          })),
        };

        const content = `${JSON.stringify(payload, null, 2)}\n`;
        const rel = `${bundle.bundleSlug}_llm-export.json`;
        primaryRelPath = rel;
        textFiles.push({ relativePath: rel, category: 'export', content });
        if (Buffer.byteLength(content, 'utf8') <= MAX_COPYABLE_BYTES) {
          copyableText = content;
        }
      }

      const estimatedBytes = textFiles.reduce(
        (sum, f) => sum + Buffer.byteLength(f.content, 'utf8'),
        0,
      );
      const estimatedTokens = estimateTokensFromBytes(estimatedBytes);

      const plannedFiles: LlmExportPlannedFile[] = [];
      let archivePath: string | null = null;
      let outputPath: string = outputDir;
      let primaryFilePath: string | null = primaryRelPath
        ? path.join(outputDir, primaryRelPath)
        : null;

      if (outputPackage === 'zip') {
        const zipRel = `${bundle.bundleSlug}_llm-export.zip`;
        archivePath = path.join(outputDir, zipRel);
        const zipExists = fs.existsSync(archivePath);
        let backupPath: string | undefined;

        if (!dryRun) {
          const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-llm-export-zip-'));
          bundle.tempDirsToClean.push(stagingDir);
          for (const tf of textFiles) {
            const stagedTarget = path.join(stagingDir, ...tf.relativePath.split('/'));
            fs.mkdirSync(path.dirname(stagedTarget), { recursive: true });
            fs.writeFileSync(stagedTarget, tf.content, 'utf8');
          }
          fs.mkdirSync(outputDir, { recursive: true });
          const tempZipPath = path.join(
            outputDir,
            `.${zipRel}.${process.pid}.${Date.now()}.tmp.zip`,
          );
          const topEntries = fs.readdirSync(stagingDir);
          const archiveInputs = topEntries.join(' ').length > 20_000 ? ['.'] : topEntries;
          const tarBin = getTarExecutable();
          let usedZipFallback = false;
          try {
            try {
              await execFileAsync(
                tarBin,
                ['-a', '-c', '-f', tempZipPath, '-C', stagingDir, ...archiveInputs],
                {
                  windowsHide: true,
                  maxBuffer: 16 * 1024 * 1024,
                },
              );
            } catch (tarErr) {
              if (process.platform !== 'win32') {
                usedZipFallback = true;
                await execFileAsync('zip', ['-r', '-q', tempZipPath, ...archiveInputs], {
                  cwd: stagingDir,
                  maxBuffer: 16 * 1024 * 1024,
                });
              } else {
                throw tarErr;
              }
            }
            if (usedZipFallback) {
              await execFileAsync('unzip', ['-t', '-q', tempZipPath], {
                maxBuffer: 16 * 1024 * 1024,
              });
            } else {
              await execFileAsync(tarBin, ['-t', '-f', tempZipPath], {
                windowsHide: true,
                maxBuffer: 16 * 1024 * 1024,
              });
            }
            const st = fs.statSync(tempZipPath);
            if (st.size === 0) {
              throw new Error(`Generated LLM export zip is empty: ${archivePath}`);
            }
            if (zipExists) {
              backupPath = makeBackupCopy(archivePath);
            }
            fs.renameSync(tempZipPath, archivePath);
          } catch (err) {
            try {
              if (fs.existsSync(tempZipPath)) fs.rmSync(tempZipPath, { force: true });
            } catch {
              // ignore temp zip cleanup error
            }
            throw err;
          }
        }

        plannedFiles.push({
          relativePath: zipRel,
          absolutePath: archivePath,
          action: zipExists ? 'overwrite_with_backup' : 'create',
          category: 'export',
          bytesEstimate: estimatedBytes,
          backupPath,
        });
        outputPath = archivePath;
        primaryFilePath = archivePath;
      } else {
        for (const tf of textFiles) {
          const targetAbs = path.join(outputDir, ...tf.relativePath.split('/'));
          const exists = fs.existsSync(targetAbs);
          let backupPath: string | undefined;

          if (!dryRun) {
            fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
            if (exists) {
              backupPath = makeBackupCopy(targetAbs);
            }
            fs.writeFileSync(targetAbs, tf.content, 'utf8');
          }

          plannedFiles.push({
            relativePath: tf.relativePath,
            absolutePath: targetAbs,
            action: exists ? 'overwrite_with_backup' : 'create',
            category: tf.category,
            bytesEstimate: Buffer.byteLength(tf.content, 'utf8'),
            backupPath,
          });
        }
        outputPath =
          format === 'flat_markdown' ? outputDir : (primaryFilePath ?? outputDir);
      }

      return {
        dryRun,
        sourceKind: options.sourceKind,
        format,
        outputPackage,
        outputDir,
        outputPath,
        primaryFilePath,
        archivePath,
        copyableText: dryRun ? null : copyableText,
        conversationsExported: bundle.conversations.length,
        turnsExported: totalTurns,
        artifactsExported: totalArtifacts,
        rulesIncluded: bundle.rules.length,
        skillsIncluded: bundle.skills.length,
        workflowsIncluded: bundle.workflows.length,
        estimatedBytes,
        estimatedTokens,
        plannedFiles,
        warnings: bundle.warnings,
      };
    } finally {
      for (const tmp of bundle.tempDirsToClean) {
        try {
          fs.rmSync(tmp, { recursive: true, force: true });
        } catch {
          // ignore temp cleanup errors
        }
      }
    }
  }

  openExportPath(
    targetPath: string,
    action: 'open' | 'reveal' = 'reveal',
  ): { launched: boolean; path: string; action: 'open' | 'reveal'; message: string } {
    const raw = targetPath.trim();
    if (!raw) {
      throw new Error('targetPath is required.');
    }
    const resolved = path.resolve(raw);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Export path not found on disk: ${resolved}`);
    }
    const stat = fs.statSync(resolved);

    if (action === 'reveal') {
      if (process.platform === 'win32') {
        const quoted = `"${resolved}"`;
        const args = stat.isFile() ? [`/select,${quoted}`] : [quoted];
        const child = spawn('explorer.exe', args, {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
          windowsVerbatimArguments: true,
        });
        child.unref();
      } else if (process.platform === 'darwin') {
        const args = stat.isFile() ? ['-R', resolved] : [resolved];
        const child = spawn('open', args, { detached: true, stdio: 'ignore' });
        child.unref();
      } else {
        const targetDir = stat.isFile() ? path.dirname(resolved) : resolved;
        const child = spawn('xdg-open', [targetDir], { detached: true, stdio: 'ignore' });
        child.unref();
      }
      return {
        launched: true,
        path: resolved,
        action: 'reveal',
        message: `Revealed "${resolved}" in file explorer.`,
      };
    }

    if (process.platform === 'win32') {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', 'Invoke-Item -LiteralPath $env:AGY_OPEN_TARGET'],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env: { ...process.env, AGY_OPEN_TARGET: resolved },
        },
      );
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [resolved], { detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      const child = spawn('xdg-open', [resolved], { detached: true, stdio: 'ignore' });
      child.unref();
    }
    return {
      launched: true,
      path: resolved,
      action: 'open',
      message: `Opened "${resolved}".`,
    };
  }
}
