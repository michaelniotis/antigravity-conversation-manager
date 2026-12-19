import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import {
  APP_VERSION,
  type CustomDirectoryStatus,
  type DirectoryUsage,
  type OpenManagerPayload,
  type PluginConfig,
  type StorageOverview,
  type TabId,
} from '../shared/types.js';
import {
  getAutoDetectedDirectoryPreset,
  getDriveUsages,
  getGeminiPaths,
  getGenericDirectoryPreset,
  safeDirSize,
  slugifyProjectName,
} from './paths.js';
import { PluginStateStore } from './state.js';
import { ProjectsConversationsService } from './services/projectsConversations.js';
import { VaultSymlinksService } from './services/vaultSymlinks.js';
import { ArtifactOrganizerService } from './services/artifactOrganizer.js';
import { ProjectMigratorService } from './services/projectMigrator.js';
import { BackupManagerService } from './services/backupManager.js';
import { FolderTreeService } from './services/folderTree.js';
import { ScheduledTasksService } from './services/scheduledTasks.js';
import { TokenMetricsService } from './services/tokenMetrics.js';
import { ProjectArtifactsService } from './services/projectArtifacts.js';
import { LinkRewriterService } from './services/linkRewriter.js';
import { LlmExporterService } from './services/llmExporter.js';

export const APP_URI = 'ui://conversation-manager/app.html';

declare const __EMBEDDED_APP_HTML_GZ__: string | undefined;

let cachedEmbeddedHtml: string | null = null;

export interface ServerOptions {
  geminiRoot?: string;
  dataDir?: string;
  appHtmlPath?: string;
}

function readAppHtmlContent(explicit?: string): string {
  if (explicit && fs.existsSync(explicit)) {
    return fs.readFileSync(explicit, 'utf8');
  }
  const envHtml = process.env.CONVERSATION_MANAGER_APP_HTML || process.env.STORAGE_MANAGER_APP_HTML;
  if (envHtml && fs.existsSync(envHtml)) {
    return fs.readFileSync(envHtml, 'utf8');
  }
  if (typeof __EMBEDDED_APP_HTML_GZ__ === 'string' && __EMBEDDED_APP_HTML_GZ__.length > 0) {
    if (cachedEmbeddedHtml === null) {
      cachedEmbeddedHtml = zlib
        .gunzipSync(Buffer.from(__EMBEDDED_APP_HTML_GZ__, 'base64'))
        .toString('utf8');
    }
    return cachedEmbeddedHtml;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, 'app.html'),
    path.join(here, 'index.html'),
    path.resolve(here, '..', '..', 'dist', 'index.html'),
    path.resolve(here, '..', '..', 'dist', 'app.html'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return fs.readFileSync(c, 'utf8');
    }
  }
  throw new Error(`Bundled MCP App HTML not found at ${candidates[0]}`);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(1)} ${units[idx]}`;
}

export function createStorageManagerServer(options: ServerOptions = {}) {
  const state = new PluginStateStore(options.dataDir);
  const initialConfig = state.getConfig();
  const paths = getGeminiPaths(options.geminiRoot ?? initialConfig.geminiRoot);
  const syncPathsFromConfig = (cfg: PluginConfig) => {
    if (!options.geminiRoot) {
      Object.assign(paths, getGeminiPaths(cfg.geminiRoot));
    }
  };
  const projectsService = new ProjectsConversationsService(paths, state);
  const vaultService = new VaultSymlinksService(paths, state);
  const artifactService = new ArtifactOrganizerService(paths, state);
  const migratorService = new ProjectMigratorService(paths, state, projectsService);
  const backupService = new BackupManagerService(paths, state, projectsService);
  const folderTreeService = new FolderTreeService(paths, state, projectsService);
  const scheduledService = new ScheduledTasksService(paths);
  const tokenMetricsService = new TokenMetricsService(paths, state);
  const projectArtifactsService = new ProjectArtifactsService(paths, state);
  const linkRewriterService = new LinkRewriterService(paths);
  const llmExporterService = new LlmExporterService(projectsService);

  const server = new McpServer({
    name: 'conversation-manager',
    version: APP_VERSION,
  });

  async function buildOverview(
    projectsCount: number,
    conversations: Awaited<ReturnType<ProjectsConversationsService['listProjectsAndConversations']>>['conversations'],
    precomputed?: {
      vaultOverview?: Awaited<ReturnType<VaultSymlinksService['getOverview']>>;
      backups?: ReturnType<BackupManagerService['getBackupsWithStatus']>;
    },
  ): Promise<StorageOverview> {
    const config = state.getConfig();
    const lsInfo = projectsService.getLsConnectionInfo();
    const drives = await getDriveUsages();

    const dirSpecs: Array<{ key: string; label: string; dirPath: string }> = [
      { key: 'brain', label: 'GUI Brain (brain/)', dirPath: paths.brainDir },
      { key: 'recordings', label: 'Browser Recordings', dirPath: paths.recordingsDir },
      { key: 'conversations', label: 'Conversation DBs', dirPath: paths.conversationsDir },
      { key: 'cli', label: 'Antigravity CLI Data', dirPath: paths.cliDir },
      { key: 'plugins', label: 'User Plugins', dirPath: paths.pluginsDir },
      { key: 'vault', label: 'Skill Vault Library', dirPath: config.vaultRoot },
    ];

    const customDirectoryStatuses: CustomDirectoryStatus[] = config.customDirectories.map((cd) => {
      const exists = fs.existsSync(cd.path);
      const info = exists ? safeDirSize(cd.path) : { bytes: 0, fileCount: 0 };
      return {
        ...cd,
        exists,
        bytes: info.bytes,
        fileCount: info.fileCount,
      };
    });

    const directories: DirectoryUsage[] = [
      ...dirSpecs.map((spec) => {
        const exists = fs.existsSync(spec.dirPath);
        const info = exists ? safeDirSize(spec.dirPath) : { bytes: 0, fileCount: 0 };
        return {
          key: spec.key,
          label: spec.label,
          path: spec.dirPath,
          bytes: info.bytes,
          itemCount: info.fileCount,
          exists,
        };
      }),
      ...customDirectoryStatuses
        .filter((cd) => cd.scanOnDashboard)
        .map((cd) => ({
          key: `custom:${cd.id}`,
          label: `${cd.label} (${cd.role})`,
          path: cd.path,
          bytes: cd.bytes,
          itemCount: cd.fileCount,
          exists: cd.exists,
        })),
    ];

    const totalGeminiTrackedBytes = directories
      .filter((d) => d.key !== 'vault' && !d.key.startsWith('custom:'))
      .reduce((sum, d) => sum + d.bytes, 0);

    const manifest = state.getArchiveManifest();
    const vaultOverview = precomputed?.vaultOverview ?? (await vaultService.getOverview());
    const activeJunctionCount =
      vaultOverview.globalSkills.filter((s) => s.kind === 'vault_junction').length +
      vaultOverview.workspaceSkills.filter((s) => s.kind === 'vault_junction').length;

    const heaviestConversations = [...conversations]
      .sort((a, b) => b.totalBytes - a.totalBytes)
      .slice(0, 10);
    const backups = precomputed?.backups ?? backupService.getBackupsWithStatus();
    const garbageReport = projectsService.scanGarbage(conversations);

    return {
      generatedAt: new Date().toISOString(),
      geminiRoot: paths.geminiRoot,
      config,
      lsConnected: lsInfo.connected,
      lsStatusMessage: lsInfo.message,
      drives,
      directories,
      customDirectoryStatuses,
      genericDefaults: getGenericDirectoryPreset(),
      autoDetectedDefaults: getAutoDetectedDirectoryPreset(),
      totalGeminiTrackedBytes,
      projectCount: projectsCount,
      conversationCount: conversations.length,
      archivedManifestCount: manifest.length,
      archivedManifestBytes: manifest.reduce((s, r) => s + r.bytes, 0),
      vaultSkillsCount: vaultOverview.vaultSkills.length,
      activeJunctionCount,
      backupCount: backups.length,
      backupTotalBytes: backups.reduce((s, b) => s + b.bytes, 0),
      heaviestConversations,
      garbageReport,
    };
  }

  async function buildOpenPayload(params?: {
    tab?: TabId;
    projectId?: string;
    conversationId?: string;
    workspacePath?: string;
  }): Promise<OpenManagerPayload> {
    const { projects, conversations } = await projectsService.listProjectsAndConversations({
      includeArchived: true,
    });
    const scheduledTasks = scheduledService.listScheduledTasks(projects, conversations);
    scheduledService.annotateProjectsAndConversations(projects, conversations, scheduledTasks);
    await tokenMetricsService.ensureLivePricing();
    const tokenOverview = tokenMetricsService.getOverview(projects, conversations, {
      workspacePath: params?.workspacePath,
    });
    tokenMetricsService.annotateProjectsAndConversations(projects, conversations, tokenOverview);
    const vaultOverview = await vaultService.getOverview(params?.workspacePath);
    const backups = backupService.getBackupsWithStatus();
    const overview = await buildOverview(projects.length, conversations, {
      vaultOverview,
      backups,
    });
    const artifacts = artifactService.scanArtifacts(conversations, {
      conversationId: params?.conversationId,
      projectId: params?.projectId,
    });
    const archiveManifest = artifactService.getManifestWithStatus();
    const unregisteredFolders = projectsService.scanUnregisteredProjectFolders(
      state.getConfig().projectsRoot,
    );

    const artifactsSorted = [...artifacts].sort((a, b) => b.bytes - a.bytes);

    return {
      initialTab: params?.tab ?? 'dashboard',
      selectedProjectId: params?.projectId,
      selectedConversationId: params?.conversationId,
      overview,
      projects,
      conversations,
      vaultOverview,
      artifacts: artifactsSorted.slice(0, 250),
      archiveManifest,
      backups,
      unregisteredFolders,
      scheduledTasks,
      tokenOverview,
    };
  }

  // Register UI HTML Resource
  registerAppResource(
    server,
    'Conversation Manager UI',
    APP_URI,
    {
      description: 'Interactive Dashboard and Manager UI for Antigravity storage, projects, skills vault, and artifacts.',
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => {
      const html = readAppHtmlContent(options.appHtmlPath);
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      };
    },
  );

  // 1. Primary Entrypoint Tool (aux_pane + global)
  registerAppTool(
    server,
    'open_storage_manager',
    {
      title: 'Conversation Manager',
      description:
        'Open the Conversation Manager Dashboard (projects/conversations, Skill Vault junctions, and brain artifact organizer).',
      inputSchema: {
        tab: z
          .enum(['dashboard', 'projects', 'tokens', 'vault', 'artifacts', 'trees', 'scheduled', 'config'])
          .optional(),
        projectId: z.string().optional(),
        conversationId: z.string().optional(),
        workspacePath: z.string().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Conversation Manager' },
            { type: 'global', title: 'Conversation Manager' },
          ],
        },
      },
    },
    async (args) => {
      const payload = await buildOpenPayload(args ?? {});
      return {
        content: [
          {
            type: 'text',
            text: `Conversation Manager ready: ${payload.overview.projectCount} projects, ${payload.overview.conversationCount} conversations (${formatBytes(payload.overview.totalGeminiTrackedBytes)} tracked in ~/.gemini), ${payload.overview.vaultSkillsCount} Vault skills, ${payload.overview.archivedManifestCount} archived artifacts.`,
          },
        ],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  // 2. Model + App: Storage overview
  registerAppTool(
    server,
    'scan_storage_overview',
    {
      title: 'Scan Antigravity Storage Overview',
      description:
        'Scan disk usage across ~/.gemini/ (brain, browser_recordings, conversations, antigravity-cli) and local HDD drives.',
      inputSchema: {},
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async () => {
      const payload = await buildOpenPayload({ tab: 'dashboard' });
      const lines = payload.overview.directories.map(
        (d) => `- ${d.label}: ${formatBytes(d.bytes)} (${d.itemCount} files)`,
      );
      return {
        content: [
          {
            type: 'text',
            text: `Antigravity Storage Overview (${formatBytes(payload.overview.totalGeminiTrackedBytes)} in ~/.gemini):\n${lines.join('\n')}`,
          },
        ],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  // 3. Model + App: List Projects & Conversations
  registerAppTool(
    server,
    'list_projects_conversations',
    {
      title: 'List Projects & Conversations',
      description:
        'Group Antigravity GUI and CLI conversations by project/workspace path with disk sizes and metadata.',
      inputSchema: {
        projectId: z.string().optional(),
        source: z.enum(['antigravity', 'antigravity-cli', 'orphan']).optional(),
        includeArchived: z.boolean().optional(),
        query: z.string().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const result = await projectsService.listProjectsAndConversations(args);
      const summaryLines = result.conversations
        .slice(0, 15)
        .map(
          (c) =>
            `- [${c.projectName}] ${c.title} (${c.id.slice(0, 8)}, ${c.source}, ${formatBytes(c.totalBytes)})`,
        );
      return {
        content: [
          {
            type: 'text',
            text: `Found ${result.conversations.length} conversations across ${result.projects.length} projects.\n${summaryLines.join('\n')}`,
          },
        ],
        structuredContent: {
          initialTab: 'projects',
          selectedProjectId: args.projectId,
          ...result,
        },
      };
    },
  );

  // 4. Model + App: Link Vault Skill via NTFS Junction
  registerAppTool(
    server,
    'link_vault_skill',
    {
      title: 'Link Skill from Skill Vault',
      description:
        'Create a validated NTFS Junction/symlink from the Skill Vault library into ~/.gemini/config/skills/ (global) or <workspace>/.agents/skills/ (workspace).',
      inputSchema: {
        skillName: z.string(),
        scope: z.enum(['global', 'workspace']).default('global'),
        workspacePath: z.string().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const linked = vaultService.linkSkill(args);
      const vaultOverview = await vaultService.getOverview(args.workspacePath);
      return {
        content: [
          {
            type: 'text',
            text: `Linked skill "${linked.name}" (${linked.scope}) at ${linked.fullPath} -> ${linked.targetPath}`,
          },
        ],
        structuredContent: {
          initialTab: 'vault',
          linked,
          vaultOverview,
        },
      };
    },
  );

  // 5. Model + App: Archive Conversation Artifacts
  registerAppTool(
    server,
    'archive_artifacts',
    {
      title: 'Archive Conversation Artifacts to Skill Vault',
      description:
        'Archive plans, scripts, screenshots, or browser recordings for a conversation into <vaultRoot>/artifacts/<project>/<date>/<conversationId>/.',
      inputSchema: {
        conversationId: z.string(),
        categories: z.array(z.enum(['plan', 'script', 'screenshot', 'recording', 'upload'])).optional(),
        mode: z.enum(['move_index', 'copy_only', 'move_symlink']).optional(),
        allowActiveConversation: z.boolean().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const { conversations } = await projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const all = artifactService.scanArtifacts(conversations, {
        conversationId: args.conversationId,
      });
      const allowedCats: Set<string> | null = args.categories ? new Set(args.categories) : null;
      const selected = all.filter((item) => !item.isProtected && (!allowedCats || allowedCats.has(item.category)));
      const res = artifactService.archiveArtifacts(selected, {
        mode: args.mode,
        allowActiveConversation: args.allowActiveConversation,
      });
      return {
        content: [
          {
            type: 'text',
            text: `Archived ${res.archived.length} artifact(s) (${formatBytes(res.bytesFreed)} freed on C:).${res.warnings.length ? ` Warnings: ${res.warnings.join('; ')}` : ''}`,
          },
        ],
        structuredContent: {
          initialTab: 'artifacts',
          selectedConversationId: args.conversationId,
          ...res,
        },
      };
    },
  );

  registerAppTool(
    server,
    'create_project',
    {
      title: 'Create New Antigravity Project',
      description:
        'Create a new project folder on disk (defaulting under projectsRoot) and register its UUID JSON in ~/.gemini/config/projects/.',
      inputSchema: {
        name: z.string(),
        folderPath: z.string().optional(),
        createFolderIfMissing: z.boolean().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const cfg = state.getConfig();
      const rawFolder = args.folderPath?.trim();
      const resolvedFolder = rawFolder
        ? path.isAbsolute(rawFolder)
          ? rawFolder
          : path.join(cfg.projectsRoot, rawFolder)
        : path.join(cfg.projectsRoot, slugifyProjectName(args.name));
      const created = projectsService.createProject({
        name: args.name,
        folderPath: resolvedFolder,
        createFolderIfMissing: args.createFolderIfMissing,
      });
      const bookmarks = new Set(cfg.workspaceBookmarks);
      if (created.workspacePaths[0]) bookmarks.add(created.workspacePaths[0]);
      state.saveConfig({ workspaceBookmarks: Array.from(bookmarks) });
      return {
        content: [
          {
            type: 'text',
            text: `Created project "${created.name}" (${created.id}) -> ${created.workspacePaths[0]}`,
          },
        ],
        structuredContent: {
          initialTab: 'projects',
          selectedProjectId: created.id,
          createdProject: created,
        },
      };
    },
  );

  registerAppTool(
    server,
    'move_conversation_to_project',
    {
      title: 'Move Conversation to Project',
      description:
        'Move an Out-of-Scope or existing conversation into a target project via safe_rehome or rebind_sqlite.',
      inputSchema: {
        conversationId: z.string(),
        targetProjectId: z.string(),
        mode: z.enum(['safe_rehome', 'rebind_sqlite']).optional(),
        archiveOriginal: z.boolean().optional(),
        copyPlansAndScratch: z.boolean().optional(),
        newTitle: z.string().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const result = await projectsService.moveConversationToProject(args);
      return {
        content: [
          {
            type: 'text',
            text: `Moved conversation ${args.conversationId} to project ${args.targetProjectId} (${result.mode}).`,
          },
        ],
        structuredContent: {
          initialTab: 'projects',
          selectedProjectId: args.targetProjectId,
          moveResult: result,
        },
      };
    },
  );

  registerAppTool(
    server,
    'migrate_project_folder',
    {
      title: 'Migrate Project Workspace Folder',
      description:
        'Migrate a project folder intact (.git, .agents, hidden files, NTFS junctions) to a specific target folder and update ~/.gemini/config/projects/<id>.json.',
      inputSchema: {
        projectId: z.string(),
        targetFolderPath: z.string(),
        sourceFolderPath: z.string().optional(),
        sourceMode: z.enum(['keep_source', 'delete_source', 'leave_junction']).optional(),
        newName: z.string().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const result = await migratorService.migrateProjectFolder(args);
      return {
        content: [
          {
            type: 'text',
            text: `Migrated project "${result.projectName}" (${result.filesCopied} files, ${formatBytes(result.bytesCopied)}, ${result.junctionsRecreated} junctions) from ${result.sourcePath} -> ${result.targetPath} (${result.sourceMode}).${result.cleanupWarning ? ` Warning: ${result.cleanupWarning}` : ''}`,
          },
        ],
        structuredContent: {
          initialTab: 'projects',
          selectedProjectId: args.projectId,
          migrationResult: result,
        },
      };
    },
  );

  registerAppTool(
    server,
    'backup_storage_item',
    {
      title: 'Backup Conversation or Project (.zip / .tar.gz)',
      description:
        'Create a compressed .zip or .tar.gz backup of a complete conversation or project into the configured Backups folder.',
      inputSchema: {
        kind: z.enum(['conversation', 'project']),
        targetId: z.string(),
        format: z.enum(['zip', 'tar.gz']).optional(),
        includeWorkspace: z.boolean().optional(),
        excludeHeavyBuildDirs: z.boolean().optional(),
        outputDir: z.string().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const record =
        args.kind === 'conversation'
          ? await backupService.backupConversation({
              conversationId: args.targetId,
              format: args.format,
              outputDir: args.outputDir,
            })
          : await backupService.backupProject({
              projectId: args.targetId,
              format: args.format,
              includeWorkspace: args.includeWorkspace,
              excludeHeavyBuildDirs: args.excludeHeavyBuildDirs,
              outputDir: args.outputDir,
            });
      return {
        content: [
          {
            type: 'text',
            text: `Created ${record.format} backup for ${record.kind} "${record.targetName}" (${formatBytes(record.bytes)}, ${record.itemCount} files) at ${record.archivePath}`,
          },
        ],
        structuredContent: {
          initialTab: 'projects',
          backupRecord: record,
        },
      };
    },
  );

  registerAppTool(
    server,
    'rename_update_project',
    {
      title: 'Rename or Edit Project (with Folder Rename & Migration)',
      description:
        'Rename a project in ~/.gemini/config/projects/ and optionally rename or migrate its workspace folder on disk (syncing SQLite & protobuf blobs).',
      inputSchema: {
        projectId: z.string(),
        name: z.string().optional(),
        sourceFolderPath: z.string().optional(),
        targetFolderPath: z.string().optional(),
        pathChangeMode: z.enum(['rename', 'migrate', 'rebind_only']).optional(),
        sourceMode: z.enum(['keep_source', 'delete_source', 'leave_junction']).optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const currentProj = projectsService.readProjects().get(args.projectId);
      if (!currentProj) {
        throw new Error(`Project not found: ${args.projectId}`);
      }
      const matchedSource = args.sourceFolderPath?.trim()
        ? currentProj.workspacePaths.find(
            (p) => path.resolve(p).toLowerCase() === path.resolve(args.sourceFolderPath!.trim()).toLowerCase(),
          )
        : currentProj.workspacePaths[0];
      if (args.sourceFolderPath?.trim() && !matchedSource) {
        throw new Error(
          `Source folder "${args.sourceFolderPath.trim()}" is not attached to project "${currentProj.name}".`,
        );
      }
      const currentPath = matchedSource ? path.resolve(matchedSource) : '';
      const targetPath = args.targetFolderPath?.trim()
        ? path.resolve(args.targetFolderPath.trim())
        : '';
      const exactPathChanged = Boolean(targetPath && targetPath !== currentPath);
      const caseInsensitiveChanged = Boolean(
        targetPath && targetPath.toLowerCase() !== currentPath.toLowerCase(),
      );
      const requestedMode = args.pathChangeMode ?? 'rename';

      if (exactPathChanged && requestedMode === 'rename') {
        try {
          const updated = projectsService.renameOrUpdateProject({
            projectId: args.projectId,
            name: args.name,
            sourceFolderPath: matchedSource,
            folderPath: targetPath,
            renameFolderOnDisk: true,
          });
          return {
            content: [
              {
                type: 'text',
                text: `Renamed project "${updated.name}" and workspace folder to ${targetPath}.`,
              },
            ],
            structuredContent: {
              initialTab: 'projects',
              selectedProjectId: args.projectId,
              updatedProject: updated,
            },
          };
        } catch (err) {
          if (!(err instanceof Error) || !err.message.startsWith('CROSS_VOLUME_RENAME:')) {
            throw err;
          }
          // Fall back cleanly to verified cross-drive migration + source delete
          const migResult = await migratorService.migrateProjectFolder({
            projectId: args.projectId,
            sourceFolderPath: matchedSource,
            targetFolderPath: targetPath,
            sourceMode: 'delete_source',
            newName: args.name,
          });
          return {
            content: [
              {
                type: 'text',
                text: `Renamed "${migResult.projectName}" across volumes (${migResult.filesCopied} files) to ${migResult.targetPath}.${migResult.cleanupWarning ? ` Warning: ${migResult.cleanupWarning}` : ''}`,
              },
            ],
            structuredContent: {
              initialTab: 'projects',
              selectedProjectId: args.projectId,
              migrationResult: migResult,
            },
          };
        }
      }

      if (caseInsensitiveChanged && requestedMode === 'migrate') {
        const migResult = await migratorService.migrateProjectFolder({
          projectId: args.projectId,
          sourceFolderPath: matchedSource,
          targetFolderPath: targetPath,
          sourceMode: args.sourceMode ?? 'keep_source',
          newName: args.name,
        });
        return {
          content: [
            {
              type: 'text',
              text: `Updated "${migResult.projectName}" and migrated folder (${migResult.filesCopied} files) to ${migResult.targetPath}.${migResult.cleanupWarning ? ` Warning: ${migResult.cleanupWarning}` : ''}`,
            },
          ],
          structuredContent: {
            initialTab: 'projects',
            selectedProjectId: args.projectId,
            migrationResult: migResult,
          },
        };
      }

      const updated = projectsService.renameOrUpdateProject({
        projectId: args.projectId,
        name: args.name,
        sourceFolderPath: matchedSource,
        folderPath: exactPathChanged ? targetPath : undefined,
        rebindPathOnly: exactPathChanged && requestedMode === 'rebind_only',
      });
      return {
        content: [
          {
            type: 'text',
            text: `Updated project "${updated.name}" (${updated.workspacePaths[0] || updated.id}).`,
          },
        ],
        structuredContent: {
          initialTab: 'projects',
          selectedProjectId: args.projectId,
          updatedProject: updated,
        },
      };
    },
  );

  registerAppTool(
    server,
    'clean_garbage',
    {
      title: 'Clean Garbage (Ghost Stubs, Proto Cache & Stale Files)',
      description:
        'Scan or clean dead 0 B ghost/subagent conversation stubs (SQLite + agyhub_summaries_proto.pb), dead presence locks, stale .bak snapshots, and optional orphan brain folders.',
      inputSchema: {
        dryRun: z.boolean().optional(),
        cleanGhosts: z.boolean().optional(),
        cleanLocks: z.boolean().optional(),
        cleanBackups: z.boolean().optional(),
        cleanOrphans: z.boolean().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      if (args.dryRun) {
        const { conversations } = await projectsService.listProjectsAndConversations({
          includeArchived: true,
        });
        const report = projectsService.scanGarbage(conversations);
        return {
          content: [
            {
              type: 'text',
              text: `Garbage scan: ${report.ghostIds.length} ghost stubs (${report.protoCacheHits} in proto cache), ${report.deadLocks.length} dead locks, ${report.staleBackups.length} stale backups (${formatBytes(report.staleBackupBytes)}), ${report.orphanIds.length} orphan brains (${formatBytes(report.orphanBytes)}).`,
            },
          ],
          structuredContent: { dryRun: true, garbageReport: report },
        };
      }
      const cleanResult = await projectsService.cleanGarbage({
        cleanGhosts: args.cleanGhosts ?? true,
        cleanLocks: args.cleanLocks ?? true,
        cleanBackups: args.cleanBackups ?? true,
        cleanOrphans: args.cleanOrphans ?? false,
      });
      return {
        content: [
          {
            type: 'text',
            text: `Cleaned ${cleanResult.removedGhostIds.length} ghost stubs (${cleanResult.protoCacheEntriesRemoved} proto entries), ${cleanResult.removedLocks} locks, ${cleanResult.removedBackups} stale backups, ${cleanResult.removedOrphans.length} orphan brains (${formatBytes(cleanResult.bytesFreed)} freed).`,
          },
        ],
        structuredContent: { ok: true, cleanResult },
      };
    },
  );

  // === APP-ONLY TOOLS (visibility: ["app"]) ===

  registerAppTool(
    server,
    'app_refresh_all',
    {
      title: 'Refresh Conversation Manager State',
      description: 'App-only full refresh of Dashboard, Projects, Vault, and Artifacts.',
      inputSchema: {
        tab: z
          .enum(['dashboard', 'projects', 'tokens', 'vault', 'artifacts', 'trees', 'scheduled', 'config'])
          .optional(),
        projectId: z.string().optional(),
        conversationId: z.string().optional(),
        workspacePath: z.string().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const payload = await buildOpenPayload(args ?? {});
      return {
        content: [{ type: 'text', text: 'Refreshed' }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  registerAppTool(
    server,
    'app_preview_transcript',
    {
      title: 'Preview Conversation Transcript',
      description: 'App-only paginated reader for transcript.jsonl and local Markdown files.',
      inputSchema: {
        conversationId: z.string(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(150).optional(),
        query: z.string().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const result = projectsService.previewTranscript(
        args.conversationId,
        args.offset ?? 0,
        args.limit ?? 40,
        args.query,
      );
      return {
        content: [{ type: 'text', text: `Loaded ${result.steps.length} steps` }],
        structuredContent: result as unknown as Record<string, unknown>,
      };
    },
  );

  registerAppTool(
    server,
    'app_manage_conversation',
    {
      title: 'Manage Conversation (Rename / Tag / Archive / Fork / Delete)',
      description: 'App-only wrapper for ConversationService annotations, cross-project fork, and confirmed deletion.',
      inputSchema: {
        action: z.enum(['update', 'fork', 'delete']),
        conversationId: z.string(),
        annotations: z
          .object({
            title: z.string().optional(),
            tags: z.array(z.string()).optional(),
            archived: z.boolean().optional(),
            pinned: z.boolean().optional(),
            starred: z.boolean().optional(),
          })
          .optional(),
        targetProjectId: z.string().optional(),
        newTitle: z.string().optional(),
        tags: z.array(z.string()).optional(),
        copyPlansAndScratch: z.boolean().optional(),
        confirmId: z.string().optional(),
        createBackupFirst: z.boolean().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      if (args.action === 'update') {
        const updated = await projectsService.updateConversation(
          args.conversationId,
          args.annotations ?? {},
        );
        return {
          content: [{ type: 'text', text: 'Conversation updated' }],
          structuredContent: { ok: true, action: 'update', result: updated },
        };
      }
      if (args.action === 'fork') {
        if (!args.targetProjectId) {
          throw new Error('targetProjectId is required for fork.');
        }
        const forked = await projectsService.forkConversation({
          sourceConversationId: args.conversationId,
          targetProjectId: args.targetProjectId,
          newTitle: args.newTitle,
          tags: args.tags,
          copyPlansAndScratch: args.copyPlansAndScratch ?? true,
        });
        return {
          content: [{ type: 'text', text: 'Conversation forked' }],
          structuredContent: { ok: true, action: 'fork', result: forked },
        };
      }
      let backupRecord: unknown = null;
      if (args.createBackupFirst) {
        if ((args.confirmId ?? '') !== args.conversationId) {
          throw new Error('Delete confirmation mismatch: confirmId must match conversationId exactly.');
        }
        backupRecord = await backupService.backupConversation({
          conversationId: args.conversationId,
          format: 'zip',
        });
      }
      const deleted = await projectsService.deleteConversation(
        args.conversationId,
        args.confirmId ?? '',
      );
      return {
        content: [{ type: 'text', text: 'Conversation deleted' }],
        structuredContent: { ok: true, action: 'delete', result: deleted, backupRecord },
      };
    },
  );

  registerAppTool(
    server,
    'app_bulk_conversations',
    {
      title: 'Bulk Manage Conversations (Delete / Move / Backup)',
      description:
        'App-only tool to bulk delete, move across projects, or backup multiple unique conversations.',
      inputSchema: {
        action: z.enum(['delete', 'move', 'backup']),
        conversationIds: z.array(z.string()).min(1),
        confirmPhrase: z.string().optional(),
        createBackupFirst: z.boolean().optional(),
        targetProjectId: z.string().optional(),
        mode: z.enum(['safe_rehome', 'rebind_sqlite']).optional(),
        archiveOriginal: z.boolean().optional(),
        copyPlansAndScratch: z.boolean().optional(),
        format: z.enum(['zip', 'tar.gz']).optional(),
        outputDir: z.string().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const uniqueIds = Array.from(
        new Set(args.conversationIds.map((id) => id.trim()).filter(Boolean)),
      );
      if (uniqueIds.length === 0) {
        throw new Error('No conversation IDs provided.');
      }

      if (args.action === 'delete') {
        const expected = `DELETE ${uniqueIds.length}`;
        if ((args.confirmPhrase ?? '').trim() !== expected) {
          throw new Error(`Confirmation mismatch: expected "${expected}".`);
        }
        const backupRecords: unknown[] = [];
        const backupErrors: Array<{ id: string; error: string }> = [];
        if (args.createBackupFirst) {
          for (const id of uniqueIds) {
            try {
              const rec = await backupService.backupConversation({
                conversationId: id,
                format: 'zip',
              });
              backupRecords.push(rec);
            } catch (err) {
              backupErrors.push({ id, error: (err as Error).message });
            }
          }
        }
        const result = await projectsService.deleteConversationsBulk({
          conversationIds: uniqueIds,
          confirmPhrase: args.confirmPhrase ?? '',
        });
        return {
          content: [
            {
              type: 'text',
              text: `Bulk deleted ${result.deletedIds.length} conversation(s) (${result.mode}).`,
            },
          ],
          structuredContent: {
            ok: true,
            action: 'delete',
            result,
            backupRecords,
            backupErrors,
          },
        };
      }

      if (args.action === 'move') {
        if (!args.targetProjectId) {
          throw new Error('targetProjectId is required for bulk move.');
        }
        const movedIds: string[] = [];
        const errors: Array<{ id: string; error: string }> = [];
        for (const id of uniqueIds) {
          try {
            await projectsService.moveConversationToProject({
              conversationId: id,
              targetProjectId: args.targetProjectId,
              mode: args.mode,
              archiveOriginal: args.archiveOriginal,
              copyPlansAndScratch: args.copyPlansAndScratch,
            });
            movedIds.push(id);
          } catch (err) {
            errors.push({ id, error: (err as Error).message });
          }
        }
        return {
          content: [{ type: 'text', text: `Bulk moved ${movedIds.length} conversation(s).` }],
          structuredContent: { ok: true, action: 'move', movedIds, errors },
        };
      }

      const records: unknown[] = [];
      const errors: Array<{ id: string; error: string }> = [];
      for (const id of uniqueIds) {
        try {
          const rec = await backupService.backupConversation({
            conversationId: id,
            format: args.format ?? 'zip',
            outputDir: args.outputDir,
          });
          records.push(rec);
        } catch (err) {
          errors.push({ id, error: (err as Error).message });
        }
      }
      return {
        content: [{ type: 'text', text: `Bulk backed up ${records.length} conversation(s).` }],
        structuredContent: { ok: true, action: 'backup', records, errors },
      };
    },
  );

  registerAppTool(
    server,
    'app_set_vault_config',
    {
      title: 'Update Vault, Projects & Backup Configuration',
      description: 'App-only tool to set vaultRoot, projectsRoot, backupRoot, defaultArchiveMode, workspaceBookmarks, and marker behavior.',
      inputSchema: {
        vaultRoot: z.string().optional(),
        projectsRoot: z.string().optional(),
        backupRoot: z.string().optional(),
        defaultArchiveMode: z.enum(['move_index', 'copy_only', 'move_symlink']).optional(),
        workspaceBookmarks: z.array(z.string()).optional(),
        writeArchivedMarkers: z.boolean().optional(),
        workspacePath: z.string().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const config = vaultService.setConfig({
        vaultRoot: args.vaultRoot,
        projectsRoot: args.projectsRoot,
        backupRoot: args.backupRoot,
        defaultArchiveMode: args.defaultArchiveMode,
        workspaceBookmarks: args.workspaceBookmarks,
        writeArchivedMarkers: args.writeArchivedMarkers,
      });
      const vaultOverview = await vaultService.getOverview(args.workspacePath);
      return {
        content: [{ type: 'text', text: `Vault configured at ${config.vaultRoot}` }],
        structuredContent: { config, vaultOverview },
      };
    },
  );

  registerAppTool(
    server,
    'app_manage_config',
    {
      title: 'Manage Directories & Settings Configuration',
      description:
        'App-only tool to update standard/custom directories, apply generic or auto-detected presets, ensure folders on disk, and set session-only LS overrides.',
      inputSchema: {
        action: z.enum(['save', 'reset_generic', 'reset_autodetect', 'ensure_dir', 'set_ls_session']),
        geminiRoot: z.string().optional(),
        vaultRoot: z.string().optional(),
        projectsRoot: z.string().optional(),
        backupRoot: z.string().optional(),
        defaultArchiveMode: z.enum(['move_index', 'copy_only', 'move_symlink']).optional(),
        workspaceBookmarks: z.array(z.string()).optional(),
        writeArchivedMarkers: z.boolean().optional(),
        customDirectories: z
          .array(
            z.object({
              id: z.string(),
              label: z.string(),
              path: z.string(),
              role: z.enum(['storage', 'workspace', 'backups', 'archive', 'custom']),
              scanOnDashboard: z.boolean(),
            }),
          )
          .optional(),
        ensureDirPath: z.string().optional(),
        lsAddress: z.string().optional(),
        lsCsrfToken: z.string().optional(),
        routeBackupsAndExportsToProject: z.boolean().optional(),
        tokenRulesBudget: z.number().int().min(1000).max(10_000_000).optional(),
        tokenCustomizationsBudget: z.number().int().min(1000).max(10_000_000).optional(),
        modelPricingRates: z
          .array(
            z.object({
              pattern: z.string(),
              inputPerMillionUsd: z.number().min(0),
              outputPerMillionUsd: z.number().min(0),
              thinkingPerMillionUsd: z.number().min(0).optional(),
            }),
          )
          .optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      if (args.action === 'ensure_dir') {
        const raw = args.ensureDirPath?.trim();
        if (!raw) throw new Error('ensureDirPath is required.');
        const resolved = path.resolve(raw);
        fs.mkdirSync(resolved, { recursive: true });
        return {
          content: [{ type: 'text', text: `Directory ready: ${resolved}` }],
          structuredContent: { ok: true, action: 'ensure_dir', createdPath: resolved },
        };
      }
      if (args.action === 'set_ls_session') {
        const lsInfo = projectsService.setLsRuntimeOverride({
          address: args.lsAddress,
          token: args.lsCsrfToken,
        });
        return {
          content: [{ type: 'text', text: lsInfo.message }],
          structuredContent: { ok: true, action: 'set_ls_session', lsInfo },
        };
      }
      if (args.action === 'reset_generic') {
        const preset = getGenericDirectoryPreset();
        const config = state.saveConfig({
          geminiRoot: '',
          vaultRoot: preset.vaultRoot,
          projectsRoot: preset.projectsRoot,
          backupRoot: preset.backupRoot,
        });
        syncPathsFromConfig(config);
        return {
          content: [{ type: 'text', text: 'Applied generic portable directory defaults.' }],
          structuredContent: { ok: true, action: 'reset_generic', config },
        };
      }
      if (args.action === 'reset_autodetect') {
        const preset = getAutoDetectedDirectoryPreset();
        const config = state.saveConfig({
          geminiRoot: '',
          vaultRoot: preset.vaultRoot,
          projectsRoot: preset.projectsRoot,
          backupRoot: preset.backupRoot,
        });
        syncPathsFromConfig(config);
        return {
          content: [{ type: 'text', text: 'Applied auto-detected directory defaults.' }],
          structuredContent: { ok: true, action: 'reset_autodetect', config },
        };
      }
      const config = state.saveConfig({
        geminiRoot: args.geminiRoot,
        vaultRoot: args.vaultRoot,
        projectsRoot: args.projectsRoot,
        backupRoot: args.backupRoot,
        defaultArchiveMode: args.defaultArchiveMode,
        workspaceBookmarks: args.workspaceBookmarks,
        writeArchivedMarkers: args.writeArchivedMarkers,
        customDirectories: args.customDirectories,
        routeBackupsAndExportsToProject: args.routeBackupsAndExportsToProject,
        tokenRulesBudget: args.tokenRulesBudget,
        tokenCustomizationsBudget: args.tokenCustomizationsBudget,
        modelPricingRates: args.modelPricingRates,
      });
      syncPathsFromConfig(config);
      return {
        content: [{ type: 'text', text: 'Configuration updated.' }],
        structuredContent: { ok: true, action: 'save', config },
      };
    },
  );

  registerAppTool(
    server,
    'app_manage_backups',
    {
      title: 'Manage Compressed Backups',
      description: 'App-only tool to list backups and configure the default backup root.',
      inputSchema: {
        action: z.enum(['list', 'set_backup_root']),
        backupRoot: z.string().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      if (args.action === 'set_backup_root' && args.backupRoot?.trim()) {
        state.saveConfig({ backupRoot: args.backupRoot.trim() });
      }
      return {
        content: [{ type: 'text', text: 'Backups refreshed' }],
        structuredContent: {
          config: state.getConfig(),
          backups: backupService.getBackupsWithStatus(),
        },
      };
    },
  );

  registerAppTool(
    server,
    'app_delete_project',
    {
      title: 'Delete Empty Project',
      description:
        'App-only tool to delete a 0-conversation project registration (and optionally its disk folder).',
      inputSchema: {
        projectId: z.string(),
        confirmName: z.string().optional(),
        deleteFolderFromDisk: z.boolean().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const deleted = await projectsService.deleteProject(args);
      return {
        content: [{ type: 'text', text: `Deleted project ${deleted.deletedName}` }],
        structuredContent: {
          initialTab: 'projects',
          selectedProjectId: 'ALL',
          deletedProject: deleted,
        },
      };
    },
  );

  registerAppTool(
    server,
    'app_delete_empty_projects',
    {
      title: 'Delete Empty Projects',
      description:
        'App-only tool to bulk-delete multiple 0-conversation project registrations (and optionally empty workspace folders on disk).',
      inputSchema: {
        projectIds: z.array(z.string()).min(1),
        deleteEmptyFoldersFromDisk: z.boolean().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const result = await projectsService.deleteEmptyProjects(args);
      return {
        content: [
          {
            type: 'text',
            text: `Deleted ${result.deleted.length} empty project(s)`,
          },
        ],
        structuredContent: {
          initialTab: 'projects',
          selectedProjectId: 'ALL',
          deleteEmptyResult: result,
        },
      };
    },
  );

  registerAppTool(
    server,
    'app_manage_vault_skills',
    {
      title: 'Manage Skill Vault & NTFS Junctions',
      description: 'App-only tool to inspect, link, unlink, adopt local skills, or scaffold new skills in the Skill Vault.',
      inputSchema: {
        action: z.enum(['list', 'link', 'unlink', 'adopt', 'create']),
        skillName: z.string().optional(),
        scope: z.enum(['global', 'workspace']).optional(),
        workspacePath: z.string().optional(),
        description: z.string().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      let actionResult: unknown = null;
      if (args.action === 'link') {
        if (!args.skillName) throw new Error('skillName is required');
        actionResult = vaultService.linkSkill({
          skillName: args.skillName,
          scope: args.scope ?? 'global',
          workspacePath: args.workspacePath,
        });
      } else if (args.action === 'unlink') {
        if (!args.skillName) throw new Error('skillName is required');
        actionResult = vaultService.unlinkSkill({
          skillName: args.skillName,
          scope: args.scope ?? 'global',
          workspacePath: args.workspacePath,
        });
      } else if (args.action === 'adopt') {
        if (!args.skillName) throw new Error('skillName is required');
        actionResult = vaultService.adoptLocalSkillToVault(args.skillName);
      } else if (args.action === 'create') {
        if (!args.skillName) throw new Error('skillName is required');
        actionResult = vaultService.createVaultSkillScaffold(
          args.skillName,
          args.description ?? '',
        );
      }

      const vaultOverview = await vaultService.getOverview(args.workspacePath);
      return {
        content: [{ type: 'text', text: `Vault skill action ${args.action} complete` }],
        structuredContent: { actionResult, vaultOverview },
      };
    },
  );

  registerAppTool(
    server,
    'app_scan_artifacts',
    {
      title: 'Scan, Archive, or Restore Brain Artifacts',
      description: 'App-only tool to scan artifacts, batch archive selected files by ID, or restore archived files.',
      inputSchema: {
        action: z.enum(['scan', 'archive_selected', 'restore']),
        conversationId: z.string().optional(),
        projectId: z.string().optional(),
        category: z.enum(['plan', 'script', 'screenshot', 'recording', 'upload', 'system']).optional(),
        includeSystem: z.boolean().optional(),
        artifactIds: z.array(z.string()).optional(),
        mode: z.enum(['move_index', 'copy_only', 'move_symlink']).optional(),
        allowActiveConversation: z.boolean().optional(),
        recordId: z.string().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const { conversations } = await projectsService.listProjectsAndConversations({
        includeArchived: true,
      });

      let actionResult: unknown = null;
      if (args.action === 'archive_selected') {
        const idSet = new Set(args.artifactIds ?? []);
        const all = artifactService.scanArtifacts(conversations, { includeSystem: false });
        const selected = all.filter((item) => idSet.has(item.id));
        actionResult = artifactService.archiveArtifacts(selected, {
          mode: args.mode,
          allowActiveConversation: args.allowActiveConversation,
        });
      } else if (args.action === 'restore') {
        if (!args.recordId) throw new Error('recordId is required for restore');
        actionResult = artifactService.restoreArchivedArtifact(args.recordId);
      }

      const artifacts = artifactService
        .scanArtifacts(conversations, {
          conversationId: args.conversationId,
          projectId: args.projectId,
          category: args.category,
          includeSystem: args.includeSystem,
        })
        .sort((a, b) => b.bytes - a.bytes);
      const archiveManifest = artifactService.getManifestWithStatus();
      const maxArtifacts = args.conversationId || args.projectId ? 1000 : 350;

      return {
        content: [{ type: 'text', text: `Artifact action ${args.action} complete` }],
        structuredContent: {
          actionResult,
          artifacts: artifacts.slice(0, maxArtifacts),
          archiveManifest,
        },
      };
    },
  );

  registerAppTool(
    server,
    'app_search_transcripts',
    {
      title: 'Search Inside Conversation Transcripts & Plans',
      description:
        'App-only full-text search across conversation transcript.jsonl logs and brain/*.md artifacts.',
      inputSchema: {
        query: z.string(),
        projectId: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const matches = await projectsService.searchTranscripts(args);
      return {
        content: [{ type: 'text', text: `Found ${matches.length} transcript match(es)` }],
        structuredContent: { matches },
      };
    },
  );

  registerAppTool(
    server,
    'app_export_conversation_markdown',
    {
      title: 'Export Conversation to Markdown',
      description:
        'App-only tool to export a conversation metadata summary, brain artifact list, and transcript steps into <vaultRoot>/exports/*.md.',
      inputSchema: {
        conversationId: z.string(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const exported = await projectsService.exportConversationMarkdown(args.conversationId);
      return {
        content: [{ type: 'text', text: `Exported conversation to ${exported.outputPath}` }],
        structuredContent: { exported },
      };
    },
  );

  registerAppTool(
    server,
    'inspect_folder_tree',
    {
      title: 'Inspect Antigravity Folder Tree',
      description:
        'Build an annotated folder tree for Global Personal (~/.gemini, antigravity, Skill Vault), any Workspace project, or a unified Conversation tree.',
      inputSchema: {
        scopeKind: z.enum([
          'global_gemini',
          'global_antigravity',
          'global_vault',
          'workspace',
          'conversation',
        ]),
        targetId: z.string().optional(),
        folderPath: z.string().optional(),
        maxDepth: z.number().int().min(1).max(6).optional(),
        hideHeavy: z.boolean().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const tree = await folderTreeService.inspectTree(args);
      const rootSuffix = tree.roots.length > 1 ? `, ${tree.roots.length} roots` : '';
      return {
        content: [
          {
            type: 'text',
            text: `${tree.title} (${tree.totalItems} items, ${formatBytes(tree.totalBytes)}${rootSuffix})`,
          },
        ],
        structuredContent: {
          initialTab: 'trees',
          tree,
        },
      };
    },
  );

  registerAppTool(
    server,
    'app_manage_project_folders',
    {
      title: 'Manage Project Folders (Add / Remove / Set Primary)',
      description:
        'App-only tool to attach additional folders, unlink secondary folders (without deleting disk files), or set the primary folder of an Antigravity project.',
      inputSchema: {
        action: z.enum(['add', 'remove', 'set_primary']),
        projectId: z.string(),
        folderPath: z.string(),
        createFolderIfMissing: z.boolean().optional(),
        makePrimary: z.boolean().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      let updatedProject;
      let summaryText: string;
      if (args.action === 'add') {
        updatedProject = projectsService.addProjectFolder({
          projectId: args.projectId,
          folderPath: args.folderPath,
          createFolderIfMissing: args.createFolderIfMissing,
          makePrimary: args.makePrimary,
        });
        summaryText = `Added folder "${args.folderPath}" to "${updatedProject.name}" (${updatedProject.workspacePaths.length} folder(s)).`;
      } else if (args.action === 'remove') {
        updatedProject = projectsService.removeProjectFolder({
          projectId: args.projectId,
          folderPath: args.folderPath,
        });
        summaryText = `Unlinked folder "${args.folderPath}" from "${updatedProject.name}" (${updatedProject.workspacePaths.length} remaining; disk files untouched).`;
      } else {
        updatedProject = projectsService.setPrimaryProjectFolder({
          projectId: args.projectId,
          folderPath: args.folderPath,
        });
        summaryText = `Set "${args.folderPath}" as primary folder for "${updatedProject.name}".`;
      }
      return {
        content: [{ type: 'text', text: summaryText }],
        structuredContent: {
          ok: true,
          action: args.action,
          updatedProject,
        },
      };
    },
  );

  registerAppTool(
    server,
    'read_file_preview',
    {
      title: 'Read File Preview (App Only)',
      description: 'Reads a bounded UTF-8 text preview or binary metadata for a file inside managed Antigravity or project roots.',
      inputSchema: {
        path: z.string(),
        maxBytes: z.number().int().min(1024).max(1024 * 1024).optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const preview = folderTreeService.readFilePreview(args.path, args.maxBytes);
      return {
        content: [
          {
            type: 'text',
            text: `Preview ${preview.name} (${formatBytes(preview.bytes)})`,
          },
        ],
        structuredContent: { preview },
      };
    },
  );

  registerAppTool(
    server,
    'open_local_file',
    {
      title: 'Open or Reveal Local File (App Only)',
      description: 'Opens a file in the OS default application or reveals it in the system file explorer.',
      inputSchema: {
        path: z.string(),
        action: z.enum(['open', 'reveal']).optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const res = await folderTreeService.openLocalFile(args.path, args.action ?? 'open');
      return {
        content: [
          {
            type: 'text',
            text: `${res.action === 'reveal' ? 'Revealed' : 'Opened'} ${res.path}`,
          },
        ],
        structuredContent: res,
      };
    },
  );

  registerAppTool(
    server,
    'list_scheduled_tasks',
    {
      title: 'List Scheduled Tasks & Automations',
      description:
        'Detect all Antigravity scheduled sidecars (~/.gemini/config/sidecars/*/sidecar.json), linked projects, spawned conversations, and legacy path mismatches.',
      inputSchema: {},
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async () => {
      const { projects, conversations } = await projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const scheduledTasks = scheduledService.listScheduledTasks(projects, conversations);
      return {
        content: [
          {
            type: 'text',
            text: `Detected ${scheduledTasks.length} scheduled task(s).`,
          },
        ],
        structuredContent: {
          initialTab: 'scheduled',
          scheduledTasks,
        },
      };
    },
  );

  registerAppTool(
    server,
    'update_scheduled_task',
    {
      title: 'Update Scheduled Task (App Only)',
      description:
        'Modify a scheduled sidecar cron expression, --reuse-conversation flag, prompt, permissions, enabled state, or linked project.',
      inputSchema: {
        sidecarId: z.string(),
        displayName: z.string().optional(),
        description: z.string().optional(),
        enabled: z.boolean().optional(),
        cronSchedule: z.string().optional(),
        reuseConversation: z.boolean().optional(),
        prompt: z.string().optional(),
        workspaceUris: z.array(z.string()).optional(),
        accessGrants: z.array(z.string()).optional(),
        projectId: z.string().nullable().optional(),
        syncPathsToProject: z.boolean().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      await tokenMetricsService.ensureLivePricing();
      const { projects, conversations } = await projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const updatedTask = scheduledService.updateScheduledTask(args, projects, conversations);
      return {
        content: [
          {
            type: 'text',
            text: `Updated scheduled task "${updatedTask.displayName}" (${updatedTask.cronSchedule}).`,
          },
        ],
        structuredContent: {
          initialTab: 'scheduled',
          updatedTask,
        },
      };
    },
  );

  registerAppTool(
    server,
    'get_token_metrics',
    {
      title: 'Inspect Token Usage & Customization Budgets',
      description:
        'Compute cached per-conversation/project LLM token usage, context compactions, model mix, tool errors, and customization budget consumption (Rules, Skills, Subagents, MCP Tools).',
      inputSchema: {
        workspacePath: z.string().nullable().optional(),
        forceRescan: z.boolean().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      await tokenMetricsService.ensureLivePricing();
      const { projects, conversations } = await projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const tokenOverview = tokenMetricsService.getOverview(projects, conversations, {
        workspacePath: args.workspacePath ?? undefined,
        forceRescan: args.forceRescan,
      });
      return {
        content: [
          {
            type: 'text',
            text: `Scanned ${tokenOverview.conversations.length} conversation DBs (${tokenOverview.totalPromptTokens.toLocaleString()} prompt tokens, ${tokenOverview.totalOutputTokens.toLocaleString()} output, ${tokenOverview.totalThinkingTokens.toLocaleString()} thinking, ~$${tokenOverview.totalEstimatedUsd.toFixed(2)} est.). Customization overhead: Rules ${tokenOverview.customizationBudget.rulesTokens}/${tokenOverview.customizationBudget.rulesLimit}, Other ${tokenOverview.customizationBudget.otherTotalTokens}/${tokenOverview.customizationBudget.otherLimit}.`,
          },
        ],
        structuredContent: {
          initialTab: 'tokens',
          tokenOverview,
        },
      };
    },
  );

  registerAppTool(
    server,
    'sync_model_pricing',
    {
      title: 'Sync Live Model Pricing from Online Registry',
      description:
        'Fetches current per-token USD rates for Gemini and Claude models from the live LiteLLM pricing registry and updates plugin pricing config.',
      inputSchema: {
        force: z.boolean().optional(),
        workspacePath: z.string().nullable().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const syncResult = await tokenMetricsService.syncPricingOnline(args.force ?? true);
      const { projects, conversations } = await projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const tokenOverview = tokenMetricsService.getOverview(projects, conversations, {
        workspacePath: args.workspacePath ?? undefined,
      });
      return {
        content: [
          {
            type: 'text',
            text: syncResult.synced
              ? `Synced ${syncResult.rates.length} live model pricing rate(s) from ${syncResult.source}.`
              : `Pricing sync fell back to ${syncResult.source}${syncResult.error ? ` (${syncResult.error})` : ''}.`,
          },
        ],
        structuredContent: {
          syncResult,
          tokenOverview,
          config: state.getConfig(),
        },
      };
    },
  );

  registerAppTool(
    server,
    'toggle_plugin_enabled',
    {
      title: 'Enable/Disable Installed Plugin (App Only)',
      description: 'Safely enables or disables a plugin in ~/.gemini/config/config.json with automatic backup.',
      inputSchema: {
        pluginId: z.string(),
        enabled: z.boolean(),
        workspacePath: z.string().nullable().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const toggled = tokenMetricsService.setPluginEnabled(args.pluginId, args.enabled);
      const { projects, conversations } = await projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const tokenOverview = tokenMetricsService.getOverview(projects, conversations, {
        workspacePath: args.workspacePath ?? undefined,
      });
      return {
        content: [
          {
            type: 'text',
            text: `Plugin "${toggled.pluginId}" is now ${toggled.enabled ? 'enabled' : 'disabled'}.`,
          },
        ],
        structuredContent: {
          ...toggled,
          tokenOverview,
        },
      };
    },
  );

  registerAppTool(
    server,
    'export_token_metrics',
    {
      title: 'Export Token Metrics Report (App Only)',
      description: 'Exports conversation and project token metrics as CSV or JSON and optionally saves a copy to <vaultRoot>/exports.',
      inputSchema: {
        format: z.enum(['csv', 'json']).optional(),
        workspacePath: z.string().nullable().optional(),
        saveToVault: z.boolean().optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      await tokenMetricsService.ensureLivePricing();
      const { projects, conversations } = await projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const tokenOverview = tokenMetricsService.getOverview(projects, conversations, {
        workspacePath: args.workspacePath ?? undefined,
      });
      const result = tokenMetricsService.exportReport(
        tokenOverview,
        args.format ?? 'csv',
        args.saveToVault ?? true,
        args.workspacePath ?? undefined,
      );
      return {
        content: [
          {
            type: 'text',
            text: result.savedPath
              ? `Exported ${result.format.toUpperCase()} report to ${result.savedPath}`
              : `Generated ${result.format.toUpperCase()} token report`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  registerAppTool(
    server,
    'sync_project_artifacts',
    {
      title: 'Sync Reflected Per-Project .artifacts Folders',
      description:
        'Organizes reflected .artifacts/{brain,exports,backups} folders inside each registered project workspace, creates live brain junctions, updates .gitignore in git repos, and optionally relocates existing backups.',
      inputSchema: {
        projectId: z.string().optional(),
        relocateExistingBackups: z.boolean().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const { projects, conversations } = await projectsService.listProjectsAndConversations({
        includeArchived: true,
      });
      const result = projectArtifactsService.syncProjectArtifacts(projects, conversations, {
        projectId: args.projectId,
        relocateExistingBackups: args.relocateExistingBackups ?? true,
      });
      return {
        content: [
          {
            type: 'text',
            text: `Synced .artifacts/ across ${result.syncedProjects.length} project(s): ${result.totalJunctionsCreated} junction(s) created, ${result.totalMovedBackups} backup(s) relocated.`,
          },
        ],
        structuredContent: {
          result,
        },
      };
    },
  );

  registerAppTool(
    server,
    'repair_legacy_links',
    {
      title: 'Repair Legacy Artifact & Chat Links',
      description:
        'Losslessly rewrites legacy workspace paths across Antigravity chat step protobuf blobs (conversations/*.db), brain/*.md artifacts, transcripts, workspace files, and global skills with dry-run preview and automatic backups.',
      inputSchema: {
        rules: z
          .array(
            z.object({
              oldPath: z.string().min(1),
              newPath: z.string().min(1),
            }),
          )
          .min(1),
        includeChatDbs: z.boolean().optional(),
        includeBrainMarkdown: z.boolean().optional(),
        includeTranscripts: z.boolean().optional(),
        includeWorkspaceFiles: z.boolean().optional(),
        includeGlobalSkills: z.boolean().optional(),
        workspaceDirs: z.array(z.string()).optional(),
        conversationIds: z.array(z.string()).optional(),
        excludeConversationIds: z.array(z.string()).optional(),
        backupArchiveDir: z.string().optional(),
        dryRun: z.boolean().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const cfg = state.getConfig();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const defaultArchiveDir = path.join(
        cfg.backupRoot,
        '_pre_link_rewrite_archive',
        stamp,
      );
      const result = linkRewriterService.repairLegacyLinks({
        rules: args.rules,
        includeChatDbs: args.includeChatDbs,
        includeBrainMarkdown: args.includeBrainMarkdown,
        includeTranscripts: args.includeTranscripts,
        includeWorkspaceFiles: args.includeWorkspaceFiles,
        includeGlobalSkills: args.includeGlobalSkills,
        workspaceDirs: args.workspaceDirs,
        conversationIds: args.conversationIds,
        excludeConversationIds: args.excludeConversationIds,
        backupArchiveDir: args.dryRun ? undefined : (args.backupArchiveDir ?? defaultArchiveDir),
        dryRun: args.dryRun,
      });
      const modeLabel = result.dryRun ? 'Dry-run preview' : 'Repaired legacy links';
      return {
        content: [
          {
            type: 'text',
            text: `${modeLabel}: ${result.totalReplacements} replacement(s) across ${result.chatDbsPatched}/${result.chatDbsScanned} chat DB(s) (${result.stepBlobsUpdated} blobs), ${result.brainFilesUpdated} brain file(s), ${result.transcriptFilesUpdated} transcript file(s), ${result.workspaceFilesUpdated} workspace file(s), and ${result.skillFilesUpdated} skill file(s).${result.warnings.length ? ` Warnings: ${result.warnings.length}` : ''}`,
          },
        ],
        structuredContent: {
          result,
        },
      };
    },
  );

  registerAppTool(
    server,
    'export_for_llm',
    {
      title: 'Export for LLM',
      description:
        'Export an Antigravity project, conversation, bulk selection, or backup archive (.zip/.tar.gz) into a clean, vendor-neutral Single Markdown (.md), Flat Folder of .md files, or Structured JSON (.json) — optionally packaged as a .zip — with mandatory dry-run preview support.',
      inputSchema: {
        sourceKind: z.enum([
          'project',
          'conversation',
          'conversations_bulk',
          'backup_archive',
        ]),
        format: z.enum(['single_markdown', 'flat_markdown', 'json']).default('single_markdown'),
        outputPackage: z.enum(['folder', 'zip']).optional(),
        targetId: z.string().optional(),
        conversationIds: z.array(z.string()).optional(),
        sourceFilePath: z.string().optional(),
        outputDir: z.string().min(1),
        includeHandoffHeader: z.boolean().optional(),
        includeBrainArtifacts: z.boolean().optional(),
        includeProjectRules: z.boolean().optional(),
        includeToolSummaries: z.boolean().optional(),
        includeArchived: z.boolean().optional(),
        includeSubagents: z.boolean().optional(),
        dryRun: z.boolean().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
      },
    },
    async (args) => {
      const result = await llmExporterService.exportForLlm(args);
      const modeLabel = result.dryRun ? 'Dry-run preview ready' : 'LLM export complete';
      const formatLabel =
        result.format === 'single_markdown'
          ? 'Single Markdown (.md)'
          : result.format === 'flat_markdown'
            ? 'Flat Folder (.md)'
            : 'Structured JSON (.json)';
      return {
        content: [
          {
            type: 'text',
            text: `${modeLabel} (${formatLabel}${result.outputPackage === 'zip' ? ' + .zip' : ''}): ${result.conversationsExported} chat(s), ${result.turnsExported} turn(s), ${result.artifactsExported} artifact(s), ~${result.estimatedTokens.toLocaleString()} est. tokens -> ${result.outputPath}${result.warnings.length ? ` | Warnings: ${result.warnings.length}` : ''}`,
          },
        ],
        structuredContent: {
          result,
        },
      };
    },
  );

  registerAppTool(
    server,
    'app_open_export_path',
    {
      title: 'Open or Reveal Export Path (App Only)',
      description:
        'Opens an exported file in the default OS application or reveals the exported file/folder in the system file explorer.',
      inputSchema: {
        path: z.string().min(1),
        action: z.enum(['open', 'reveal']).optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const res = llmExporterService.openExportPath(args.path, args.action ?? 'reveal');
      return {
        content: [{ type: 'text', text: res.message }],
        structuredContent: { ...res },
      };
    },
  );

  return {
    server,
    paths,
    state,
    projectsService,
    vaultService,
    artifactService,
    migratorService,
    backupService,
    folderTreeService,
    scheduledService,
    tokenMetricsService,
    projectArtifactsService,
    linkRewriterService,
    llmExporterService,
  };
}
