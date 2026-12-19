import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CleanGarbageResult,
  ConversationEntry,
  DeleteEmptyProjectsResult,
  ExportConversationResult,
  GarbageReport,
  MoveConversationMode,
  ProjectSummary,
  TranscriptPreviewResult,
  TranscriptSearchMatch,
  TranscriptStep,
  UnregisteredProjectFolder,
} from '../../shared/types.js';
import {
  createSqliteBackup,
  folderUriToPath,
  type GeminiPaths,
  getDefaultVaultRoot,
  isPathInside,
  pathToFolderUri,
  safeDirSize,
  slugifyProjectName,
} from '../paths.js';
import {
  collectProjectConversationIds,
  countProtoCacheHits,
  patchConversationStepBlobs,
  patchConversationSummaryProto,
  patchTrajectoryDbFiles,
  pruneSummariesProtoFile,
  syncProjectWorkspaceUrisInDbs,
  updateHubSummariesProto,
} from '../protoPatch.js';
import {
  copyBrainNative,
  rewriteBrainMarkdownLinks,
  type RewriteBrainLinksResult,
} from './brainArtifacts.js';
import { syncSidecarPathsForProject } from './scheduledTasks.js';
import { getProjectArtifactsSubdir } from './projectArtifacts.js';
import type { PluginStateStore } from '../state.js';

interface RawProjectFile {
  id?: string;
  name?: string;
  sidecar?: unknown;
  projectResources?: {
    resources?: Array<{ folderUri?: string }>;
  };
}

interface SqliteSummaryRow {
  conversation_id: string;
  title: string;
  preview: string;
  step_count: number;
  last_modified_time: string;
  workspace_uris: string;
  status: string;
  source: string;
  project_id: string;
  parent_conversation_id: string;
  group_id: string;
}

interface LsConversation {
  id: string;
  metadata?: {
    createTime?: string;
    projectId?: string;
    parentConversationId?: string;
    rootConversationId?: string;
    tags?: string[];
  };
  annotations?: {
    title?: string;
    tags?: string[];
    archived?: boolean;
    pinned?: boolean;
    starred?: boolean;
    conversationGroupId?: string;
  };
  state?: {
    summary?: string;
    runState?: string;
    updateTime?: string;
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ProjectsConversationsService {
  private lsOverrideAddress: string | null = null;
  private lsOverrideToken: string | null = null;

  constructor(
    private readonly paths: GeminiPaths,
    private readonly state?: PluginStateStore,
  ) {}

  setLsRuntimeOverride(params: { address?: string; token?: string }): {
    connected: boolean;
    address: string | null;
    message: string;
  } {
    this.lsOverrideAddress = params.address?.trim() || null;
    this.lsOverrideToken = params.token?.trim() || null;
    return this.getLsConnectionInfo();
  }

  private getLsCredentials(): { address: string | null; token: string | null } {
    const address = this.lsOverrideAddress || process.env.ANTIGRAVITY_LS_ADDRESS?.trim() || null;
    const token = this.lsOverrideToken || process.env.ANTIGRAVITY_CSRF_TOKEN?.trim() || null;
    return { address, token };
  }

  private copyDirRecursiveNonSystem(srcDir: string, destDir: string): number {
    if (!fs.existsSync(srcDir)) return 0;
    let count = 0;
    fs.mkdirSync(destDir, { recursive: true });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (entry.name === '.system_generated' || entry.name === '.vault-archived.json') continue;
      const srcChild = path.join(srcDir, entry.name);
      const destChild = path.join(destDir, entry.name);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(srcChild);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        count += this.copyDirRecursiveNonSystem(srcChild, destChild);
      } else if (st.isFile()) {
        fs.copyFileSync(srcChild, destChild);
        count += 1;
      }
    }
    return count;
  }

  private resolveEffectiveProjectId(
    conversationId: string,
    liveProjectId: string | undefined,
    rowProjectId: string | undefined,
    fallback: string,
  ): string {
    const rebound = this.state?.getReboundProject(conversationId);
    if (rebound) return rebound;
    if (
      rowProjectId &&
      rowProjectId !== 'outside-of-project' &&
      (!liveProjectId || liveProjectId === 'outside-of-project')
    ) {
      return rowProjectId;
    }
    return liveProjectId || rowProjectId || fallback;
  }

  getLsConnectionInfo(): { connected: boolean; address: string | null; message: string } {
    const { address, token } = this.getLsCredentials();
    if (address && token) {
      return {
        connected: true,
        address,
        message: `Live Language Server connected (${address})`,
      };
    }
    return {
      connected: false,
      address,
      message:
        'Local SQLite & Filesystem Mode Active — full read, backup, migration, vault, and local cleanup ready.',
    };
  }

  private async callConversationService<T>(method: string, body: Record<string, unknown>): Promise<T> {
    const { address, token } = this.getLsCredentials();
    if (!address || !token) {
      throw new Error(
        'Live Language Server connection is not active. Use local mode, Side Panel chat agent actions, or configure a session LS override in Config.',
      );
    }

    const url = `http://${address}/product.v1.ConversationService/${method}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': token,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`ConversationService.${method} failed (${res.status}): ${text || res.statusText}`);
    }
    return (await res.json()) as T;
  }

  readProjects(): Map<string, ProjectSummary> {
    const map = new Map<string, ProjectSummary>();
    if (fs.existsSync(this.paths.projectsDir)) {
      for (const entry of fs.readdirSync(this.paths.projectsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        try {
          const raw = JSON.parse(
            fs.readFileSync(path.join(this.paths.projectsDir, entry.name), 'utf8'),
          ) as RawProjectFile;
          const id = raw.id || entry.name.replace(/\.json$/i, '');
          const folderUris = (raw.projectResources?.resources ?? [])
            .map((r) => r.folderUri || '')
            .filter(Boolean);
          const workspacePaths = folderUris.map(folderUriToPath).filter(Boolean);
          map.set(id, {
            id,
            name: raw.name || id,
            workspacePaths,
            folderUris,
            conversationCount: 0,
            nonGarbageConversationCount: 0,
            garbageStubCount: 0,
            totalBytes: 0,
            isVirtual: workspacePaths.length === 0,
            hasConfigFile: true,
            isSidecar: Boolean(raw.sidecar),
          });
        } catch {
          // Skip malformed project JSON
        }
      }
    }

    if (!map.has('outside-of-project')) {
      map.set('outside-of-project', {
        id: 'outside-of-project',
        name: 'Outside of Project',
        workspacePaths: [],
        folderUris: [],
        conversationCount: 0,
        totalBytes: 0,
        isVirtual: true,
      });
    }
    if (!map.has('default-cli-project')) {
      map.set('default-cli-project', {
        id: 'default-cli-project',
        name: 'CLI Project',
        workspacePaths: [],
        folderUris: [],
        conversationCount: 0,
        totalBytes: 0,
        isVirtual: true,
      });
    }
    return map;
  }

  private readSqliteSummaries(dbPath: string): SqliteSummaryRow[] {
    if (!fs.existsSync(dbPath)) return [];
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const stmt = db.prepare(`
        SELECT conversation_id, title, preview, step_count, last_modified_time,
               workspace_uris, status, source, project_id, parent_conversation_id, group_id
        FROM conversation_summaries
      `);
      return stmt.all() as unknown as SqliteSummaryRow[];
    } catch {
      return [];
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }

  private async fetchLiveConversations(): Promise<Map<string, LsConversation>> {
    const map = new Map<string, LsConversation>();
    if (!this.getLsConnectionInfo().connected) return map;
    try {
      let pageToken: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const resp = await this.callConversationService<{
          conversations?: LsConversation[];
          nextPageToken?: string;
        }>('ListConversations', {
          pageSize: 100,
          includeArchived: true,
          ...(pageToken ? { pageToken } : {}),
        });
        for (const c of resp.conversations ?? []) {
          map.set(c.id, c);
        }
        if (!resp.nextPageToken) break;
        pageToken = resp.nextPageToken;
      }
    } catch {
      // Fallback gracefully to offline SQLite + filesystem
    }
    return map;
  }

  private parseWorkspaceUriList(raw: string): string | null {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'string') {
        return folderUriToPath(parsed[0]);
      }
    } catch {
      if (raw.startsWith('file://')) return folderUriToPath(raw);
      if (raw.trim()) return raw.trim();
    }
    return null;
  }

  private countVisibleArtifacts(brainPath: string): number {
    if (!fs.existsSync(brainPath)) return 0;
    let count = 0;
    try {
      for (const entry of fs.readdirSync(brainPath, { withFileTypes: true })) {
        if (entry.name === '.system_generated' || entry.name === 'browser_sandbox') continue;
        if (entry.isFile() && !entry.name.endsWith('.metadata.json')) {
          count += 1;
        } else if (entry.isDirectory()) {
          count += safeDirSize(path.join(brainPath, entry.name)).fileCount;
        }
      }
    } catch {
      // ignore
    }
    return count;
  }

  private readLocalAnnotationFlags(conversationId: string): {
    archived: boolean;
    pinned: boolean;
    starred: boolean;
  } {
    const annPath = path.join(this.paths.annotationsDir, `${conversationId}.pbtxt`);
    if (!fs.existsSync(annPath)) {
      return { archived: false, pinned: false, starred: false };
    }
    try {
      const text = fs.readFileSync(annPath, 'utf8');
      return {
        archived: /^\s*archived\s*:\s*true\b/im.test(text),
        pinned: /^\s*pinned\s*:\s*true\b/im.test(text),
        starred: /^\s*starred\s*:\s*true\b/im.test(text),
      };
    } catch {
      return { archived: false, pinned: false, starred: false };
    }
  }

  async listProjectsAndConversations(filters?: {
    projectId?: string;
    source?: 'antigravity' | 'antigravity-cli' | 'orphan';
    includeArchived?: boolean;
    query?: string;
  }): Promise<{ projects: ProjectSummary[]; conversations: ConversationEntry[]; lsConnected: boolean }> {
    const projectMap = this.readProjects();
    const liveMap = await this.fetchLiveConversations();
    const guiRows = this.readSqliteSummaries(this.paths.summariesDb);
    const cliRows = this.readSqliteSummaries(this.paths.cliSummariesDb);

    const byId = new Map<string, ConversationEntry>();

    const upsertRow = (row: SqliteSummaryRow, origin: 'antigravity' | 'antigravity-cli') => {
      const id = row.conversation_id;
      const live = liveMap.get(id);
      const fallbackProj = origin === 'antigravity-cli' ? 'default-cli-project' : 'outside-of-project';
      const projectId = this.resolveEffectiveProjectId(
        id,
        live?.metadata?.projectId,
        row.project_id,
        fallbackProj,
      );
      const project = projectMap.get(projectId);
      const brainBase = origin === 'antigravity-cli' ? this.paths.cliBrainDir : this.paths.brainDir;
      const convBase = origin === 'antigravity-cli' ? this.paths.cliConversationsDir : this.paths.conversationsDir;
      const candidateBrain = path.join(brainBase, id);
      const brainExists = fs.existsSync(candidateBrain);
      const brainInfo = brainExists ? safeDirSize(candidateBrain) : { bytes: 0, fileCount: 0 };
      const recInfo =
        origin === 'antigravity' ? safeDirSize(path.join(this.paths.recordingsDir, id)) : { bytes: 0, fileCount: 0 };

      let dbBytes = 0;
      for (const ext of ['.db', '.pb']) {
        const p = path.join(convBase, `${id}${ext}`);
        if (fs.existsSync(p)) {
          try {
            dbBytes += fs.statSync(p).size;
          } catch {
            // ignore
          }
        }
      }

      const workspacePath =
        project?.workspacePaths[0] || this.parseWorkspaceUriList(row.workspace_uris) || null;
      const title =
        live?.annotations?.title?.trim() ||
        row.title?.trim() ||
        live?.state?.summary?.slice(0, 80) ||
        row.preview?.slice(0, 80) ||
        id;
      const transcriptPath = path.join(candidateBrain, '.system_generated', 'logs', 'transcript.jsonl');

      const isDeletedGhost =
        Boolean(this.state?.getDeletedConversations().includes(id)) &&
        !brainExists &&
        dbBytes === 0 &&
        recInfo.bytes === 0;
      const isGuiGhost =
        origin === 'antigravity' && !brainExists && dbBytes === 0 && recInfo.bytes === 0;
      const isGhost = isDeletedGhost || isGuiGhost;
      const isGarbageStub =
        isGhost && (isDeletedGhost || Boolean(row.parent_conversation_id?.trim()));

      const localAnn = live?.annotations ? null : this.readLocalAnnotationFlags(id);

      const entry: ConversationEntry = {
        id,
        source: origin,
        projectId,
        projectName: project?.name || projectId,
        workspacePath,
        title,
        preview: live?.state?.summary || row.preview || '',
        tags: live?.annotations?.tags ?? live?.metadata?.tags ?? [],
        archived: live?.annotations?.archived ?? localAnn?.archived ?? false,
        pinned: live?.annotations?.pinned ?? localAnn?.pinned ?? false,
        starred: live?.annotations?.starred ?? localAnn?.starred ?? false,
        runState: live?.state?.runState || row.status || 'RUN_STATE_IDLE',
        stepCount: Number(row.step_count || 0),
        createdAt: live?.metadata?.createTime || null,
        updatedAt: live?.state?.updateTime || row.last_modified_time || null,
        brainPath: brainExists ? candidateBrain : null,
        brainBytes: brainInfo.bytes,
        recordingBytes: recInfo.bytes,
        dbBytes,
        totalBytes: brainInfo.bytes + recInfo.bytes + dbBytes,
        hasTranscript: fs.existsSync(transcriptPath),
        artifactCount: brainExists ? this.countVisibleArtifacts(candidateBrain) : 0,
        isGhost,
        isGarbageStub,
        parentConversationId:
          live?.metadata?.parentConversationId || row.parent_conversation_id?.trim() || null,
      };
      byId.set(`${origin}:${id}`, entry);
    };

    for (const row of guiRows) upsertRow(row, 'antigravity');
    for (const row of cliRows) upsertRow(row, 'antigravity-cli');

    // Add live-only conversations not yet flushed to SQLite
    for (const [id, live] of liveMap.entries()) {
      if (byId.has(`antigravity:${id}`) || byId.has(`antigravity-cli:${id}`)) continue;
      const projectId = this.resolveEffectiveProjectId(
        id,
        live.metadata?.projectId,
        undefined,
        'outside-of-project',
      );
      const project = projectMap.get(projectId);
      const candidateBrain = path.join(this.paths.brainDir, id);
      const brainExists = fs.existsSync(candidateBrain);
      const brainInfo = brainExists ? safeDirSize(candidateBrain) : { bytes: 0, fileCount: 0 };
      const recInfo = safeDirSize(path.join(this.paths.recordingsDir, id));
      byId.set(`antigravity:${id}`, {
        id,
        source: 'antigravity',
        projectId,
        projectName: project?.name || projectId,
        workspacePath: project?.workspacePaths[0] || null,
        title: live.annotations?.title || live.state?.summary?.slice(0, 80) || id,
        preview: live.state?.summary || '',
        tags: live.annotations?.tags ?? live.metadata?.tags ?? [],
        archived: Boolean(live.annotations?.archived),
        pinned: Boolean(live.annotations?.pinned),
        starred: Boolean(live.annotations?.starred),
        runState: live.state?.runState || 'RUN_STATE_IDLE',
        stepCount: 0,
        createdAt: live.metadata?.createTime || null,
        updatedAt: live.state?.updateTime || null,
        brainPath: brainExists ? candidateBrain : null,
        brainBytes: brainInfo.bytes,
        recordingBytes: recInfo.bytes,
        dbBytes: 0,
        totalBytes: brainInfo.bytes + recInfo.bytes,
        hasTranscript: fs.existsSync(path.join(candidateBrain, '.system_generated', 'logs', 'transcript.jsonl')),
        artifactCount: brainExists ? this.countVisibleArtifacts(candidateBrain) : 0,
        parentConversationId: live.metadata?.parentConversationId || null,
      });
    }

    // Scan brain directories for orphan UUIDs missing from SQLite & LS
    const scanOrphanBrain = (dir: string, origin: 'antigravity' | 'antigravity-cli') => {
      if (!fs.existsSync(dir)) return;
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!d.isDirectory() || !UUID_RE.test(d.name)) continue;
        if (byId.has(`antigravity:${d.name}`) || byId.has(`antigravity-cli:${d.name}`)) continue;
        const full = path.join(dir, d.name);
        const info = safeDirSize(full);
        const st = fs.statSync(full);
        const orphanProjectId = origin === 'antigravity-cli' ? 'default-cli-project' : 'orphan-brain';
        if (!projectMap.has(orphanProjectId)) {
          projectMap.set(orphanProjectId, {
            id: orphanProjectId,
            name: 'Orphan Brain Folders',
            workspacePaths: [],
            folderUris: [],
            conversationCount: 0,
            totalBytes: 0,
            isVirtual: true,
          });
        }
        byId.set(`orphan:${d.name}`, {
          id: d.name,
          source: 'orphan',
          projectId: orphanProjectId,
          projectName: projectMap.get(orphanProjectId)!.name,
          workspacePath: null,
          title: `Orphan (${d.name.slice(0, 8)})`,
          preview: 'Present in brain/ without summary DB entry',
          tags: ['orphan'],
          archived: false,
          pinned: false,
          starred: false,
          runState: 'RUN_STATE_IDLE',
          stepCount: 0,
          createdAt: st.birthtime.toISOString(),
          updatedAt: st.mtime.toISOString(),
          brainPath: full,
          brainBytes: info.bytes,
          recordingBytes: 0,
          dbBytes: 0,
          totalBytes: info.bytes,
          hasTranscript: fs.existsSync(path.join(full, '.system_generated', 'logs', 'transcript.jsonl')),
          artifactCount: this.countVisibleArtifacts(full),
        });
      }
    };
    scanOrphanBrain(this.paths.brainDir, 'antigravity');
    scanOrphanBrain(this.paths.cliBrainDir, 'antigravity-cli');

    // Aggregate project totals & parent/subagent hierarchy before filtering
    const allConversations = Array.from(byId.values());
    const titleById = new Map<string, string>();
    const childCountById = new Map<string, number>();
    for (const conv of allConversations) {
      if (!titleById.has(conv.id)) {
        titleById.set(conv.id, conv.title);
      }
      if (conv.parentConversationId) {
        childCountById.set(
          conv.parentConversationId,
          (childCountById.get(conv.parentConversationId) ?? 0) + 1,
        );
      }
    }
    for (const conv of allConversations) {
      if (conv.parentConversationId) {
        conv.parentTitle = titleById.get(conv.parentConversationId) ?? null;
      }
      const children = childCountById.get(conv.id) ?? 0;
      if (children > 0) {
        conv.childCount = children;
      }
    }
    for (const conv of allConversations) {
      let proj = projectMap.get(conv.projectId);
      if (!proj) {
        proj = {
          id: conv.projectId,
          name: conv.projectName || conv.projectId,
          workspacePaths: conv.workspacePath ? [conv.workspacePath] : [],
          folderUris: [],
          conversationCount: 0,
          nonGarbageConversationCount: 0,
          garbageStubCount: 0,
          totalBytes: 0,
          isVirtual: !conv.workspacePath,
        };
        projectMap.set(conv.projectId, proj);
      }
      proj.conversationCount += 1;
      if (this.isDeletableGarbageStub(conv)) {
        proj.garbageStubCount = (proj.garbageStubCount ?? 0) + 1;
      } else {
        proj.nonGarbageConversationCount = (proj.nonGarbageConversationCount ?? 0) + 1;
      }
      proj.totalBytes += conv.totalBytes;
    }

    const q = filters?.query?.trim().toLowerCase();
    const filtered = allConversations
      .filter((c) => {
        if (filters?.projectId && c.projectId !== filters.projectId) return false;
        if (filters?.source && c.source !== filters.source) return false;
        if (filters?.includeArchived === false && c.archived) return false;
        if (q) {
          const hay = `${c.title} ${c.preview} ${c.id} ${c.projectName} ${c.workspacePath || ''} ${c.tags.join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
        const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
        return tb - ta;
      });

    const projects = Array.from(projectMap.values()).sort((a, b) => {
      if (a.isVirtual !== b.isVirtual) return a.isVirtual ? 1 : -1;
      if (b.totalBytes !== a.totalBytes) return b.totalBytes - a.totalBytes;
      return a.name.localeCompare(b.name);
    });
    return {
      projects,
      conversations: filtered,
      lsConnected: this.getLsConnectionInfo().connected,
    };
  }

  findTranscriptPath(conversationId: string): string | null {
    const candidates = [
      path.join(this.paths.brainDir, conversationId, '.system_generated', 'logs', 'transcript.jsonl'),
      path.join(this.paths.cliBrainDir, conversationId, '.system_generated', 'logs', 'transcript.jsonl'),
    ];
    return candidates.find((p) => fs.existsSync(p)) ?? null;
  }

  previewTranscript(
    conversationId: string,
    offset = 0,
    limit = 40,
    query?: string,
  ): TranscriptPreviewResult {
    const transcriptPath = this.findTranscriptPath(conversationId);
    if (!transcriptPath) {
      return { conversationId, transcriptPath: null, totalLines: 0, offset: 0, limit, steps: [] };
    }

    const safeLimit = Math.min(Math.max(1, limit), 150);
    const rawLines = fs
      .readFileSync(transcriptPath, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);

    const q = query?.trim().toLowerCase();
    const parsedSteps: TranscriptStep[] = [];

    for (let i = 0; i < rawLines.length; i += 1) {
      try {
        const obj = JSON.parse(rawLines[i]) as {
          step_index?: number;
          source?: string;
          type?: string;
          status?: string;
          created_at?: string;
          content?: string;
          tool_calls?: Array<{ name?: string; args?: Record<string, unknown> }>;
        };
        const fullContent = typeof obj.content === 'string' ? obj.content : '';
        const toolCalls = (obj.tool_calls ?? []).map((tc) => ({
          name: tc.name || 'unknown',
          argsPreview: JSON.stringify(tc.args ?? {}).slice(0, 180),
        }));

        if (q) {
          const hay = `${fullContent} ${toolCalls.map((t) => `${t.name} ${t.argsPreview}`).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }

        const truncated = fullContent.length > 3000;
        parsedSteps.push({
          stepIndex: typeof obj.step_index === 'number' ? obj.step_index : i,
          source: obj.source || 'UNKNOWN',
          type: obj.type || 'GENERIC',
          status: obj.status || 'DONE',
          createdAt: obj.created_at || null,
          content: truncated ? `${fullContent.slice(0, 3000)}\n... [truncated]` : fullContent,
          toolCalls,
          truncated,
        });
      } catch {
        // Ignore malformed JSONL line
      }
    }

    const safeOffset = Math.max(0, Math.min(offset, parsedSteps.length));
    return {
      conversationId,
      transcriptPath,
      totalLines: parsedSteps.length,
      offset: safeOffset,
      limit: safeLimit,
      steps: parsedSteps.slice(safeOffset, safeOffset + safeLimit),
    };
  }

  async searchTranscripts(params: {
    query: string;
    projectId?: string;
    limit?: number;
  }): Promise<TranscriptSearchMatch[]> {
    const rawQuery = params.query.trim();
    if (!rawQuery) return [];
    const qLower = rawQuery.toLowerCase();
    const maxMatches = Math.min(Math.max(1, params.limit ?? 50), 100);

    const { conversations } = await this.listProjectsAndConversations({
      projectId: params.projectId && params.projectId !== 'ALL' ? params.projectId : undefined,
      includeArchived: true,
    });

    const matches: TranscriptSearchMatch[] = [];
    const makeSnippet = (text: string): string => {
      const idx = text.toLowerCase().indexOf(qLower);
      if (idx < 0) return text.slice(0, 180).replace(/\s+/g, ' ');
      const start = Math.max(0, idx - 60);
      const end = Math.min(text.length, idx + rawQuery.length + 100);
      const prefix = start > 0 ? '...' : '';
      const suffix = end < text.length ? '...' : '';
      return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ')}${suffix}`;
    };

    for (const conv of conversations) {
      if (matches.length >= maxMatches) break;

      const transcriptPath = this.findTranscriptPath(conv.id);
      if (transcriptPath && fs.existsSync(transcriptPath)) {
        try {
          const lines = fs.readFileSync(transcriptPath, 'utf8').split(/\r?\n/);
          for (let i = 0; i < lines.length && matches.length < maxMatches; i += 1) {
            const line = lines[i];
            if (!line || !line.toLowerCase().includes(qLower)) continue;
            try {
              const obj = JSON.parse(line) as {
                step_index?: number;
                source?: string;
                content?: string;
                tool_calls?: Array<{ name?: string; args?: Record<string, unknown> }>;
              };
              const content = typeof obj.content === 'string' ? obj.content : '';
              const toolText = (obj.tool_calls ?? [])
                .map((t) => `${t.name || ''}(${JSON.stringify(t.args ?? {})})`)
                .join(' ');
              const combined = `${content} ${toolText}`.trim();
              if (!combined.toLowerCase().includes(qLower)) continue;
              matches.push({
                conversationId: conv.id,
                conversationTitle: conv.title,
                projectId: conv.projectId,
                projectName: conv.projectName,
                stepIndex: typeof obj.step_index === 'number' ? obj.step_index : i,
                source: obj.source || 'MODEL',
                snippet: makeSnippet(combined),
                filePath: transcriptPath,
              });
            } catch {
              // ignore malformed line
            }
          }
        } catch {
          // ignore unreadable transcript
        }
      }

      if (matches.length >= maxMatches) break;
      if (conv.brainPath && fs.existsSync(conv.brainPath)) {
        try {
          for (const entry of fs.readdirSync(conv.brainPath, { withFileTypes: true })) {
            if (matches.length >= maxMatches) break;
            if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
            const mdPath = path.join(conv.brainPath, entry.name);
            const mdText = fs.readFileSync(mdPath, 'utf8');
            if (!mdText.toLowerCase().includes(qLower)) continue;
            matches.push({
              conversationId: conv.id,
              conversationTitle: conv.title,
              projectId: conv.projectId,
              projectName: conv.projectName,
              stepIndex: -1,
              source: entry.name,
              snippet: makeSnippet(mdText),
              filePath: mdPath,
            });
          }
        } catch {
          // ignore unreadable brain dir
        }
      }
    }

    return matches;
  }

  async exportConversationMarkdown(conversationId: string): Promise<ExportConversationResult> {
    const { conversations } = await this.listProjectsAndConversations({ includeArchived: true });
    const conv = conversations.find((c) => c.id === conversationId);
    if (!conv) {
      throw new Error(`Conversation not found: ${conversationId}`);
    }

    const lines: string[] = [
      `# ${conv.title}`,
      '',
      `- **Conversation ID**: \`${conv.id}\``,
      `- **Project**: ${conv.projectName} (\`${conv.projectId}\`)`,
      `- **Workspace**: ${conv.workspacePath ? `\`${conv.workspacePath}\`` : 'Virtual / None'}`,
      `- **Source**: \`${conv.source}\``,
      `- **Updated**: ${conv.updatedAt || 'Unknown'}`,
      `- **Sizes**: Brain ${conv.brainBytes} B · Recordings ${conv.recordingBytes} B · DB ${conv.dbBytes} B (Total ${conv.totalBytes} B)`,
      conv.tags.length > 0 ? `- **Tags**: ${conv.tags.map((t) => `#${t}`).join(' ')}` : '',
      conv.parentConversationId
        ? `- **Parent Conversation**: ${conv.parentTitle || conv.parentConversationId} (\`${conv.parentConversationId}\`)`
        : '',
      '',
    ].filter((l) => l !== '');

    if (conv.brainPath && fs.existsSync(conv.brainPath)) {
      const mdFiles = fs
        .readdirSync(conv.brainPath, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
        .map((e) => path.join(conv.brainPath!, e.name));
      if (mdFiles.length > 0) {
        lines.push('## Brain Artifacts', '');
        for (const f of mdFiles) {
          lines.push(`- \`${path.basename(f)}\` (${f})`);
        }
        lines.push('');
      }
    }

    const transcriptPath = this.findTranscriptPath(conv.id);
    let stepCount = 0;
    if (transcriptPath && fs.existsSync(transcriptPath)) {
      lines.push('## Transcript', '');
      const rawLines = fs
        .readFileSync(transcriptPath, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0);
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
          stepCount += 1;
          const idx = typeof obj.step_index === 'number' ? obj.step_index : i;
          lines.push(`### Step #${idx} — ${obj.source || 'UNKNOWN'} (${obj.type || 'GENERIC'})${obj.created_at ? ` · ${obj.created_at}` : ''}`);
          lines.push('');
          if (typeof obj.content === 'string' && obj.content.trim()) {
            lines.push(obj.content.trimEnd(), '');
          }
          if (obj.tool_calls && obj.tool_calls.length > 0) {
            lines.push(
              `**Tool calls**: ${obj.tool_calls.map((t) => `\`${t.name || 'unknown'}\``).join(', ')}`,
              '',
            );
          }
        } catch {
          // skip malformed line
        }
      }
    }

    const markdown = lines.join('\n');
    const cfg = this.state?.getConfig();
    const useProjectArtifacts =
      (cfg?.routeBackupsAndExportsToProject ?? true) &&
      Boolean(conv.workspacePath && fs.existsSync(conv.workspacePath));
    const vaultRoot = cfg?.vaultRoot || getDefaultVaultRoot();
    const exportsDir = useProjectArtifacts
      ? getProjectArtifactsSubdir(conv.workspacePath!, 'exports')
      : path.join(vaultRoot, 'exports');
    fs.mkdirSync(exportsDir, { recursive: true });
    const slug = slugifyProjectName(conv.title).slice(0, 48) || 'conversation';
    const outputPath = path.join(exportsDir, `${slug}_${conv.id.slice(0, 8)}.md`);
    const tmpPath = `${outputPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, markdown, 'utf8');
    fs.renameSync(tmpPath, outputPath);

    return {
      conversationId: conv.id,
      outputPath,
      bytes: Buffer.byteLength(markdown, 'utf8'),
      stepCount,
      markdown,
    };
  }

  async updateConversation(
    conversationId: string,
    annotations: {
      title?: string;
      tags?: string[];
      archived?: boolean;
      pinned?: boolean;
      starred?: boolean;
      conversationGroupId?: string;
    },
  ): Promise<unknown> {
    return this.callConversationService('UpdateConversation', {
      conversationId,
      annotations,
    });
  }

  private deleteLocalConversationData(conversationIds: string[]): {
    dbUpdated: string[];
    removedPaths: string[];
  } {
    if (conversationIds.length === 0) {
      return { dbUpdated: [], removedPaths: [] };
    }

    const dbUpdated: string[] = [];
    for (const dbPath of [this.paths.summariesDb, this.paths.cliSummariesDb]) {
      if (!fs.existsSync(dbPath)) continue;
      const placeholders = conversationIds.map(() => '?').join(', ');
      const ro = new DatabaseSync(dbPath, { readOnly: true });
      const existsRow = ro
        .prepare(
          `SELECT COUNT(*) as cnt FROM conversation_summaries WHERE conversation_id IN (${placeholders})`,
        )
        .get(...conversationIds) as { cnt?: number } | undefined;
      ro.close();
      if (!existsRow?.cnt) continue;

      createSqliteBackup(dbPath);

      const rw = new DatabaseSync(dbPath);
      try {
        rw.exec('PRAGMA busy_timeout = 3000;');
        rw.exec('BEGIN;');
        rw.prepare(
          `DELETE FROM conversation_summaries WHERE conversation_id IN (${placeholders})`,
        ).run(...conversationIds);
        try {
          rw.prepare(
            `DELETE FROM conversations_fts WHERE conversation_id IN (${placeholders})`,
          ).run(...conversationIds);
        } catch {
          // ignore if FTS table absent
        }
        try {
          rw.prepare(
            `DELETE FROM conversation_parents WHERE conversation_id IN (${placeholders}) OR parent_id IN (${placeholders})`,
          ).run(...conversationIds, ...conversationIds);
        } catch {
          // ignore
        }
        rw.exec('COMMIT;');
        try {
          rw.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
          // ignore
        }
      } catch (err) {
        try {
          rw.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      } finally {
        rw.close();
      }
      dbUpdated.push(dbPath);
    }

    const removedPaths: string[] = [];
    for (const conversationId of conversationIds) {
      const targets = [
        path.join(this.paths.brainDir, conversationId),
        path.join(this.paths.cliBrainDir, conversationId),
        path.join(this.paths.recordingsDir, conversationId),
        path.join(this.paths.conversationsDir, `${conversationId}.db`),
        path.join(this.paths.conversationsDir, `${conversationId}.pb`),
        path.join(this.paths.cliConversationsDir, `${conversationId}.db`),
        path.join(this.paths.cliConversationsDir, `${conversationId}.pb`),
        path.join(this.paths.annotationsDir, `${conversationId}.pbtxt`),
        path.join(this.paths.antigravityDir, 'presence', `${conversationId}.lock`),
      ];
      for (const t of targets) {
        if (!fs.existsSync(t)) continue;
        fs.rmSync(t, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        removedPaths.push(t);
      }
    }

    const protoPath = path.join(this.paths.antigravityDir, 'agyhub_summaries_proto.pb');
    pruneSummariesProtoFile(protoPath, new Set(conversationIds));

    this.state?.removeReboundProjects(conversationIds);
    this.state?.addDeletedConversations(conversationIds);
    return { dbUpdated, removedPaths };
  }

  async deleteConversation(
    conversationId: string,
    confirmId: string,
    options?: { localOnly?: boolean },
  ): Promise<Record<string, unknown>> {
    if (confirmId !== conversationId) {
      throw new Error('Delete confirmation mismatch: confirmId must match conversationId exactly.');
    }

    const { conversations } = await this.listProjectsAndConversations({ includeArchived: true });
    const conv = conversations.find((c) => c.id === conversationId);
    if (conv?.runState === 'RUN_STATE_RUNNING') {
      throw new Error(
        `Cannot delete active RUN_STATE_RUNNING conversation (${conversationId}). Stop it first.`,
      );
    }

    if (this.getLsConnectionInfo().connected && conv?.source !== 'orphan' && !options?.localOnly) {
      const apiRes = await this.callConversationService('DeleteConversation', { conversationId });
      this.state?.removeReboundProject(conversationId);
      return { mode: 'live_api', conversationId, apiRes };
    }

    const { dbUpdated, removedPaths } = this.deleteLocalConversationData([conversationId]);
    return {
      mode: 'local_delete',
      conversationId,
      dbUpdated,
      removedPaths,
      note: 'Deleted locally from SQLite and disk. Note: Antigravity holds an in-memory/proto summary cache while running and may restore an empty ghost entry on restart unless deleted via the Side Panel (+) chat agent or Antigravity sidebar.',
    };
  }

  async deleteConversationsBulk(params: {
    conversationIds: string[];
    confirmPhrase: string;
    localOnly?: boolean;
  }): Promise<{
    mode: 'live_api' | 'local_delete' | 'mixed';
    deletedIds: string[];
    skippedRunning: string[];
    errors: Array<{ id: string; error: string }>;
    dbUpdated: string[];
    removedPaths: string[];
  }> {
    const uniqueIds = Array.from(
      new Set(params.conversationIds.map((id) => id.trim()).filter(Boolean)),
    );
    if (uniqueIds.length === 0) {
      throw new Error('No conversations selected for bulk deletion.');
    }
    const expectedPhrase = `DELETE ${uniqueIds.length}`;
    if (params.confirmPhrase.trim() !== expectedPhrase) {
      throw new Error(
        `Bulk delete confirmation mismatch: expected "${expectedPhrase}", received "${params.confirmPhrase}".`,
      );
    }

    const { conversations } = await this.listProjectsAndConversations({ includeArchived: true });
    const skippedRunning: string[] = [];
    const eligibleIds: string[] = [];
    const nonOrphanIds: string[] = [];
    const orphanIds: string[] = [];

    for (const id of uniqueIds) {
      const matches = conversations.filter((c) => c.id === id);
      if (matches.some((m) => m.runState === 'RUN_STATE_RUNNING')) {
        skippedRunning.push(id);
        continue;
      }
      eligibleIds.push(id);
      if (matches.length > 0 && matches.every((m) => m.source === 'orphan')) {
        orphanIds.push(id);
      } else {
        nonOrphanIds.push(id);
      }
    }

    if (eligibleIds.length === 0) {
      return {
        mode: 'local_delete',
        deletedIds: [],
        skippedRunning,
        errors: [],
        dbUpdated: [],
        removedPaths: [],
      };
    }

    const lsOnline = this.getLsConnectionInfo().connected && !params.localOnly;
    if (lsOnline) {
      const deletedIds: string[] = [];
      const errors: Array<{ id: string; error: string }> = [];
      for (const id of nonOrphanIds) {
        try {
          await this.callConversationService('DeleteConversation', { conversationId: id });
          this.state?.removeReboundProject(id);
          deletedIds.push(id);
        } catch (err) {
          errors.push({ id, error: (err as Error).message });
        }
      }
      let dbUpdated: string[] = [];
      let removedPaths: string[] = [];
      if (orphanIds.length > 0) {
        const localRes = this.deleteLocalConversationData(orphanIds);
        dbUpdated = localRes.dbUpdated;
        removedPaths = localRes.removedPaths;
        deletedIds.push(...orphanIds);
      }
      return {
        mode: orphanIds.length > 0 && nonOrphanIds.length > 0 ? 'mixed' : 'live_api',
        deletedIds,
        skippedRunning,
        errors,
        dbUpdated,
        removedPaths,
      };
    }

    const { dbUpdated, removedPaths } = this.deleteLocalConversationData(eligibleIds);
    return {
      mode: 'local_delete',
      deletedIds: eligibleIds,
      skippedRunning,
      errors: [],
      dbUpdated,
      removedPaths,
    };
  }

  async forkConversation(params: {
    sourceConversationId: string;
    targetProjectId: string;
    newTitle?: string;
    tags?: string[];
    model?: string;
    copyPlansAndScratch?: boolean;
  }): Promise<{
    conversation: LsConversation;
    copiedFiles: number;
    rewrittenBrainFiles: number;
    rewrittenBrainLinks: number;
    skippedMissingBrainLinks: number;
    seedPromptPreview: string;
  }> {
    const { conversations } = await this.listProjectsAndConversations({ includeArchived: true });
    const src = conversations.find((c) => c.id === params.sourceConversationId);
    const preview = this.previewTranscript(params.sourceConversationId, 0, 50);
    const tailSteps = preview.steps.slice(-6);

    const contextLines = [
      `Forked from conversation ${params.sourceConversationId}`,
      src ? `Original Title: ${src.title}` : '',
      src ? `Original Project: ${src.projectName} (${src.projectId})` : '',
      '',
      'Recent conversation context:',
      ...tailSteps.map(
        (s) => `[Step ${s.stepIndex} | ${s.source}]: ${s.content.slice(0, 500).replace(/\s+/g, ' ')}`,
      ),
    ].filter(Boolean);

    const seedPrompt = contextLines.join('\n');
    const title = params.newTitle?.trim() || `Fork: ${src?.title || params.sourceConversationId.slice(0, 8)}`;

    const created = await this.callConversationService<{ conversation: LsConversation }>(
      'CreateConversation',
      {
        projectId: params.targetProjectId,
        title,
        tags: params.tags ?? ['forked'],
        model: params.model || 'flash',
        prompt: [{ text: seedPrompt }],
      },
    );

    let copiedFiles = 0;
    let brainRewriteResult: RewriteBrainLinksResult = {
      filesUpdated: 0,
      linksUpdated: 0,
      skippedMissing: 0,
    };
    if (params.copyPlansAndScratch && created.conversation?.id) {
      const projectsMap = this.readProjects();
      const oldWorkspacePath = (src ? projectsMap.get(src.projectId)?.workspacePaths?.[0] : '') || '';
      const targetWorkspacePath = projectsMap.get(params.targetProjectId)?.workspacePaths?.[0] || '';
      if (src?.brainPath && fs.existsSync(src.brainPath)) {
        const destDir = path.join(this.paths.brainDir, created.conversation.id);
        copiedFiles += copyBrainNative(src.brainPath, destDir);
        brainRewriteResult = rewriteBrainMarkdownLinks(destDir, {
          oldConvId: params.sourceConversationId,
          newConvId: created.conversation.id,
          oldWorkspacePath,
          targetWorkspacePath,
          backup: false,
        });
      }
      const srcRecDir = path.join(this.paths.recordingsDir, params.sourceConversationId);
      if (fs.existsSync(srcRecDir)) {
        const destRecDir = path.join(this.paths.recordingsDir, created.conversation.id);
        copiedFiles += this.copyDirRecursiveNonSystem(srcRecDir, destRecDir);
      }
    }

    if (
      created.conversation?.id &&
      created.conversation.metadata?.projectId !== params.targetProjectId
    ) {
      this.state?.setReboundProject(created.conversation.id, params.targetProjectId);
    }

    return {
      conversation: created.conversation,
      copiedFiles,
      rewrittenBrainFiles: brainRewriteResult.filesUpdated,
      rewrittenBrainLinks: brainRewriteResult.linksUpdated,
      skippedMissingBrainLinks: brainRewriteResult.skippedMissing,
      seedPromptPreview: seedPrompt.slice(0, 400),
    };
  }

  private isProtectedRootPath(targetPath: string): boolean {
    const resolved = path.resolve(targetPath).toLowerCase();
    const parsed = path.parse(resolved);
    if (resolved === parsed.root.toLowerCase()) return true;
    const protectedSet = new Set(
      [
        os.homedir(),
        this.paths.geminiRoot,
        'G:\\My Drive',
        this.state?.getConfig().projectsRoot,
        this.state?.getConfig().vaultRoot,
        this.state?.getConfig().backupRoot,
      ]
        .filter((p): p is string => Boolean(p))
        .map((p) => path.resolve(p).toLowerCase()),
    );
    return protectedSet.has(resolved);
  }

  createProject(params: {
    name: string;
    folderPath: string;
    createFolderIfMissing?: boolean;
  }): ProjectSummary {
    const cleanName = params.name.trim();
    if (!cleanName) throw new Error('Project name is required.');
    const resolvedFolder = path.resolve(params.folderPath.trim());
    if (!resolvedFolder) throw new Error('Project folderPath is required.');
    if (this.isProtectedRootPath(resolvedFolder)) {
      throw new Error(
        `Cannot create a project pointing directly at protected root folder "${resolvedFolder}". Use a subfolder inside it instead.`,
      );
    }

    if (!fs.existsSync(resolvedFolder)) {
      if (params.createFolderIfMissing !== false) {
        fs.mkdirSync(resolvedFolder, { recursive: true });
      } else {
        throw new Error(`Target folder does not exist: ${resolvedFolder}`);
      }
    } else if (!fs.statSync(resolvedFolder).isDirectory()) {
      throw new Error(`Target path is not a directory: ${resolvedFolder}`);
    }

    const existing = this.readProjects();
    for (const proj of existing.values()) {
      if (
        proj.workspacePaths.some((p) => path.resolve(p).toLowerCase() === resolvedFolder.toLowerCase())
      ) {
        throw new Error(`A project ("${proj.name}") already points to ${resolvedFolder}.`);
      }
    }

    const id = crypto.randomUUID();
    const folderUri = pathToFolderUri(resolvedFolder);
    const projectJson = {
      id,
      name: cleanName,
      projectResources: {
        resources: [{ folderUri }],
      },
      permissionGrants: {
        v2Migrated: true,
      },
      settings: {},
      isWorkspaceOnly: false,
    };

    fs.mkdirSync(this.paths.projectsDir, { recursive: true });
    const targetFile = path.join(this.paths.projectsDir, `${id}.json`);
    const tmpFile = `${targetFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(projectJson, null, 2), 'utf8');
    fs.renameSync(tmpFile, targetFile);

    return {
      id,
      name: cleanName,
      workspacePaths: [resolvedFolder],
      folderUris: [folderUri],
      conversationCount: 0,
      totalBytes: 0,
      isVirtual: false,
    };
  }

  async moveConversationToProject(params: {
    conversationId: string;
    targetProjectId: string;
    mode?: MoveConversationMode;
    archiveOriginal?: boolean;
    copyPlansAndScratch?: boolean;
    newTitle?: string;
  }): Promise<Record<string, unknown>> {
    const projects = this.readProjects();
    const targetProject = projects.get(params.targetProjectId);
    if (!targetProject) {
      throw new Error(`Target project not found: ${params.targetProjectId}`);
    }

    const mode: MoveConversationMode = params.mode ?? 'safe_rehome';
    const { conversations } = await this.listProjectsAndConversations({ includeArchived: true });
    const src = conversations.find((c) => c.id === params.conversationId);
    if (!src) {
      throw new Error(`Conversation not found: ${params.conversationId}`);
    }

    if (mode === 'safe_rehome') {
      const forked = await this.forkConversation({
        sourceConversationId: params.conversationId,
        targetProjectId: params.targetProjectId,
        newTitle: params.newTitle?.trim() || src.title,
        tags: src.tags.filter((t) => t !== 'orphan'),
        copyPlansAndScratch: params.copyPlansAndScratch ?? true,
      });

      if (forked.conversation?.id) {
        this.state?.setReboundProject(forked.conversation.id, params.targetProjectId);
      }

      let archivedOriginal = false;
      let archiveWarning: string | null = null;
      if (params.archiveOriginal !== false && src.source !== 'orphan') {
        try {
          await this.updateConversation(params.conversationId, { archived: true });
          archivedOriginal = true;
        } catch (err) {
          archiveWarning = (err as Error).message;
        }
      }

      return {
        mode: 'safe_rehome',
        sourceConversationId: params.conversationId,
        newConversationId: forked.conversation?.id,
        targetProjectId: params.targetProjectId,
        copiedFiles: forked.copiedFiles,
        archivedOriginal,
        archiveWarning,
      };
    }

    // Advanced SQLite Rebind (updates ALL DBs + raw_summary protobuf + WAL checkpoint)
    const dbCandidates = Array.from(
      new Set([
        src.source === 'antigravity-cli' ? this.paths.cliSummariesDb : this.paths.summariesDb,
        this.paths.summariesDb,
        this.paths.cliSummariesDb,
      ]),
    );
    const updatedDbPaths: string[] = [];
    const backupPaths: string[] = [];
    const workspaceUrisVal =
      targetProject.folderUris.length > 0 ? JSON.stringify(targetProject.folderUris) : '';
    const primaryFolderUri = targetProject.folderUris[0] ?? '';

    for (const dbPath of dbCandidates) {
      if (!fs.existsSync(dbPath)) continue;
      const checkDb = new DatabaseSync(dbPath, { readOnly: true });
      let existingRow: { conversation_id: string; raw_summary?: Uint8Array | null } | undefined;
      try {
        existingRow = checkDb
          .prepare(
            'SELECT conversation_id, raw_summary FROM conversation_summaries WHERE conversation_id = ?',
          )
          .get(params.conversationId) as
          | { conversation_id: string; raw_summary?: Uint8Array | null }
          | undefined;
      } catch {
        // Fallback for test fixtures or legacy tables without raw_summary column
        existingRow = checkDb
          .prepare('SELECT conversation_id FROM conversation_summaries WHERE conversation_id = ?')
          .get(params.conversationId) as { conversation_id: string } | undefined;
      } finally {
        checkDb.close();
      }
      if (!existingRow) continue;

      const backupPath = createSqliteBackup(dbPath);
      backupPaths.push(backupPath);

      let patchedRawSummary: Buffer | null = null;
      if (existingRow.raw_summary && existingRow.raw_summary.length > 0) {
        try {
          patchedRawSummary = patchConversationSummaryProto(existingRow.raw_summary, {
            projectId: params.targetProjectId,
            workspaceUri: primaryFolderUri,
          });
        } catch {
          patchedRawSummary = null;
        }
      }

      const rwDb = new DatabaseSync(dbPath);
      try {
        rwDb.exec('PRAGMA busy_timeout = 3000;');
        rwDb.exec('BEGIN;');
        if (patchedRawSummary) {
          rwDb
            .prepare(
              'UPDATE conversation_summaries SET project_id = ?, workspace_uris = ?, raw_summary = ? WHERE conversation_id = ?',
            )
            .run(params.targetProjectId, workspaceUrisVal, patchedRawSummary, params.conversationId);
        } else {
          rwDb
            .prepare(
              'UPDATE conversation_summaries SET project_id = ?, workspace_uris = ? WHERE conversation_id = ?',
            )
            .run(params.targetProjectId, workspaceUrisVal, params.conversationId);
        }
        rwDb.exec('COMMIT;');
        try {
          rwDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
          // ignore if WAL inactive
        }
      } catch (err) {
        try {
          rwDb.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      } finally {
        rwDb.close();
      }
      updatedDbPaths.push(dbPath);
    }

    if (updatedDbPaths.length === 0) {
      throw new Error(
        `Conversation ${params.conversationId} was not found in conversation_summaries.db; use safe_rehome instead.`,
      );
    }

    const updatedTrajectoryDbs = patchTrajectoryDbFiles(this.paths, [params.conversationId], {
      projectId: params.targetProjectId,
      workspaceUri: primaryFolderUri,
    });

    const updatedHubProto = updateHubSummariesProto(
      path.join(this.paths.antigravityDir, 'agyhub_summaries_proto.pb'),
      new Map([[params.conversationId, { projectId: params.targetProjectId, workspaceUri: primaryFolderUri }]]),
    );

    const sourceWorkspacePath = projects.get(src.projectId)?.workspacePaths?.[0] || '';
    const targetWorkspacePath = targetProject.workspacePaths?.[0] || '';
    const brainRewriteResult =
      src.brainPath &&
      fs.existsSync(src.brainPath) &&
      sourceWorkspacePath &&
      targetWorkspacePath &&
      path.resolve(sourceWorkspacePath).toLowerCase() !== path.resolve(targetWorkspacePath).toLowerCase()
        ? rewriteBrainMarkdownLinks(src.brainPath, {
            oldWorkspacePath: sourceWorkspacePath,
            targetWorkspacePath,
            backup: true,
          })
        : { filesUpdated: 0, linksUpdated: 0, skippedMissing: 0 };

    this.state?.setReboundProject(params.conversationId, params.targetProjectId);

    return {
      mode: 'rebind_sqlite',
      conversationId: params.conversationId,
      targetProjectId: params.targetProjectId,
      dbPath: updatedDbPaths[0],
      updatedDbPaths,
      updatedHubProto,
      rewrittenBrainFiles: brainRewriteResult.filesUpdated,
      rewrittenBrainLinks: brainRewriteResult.linksUpdated,
      skippedMissingBrainLinks: brainRewriteResult.skippedMissing,
      updatedTrajectoryDbs,
      backupPath: backupPaths[0],
      backupPaths,
      note: 'SQLite project_id, workspace_uris, raw_summary, and trajectory_metadata_blob updated (preserving all chat messages). Close/reopen Antigravity if its running Language Server memory still caches the old project.',
    };
  }

  scanUnregisteredProjectFolders(projectsRoot: string): UnregisteredProjectFolder[] {
    const projects = this.readProjects();
    const registeredPaths = new Set<string>();
    for (const proj of projects.values()) {
      for (const wp of proj.workspacePaths) {
        registeredPaths.add(path.resolve(wp).toLowerCase());
      }
    }

    const skipNames = new Set(['projects', 'backups', 'skills', '.git', 'node_modules']);
    const searchRoots = [path.resolve(projectsRoot)];
    const parent = path.dirname(path.resolve(projectsRoot));
    if (
      path.basename(path.resolve(projectsRoot)).toLowerCase() === 'projects' &&
      fs.existsSync(parent)
    ) {
      searchRoots.push(parent);
    }

    const results: UnregisteredProjectFolder[] = [];
    const seen = new Set<string>();

    for (const rootDir of searchRoots) {
      if (!fs.existsSync(rootDir)) continue;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(rootDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
        if (skipNames.has(entry.name.toLowerCase())) continue;
        const fullPath = path.resolve(rootDir, entry.name);
        const key = fullPath.toLowerCase();
        if (seen.has(key) || registeredPaths.has(key)) continue;
        seen.add(key);
        let topCount = 0;
        try {
          topCount = fs.readdirSync(fullPath).length;
        } catch {
          topCount = 0;
        }
        results.push({
          name: entry.name,
          fullPath,
          fileCount: topCount,
        });
      }
    }

    return results.sort((a, b) => a.name.localeCompare(b.name));
  }

  private buildProjectSummaryFromRaw(
    projectId: string,
    rawProj: {
      name?: string;
      sidecar?: unknown;
      projectResources?: { resources?: Array<{ folderUri?: string }> };
    },
  ): ProjectSummary {
    const folderUris = (rawProj.projectResources?.resources ?? [])
      .map((r) => r.folderUri || '')
      .filter(Boolean);
    const workspacePaths = folderUris.map(folderUriToPath).filter(Boolean);
    return {
      id: projectId,
      name: String(rawProj.name || projectId),
      workspacePaths,
      folderUris,
      conversationCount: 0,
      totalBytes: 0,
      isVirtual: workspacePaths.length === 0,
      hasConfigFile: true,
      isSidecar: Boolean(rawProj.sidecar),
    };
  }

  private findResourceIndexByPath(
    resources: Array<{ folderUri?: string }>,
    targetFolderPath?: string,
  ): number {
    if (!targetFolderPath?.trim()) {
      return resources.length > 0 ? 0 : -1;
    }
    const normTarget = path.resolve(targetFolderPath.trim()).toLowerCase();
    for (let i = 0; i < resources.length; i += 1) {
      const uri = resources[i]?.folderUri || '';
      if (!uri) continue;
      if (path.resolve(folderUriToPath(uri)).toLowerCase() === normTarget) {
        return i;
      }
    }
    return -1;
  }

  addProjectFolder(params: {
    projectId: string;
    folderPath: string;
    createFolderIfMissing?: boolean;
    makePrimary?: boolean;
  }): ProjectSummary {
    const projectJsonPath = path.join(this.paths.projectsDir, `${params.projectId}.json`);
    if (!fs.existsSync(projectJsonPath)) {
      throw new Error(`Project config not found: ${projectJsonPath}`);
    }
    const rawProj = JSON.parse(fs.readFileSync(projectJsonPath, 'utf8')) as {
      id?: string;
      name?: string;
      projectResources?: { resources?: Array<{ folderUri?: string }> };
      sidecar?: unknown;
      [key: string]: unknown;
    };

    const existingResources = Array.isArray(rawProj.projectResources?.resources)
      ? [...rawProj.projectResources!.resources!]
      : [];

    if (
      params.projectId === 'outside-of-project' ||
      params.projectId === 'default-cli-project' ||
      (rawProj.sidecar && existingResources.length === 0)
    ) {
      throw new Error(`Cannot add folders to virtual/sidecar project "${params.projectId}".`);
    }

    const rawCandidate = params.folderPath?.trim();
    if (!rawCandidate) {
      throw new Error('Folder path cannot be empty.');
    }
    const candidate = path.resolve(rawCandidate);
    if (this.isProtectedRootPath(candidate)) {
      throw new Error(`Refusing to attach protected root folder: ${candidate}`);
    }

    if (params.createFolderIfMissing) {
      fs.mkdirSync(candidate, { recursive: true });
    } else if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
      throw new Error(`Target folder does not exist or is not a directory: ${candidate}`);
    }

    if (this.findResourceIndexByPath(existingResources, candidate) >= 0) {
      throw new Error(
        `Folder is already attached to project "${rawProj.name || params.projectId}": ${candidate}`,
      );
    }

    const newUri = pathToFolderUri(candidate);
    if (params.makePrimary) {
      existingResources.unshift({ folderUri: newUri });
    } else {
      existingResources.push({ folderUri: newUri });
    }
    rawProj.projectResources = {
      ...(rawProj.projectResources ?? {}),
      resources: existingResources,
    };

    const tmpFile = `${projectJsonPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(rawProj, null, 2), 'utf8');
    fs.renameSync(tmpFile, projectJsonPath);

    const allUris = existingResources.map((r) => r.folderUri || '').filter(Boolean);
    syncProjectWorkspaceUrisInDbs(this.paths, params.projectId, allUris);

    if (this.state) {
      const cfg = this.state.getConfig();
      if (!cfg.workspaceBookmarks.some((b) => path.resolve(b).toLowerCase() === candidate.toLowerCase())) {
        this.state.saveConfig({ workspaceBookmarks: [...cfg.workspaceBookmarks, candidate] });
      }
    }

    return this.buildProjectSummaryFromRaw(params.projectId, rawProj);
  }

  removeProjectFolder(params: { projectId: string; folderPath: string }): ProjectSummary {
    const projectJsonPath = path.join(this.paths.projectsDir, `${params.projectId}.json`);
    if (!fs.existsSync(projectJsonPath)) {
      throw new Error(`Project config not found: ${projectJsonPath}`);
    }
    const rawProj = JSON.parse(fs.readFileSync(projectJsonPath, 'utf8')) as {
      id?: string;
      name?: string;
      projectResources?: { resources?: Array<{ folderUri?: string }> };
      sidecar?: unknown;
      [key: string]: unknown;
    };

    const existingResources = Array.isArray(rawProj.projectResources?.resources)
      ? [...rawProj.projectResources!.resources!]
      : [];

    if (
      params.projectId === 'outside-of-project' ||
      params.projectId === 'default-cli-project' ||
      (rawProj.sidecar && existingResources.length === 0)
    ) {
      throw new Error(`Cannot remove folders from virtual/sidecar project "${params.projectId}".`);
    }

    const rawTarget = params.folderPath?.trim();
    if (!rawTarget) {
      throw new Error('Folder path is required to unlink a folder.');
    }
    const normTarget = path.resolve(rawTarget);
    const matchIdx = this.findResourceIndexByPath(existingResources, normTarget);
    if (matchIdx < 0) {
      throw new Error(
        `Folder "${normTarget}" is not attached to project "${rawProj.name || params.projectId}".`,
      );
    }
    if (existingResources.length <= 1) {
      throw new Error(
        `Cannot unlink the last remaining folder of project "${rawProj.name || params.projectId}". Add another folder first or delete the project instead.`,
      );
    }

    existingResources.splice(matchIdx, 1);
    rawProj.projectResources = {
      ...(rawProj.projectResources ?? {}),
      resources: existingResources,
    };

    const tmpFile = `${projectJsonPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(rawProj, null, 2), 'utf8');
    fs.renameSync(tmpFile, projectJsonPath);

    const remainingUris = existingResources.map((r) => r.folderUri || '').filter(Boolean);
    syncProjectWorkspaceUrisInDbs(this.paths, params.projectId, remainingUris);

    // Only remove workspace bookmark if no other project still references this folder
    const otherProjects = this.readProjects();
    let stillUsedElsewhere = false;
    for (const proj of otherProjects.values()) {
      if (proj.workspacePaths.some((p) => path.resolve(p).toLowerCase() === normTarget.toLowerCase())) {
        stillUsedElsewhere = true;
        break;
      }
    }
    if (!stillUsedElsewhere) {
      this.removeWorkspaceBookmarks([normTarget]);
    }

    return this.buildProjectSummaryFromRaw(params.projectId, rawProj);
  }

  setPrimaryProjectFolder(params: { projectId: string; folderPath: string }): ProjectSummary {
    const projectJsonPath = path.join(this.paths.projectsDir, `${params.projectId}.json`);
    if (!fs.existsSync(projectJsonPath)) {
      throw new Error(`Project config not found: ${projectJsonPath}`);
    }
    const rawProj = JSON.parse(fs.readFileSync(projectJsonPath, 'utf8')) as {
      id?: string;
      name?: string;
      projectResources?: { resources?: Array<{ folderUri?: string }> };
      sidecar?: unknown;
      [key: string]: unknown;
    };

    const existingResources = Array.isArray(rawProj.projectResources?.resources)
      ? [...rawProj.projectResources!.resources!]
      : [];
    const rawTarget = params.folderPath?.trim();
    if (!rawTarget) {
      throw new Error('Folder path is required to set the primary folder.');
    }
    const normTarget = path.resolve(rawTarget);
    const matchIdx = this.findResourceIndexByPath(existingResources, normTarget);
    if (matchIdx < 0) {
      throw new Error(
        `Folder "${normTarget}" is not attached to project "${rawProj.name || params.projectId}".`,
      );
    }

    if (matchIdx > 0) {
      const [chosen] = existingResources.splice(matchIdx, 1);
      existingResources.unshift(chosen);
      rawProj.projectResources = {
        ...(rawProj.projectResources ?? {}),
        resources: existingResources,
      };
      const tmpFile = `${projectJsonPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(rawProj, null, 2), 'utf8');
      fs.renameSync(tmpFile, projectJsonPath);

      const reorderedUris = existingResources.map((r) => r.folderUri || '').filter(Boolean);
      syncProjectWorkspaceUrisInDbs(this.paths, params.projectId, reorderedUris);
    }

    return this.buildProjectSummaryFromRaw(params.projectId, rawProj);
  }

  renameOrUpdateProject(params: {
    projectId: string;
    name?: string;
    folderPath?: string;
    sourceFolderPath?: string;
    renameFolderOnDisk?: boolean;
    rebindPathOnly?: boolean;
  }): ProjectSummary {
    const projectJsonPath = path.join(this.paths.projectsDir, `${params.projectId}.json`);
    if (!fs.existsSync(projectJsonPath)) {
      throw new Error(`Project config not found: ${projectJsonPath}`);
    }
    const rawProj = JSON.parse(fs.readFileSync(projectJsonPath, 'utf8')) as {
      id?: string;
      name?: string;
      projectResources?: { resources?: Array<{ folderUri?: string }> };
      sidecar?: unknown;
      [key: string]: unknown;
    };

    const existingResources = Array.isArray(rawProj.projectResources?.resources)
      ? [...rawProj.projectResources!.resources!]
      : [];
    const targetIdx = this.findResourceIndexByPath(existingResources, params.sourceFolderPath);
    if (params.sourceFolderPath?.trim() && targetIdx < 0) {
      throw new Error(
        `Source folder "${params.sourceFolderPath.trim()}" is not attached to project "${rawProj.name || params.projectId}".`,
      );
    }
    const oldUri = targetIdx >= 0 ? existingResources[targetIdx]?.folderUri || '' : '';
    const oldPath = oldUri ? path.resolve(folderUriToPath(oldUri)) : '';

    if (
      params.projectId === 'outside-of-project' ||
      params.projectId === 'default-cli-project' ||
      (rawProj.sidecar && existingResources.length === 0)
    ) {
      throw new Error(`Cannot rename or edit virtual/sidecar project "${params.projectId}".`);
    }

    if (params.name !== undefined) {
      const cleanName = params.name.trim();
      if (!cleanName) throw new Error('Project name cannot be empty.');
      rawProj.name = cleanName;
    }

    let finalFolder = oldPath;
    let finalUri = oldUri;

    const rawCandidate = params.folderPath?.trim();
    const wantsPathChange = Boolean(
      rawCandidate && (params.renameFolderOnDisk || params.rebindPathOnly),
    );

    if (wantsPathChange && rawCandidate) {
      const candidate = path.resolve(rawCandidate);
      if (this.isProtectedRootPath(candidate)) {
        throw new Error(`Refusing to bind project to protected root folder: ${candidate}`);
      }

      const exactChanged = !oldPath || candidate !== oldPath;
      const caseOnly = Boolean(oldPath && candidate.toLowerCase() === oldPath.toLowerCase());

      // Prevent colliding with another folder already attached to this project
      const otherConflictIdx = existingResources.findIndex((r, idx) => {
        if (idx === targetIdx || !r?.folderUri) return false;
        return path.resolve(folderUriToPath(r.folderUri)).toLowerCase() === candidate.toLowerCase();
      });
      if (otherConflictIdx >= 0) {
        throw new Error(`Folder "${candidate}" is already attached to this project.`);
      }

      if (params.renameFolderOnDisk && oldPath && exactChanged) {
        if (!fs.existsSync(oldPath)) {
          throw new Error(`Source project folder does not exist on disk: ${oldPath}`);
        }
        const srcStat = fs.lstatSync(oldPath);
        if (srcStat.isSymbolicLink() || !srcStat.isDirectory()) {
          throw new Error(`Source project path is a symlink or non-directory: ${oldPath}`);
        }
        if (!caseOnly && (isPathInside(oldPath, candidate) || isPathInside(candidate, oldPath))) {
          throw new Error('Renamed project folder cannot be nested inside the original folder.');
        }
        if (!caseOnly && fs.existsSync(candidate)) {
          throw new Error(`Target folder already exists on disk: ${candidate}`);
        }

        // Guard against active running sessions in this project before renaming workspace folder
        for (const dbPath of [this.paths.summariesDb, this.paths.cliSummariesDb]) {
          if (!fs.existsSync(dbPath)) continue;
          try {
            const ro = new DatabaseSync(dbPath, { readOnly: true });
            const runningRow = ro
              .prepare(
                "SELECT COUNT(*) as cnt FROM conversation_summaries WHERE project_id = ? AND status = 'RUN_STATE_RUNNING'",
              )
              .get(params.projectId) as { cnt?: number } | undefined;
            ro.close();
            if (runningRow && Number(runningRow.cnt || 0) > 0) {
              throw new Error(
                `Project "${rawProj.name || params.projectId}" has an active RUN_STATE_RUNNING conversation; stop it before renaming the workspace folder.`,
              );
            }
          } catch (err) {
            if (err instanceof Error && err.message.includes('RUN_STATE_RUNNING')) {
              throw err;
            }
          }
        }

        fs.mkdirSync(path.dirname(candidate), { recursive: true });
        try {
          if (caseOnly && process.platform === 'win32') {
            const tmpPath = `${oldPath}.__renametmp_${process.pid}_${Date.now()}`;
            fs.renameSync(oldPath, tmpPath);
            fs.renameSync(tmpPath, candidate);
          } else {
            fs.renameSync(oldPath, candidate);
          }
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === 'EXDEV') {
            throw new Error(`CROSS_VOLUME_RENAME: Cross-drive move required from ${oldPath} to ${candidate}.`);
          }
          if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
            throw new Error(
              `Folder is locked/open in another process (${code}). Close any workspace window or terminal using "${oldPath}" and retry, or uncheck folder rename to change only the display name.`,
            );
          }
          throw err;
        }
      } else if (params.rebindPathOnly) {
        if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
          throw new Error(`Target folder does not exist or is not a directory: ${candidate}`);
        }
      }

      if (exactChanged) {
        finalFolder = candidate;
        finalUri = pathToFolderUri(candidate);
        if (targetIdx >= 0 && existingResources[targetIdx]) {
          existingResources[targetIdx] = { ...existingResources[targetIdx], folderUri: finalUri };
        } else {
          existingResources.push({ folderUri: finalUri });
        }
        rawProj.projectResources = {
          ...(rawProj.projectResources ?? {}),
          resources: existingResources,
        };

        const allUris = existingResources.map((r) => r.folderUri || '').filter(Boolean);
        // Sync workspace_uris (preserving all folders), binary raw_summary protobuf, and per-conversation trajectory DBs
        syncProjectWorkspaceUrisInDbs(this.paths, params.projectId, allUris);
        if (oldPath) {
          syncSidecarPathsForProject(this.paths, params.projectId, oldPath, finalFolder);
          const projConvIds = collectProjectConversationIds(this.paths, params.projectId);
          if (projConvIds.length > 0) {
            patchConversationStepBlobs(
              this.paths,
              [{ oldPath, newPath: finalFolder }],
              { conversationIds: projConvIds, backup: true },
            );
            for (const cid of projConvIds) {
              for (const bRoot of [this.paths.brainDir, this.paths.cliBrainDir]) {
                const cBrain = path.join(bRoot, cid);
                if (fs.existsSync(cBrain)) {
                  rewriteBrainMarkdownLinks(cBrain, {
                    oldWorkspacePath: oldPath,
                    targetWorkspacePath: finalFolder,
                    backup: true,
                  });
                }
              }
            }
          }
        }

        if (this.state) {
          const cfg = this.state.getConfig();
          const updatedBookmarks = cfg.workspaceBookmarks.map((b) =>
            oldPath && path.resolve(b).toLowerCase() === oldPath.toLowerCase() ? finalFolder : b,
          );
          if (
            !updatedBookmarks.some((b) => path.resolve(b).toLowerCase() === finalFolder.toLowerCase())
          ) {
            updatedBookmarks.push(finalFolder);
          }
          this.state.saveConfig({ workspaceBookmarks: updatedBookmarks });

          if (oldPath) {
            for (const link of this.state.getLinksIndex()) {
              if (link.scope !== 'workspace') continue;
              if (
                path.resolve(link.scopePath).toLowerCase() === oldPath.toLowerCase() ||
                isPathInside(oldPath, link.linkPath)
              ) {
                const relLink = path.relative(oldPath, link.linkPath);
                const nextLinkPath = path.join(finalFolder, relLink);
                const relScope = path.relative(oldPath, link.scopePath);
                const nextScopePath = relScope ? path.join(finalFolder, relScope) : finalFolder;
                this.state.removeLinkRecord(link.linkPath);
                this.state.upsertLinkRecord({
                  ...link,
                  scopePath: nextScopePath,
                  linkPath: nextLinkPath,
                });
              }
            }
          }
        }
      }
    }

    const tmpFile = `${projectJsonPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(rawProj, null, 2), 'utf8');
    fs.renameSync(tmpFile, projectJsonPath);

    return this.buildProjectSummaryFromRaw(params.projectId, rawProj);
  }

  private isDeletableGarbageStub(c: ConversationEntry): boolean {
    return (
      Boolean(c.isGhost || c.isGarbageStub) &&
      c.source !== 'orphan' &&
      c.totalBytes === 0 &&
      c.runState !== 'RUN_STATE_RUNNING'
    );
  }

  private removeProjectRegistration(
    projectId: string,
    opts: {
      confirmName?: string;
      conversationCount: number;
      folderDeleteMode: 'none' | 'any_non_protected' | 'empty_only';
    },
  ): {
    deletedProjectId: string;
    deletedName: string;
    deletedFolderPath: string | null;
    skippedNonEmptyFolderPath: string | null;
    removedWorkspacePath: string | null;
    removedWorkspacePaths: string[];
  } {
    const projectJsonPath = path.join(this.paths.projectsDir, `${projectId}.json`);
    if (!fs.existsSync(projectJsonPath)) {
      throw new Error(`Project config not found: ${projectJsonPath}`);
    }
    const rawProj = JSON.parse(fs.readFileSync(projectJsonPath, 'utf8')) as RawProjectFile;

    const allWorkspacePaths = (rawProj.projectResources?.resources ?? [])
      .map((r) => (r.folderUri ? path.resolve(folderUriToPath(r.folderUri)) : ''))
      .filter(Boolean);
    const workspacePath = allWorkspacePaths[0] ?? null;

    const isBuiltInId =
      projectId === 'outside-of-project' ||
      projectId === 'default-cli-project' ||
      projectId === 'orphan-brain-folders';
    if (
      rawProj.sidecar ||
      projectId === 'orphan-brain-folders' ||
      (isBuiltInId && !workspacePath)
    ) {
      throw new Error(`Cannot delete built-in or sidecar project "${projectId}".`);
    }

    const projName = String(rawProj.name || projectId);
    if (opts.confirmName !== undefined && opts.confirmName.trim() !== projName) {
      throw new Error(
        `Project delete confirmation mismatch: expected "${projName}", received "${opts.confirmName}".`,
      );
    }

    if (opts.conversationCount > 0) {
      throw new Error(
        `Cannot delete project "${projName}": it still has ${opts.conversationCount} conversation(s). Move or delete them first.`,
      );
    }

    let deletedFolderPath: string | null = null;
    let skippedNonEmptyFolderPath: string | null = null;
    if (opts.folderDeleteMode !== 'none' && workspacePath) {
      if (allWorkspacePaths.length > 1) {
        if (opts.folderDeleteMode === 'any_non_protected') {
          throw new Error(
            `Refusing to delete folders from disk for multi-folder project "${projName}" (${allWorkspacePaths.length} folders attached). Unlink extra folders first or uncheck disk deletion.`,
          );
        }
        skippedNonEmptyFolderPath = workspacePath;
      } else if (this.isProtectedRootPath(workspacePath)) {
        if (opts.folderDeleteMode === 'any_non_protected') {
          throw new Error(
            `Refusing to delete protected root folder from disk: ${workspacePath}. Project will not be removed.`,
          );
        }
        skippedNonEmptyFolderPath = workspacePath;
      } else if (fs.existsSync(workspacePath)) {
        if (
          opts.folderDeleteMode === 'empty_only' &&
          fs.readdirSync(workspacePath).length > 0
        ) {
          skippedNonEmptyFolderPath = workspacePath;
        } else {
          fs.rmSync(workspacePath, { recursive: true, force: true });
          deletedFolderPath = workspacePath;
        }
      }
    }

    fs.unlinkSync(projectJsonPath);

    return {
      deletedProjectId: projectId,
      deletedName: projName,
      deletedFolderPath,
      skippedNonEmptyFolderPath,
      removedWorkspacePath: workspacePath,
      removedWorkspacePaths: allWorkspacePaths,
    };
  }

  private removeWorkspaceBookmarks(workspacePaths: string[]): void {
    if (!this.state || workspacePaths.length === 0) return;
    // Preserve bookmarks still referenced by remaining registered projects
    const stillUsed = new Set<string>();
    for (const proj of this.readProjects().values()) {
      for (const wp of proj.workspacePaths) {
        stillUsed.add(path.resolve(wp).toLowerCase());
      }
    }
    const removeSet = new Set(
      workspacePaths
        .map((p) => path.resolve(p).toLowerCase())
        .filter((p) => !stillUsed.has(p)),
    );
    if (removeSet.size === 0) return;
    const cfg = this.state.getConfig();
    const filtered = cfg.workspaceBookmarks.filter(
      (b) => !removeSet.has(path.resolve(b).toLowerCase()),
    );
    if (filtered.length !== cfg.workspaceBookmarks.length) {
      this.state.saveConfig({ workspaceBookmarks: filtered });
    }
  }

  async deleteProject(params: {
    projectId: string;
    confirmName?: string;
    deleteFolderFromDisk?: boolean;
  }): Promise<{
    deletedProjectId: string;
    deletedName: string;
    deletedFolderPath: string | null;
    cleanedGarbageCount?: number;
  }> {
    const { conversations } = await this.listProjectsAndConversations({
      projectId: params.projectId,
      includeArchived: true,
    });
    const garbageIds = conversations
      .filter((c) => this.isDeletableGarbageStub(c))
      .map((c) => c.id);
    const nonGarbageCount = conversations.length - garbageIds.length;
    const res = this.removeProjectRegistration(params.projectId, {
      confirmName: params.confirmName,
      conversationCount: nonGarbageCount,
      folderDeleteMode: params.deleteFolderFromDisk ? 'any_non_protected' : 'none',
    });
    if (garbageIds.length > 0) {
      this.deleteLocalConversationData(garbageIds);
    }
    if (res.removedWorkspacePaths.length > 0) {
      this.removeWorkspaceBookmarks(res.removedWorkspacePaths);
    }
    return {
      deletedProjectId: res.deletedProjectId,
      deletedName: res.deletedName,
      deletedFolderPath: res.deletedFolderPath,
      cleanedGarbageCount: garbageIds.length,
    };
  }

  async deleteEmptyProjects(params: {
    projectIds: string[];
    deleteEmptyFoldersFromDisk?: boolean;
  }): Promise<DeleteEmptyProjectsResult> {
    const uniqueIds = Array.from(new Set(params.projectIds.filter(Boolean)));
    const { conversations } = await this.listProjectsAndConversations({
      includeArchived: true,
    });
    const nonGarbageByProject = new Map<string, number>();
    const garbageIdsByProject = new Map<string, string[]>();
    for (const conv of conversations) {
      if (this.isDeletableGarbageStub(conv)) {
        const list = garbageIdsByProject.get(conv.projectId) ?? [];
        list.push(conv.id);
        garbageIdsByProject.set(conv.projectId, list);
      } else {
        nonGarbageByProject.set(
          conv.projectId,
          (nonGarbageByProject.get(conv.projectId) ?? 0) + 1,
        );
      }
    }

    const deleted: DeleteEmptyProjectsResult['deleted'] = [];
    const skippedNonEmptyFolders: DeleteEmptyProjectsResult['skippedNonEmptyFolders'] = [];
    const errors: DeleteEmptyProjectsResult['errors'] = [];
    const removedWorkspacePaths: string[] = [];
    const garbageIdsToClean: string[] = [];

    for (const projectId of uniqueIds) {
      try {
        const res = this.removeProjectRegistration(projectId, {
          conversationCount: nonGarbageByProject.get(projectId) ?? 0,
          folderDeleteMode: params.deleteEmptyFoldersFromDisk ? 'empty_only' : 'none',
        });
        deleted.push({
          projectId: res.deletedProjectId,
          name: res.deletedName,
          deletedFolderPath: res.deletedFolderPath,
        });
        const stubIds = garbageIdsByProject.get(projectId);
        if (stubIds?.length) {
          garbageIdsToClean.push(...stubIds);
        }
        if (res.skippedNonEmptyFolderPath) {
          skippedNonEmptyFolders.push({
            projectId: res.deletedProjectId,
            name: res.deletedName,
            folderPath: res.skippedNonEmptyFolderPath,
          });
        }
        if (res.removedWorkspacePaths.length > 0) {
          removedWorkspacePaths.push(...res.removedWorkspacePaths);
        }
      } catch (err) {
        errors.push({
          projectId,
          error: (err as Error).message,
        });
      }
    }

    const uniqueGarbageIds = Array.from(new Set(garbageIdsToClean));
    if (uniqueGarbageIds.length > 0) {
      this.deleteLocalConversationData(uniqueGarbageIds);
    }
    this.removeWorkspaceBookmarks(removedWorkspacePaths);
    return {
      deleted,
      skippedNonEmptyFolders,
      errors,
      cleanedGarbageCount: uniqueGarbageIds.length,
    };
  }

  scanGarbage(precomputedConversations?: ConversationEntry[]): GarbageReport {
    const conversations =
      precomputedConversations ?? [];

    const ghostIds = Array.from(
      new Set(
        conversations
          .filter(
            (c) =>
              (c.isGhost || c.isGarbageStub) &&
              c.source !== 'orphan' &&
              c.totalBytes === 0 &&
              c.runState !== 'RUN_STATE_RUNNING',
          )
          .map((c) => c.id),
      ),
    );
    const ghostSet = new Set(ghostIds);
    const deletedSet = new Set(this.state?.getDeletedConversations() ?? []);

    const protoPath = path.join(this.paths.antigravityDir, 'agyhub_summaries_proto.pb');
    const protoCacheHits = countProtoCacheHits(protoPath, ghostSet);

    const activeNonGhostIds = new Set(
      conversations
        .filter((c) => !c.isGhost && !c.isGarbageStub)
        .map((c) => c.id),
    );

    const deadLocks: string[] = [];
    const presenceDir = path.join(this.paths.antigravityDir, 'presence');
    if (fs.existsSync(presenceDir)) {
      for (const entry of fs.readdirSync(presenceDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.lock')) continue;
        const lockId = entry.name.slice(0, -'.lock'.length);
        if (ghostSet.has(lockId) || deletedSet.has(lockId) || !activeNonGhostIds.has(lockId)) {
          deadLocks.push(path.join(presenceDir, entry.name));
        }
      }
    }

    const staleBackups: string[] = [];
    let staleBackupBytes = 0;
    const backupDirs = [
      this.paths.antigravityDir,
      this.paths.cliDir,
      this.paths.conversationsDir,
      this.paths.cliConversationsDir,
    ];
    for (const dir of backupDirs) {
      if (!fs.existsSync(dir)) continue;
      const groups = new Map<string, string[]>();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const idx = entry.name.indexOf('.bak-');
        if (idx <= 0) continue;
        const baseKey = entry.name.slice(0, idx);
        const list = groups.get(baseKey) ?? [];
        list.push(entry.name);
        groups.set(baseKey, list);
      }
      for (const names of groups.values()) {
        names.sort((a, b) => b.localeCompare(a));
        for (const stale of names.slice(3)) {
          const full = path.join(dir, stale);
          try {
            staleBackupBytes += fs.statSync(full).size;
            staleBackups.push(full);
          } catch {
            // ignore
          }
        }
      }
    }

    const orphanEntries = conversations.filter((c) => c.source === 'orphan');
    const orphanIds = Array.from(new Set(orphanEntries.map((c) => c.id)));
    const orphanBytes = orphanEntries.reduce((sum, c) => sum + c.totalBytes, 0);

    return {
      ghostIds,
      protoCacheHits,
      deadLocks,
      staleBackups,
      staleBackupBytes,
      orphanIds,
      orphanBytes,
    };
  }

  async cleanGarbage(options?: {
    cleanGhosts?: boolean;
    cleanLocks?: boolean;
    cleanBackups?: boolean;
    cleanOrphans?: boolean;
  }): Promise<CleanGarbageResult> {
    const cleanGhosts = options?.cleanGhosts ?? true;
    const cleanLocks = options?.cleanLocks ?? true;
    const cleanBackups = options?.cleanBackups ?? true;
    const cleanOrphans = options?.cleanOrphans ?? false;

    const { conversations } = await this.listProjectsAndConversations({ includeArchived: true });
    const report = this.scanGarbage(conversations);

    let removedGhostIds: string[] = [];
    let protoCacheEntriesRemoved = 0;
    let removedLocks = 0;
    let removedBackups = 0;
    let removedOrphans: string[] = [];
    let bytesFreed = 0;

    if (cleanGhosts && report.ghostIds.length > 0) {
      this.deleteLocalConversationData(report.ghostIds);
      removedGhostIds = report.ghostIds;
      protoCacheEntriesRemoved = report.protoCacheHits;
    }

    if (cleanLocks) {
      for (const lockPath of report.deadLocks) {
        if (!fs.existsSync(lockPath)) continue;
        try {
          const sz = fs.statSync(lockPath).size;
          fs.rmSync(lockPath, { force: true });
          bytesFreed += sz;
          removedLocks += 1;
        } catch {
          // ignore locked presence file
        }
      }
    }

    if (cleanBackups) {
      for (const bakPath of report.staleBackups) {
        if (!fs.existsSync(bakPath)) continue;
        try {
          const sz = fs.statSync(bakPath).size;
          fs.unlinkSync(bakPath);
          bytesFreed += sz;
          removedBackups += 1;
        } catch {
          // ignore
        }
      }
    }

    if (cleanOrphans && report.orphanIds.length > 0) {
      this.deleteLocalConversationData(report.orphanIds);
      removedOrphans = report.orphanIds;
      bytesFreed += report.orphanBytes;
    }

    return {
      removedGhostIds,
      protoCacheEntriesRemoved,
      removedLocks,
      removedBackups,
      removedOrphans,
      bytesFreed,
    };
  }
}
