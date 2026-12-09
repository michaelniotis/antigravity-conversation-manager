import fs from 'node:fs';
import path from 'node:path';
import type {
  ConversationEntry,
  ProjectSummary,
  ScheduledTaskEntry,
  ScheduledTaskRun,
  UpdateScheduledTaskInput,
} from '../../shared/types.js';
import {
  createSqliteBackup,
  folderUriToPath,
  type GeminiPaths,
  isPathInside,
  pathToFolderUri,
} from '../paths.js';

interface SidecarJsonShape {
  builtin?: string;
  args?: string[];
  restart_policy?: string;
  display_name?: string;
  description?: string;
  agent_permissions?: {
    workspace_uris?: string[];
    access_grants?: string[];
  };
  [key: string]: unknown;
}

interface GlobalConfigSidecarState {
  enabled?: boolean;
  projectId?: string;
  resolvedPermissions?: {
    accessGrants?: string[];
    workspaceUris?: string[];
  };
  [key: string]: unknown;
}

interface GlobalConfigShape {
  sidecars?: Record<string, GlobalConfigSidecarState>;
  [key: string]: unknown;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function writeJsonAtomicWithBackup(filePath: string, data: unknown): void {
  if (fs.existsSync(filePath)) {
    createSqliteBackup(filePath, 3);
  } else {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

export function parseScheduleArgs(args: string[]): {
  cronSchedule: string;
  cronExpression: string;
  cronTz: string;
  reuseConversation: boolean;
  prompt: string;
} {
  const cronSchedule = (args[0] ?? '').trim();
  let cronTz = '';
  let cronExpression = cronSchedule;
  const tzMatch = cronSchedule.match(/^(?:CRON_TZ|TZ)=(\S+)\s+(.+)$/);
  if (tzMatch) {
    cronTz = tzMatch[1];
    cronExpression = tzMatch[2].trim();
  }

  const reuseConversation = args.includes('--reuse-conversation');
  const dashIdx = args.indexOf('--');
  const prompt =
    dashIdx >= 0 && dashIdx + 1 < args.length
      ? args.slice(dashIdx + 1).join(' ')
      : args.length > 0 && args[args.length - 1] !== 'new-conversation'
        ? args[args.length - 1]
        : '';

  return { cronSchedule, cronExpression, cronTz, reuseConversation, prompt };
}

export function buildScheduleArgs(opts: {
  cronSchedule: string;
  reuseConversation: boolean;
  prompt: string;
}): string[] {
  const sched = opts.cronSchedule.trim();
  if (!sched) throw new Error('Cron schedule cannot be empty.');
  const core = sched.replace(/^(?:CRON_TZ|TZ)=\S+\s+/, '').trim();
  if (core.split(/\s+/).length !== 5) {
    throw new Error(`Invalid 5-field cron expression: "${sched}"`);
  }
  const args = [sched];
  if (opts.reuseConversation) {
    args.push('--reuse-conversation');
  }
  args.push('agentapi', 'new-conversation', '--', opts.prompt);
  return args;
}

function replacePathStrings(text: string, oldPath: string, newPath: string): string {
  const oldNorm = path.resolve(oldPath);
  const newNorm = path.resolve(newPath);
  if (!oldNorm || !newNorm || oldNorm.toLowerCase() === newNorm.toLowerCase()) return text;

  const oldFwd = oldNorm.replace(/\\/g, '/');
  const newFwd = newNorm.replace(/\\/g, '/');
  const oldUri = pathToFolderUri(oldNorm);
  const newUri = pathToFolderUri(newNorm);

  let next = text;
  // Replace raw file:/// URI forms (both encoded and unencoded drive colon)
  const uriVariants = Array.from(
    new Set([
      oldUri,
      `file:///${oldFwd}`,
      `file:///${oldFwd.replace(/^([a-zA-Z]):/, (_, d: string) => `${d.toLowerCase()}:`)}`,
      `file:///${encodeURI(oldFwd)}`,
    ]),
  );
  for (const uv of uriVariants) {
    next = next.replace(new RegExp(escapeRegExp(uv), 'gi'), newUri);
  }

  // Replace Windows & forward-slash filesystem paths
  const winPat = oldNorm.split(/[\\/]+/).map(escapeRegExp).join('\\\\+');
  next = next.replace(new RegExp(winPat, 'gi'), () => newNorm);
  next = next.replace(new RegExp(escapeRegExp(oldFwd), 'gi'), () => newFwd);
  return next;
}

function extractPathsFromText(text: string): string[] {
  const found: string[] = [];
  const winMatches = text.match(/[a-zA-Z]:\\(?:[^\\/:*?"<>|\r\n`']+\\)*[^\\/:*?"<>|\r\n`'\s.,;:)]+/g) ?? [];
  for (const m of winMatches) {
    found.push(path.resolve(m));
  }
  return found;
}

function readGlobalConfig(configPath: string): GlobalConfigShape {
  if (!fs.existsSync(configPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf8')) as GlobalConfigShape;
  } catch {
    return {};
  }
}

function readProjectConfigs(projectsDir: string): Map<string, { filePath: string; json: Record<string, unknown> }> {
  const map = new Map<string, { filePath: string; json: Record<string, unknown> }>();
  if (!fs.existsSync(projectsDir)) return map;
  for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const fp = path.join(projectsDir, entry.name);
    try {
      const json = JSON.parse(fs.readFileSync(fp, 'utf8')) as Record<string, unknown>;
      const id = String(json.id || entry.name.replace(/\.json$/i, ''));
      map.set(id, { filePath: fp, json });
    } catch {
      // ignore invalid project JSON
    }
  }
  return map;
}

/**
 * Rewrites oldPath -> newPath inside any scheduled sidecar linked to `projectId`
 * (used automatically during project rename/migrate and 1-click "Sync Paths to Project").
 */
export function syncSidecarPathsForProject(
  paths: GeminiPaths,
  projectId: string,
  oldPath: string,
  newPath: string,
): { updatedSidecars: string[] } {
  const updatedSidecars: string[] = [];
  if (!oldPath || !newPath || path.resolve(oldPath).toLowerCase() === path.resolve(newPath).toLowerCase()) {
    return { updatedSidecars };
  }

  const sidecarsDir = path.join(paths.configDir, 'sidecars');
  if (!fs.existsSync(sidecarsDir)) return { updatedSidecars };

  const configPath = path.join(paths.configDir, 'config.json');
  const globalCfg = readGlobalConfig(configPath);
  const projectConfigs = readProjectConfigs(paths.projectsDir);
  const linkedSidecarId = String(
    (projectConfigs.get(projectId)?.json.sidecar as { sidecarId?: string } | undefined)?.sidecarId || '',
  );

  let configDirty = false;
  for (const [sid, state] of Object.entries(globalCfg.sidecars ?? {})) {
    const matchesProject = state?.projectId === projectId || (linkedSidecarId && sid === linkedSidecarId);
    if (!matchesProject) continue;

    const sidecarJsonPath = path.join(sidecarsDir, sid, 'sidecar.json');
    if (fs.existsSync(sidecarJsonPath)) {
      try {
        const sc = JSON.parse(fs.readFileSync(sidecarJsonPath, 'utf8')) as SidecarJsonShape;
        if (sc.builtin === 'schedule') {
          let scDirty = false;
          if (Array.isArray(sc.args)) {
            const nextArgs = sc.args.map((a) => replacePathStrings(a, oldPath, newPath));
            if (JSON.stringify(nextArgs) !== JSON.stringify(sc.args)) {
              sc.args = nextArgs;
              scDirty = true;
            }
          }
          if (sc.agent_permissions?.workspace_uris) {
            const nextUris = sc.agent_permissions.workspace_uris.map((u) =>
              replacePathStrings(u, oldPath, newPath),
            );
            if (JSON.stringify(nextUris) !== JSON.stringify(sc.agent_permissions.workspace_uris)) {
              sc.agent_permissions.workspace_uris = nextUris;
              scDirty = true;
            }
          }
          if (sc.agent_permissions?.access_grants) {
            const nextGrants = sc.agent_permissions.access_grants.map((g) =>
              replacePathStrings(g, oldPath, newPath),
            );
            if (JSON.stringify(nextGrants) !== JSON.stringify(sc.agent_permissions.access_grants)) {
              sc.agent_permissions.access_grants = nextGrants;
              scDirty = true;
            }
          }
          if (scDirty) {
            writeJsonAtomicWithBackup(sidecarJsonPath, sc);
            updatedSidecars.push(sid);
          }
        }
      } catch {
        // ignore malformed sidecar
      }
    }

    if (state.resolvedPermissions) {
      const nextUris = (state.resolvedPermissions.workspaceUris ?? []).map((u) =>
        replacePathStrings(u, oldPath, newPath),
      );
      const nextGrants = (state.resolvedPermissions.accessGrants ?? []).map((g) =>
        replacePathStrings(g, oldPath, newPath),
      );
      if (
        JSON.stringify(nextUris) !== JSON.stringify(state.resolvedPermissions.workspaceUris ?? []) ||
        JSON.stringify(nextGrants) !== JSON.stringify(state.resolvedPermissions.accessGrants ?? [])
      ) {
        state.resolvedPermissions.workspaceUris = nextUris;
        state.resolvedPermissions.accessGrants = nextGrants;
        configDirty = true;
      }
    }
  }

  if (configDirty) {
    writeJsonAtomicWithBackup(configPath, globalCfg);
  }

  return { updatedSidecars };
}

export class ScheduledTasksService {
  constructor(private readonly paths: GeminiPaths) {}

  private readSidecarRuns(
    sidecarId: string,
    convTitleMap: Map<string, string>,
  ): { spawnedIds: string[]; recentRuns: ScheduledTaskRun[]; lastRunAt: string | null } {
    const eventsDir = path.join(this.paths.antigravityDir, 'sidecar_data', sidecarId, 'events');
    if (!fs.existsSync(eventsDir)) {
      return { spawnedIds: [], recentRuns: [], lastRunAt: null };
    }
    const files = fs
      .readdirSync(eventsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.json'))
      .map((e) => e.name)
      .sort()
      .reverse();

    const spawnedSet = new Set<string>();
    const recentRuns: ScheduledTaskRun[] = [];
    let lastRunAt: string | null = null;

    for (const file of files) {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(eventsDir, file), 'utf8')) as {
          timestampMs?: string | number;
          error?: string;
          payload?: { newConversation?: { conversationId?: string } };
        };
        const cid = raw.payload?.newConversation?.conversationId?.trim().toLowerCase();
        const ms = Number(raw.timestampMs);
        const iso = Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : '';
        if (!lastRunAt && iso) lastRunAt = iso;
        if (cid) {
          spawnedSet.add(cid);
          if (recentRuns.length < 25) {
            recentRuns.push({
              timestampIso: iso,
              conversationId: cid,
              title: convTitleMap.get(cid),
              ...(raw.error ? { error: raw.error } : {}),
            });
          }
        }
      } catch {
        // ignore malformed event file
      }
    }

    return { spawnedIds: Array.from(spawnedSet), recentRuns, lastRunAt };
  }

  private readNextExecutionText(sidecarId: string): string | null {
    const logPath = path.join(this.paths.antigravityDir, 'sidecar_data', sidecarId, 'logs', 'sidecar.log');
    if (!fs.existsSync(logPath)) return null;
    try {
      const stat = fs.statSync(logPath);
      const tailLen = Math.min(stat.size, 8192);
      const buf = Buffer.alloc(tailLen);
      const fd = fs.openSync(logPath, 'r');
      try {
        fs.readSync(fd, buf, 0, tailLen, stat.size - tailLen);
      } finally {
        fs.closeSync(fd);
      }
      const lines = buf.toString('utf8').split(/\r?\n/).reverse();
      for (const line of lines) {
        const m = line.match(/Next execution scheduled\s+(.+)$/i);
        if (m) return m[1].trim();
      }
    } catch {
      // ignore log read failures
    }
    return null;
  }

  listScheduledTasks(
    projects: ProjectSummary[],
    conversations: ConversationEntry[],
  ): ScheduledTaskEntry[] {
    const sidecarsDir = path.join(this.paths.configDir, 'sidecars');
    if (!fs.existsSync(sidecarsDir)) return [];

    const configPath = path.join(this.paths.configDir, 'config.json');
    const globalCfg = readGlobalConfig(configPath);
    const projectMap = new Map(projects.map((p) => [p.id, p]));
    const projectConfigs = readProjectConfigs(this.paths.projectsDir);
    const convTitleMap = new Map(conversations.map((c) => [c.id.toLowerCase(), c.title]));

    const entries: ScheduledTaskEntry[] = [];
    for (const dirEnt of fs.readdirSync(sidecarsDir, { withFileTypes: true })) {
      if (!dirEnt.isDirectory()) continue;
      const sidecarId = dirEnt.name;
      const sidecarJsonPath = path.join(sidecarsDir, sidecarId, 'sidecar.json');
      if (!fs.existsSync(sidecarJsonPath)) continue;

      let sc: SidecarJsonShape;
      try {
        sc = JSON.parse(fs.readFileSync(sidecarJsonPath, 'utf8')) as SidecarJsonShape;
      } catch {
        continue;
      }
      if (sc.builtin !== 'schedule') continue;

      const parsedArgs = parseScheduleArgs(Array.isArray(sc.args) ? sc.args : []);
      const cfgState = globalCfg.sidecars?.[sidecarId];

      let projectId: string | null = cfgState?.projectId || null;
      if (!projectId) {
        for (const [pid, pc] of projectConfigs.entries()) {
          const scBind = pc.json.sidecar as { sidecarId?: string } | undefined;
          if (scBind?.sidecarId === sidecarId) {
            projectId = pid;
            break;
          }
        }
      }

      const linkedProject = projectId ? projectMap.get(projectId) ?? null : null;
      const projectWorkspacePath = linkedProject?.workspacePaths?.[0] ?? null;
      const workspaceUris = Array.isArray(sc.agent_permissions?.workspace_uris)
        ? sc.agent_permissions.workspace_uris
        : [];
      const accessGrants = Array.isArray(sc.agent_permissions?.access_grants)
        ? sc.agent_permissions.access_grants
        : [];

      const legacyPathDetails: string[] = [];
      if (projectWorkspacePath) {
        for (const uri of workspaceUris) {
          const disk = folderUriToPath(uri);
          if (disk && path.resolve(disk).toLowerCase() !== path.resolve(projectWorkspacePath).toLowerCase()) {
            legacyPathDetails.push(`workspace_uri -> ${disk}`);
          }
        }
        for (const pStr of extractPathsFromText(parsedArgs.prompt)) {
          if (!isPathInside(projectWorkspacePath, pStr) && !fs.existsSync(pStr)) {
            legacyPathDetails.push(`prompt path missing -> ${pStr}`);
          } else if (
            !isPathInside(projectWorkspacePath, pStr) &&
            pStr.toLowerCase().includes(path.basename(projectWorkspacePath).toLowerCase())
          ) {
            legacyPathDetails.push(`prompt path outside project -> ${pStr}`);
          }
        }
        for (const g of accessGrants) {
          for (const pStr of extractPathsFromText(g)) {
            if (
              !isPathInside(projectWorkspacePath, pStr) &&
              pStr.toLowerCase().includes(path.basename(projectWorkspacePath).toLowerCase())
            ) {
              legacyPathDetails.push(`grant path outside project -> ${pStr}`);
            }
          }
        }
      }

      const runs = this.readSidecarRuns(sidecarId, convTitleMap);
      const nextExecutionText = this.readNextExecutionText(sidecarId);

      entries.push({
        sidecarId,
        sidecarJsonPath,
        displayName: sc.display_name || sidecarId,
        description: sc.description || '',
        enabled: Boolean(cfgState?.enabled),
        restartPolicy: sc.restart_policy || 'always',
        cronSchedule: parsedArgs.cronSchedule,
        cronExpression: parsedArgs.cronExpression,
        cronTz: parsedArgs.cronTz,
        reuseConversation: parsedArgs.reuseConversation,
        prompt: parsedArgs.prompt,
        workspaceUris,
        accessGrants,
        projectId,
        projectName: linkedProject?.name ?? null,
        projectWorkspacePath,
        hasLegacyPathMismatch: legacyPathDetails.length > 0,
        legacyPathDetails: Array.from(new Set(legacyPathDetails)),
        nextExecutionText,
        lastRunAt: runs.lastRunAt,
        spawnedConversationIds: runs.spawnedIds,
        recentRuns: runs.recentRuns,
      });
    }

    return entries.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  annotateProjectsAndConversations(
    projects: ProjectSummary[],
    conversations: ConversationEntry[],
    tasks: ScheduledTaskEntry[],
  ): void {
    const taskByProject = new Map<string, ScheduledTaskEntry>();
    const taskByConv = new Map<string, ScheduledTaskEntry>();

    for (const t of tasks) {
      if (t.projectId) taskByProject.set(t.projectId, t);
      for (const cid of t.spawnedConversationIds) {
        taskByConv.set(cid.toLowerCase(), t);
      }
    }

    for (const p of projects) {
      const t = taskByProject.get(p.id);
      if (t) {
        p.scheduledSidecarId = t.sidecarId;
        p.scheduledCron = t.cronSchedule;
        p.scheduledEnabled = t.enabled;
      }
    }

    for (const c of conversations) {
      const t = taskByConv.get(c.id.toLowerCase());
      if (t) {
        c.scheduledSidecarId = t.sidecarId;
        c.scheduledCron = t.cronSchedule;
        c.scheduledEnabled = t.enabled;
      }
    }
  }

  updateScheduledTask(
    input: UpdateScheduledTaskInput,
    projects: ProjectSummary[],
    conversations: ConversationEntry[],
  ): ScheduledTaskEntry {
    const sidecarsDir = path.join(this.paths.configDir, 'sidecars');
    const sidecarJsonPath = path.join(sidecarsDir, input.sidecarId, 'sidecar.json');
    if (!fs.existsSync(sidecarJsonPath)) {
      throw new Error(`Scheduled sidecar not found: ${input.sidecarId}`);
    }

    const sc = JSON.parse(fs.readFileSync(sidecarJsonPath, 'utf8')) as SidecarJsonShape;
    if (sc.builtin !== 'schedule') {
      throw new Error(`Sidecar "${input.sidecarId}" is not a scheduled automation (builtin=${String(sc.builtin)}).`);
    }

    const curParsed = parseScheduleArgs(Array.isArray(sc.args) ? sc.args : []);
    const nextCron = input.cronSchedule !== undefined ? input.cronSchedule.trim() : curParsed.cronSchedule;
    const nextReuse =
      input.reuseConversation !== undefined ? input.reuseConversation : curParsed.reuseConversation;
    let nextPrompt = input.prompt !== undefined ? input.prompt : curParsed.prompt;

    if (input.displayName !== undefined) sc.display_name = input.displayName.trim() || input.sidecarId;
    if (input.description !== undefined) sc.description = input.description;

    let nextWorkspaceUris =
      input.workspaceUris !== undefined
        ? input.workspaceUris.map((u) => u.trim()).filter(Boolean)
        : [...(sc.agent_permissions?.workspace_uris ?? [])];
    let nextAccessGrants =
      input.accessGrants !== undefined
        ? input.accessGrants.map((g) => g.trim()).filter(Boolean)
        : [...(sc.agent_permissions?.access_grants ?? [])];

    const configPath = path.join(this.paths.configDir, 'config.json');
    const globalCfg = readGlobalConfig(configPath);
    if (!globalCfg.sidecars) globalCfg.sidecars = {};
    const curState: GlobalConfigSidecarState = globalCfg.sidecars[input.sidecarId] ?? {
      enabled: false,
      schemaVersion: 1,
    };

    const projectConfigs = readProjectConfigs(this.paths.projectsDir);
    const targetProjectId =
      input.projectId !== undefined ? input.projectId : (curState.projectId ?? null);

    // Sync project.json sidecar bindings when projectId is specified
    if (input.projectId !== undefined) {
      if (
        curState.projectId &&
        curState.projectId !== targetProjectId &&
        projectConfigs.has(curState.projectId)
      ) {
        const oldPc = projectConfigs.get(curState.projectId)!;
        if ((oldPc.json.sidecar as { sidecarId?: string } | undefined)?.sidecarId === input.sidecarId) {
          delete oldPc.json.sidecar;
          writeJsonAtomicWithBackup(oldPc.filePath, oldPc.json);
        }
      }
      if (targetProjectId && projectConfigs.has(targetProjectId)) {
        const newPc = projectConfigs.get(targetProjectId)!;
        if ((newPc.json.sidecar as { sidecarId?: string } | undefined)?.sidecarId !== input.sidecarId) {
          newPc.json.sidecar = { sidecarId: input.sidecarId };
          writeJsonAtomicWithBackup(newPc.filePath, newPc.json);
        }
      }
      if (targetProjectId) curState.projectId = targetProjectId;
      else delete curState.projectId;
    }

    // 1-click "Sync Paths to Project"
    if (input.syncPathsToProject && targetProjectId) {
      const targetProject = projects.find((p) => p.id === targetProjectId);
      const targetWs = targetProject?.workspacePaths?.[0];
      if (!targetWs) {
        throw new Error(`Linked project "${targetProjectId}" has no workspace path on disk.`);
      }
      const oldCandidates = new Set<string>();
      for (const u of nextWorkspaceUris) {
        const d = folderUriToPath(u);
        if (d && path.resolve(d).toLowerCase() !== path.resolve(targetWs).toLowerCase()) {
          oldCandidates.add(path.resolve(d));
        }
      }
      const targetBase = path.basename(targetWs).toLowerCase();
      for (const text of [nextPrompt, ...nextAccessGrants]) {
        for (const pStr of extractPathsFromText(text)) {
          if (!isPathInside(targetWs, pStr)) {
            const parts = pStr.split(/[\\/]+/);
            const idx = parts.findIndex((seg) => seg.toLowerCase() === targetBase);
            if (idx >= 0) {
              oldCandidates.add(parts.slice(0, idx + 1).join(path.sep));
            }
          }
        }
      }
      for (const oldRoot of oldCandidates) {
        nextPrompt = replacePathStrings(nextPrompt, oldRoot, targetWs);
        nextWorkspaceUris = nextWorkspaceUris.map((u) => replacePathStrings(u, oldRoot, targetWs));
        nextAccessGrants = nextAccessGrants.map((g) => replacePathStrings(g, oldRoot, targetWs));
      }
      const canonicalUri = pathToFolderUri(targetWs);
      if (!nextWorkspaceUris.includes(canonicalUri)) {
        nextWorkspaceUris = [canonicalUri];
      }
    }

    sc.args = buildScheduleArgs({
      cronSchedule: nextCron,
      reuseConversation: nextReuse,
      prompt: nextPrompt,
    });
    sc.agent_permissions = {
      ...(sc.agent_permissions ?? {}),
      workspace_uris: nextWorkspaceUris,
      access_grants: nextAccessGrants,
    };
    writeJsonAtomicWithBackup(sidecarJsonPath, sc);

    if (input.enabled !== undefined) {
      curState.enabled = input.enabled;
    }
    curState.resolvedPermissions = {
      ...(curState.resolvedPermissions ?? {}),
      workspaceUris: nextWorkspaceUris,
      accessGrants: nextAccessGrants,
    };
    globalCfg.sidecars[input.sidecarId] = curState;
    writeJsonAtomicWithBackup(configPath, globalCfg);

    const refreshed = this.listScheduledTasks(projects, conversations);
    const updated = refreshed.find((t) => t.sidecarId === input.sidecarId);
    if (!updated) throw new Error(`Failed to reload updated scheduled task: ${input.sidecarId}`);
    return updated;
  }
}
