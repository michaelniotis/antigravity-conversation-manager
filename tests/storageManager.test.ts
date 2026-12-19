import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFileSync } from 'node:child_process';
import { createSqliteBackup, folderUriToPath, getGeminiPaths, pathToFolderUri, slugifyProjectName } from '../src/server/paths.js';
import {
  countProtoCacheHits,
  decodeWireFields,
  encodeWireFields,
  patchConversationStepBlobs,
  patchConversationSummaryProto,
  pruneSummariesProtoFile,
  rewriteProtoStringsRecursive,
  updateHubSummariesProto,
} from '../src/server/protoPatch.js';
import { copyBrainNative, rewriteBrainMarkdownLinks } from '../src/server/services/brainArtifacts.js';
import { LinkRewriterService, rewriteTextAllPathForms } from '../src/server/services/linkRewriter.js';
import { PluginStateStore } from '../src/server/state.js';
import { ProjectsConversationsService } from '../src/server/services/projectsConversations.js';
import { VaultSymlinksService } from '../src/server/services/vaultSymlinks.js';
import { ArtifactOrganizerService } from '../src/server/services/artifactOrganizer.js';
import { ProjectMigratorService } from '../src/server/services/projectMigrator.js';
import { BackupManagerService } from '../src/server/services/backupManager.js';
import { FolderTreeService, formatAsciiFolderTree } from '../src/server/services/folderTree.js';
import { ScheduledTasksService, buildScheduleArgs, parseScheduleArgs } from '../src/server/services/scheduledTasks.js';
import { TokenMetricsService, parseLiteLlmPricingCatalog } from '../src/server/services/tokenMetrics.js';
import { ProjectArtifactsService } from '../src/server/services/projectArtifacts.js';
import { LlmExporterService } from '../src/server/services/llmExporter.js';
import { AMIGA_TRACKS } from '../src/app/assets/tracks.js';
import { DROP_THE_PANIC_MOD_BASE64 } from '../src/app/assets/dropThePanicTrack.js';
import { IMPLODER_XM_BASE64 } from '../src/app/assets/imploderTrack.js';
import { decodeBase64Bytes, parseModuleBytes, parseXmModule } from '../src/app/audio/xmParser.js';
import { XmAudioPlayer } from '../src/app/audio/xmPlayer.js';

const tempRoots: string[] = [];
const savedLsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
const savedCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function createFixtureEnv() {
  delete process.env.ANTIGRAVITY_LS_ADDRESS;
  delete process.env.ANTIGRAVITY_CSRF_TOKEN;
  const root = makeTempDir('agy-mgr-test-');
  const geminiRoot = path.join(root, '.gemini');
  const vaultRoot = path.join(root, 'Vault');
  const workspaceRoot = path.join(root, 'WorkspaceRepo');
  const dataDir = path.join(root, 'plugin_data');
  const paths = getGeminiPaths(geminiRoot);

  fs.mkdirSync(paths.projectsDir, { recursive: true });
  fs.mkdirSync(paths.globalSkillsDir, { recursive: true });
  fs.mkdirSync(paths.brainDir, { recursive: true });
  fs.mkdirSync(paths.recordingsDir, { recursive: true });
  fs.mkdirSync(paths.cliBrainDir, { recursive: true });
  fs.mkdirSync(workspaceRoot, { recursive: true });

  const projId = '89423491-7ed2-4e67-9d0d-e11a1b363580';
  fs.writeFileSync(
    path.join(paths.projectsDir, `${projId}.json`),
    JSON.stringify({
      id: projId,
      name: 'Test Project',
      projectResources: {
        resources: [{ folderUri: 'file:///c%3A/Users/demo/Documents/%7B%7B%7BGemini%7D%7D%7D/Test' }],
      },
    }),
    'utf8',
  );

  // Create SQLite summaries DB
  const convId = '11111111-2222-3333-4444-555555555555';
  const db = new DatabaseSync(paths.summariesDb);
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id text PRIMARY KEY,
      title text NOT NULL DEFAULT "",
      preview text NOT NULL DEFAULT "",
      step_count integer NOT NULL DEFAULT 0,
      last_modified_time datetime NOT NULL,
      workspace_uris text NOT NULL,
      status text NOT NULL DEFAULT "",
      source text NOT NULL DEFAULT "",
      project_id text NOT NULL DEFAULT "",
      parent_conversation_id text NOT NULL DEFAULT "",
      group_id text NOT NULL DEFAULT ""
    );
  `);
  db.prepare(
    `INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    convId,
    'Sample Test Conversation',
    'Inspecting files',
    2,
    '2026-12-01T10:00:00Z',
    '[]',
    'RUN_STATE_IDLE',
    'CONVERSATION_SOURCE_INTERACTIVE',
    projId,
    '',
    '',
  );
  db.close();

  // Create brain files + transcript + orphan folder
  const convBrain = path.join(paths.brainDir, convId);
  fs.mkdirSync(path.join(convBrain, '.system_generated', 'logs'), { recursive: true });
  fs.mkdirSync(path.join(convBrain, 'scratch'), { recursive: true });
  fs.writeFileSync(path.join(convBrain, 'plan.md'), '# Plan\nDetails here.\n', 'utf8');
  fs.writeFileSync(path.join(convBrain, 'scratch', 'analyze.py'), 'print("ok")\n', 'utf8');
  fs.writeFileSync(
    path.join(convBrain, '.system_generated', 'logs', 'transcript.jsonl'),
    [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-01T10:00:00Z',
        content: 'Hello world first step',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-01T10:01:00Z',
        content: 'Running python analysis script',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'python analyze.py' } }],
      }),
    ].join('\n'),
    'utf8',
  );

  const orphanId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  fs.mkdirSync(path.join(paths.brainDir, orphanId), { recursive: true });
  fs.writeFileSync(path.join(paths.brainDir, orphanId, 'notes.md'), '# Orphan note\n', 'utf8');

  const recDir = path.join(paths.recordingsDir, convId);
  fs.mkdirSync(recDir, { recursive: true });
  fs.writeFileSync(path.join(recDir, 'session.webp'), Buffer.alloc(4096, 1));

  const state = new PluginStateStore(dataDir);
  state.saveConfig({
    vaultRoot,
    projectsRoot: path.join(root, 'Projects'),
    backupRoot: path.join(root, 'Backups'),
  });

  return { root, geminiRoot, vaultRoot, workspaceRoot, dataDir, paths, state, projId, convId, orphanId };
}

afterEach(() => {
  if (savedLsAddr !== undefined) process.env.ANTIGRAVITY_LS_ADDRESS = savedLsAddr;
  if (savedCsrf !== undefined) process.env.ANTIGRAVITY_CSRF_TOKEN = savedCsrf;
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

describe('Path helpers', () => {
  it('decodes and encodes percent-encoded file:// URIs and slugifies project names', () => {
    if (process.platform === 'win32') {
      const local = 'C:\\Users\\demo\\{{{Gemini}}}\\REA';
      const uri = 'file:///c%3A/Users/demo/%7B%7B%7BGemini%7D%7D%7D/REA';
      expect(folderUriToPath(uri)).toBe(local);
      expect(pathToFolderUri(local)).toBe(uri);
    }
    expect(slugifyProjectName('Car Scanner: Pro / v2?')).toBe('Car-Scanner-Pro-v2');
  });
});

describe('ProjectsConversationsService', () => {
  it('merges projects, SQLite conversations, orphan brains, and previews transcript.jsonl', async () => {
    const env = createFixtureEnv();
    const svc = new ProjectsConversationsService(env.paths);
    const { projects, conversations } = await svc.listProjectsAndConversations({
      includeArchived: true,
    });

    expect(projects.some((p) => p.id === env.projId)).toBe(true);
    const conv = conversations.find((c) => c.id === env.convId);
    expect(conv).toBeDefined();
    expect(conv?.projectName).toBe('Test Project');
    expect(conv?.recordingBytes).toBe(4096);
    expect(conv?.hasTranscript).toBe(true);

    const orphan = conversations.find((c) => c.id === env.orphanId);
    expect(orphan?.source).toBe('orphan');

    const preview = svc.previewTranscript(env.convId, 0, 10, 'python');
    expect(preview.totalLines).toBe(1);
    expect(preview.steps[0].stepIndex).toBe(1);
  });
});

describe('VaultSymlinksService', () => {
  it('creates and unlinks junctions safely while protecting skillshare & local skills', async () => {
    const env = createFixtureEnv();
    const vaultSvc = new VaultSymlinksService(env.paths, env.state);
    vaultSvc.ensureVaultDirs();

    // Create a valid Vault skill and an invalid one (missing SKILL.md)
    vaultSvc.createVaultSkillScaffold('my-vault-skill', 'Test skill');
    fs.mkdirSync(path.join(env.vaultRoot, 'skills', 'broken-skill'), { recursive: true });

    expect(() =>
      vaultSvc.linkSkill({ skillName: 'broken-skill', scope: 'global' }),
    ).toThrow(/missing a non-empty SKILL\.md/i);

    // Link valid skill globally and into workspace
    const globalLinked = vaultSvc.linkSkill({ skillName: 'my-vault-skill', scope: 'global' });
    expect(globalLinked.kind).toBe('vault_junction');
    expect(globalLinked.hasSkillMd).toBe(true);

    const wsLinked = vaultSvc.linkSkill({
      skillName: 'my-vault-skill',
      scope: 'workspace',
      workspacePath: env.workspaceRoot,
    });
    expect(wsLinked.scope).toBe('workspace');
    expect(fs.existsSync(path.join(env.workspaceRoot, '.agents', 'skills', 'my-vault-skill', 'SKILL.md'))).toBe(true);

    // Protect skillshare manifest entry
    const externalTarget = path.join(env.root, 'external-skillshare', 'ss-skill');
    fs.mkdirSync(externalTarget, { recursive: true });
    fs.writeFileSync(path.join(externalTarget, 'SKILL.md'), '---\nname: ss-skill\n---\n', 'utf8');
    fs.symlinkSync(
      externalTarget,
      path.join(env.paths.globalSkillsDir, 'ss-skill'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    fs.writeFileSync(
      path.join(env.paths.globalSkillsDir, '.skillshare-manifest.json'),
      JSON.stringify({ managed: { 'ss-skill': 'symlink' } }),
      'utf8',
    );

    expect(() =>
      vaultSvc.unlinkSkill({ skillName: 'ss-skill', scope: 'global' }),
    ).toThrow(/skillshare/i);

    // Unlink vault skill without deleting Vault source
    vaultSvc.unlinkSkill({ skillName: 'my-vault-skill', scope: 'global' });
    expect(fs.existsSync(path.join(env.paths.globalSkillsDir, 'my-vault-skill'))).toBe(false);
    expect(fs.existsSync(path.join(env.vaultRoot, 'skills', 'my-vault-skill', 'SKILL.md'))).toBe(true);

    // Adopt local skill into Vault
    const localSkillDir = path.join(env.paths.globalSkillsDir, 'local-only-skill');
    fs.mkdirSync(localSkillDir, { recursive: true });
    fs.writeFileSync(path.join(localSkillDir, 'SKILL.md'), '---\nname: local-only-skill\n---\n', 'utf8');
    const adopted = vaultSvc.adoptLocalSkillToVault('local-only-skill');
    expect(adopted.kind).toBe('vault_junction');
    expect(fs.existsSync(path.join(env.vaultRoot, 'skills', 'local-only-skill', 'SKILL.md'))).toBe(true);
  });
});

describe('ArtifactOrganizerService', () => {
  it('archives heavy brain & recording artifacts to Vault and restores with checksum verification', async () => {
    const env = createFixtureEnv();
    const projSvc = new ProjectsConversationsService(env.paths);
    const artSvc = new ArtifactOrganizerService(env.paths, env.state);

    const { conversations } = await projSvc.listProjectsAndConversations({ includeArchived: true });
    const artifacts = artSvc.scanArtifacts(conversations, { conversationId: env.convId });

    // .system_generated/logs/transcript.jsonl must NOT appear in default scan
    expect(artifacts.some((a) => a.relativePath.includes('transcript.jsonl'))).toBe(false);
    const recItem = artifacts.find((a) => a.category === 'recording');
    expect(recItem).toBeDefined();

    const res = artSvc.archiveArtifacts([recItem!], { mode: 'move_index' });
    expect(res.archived.length).toBe(1);
    expect(res.bytesFreed).toBe(4096);
    expect(fs.existsSync(recItem!.fullPath)).toBe(false);
    expect(fs.existsSync(res.archived[0].vaultPath)).toBe(true);

    const restored = artSvc.restoreArchivedArtifact(res.archived[0].id);
    expect(restored.restoredAt).not.toBeNull();
    expect(fs.existsSync(recItem!.fullPath)).toBe(true);
  });
});

describe('MCP Server stdio integration', () => {
  it('exposes UI resource, entrypoints, app-only visibility, and handles empty {} launch', async () => {
    const env = createFixtureEnv();
    const repoRoot = path.resolve(__dirname, '..');
    const serverEntry = path.join(repoRoot, 'dist', 'server.mjs');
    const appHtml = path.join(repoRoot, 'dist', 'index.html');

    if (!fs.existsSync(serverEntry) || !fs.existsSync(appHtml)) {
      throw new Error('Build dist/server.mjs and dist/index.html before running MCP stdio test.');
    }

    // Copy server.mjs into an isolated dir without any external .html file to verify embedded gzipped UI
    const isolatedDir = makeTempDir('isolated-mcp-srv-');
    const isolatedServer = path.join(isolatedDir, 'server.mjs');
    fs.copyFileSync(serverEntry, isolatedServer);

    const stdioEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && k !== 'STORAGE_MANAGER_APP_HTML' && k !== 'CONVERSATION_MANAGER_APP_HTML') {
        stdioEnv[k] = v;
      }
    }
    stdioEnv.GEMINI_ROOT = env.geminiRoot;

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [isolatedServer, `--data-dir=${env.dataDir}`],
      env: stdioEnv,
    });

    const client = new Client({ name: 'vitest-client', version: '1.0.0' });
    await client.connect(transport);

    try {
      const resources = await client.listResources();
      const uiRes = resources.resources.find((r) => r.uri === 'ui://conversation-manager/app.html');
      expect(uiRes).toBeDefined();
      expect(uiRes?.mimeType).toBe('text/html;profile=mcp-app');

      const readRes = await client.readResource({ uri: 'ui://conversation-manager/app.html' });
      const htmlText = (readRes.contents[0] as { text?: string }).text ?? '';
      expect(htmlText.length).toBeGreaterThan(1000);
      expect(htmlText.length).toBeLessThan(10 * 1024 * 1024);

      const toolsList = await client.listTools();
      const QUALIFIED_PREFIX = 'mcp_conversation-manager_mcp_';
      for (const tool of toolsList.tools) {
        expect(`${QUALIFIED_PREFIX}${tool.name}`).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      }
      const openTool = toolsList.tools.find((t) => t.name === 'open_storage_manager');
      expect(openTool).toBeDefined();
      const meta = openTool?._meta as Record<string, unknown> | undefined;
      expect((meta?.ui as { resourceUri?: string })?.resourceUri).toBe('ui://conversation-manager/app.html');
      const entrypoints = (meta?.['com.google.antigravity/ui'] as { entrypoints?: Array<{ type: string }> })
        ?.entrypoints;
      expect(entrypoints?.map((e) => e.type)).toEqual(['aux_pane', 'global']);

      const appOnlyTool = toolsList.tools.find((t) => t.name === 'app_preview_transcript');
      expect((appOnlyTool?._meta as { ui?: { visibility?: string[] } })?.ui?.visibility).toEqual(['app']);

      const callRes = await client.callTool({ name: 'open_storage_manager', arguments: {} });
      const sc = callRes.structuredContent as { overview?: { conversationCount?: number } };
      expect(sc?.overview?.conversationCount).toBeGreaterThanOrEqual(2);

      const customDir = path.join(env.root, 'CustomLogs');
      await client.callTool({
        name: 'app_manage_config',
        arguments: { action: 'ensure_dir', ensureDirPath: customDir },
      });
      expect(fs.existsSync(customDir)).toBe(true);
      fs.writeFileSync(path.join(customDir, 'app.log'), 'hello-custom-dir', 'utf8');

      await client.callTool({
        name: 'app_manage_config',
        arguments: {
          action: 'save',
          customDirectories: [
            {
              id: 'logs-dir',
              label: 'Logs Dir',
              path: customDir,
              role: 'storage',
              scanOnDashboard: true,
            },
          ],
        },
      });

      const refreshed = await client.callTool({ name: 'open_storage_manager', arguments: {} });
      const refreshedSc = refreshed.structuredContent as {
        overview?: {
          lsConnected?: boolean;
          lsStatusMessage?: string;
          directories?: Array<{ key: string; bytes: number; exists: boolean }>;
          customDirectoryStatuses?: Array<{ id: string; exists: boolean; fileCount: number }>;
        };
      };
      expect(refreshedSc.overview?.lsConnected).toBe(false);
      expect(refreshedSc.overview?.lsStatusMessage).toMatch(/Local SQLite & Filesystem Mode Active/i);
      expect(refreshedSc.overview?.lsStatusMessage).not.toContain('ANTIGRAVITY_LS_ADDRESS');
      const dashEntry = refreshedSc.overview?.directories?.find((d) => d.key === 'custom:logs-dir');
      expect(dashEntry?.exists).toBe(true);
      expect(dashEntry?.bytes).toBeGreaterThan(0);
      expect(refreshedSc.overview?.customDirectoryStatuses?.[0]?.fileCount).toBe(1);
    } finally {
      await client.close();
    }
  }, 15000);
});

describe('Project creation, SQLite rebind, folder migration, and compressed backups', () => {
  it('creates a new project, moves an out-of-scope conversation via SQLite rebind & beats stale LS cache, migrates nested subfolders intact with workspace_uris sync, and creates zip/tar.gz backups', async () => {
    const env = createFixtureEnv();
    const projectsRoot = path.join(env.root, 'AntigravityRoot', 'Projects');
    const unregisteredSibling = path.join(env.root, 'AntigravityRoot', 'HV Cell Tester');
    fs.mkdirSync(projectsRoot, { recursive: true });
    fs.mkdirSync(unregisteredSibling, { recursive: true });
    fs.writeFileSync(path.join(unregisteredSibling, 'README.md'), '# HV\n', 'utf8');
    env.state.saveConfig({ projectsRoot });

    const projSvc = new ProjectsConversationsService(env.paths, env.state);
    const vaultSvc = new VaultSymlinksService(env.paths, env.state);
    const migrator = new ProjectMigratorService(env.paths, env.state, projSvc);
    const backups = new BackupManagerService(env.paths, env.state, projSvc);

    // 0. Unregistered folder discovery detects HV Cell Tester
    const unregistered = projSvc.scanUnregisteredProjectFolders(projectsRoot);
    expect(unregistered.some((f) => f.name === 'HV Cell Tester')).toBe(true);

    // 1. Create a new project + folder under projectsRoot
    const newFolder = path.join(projectsRoot, 'Homelab Auto');
    const createdProj = projSvc.createProject({
      name: 'Homelab Auto',
      folderPath: newFolder,
      createFolderIfMissing: true,
    });
    expect(fs.existsSync(newFolder)).toBe(true);
    expect(fs.existsSync(path.join(env.paths.projectsDir, `${createdProj.id}.json`))).toBe(true);

    // Populate project folder with nested subfolders, empty dir, hidden files, .git, node_modules, and Vault junction
    fs.mkdirSync(path.join(newFolder, '.git'), { recursive: true });
    fs.writeFileSync(path.join(newFolder, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    fs.writeFileSync(path.join(newFolder, '.env'), 'PORT=3000\n', 'utf8');
    fs.mkdirSync(path.join(newFolder, 'src', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(newFolder, 'src', 'nested', 'mod.ts'), 'export const x = 1;\n', 'utf8');
    fs.mkdirSync(path.join(newFolder, 'empty_sub'), { recursive: true });
    fs.mkdirSync(path.join(newFolder, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(newFolder, 'node_modules', 'pkg', 'index.js'), 'x', 'utf8');
    vaultSvc.ensureVaultDirs();
    vaultSvc.createVaultSkillScaffold('homelab-skill', 'Homelab skill');
    vaultSvc.linkSkill({
      skillName: 'homelab-skill',
      scope: 'workspace',
      workspacePath: newFolder,
    });

    // 2. Rebind existing conversation into new project and verify rebound state beats stale SQLite/LS
    const moveRes = await projSvc.moveConversationToProject({
      conversationId: env.convId,
      targetProjectId: createdProj.id,
      mode: 'rebind_sqlite',
    });
    expect(moveRes.mode).toBe('rebind_sqlite');
    expect(fs.existsSync(String(moveRes.backupPath))).toBe(true);
    expect(env.state.getReboundProject(env.convId)).toBe(createdProj.id);

    const { projects: listedProjects, conversations } = await projSvc.listProjectsAndConversations({
      projectId: createdProj.id,
      includeArchived: true,
    });
    expect(conversations.some((c) => c.id === env.convId)).toBe(true);
    // Real projects sort before virtual projects
    expect(listedProjects[0].isVirtual).toBe(false);

    // 2b. Verify Safe Re-home copies nested brain subfolders & browser_recordings recursively
    const nestedScratch = path.join(env.paths.brainDir, env.convId, 'scratch', 'deep');
    const uploadDir = path.join(env.paths.brainDir, env.convId, '.user_uploaded');
    fs.mkdirSync(nestedScratch, { recursive: true });
    fs.mkdirSync(uploadDir, { recursive: true });
    fs.writeFileSync(path.join(nestedScratch, 'tool.py'), 'print(42)\n', 'utf8');
    fs.writeFileSync(path.join(uploadDir, 'spec.txt'), 'upload\n', 'utf8');

    const newForkUuid = '99999999-8888-7777-6666-555555555555';
    vi.spyOn(
      projSvc as unknown as { callConversationService: (...args: unknown[]) => Promise<unknown> },
      'callConversationService',
    ).mockImplementation(async (method: unknown) => {
      if (method === 'CreateConversation') {
        return {
          conversation: {
            id: newForkUuid,
            metadata: { projectId: 'outside-of-project' },
          },
        };
      }
      return {};
    });

    const safeMove = await projSvc.moveConversationToProject({
      conversationId: env.convId,
      targetProjectId: createdProj.id,
      mode: 'safe_rehome',
      copyPlansAndScratch: true,
    });
    expect(safeMove.newConversationId).toBe(newForkUuid);
    expect(env.state.getReboundProject(newForkUuid)).toBe(createdProj.id);
    expect(
      fs.existsSync(
        path.join(
          env.paths.brainDir,
          newForkUuid,
          'scratch',
          'deep',
          'tool.py',
        ),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(
          env.paths.brainDir,
          newForkUuid,
          '.user_uploaded',
          'spec.txt',
        ),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(env.paths.recordingsDir, newForkUuid, 'session.webp')),
    ).toBe(true);
    vi.restoreAllMocks();

    // 3. Migrate project folder intact to a new location leaving a junction at old path + syncing workspace_uris
    const migratedFolder = path.join(env.root, 'Migrated', 'Homelab Auto v2');
    const migRes = await migrator.migrateProjectFolder({
      projectId: createdProj.id,
      targetFolderPath: migratedFolder,
      sourceMode: 'leave_junction',
      newName: 'Homelab Auto v2',
    });
    expect(migRes.filesCopied).toBeGreaterThanOrEqual(4);
    expect(migRes.junctionsRecreated).toBe(1);
    expect(fs.existsSync(path.join(migratedFolder, '.git', 'HEAD'))).toBe(true);
    expect(fs.existsSync(path.join(migratedFolder, '.env'))).toBe(true);
    expect(fs.existsSync(path.join(migratedFolder, 'src', 'nested', 'mod.ts'))).toBe(true);
    expect(fs.existsSync(path.join(migratedFolder, 'empty_sub'))).toBe(true);
    expect(
      fs.existsSync(path.join(migratedFolder, '.agents', 'skills', 'homelab-skill', 'SKILL.md')),
    ).toBe(true);
    expect(fs.lstatSync(newFolder).isSymbolicLink()).toBe(true);

    const updatedJson = JSON.parse(
      fs.readFileSync(path.join(env.paths.projectsDir, `${createdProj.id}.json`), 'utf8'),
    ) as { name: string; projectResources: { resources: Array<{ folderUri: string }> } };
    expect(updatedJson.name).toBe('Homelab Auto v2');
    expect(folderUriToPath(updatedJson.projectResources.resources[0].folderUri).toLowerCase()).toBe(
      path.resolve(migratedFolder).toLowerCase(),
    );

    const dbCheck = new DatabaseSync(env.paths.summariesDb, { readOnly: true });
    const dbRow = dbCheck
      .prepare('SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?')
      .get(env.convId) as { workspace_uris: string };
    dbCheck.close();
    expect(dbRow.workspace_uris).toContain(pathToFolderUri(migratedFolder));

    // 4. Backup conversation (.zip) and project (.tar.gz with workspace excluding node_modules)
    const backupOut = path.join(env.root, 'Backups');
    const convBackup = await backups.backupConversation({
      conversationId: env.convId,
      format: 'zip',
      outputDir: backupOut,
    });
    expect(fs.existsSync(convBackup.archivePath)).toBe(true);
    expect(convBackup.bytes).toBeGreaterThan(0);

    const projBackup = await backups.backupProject({
      projectId: createdProj.id,
      format: 'tar.gz',
      includeWorkspace: true,
      excludeHeavyBuildDirs: true,
      outputDir: backupOut,
    });
    expect(fs.existsSync(projBackup.archivePath)).toBe(true);
    const tarBin = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar';
    const listing = execFileSync(tarBin, ['-t', '-f', projBackup.archivePath], {
      encoding: 'utf8',
    });
    expect(listing).toContain('backup-manifest.json');
    expect(listing).toContain('workspace/.env');
    expect(listing).toContain('workspace/src/nested/mod.ts');
    expect(listing).not.toContain('node_modules');
  }, 15000);
});

describe('Project rename, rebind, and delete guards', () => {
  it('enforces projectsRoot guard, renames and rebinds projects, and deletes only 0-conversation projects', async () => {
    const env = createFixtureEnv();
    const projectsRoot = path.join(env.root, 'Projects');
    fs.mkdirSync(projectsRoot, { recursive: true });
    env.state.saveConfig({ projectsRoot });
    const projSvc = new ProjectsConversationsService(env.paths, env.state);

    // 1. Refuse creating project directly at projectsRoot
    expect(() =>
      projSvc.createProject({ name: 'Bad Root', folderPath: projectsRoot }),
    ).toThrow(/protected root/i);

    // 2. Rename & rebind path of existing non-empty project
    const rebindTarget = path.join(projectsRoot, 'Rebound Target');
    fs.mkdirSync(rebindTarget, { recursive: true });
    const renamed = projSvc.renameOrUpdateProject({
      projectId: env.projId,
      name: 'Renamed Project',
      folderPath: rebindTarget,
      rebindPathOnly: true,
    });
    expect(renamed.name).toBe('Renamed Project');
    expect(renamed.workspacePaths[0]).toBe(path.resolve(rebindTarget));

    const dbCheck = new DatabaseSync(env.paths.summariesDb, { readOnly: true });
    const dbRow = dbCheck
      .prepare('SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?')
      .get(env.convId) as { workspace_uris: string };
    dbCheck.close();
    expect(dbRow.workspace_uris).toContain(pathToFolderUri(rebindTarget));

    // 3. Refuse deleting project with conversations
    await expect(
      projSvc.deleteProject({ projectId: env.projId, confirmName: 'Renamed Project' }),
    ).rejects.toThrow(/still has 1 conversation/i);

    // 4. Delete empty project keeping folder by default
    const emptyFolderA = path.join(projectsRoot, 'Empty A');
    const emptyProjA = projSvc.createProject({ name: 'Empty A', folderPath: emptyFolderA });
    const delKeep = await projSvc.deleteProject({
      projectId: emptyProjA.id,
      confirmName: 'Empty A',
      deleteFolderFromDisk: false,
    });
    expect(delKeep.deletedFolderPath).toBeNull();
    expect(fs.existsSync(path.join(env.paths.projectsDir, `${emptyProjA.id}.json`))).toBe(false);
    expect(fs.existsSync(emptyFolderA)).toBe(true);

    // 5. Delete empty project with deleteFolderFromDisk: true
    const emptyFolderB = path.join(projectsRoot, 'Empty B');
    const emptyProjB = projSvc.createProject({ name: 'Empty B', folderPath: emptyFolderB });
    const delRemove = await projSvc.deleteProject({
      projectId: emptyProjB.id,
      confirmName: 'Empty B',
      deleteFolderFromDisk: true,
    });
    expect(delRemove.deletedFolderPath).toBe(path.resolve(emptyFolderB));
    expect(fs.existsSync(emptyFolderB)).toBe(false);

    // 6. Workspace-less registered project (hasConfigFile: true, isVirtual: true) deletes cleanly without confirmName
    const noFolderProjId = 'no-folder-proj';
    fs.writeFileSync(
      path.join(env.paths.projectsDir, `${noFolderProjId}.json`),
      JSON.stringify({ id: noFolderProjId, name: 'No Folder Project', projectResources: { resources: [] } }),
      'utf8',
    );
    const listedBefore = await projSvc.listProjectsAndConversations({ includeArchived: true });
    const noFolderSummary = listedBefore.projects.find((p) => p.id === noFolderProjId);
    expect(noFolderSummary?.hasConfigFile).toBe(true);
    expect(noFolderSummary?.isVirtual).toBe(true);
    const delNoFolder = await projSvc.deleteProject({ projectId: noFolderProjId });
    expect(delNoFolder.deletedProjectId).toBe(noFolderProjId);
    expect(fs.existsSync(path.join(env.paths.projectsDir, `${noFolderProjId}.json`))).toBe(false);

    // 7. Rejects sidecar project deletion
    const sidecarId = 'sidecar-proj';
    fs.writeFileSync(
      path.join(env.paths.projectsDir, `${sidecarId}.json`),
      JSON.stringify({ id: sidecarId, name: 'Sidecar Proj', sidecar: true }),
      'utf8',
    );
    await expect(projSvc.deleteProject({ projectId: sidecarId })).rejects.toThrow(/sidecar/i);

    // 8. Bulk deleteEmptyProjects removes multiple empty projects, bookmarks, only-empty disk folders, and skips non-empty
    const bulkEmptyDir = path.join(projectsRoot, 'Bulk Empty Dir');
    const bulkNonEmptyDir = path.join(projectsRoot, 'Bulk NonEmpty Dir');
    const bulkProjA = projSvc.createProject({ name: 'Bulk A', folderPath: bulkEmptyDir });
    const bulkProjB = projSvc.createProject({ name: 'Bulk B', folderPath: bulkNonEmptyDir });
    fs.writeFileSync(path.join(bulkNonEmptyDir, 'keep-me.txt'), 'important code', 'utf8');
    env.state.saveConfig({ workspaceBookmarks: [bulkEmptyDir, bulkNonEmptyDir, rebindTarget] });

    const bulkRes = await projSvc.deleteEmptyProjects({
      projectIds: [bulkProjA.id, bulkProjB.id, env.projId],
      deleteEmptyFoldersFromDisk: true,
    });
    expect(bulkRes.deleted.map((d) => d.projectId)).toEqual([bulkProjA.id, bulkProjB.id]);
    expect(fs.existsSync(bulkEmptyDir)).toBe(false);
    expect(fs.existsSync(bulkNonEmptyDir)).toBe(true);
    expect(fs.existsSync(path.join(bulkNonEmptyDir, 'keep-me.txt'))).toBe(true);
    expect(bulkRes.skippedNonEmptyFolders.map((s) => s.projectId)).toEqual([bulkProjB.id]);
    expect(bulkRes.errors).toHaveLength(1);
    expect(bulkRes.errors[0].projectId).toBe(env.projId);
    expect(env.state.getConfig().workspaceBookmarks).toEqual([rebindTarget]);

    // 9. Workspace-bound default-cli-project with 0 B garbage stub deletes cleanly & auto-cleans stub; unbound rejects
    const boundCliDir = path.join(projectsRoot, 'Delete');
    fs.mkdirSync(boundCliDir, { recursive: true });
    fs.writeFileSync(
      path.join(env.paths.projectsDir, 'default-cli-project.json'),
      JSON.stringify({
        id: 'default-cli-project',
        name: 'Delete',
        projectResources: { resources: [{ folderUri: pathToFolderUri(boundCliDir) }] },
      }),
      'utf8',
    );
    const stubId = '11111111-1111-4111-8111-111111111111';
    const stubDb = new DatabaseSync(env.paths.summariesDb);
    stubDb
      .prepare(
        `INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source, project_id)
         VALUES (?, ?, ?, 0, datetime('now'), ?, 'IDLE', 'antigravity-cli', 'default-cli-project')`,
      )
      .run(stubId, 'Ghost Stub', '', JSON.stringify([pathToFolderUri(boundCliDir)]));
    stubDb.close();

    const listedWithStub = await projSvc.listProjectsAndConversations({ includeArchived: true });
    const cliDeleteProj = listedWithStub.projects.find((p) => p.id === 'default-cli-project');
    expect(cliDeleteProj?.name).toBe('Delete');
    expect(cliDeleteProj?.nonGarbageConversationCount).toBe(0);
    expect(cliDeleteProj?.garbageStubCount).toBe(1);

    const delBoundCli = await projSvc.deleteProject({ projectId: 'default-cli-project' });
    expect(delBoundCli.deletedProjectId).toBe('default-cli-project');
    expect(delBoundCli.cleanedGarbageCount).toBe(1);
    expect(fs.existsSync(path.join(env.paths.projectsDir, 'default-cli-project.json'))).toBe(false);

    // Unbound default-cli-project.json still rejected
    fs.writeFileSync(
      path.join(env.paths.projectsDir, 'default-cli-project.json'),
      JSON.stringify({ id: 'default-cli-project', name: 'CLI Project', projectResources: { resources: [] } }),
      'utf8',
    );
    await expect(projSvc.deleteProject({ projectId: 'default-cli-project' })).rejects.toThrow(
      /built-in or sidecar/i,
    );
  });
});

describe('Resilient ReadOnly and locked-source migration cleanup', () => {
  it('clears ReadOnly attributes on delete_source and returns cleanupWarning when source remains locked', async () => {
    const env = createFixtureEnv();
    const projectsRoot = path.join(env.root, 'Projects');
    fs.mkdirSync(projectsRoot, { recursive: true });
    env.state.saveConfig({ projectsRoot });
    const projSvc = new ProjectsConversationsService(env.paths, env.state);
    const migrator = new ProjectMigratorService(env.paths, env.state, projSvc);

    // 1. Delete source containing ReadOnly file & subdir
    const srcRo = path.join(projectsRoot, 'RO Source');
    const roSub = path.join(srcRo, 'sub');
    fs.mkdirSync(roSub, { recursive: true });
    const roFile = path.join(roSub, 'locked.txt');
    fs.writeFileSync(roFile, 'readonly-data', 'utf8');
    fs.chmodSync(roFile, 0o444);

    const projRo = projSvc.createProject({ name: 'RO Source', folderPath: srcRo });
    const destRo = path.join(projectsRoot, 'RO Migrated');
    const resRo = await migrator.migrateProjectFolder({
      projectId: projRo.id,
      targetFolderPath: destRo,
      sourceMode: 'delete_source',
    });
    expect(resRo.cleanupWarning).toBeNull();
    expect(fs.existsSync(srcRo)).toBe(false);
    expect(fs.existsSync(path.join(destRo, 'sub', 'locked.txt'))).toBe(true);

    // 2. Simulated EBUSY cleanup lock returns cleanupWarning instead of throwing
    const srcBusy = path.join(projectsRoot, 'Busy Source');
    fs.mkdirSync(srcBusy, { recursive: true });
    fs.writeFileSync(path.join(srcBusy, 'data.txt'), 'busy-data', 'utf8');
    const projBusy = projSvc.createProject({ name: 'Busy Source', folderPath: srcBusy });
    const destBusy = path.join(projectsRoot, 'Busy Migrated');

    vi.spyOn(
      migrator as unknown as { removeSourceDirSafe: (p: string) => { removed: boolean; error?: string } },
      'removeSourceDirSafe',
    ).mockReturnValue({ removed: false, error: 'EBUSY: resource busy' });

    const resBusy = await migrator.migrateProjectFolder({
      projectId: projBusy.id,
      targetFolderPath: destBusy,
      sourceMode: 'delete_source',
      newName: 'Busy Migrated',
    });
    expect(resBusy.cleanupWarning).toContain('EBUSY');
    expect(resBusy.projectName).toBe('Busy Migrated');
    expect(fs.existsSync(path.join(destBusy, 'data.txt'))).toBe(true);
    vi.restoreAllMocks();
  });
});

describe('Offline conversation deletion', () => {
  it('deletes conversation rows from SQLite (with .bak) and removes brain, recordings, db, and annotations from disk', async () => {
    const env = createFixtureEnv();
    const projSvc = new ProjectsConversationsService(env.paths, env.state);

    fs.mkdirSync(env.paths.conversationsDir, { recursive: true });
    fs.mkdirSync(env.paths.annotationsDir, { recursive: true });
    const presenceDir = path.join(env.paths.antigravityDir, 'presence');
    fs.mkdirSync(presenceDir, { recursive: true });
    const convDbFile = path.join(env.paths.conversationsDir, `${env.convId}.db`);
    const annFile = path.join(env.paths.annotationsDir, `${env.convId}.pbtxt`);
    const lockFile = path.join(presenceDir, `${env.convId}.lock`);
    fs.writeFileSync(convDbFile, 'dummy-db', 'utf8');
    fs.writeFileSync(annFile, 'title:"Sample"', 'utf8');
    fs.writeFileSync(lockFile, '', 'utf8');
    env.state.setReboundProject(env.convId, env.projId);

    // Confirm mismatch guard
    await expect(projSvc.deleteConversation(env.convId, 'wrong-id')).rejects.toThrow(
      /confirmation mismatch/i,
    );

    // Delete locally
    const delRes = await projSvc.deleteConversation(env.convId, env.convId);
    expect(delRes.mode).toBe('local_delete');
    expect(fs.existsSync(path.join(env.paths.brainDir, env.convId))).toBe(false);
    expect(fs.existsSync(path.join(env.paths.recordingsDir, env.convId))).toBe(false);
    expect(fs.existsSync(convDbFile)).toBe(false);
    expect(fs.existsSync(annFile)).toBe(false);
    expect(fs.existsSync(lockFile)).toBe(false);
    expect(env.state.getReboundProject(env.convId)).toBeNull();
    expect(env.state.getDeletedConversations()).toContain(env.convId);

    // Ghost conversation detection (SQLite row without brain/db/recordings)
    const ghostRw = new DatabaseSync(env.paths.summariesDb);
    const ghostId = '66666666-7777-8888-9999-000000000000';
    ghostRw
      .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ghostId, 'Ghost', 'Empty', 10, '2026-12-01T10:00:00Z', '[]', 'RUN_STATE_IDLE', '', env.projId, '', '');
    ghostRw.close();

    const { conversations: withGhost } = await projSvc.listProjectsAndConversations({
      includeArchived: true,
    });
    const ghostEntry = withGhost.find((c) => c.id === ghostId);
    expect(ghostEntry?.isGhost).toBe(true);

    const baks = fs
      .readdirSync(env.paths.antigravityDir)
      .filter((n) => n.startsWith('conversation_summaries.db.bak-'));
    expect(baks.length).toBeGreaterThanOrEqual(1);

    const { conversations } = await projSvc.listProjectsAndConversations({ includeArchived: true });
    expect(conversations.some((c) => c.id === env.convId)).toBe(false);

    // Block deleting active RUN_STATE_RUNNING conversation
    const rw = new DatabaseSync(env.paths.summariesDb);
    const runId = '77777777-8888-9999-0000-111111111111';
    rw.prepare(
      'INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(runId, 'Active', 'Running', 1, '2026-12-01T10:00:00Z', '[]', 'RUN_STATE_RUNNING', '', env.projId, '', '');
    rw.close();
    await expect(projSvc.deleteConversation(runId, runId)).rejects.toThrow(/RUN_STATE_RUNNING/i);
  });
});

describe('Bulk conversation deletion', () => {
  it('deduplicates UUIDs, enforces DELETE <N> confirmPhrase, skips RUN_STATE_RUNNING, and batch-deletes SQLite + disk files', async () => {
    const env = createFixtureEnv();
    const projSvc = new ProjectsConversationsService(env.paths, env.state);

    const rw = new DatabaseSync(env.paths.summariesDb);
    const runId = '77777777-8888-9999-0000-111111111111';
    rw.prepare(
      'INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(runId, 'Active', 'Running', 1, '2026-12-01T10:00:00Z', '[]', 'RUN_STATE_RUNNING', '', env.projId, '', '');
    rw.close();

    // Wrong confirmation phrase rejected (3 unique IDs: convId, orphanId, runId)
    await expect(
      projSvc.deleteConversationsBulk({
        conversationIds: [env.convId, env.convId, env.orphanId, runId],
        confirmPhrase: 'DELETE 4',
      }),
    ).rejects.toThrow(/expected "DELETE 3"/i);

    const bulkRes = await projSvc.deleteConversationsBulk({
      conversationIds: [env.convId, env.convId, env.orphanId, runId],
      confirmPhrase: 'DELETE 3',
    });

    expect(bulkRes.mode).toBe('local_delete');
    expect(bulkRes.deletedIds).toEqual([env.convId, env.orphanId]);
    expect(bulkRes.skippedRunning).toEqual([runId]);
    expect(fs.existsSync(path.join(env.paths.brainDir, env.convId))).toBe(false);
    expect(fs.existsSync(path.join(env.paths.brainDir, env.orphanId))).toBe(false);
    expect(fs.existsSync(path.join(env.paths.recordingsDir, env.convId))).toBe(false);
    expect(env.state.getDeletedConversations()).toContain(env.convId);
    expect(env.state.getDeletedConversations()).toContain(env.orphanId);

    const { conversations } = await projSvc.listProjectsAndConversations({ includeArchived: true });
    expect(conversations.some((c) => c.id === env.convId || c.id === env.orphanId)).toBe(false);
    expect(conversations.some((c) => c.id === runId)).toBe(true);
  });
});

describe('LS status indicator & configuration state', () => {
  it('reports calm local mode by default, supports session-only LS override, and sanitizes custom directories', () => {
    const env = createFixtureEnv();
    const projSvc = new ProjectsConversationsService(env.paths, env.state);

    const prevAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
    const prevTok = process.env.ANTIGRAVITY_CSRF_TOKEN;
    delete process.env.ANTIGRAVITY_LS_ADDRESS;
    delete process.env.ANTIGRAVITY_CSRF_TOKEN;
    try {
      const offlineInfo = projSvc.getLsConnectionInfo();
      expect(offlineInfo.connected).toBe(false);
      expect(offlineInfo.message).toMatch(/Local SQLite & Filesystem Mode Active/i);
      expect(offlineInfo.message).not.toContain('ANTIGRAVITY_LS_ADDRESS');

      const overridden = projSvc.setLsRuntimeOverride({
        address: '127.0.0.1:5999',
        token: 'tok-abc',
      });
      expect(overridden.connected).toBe(true);
      expect(overridden.message).toContain('127.0.0.1:5999');

      const cleared = projSvc.setLsRuntimeOverride({ address: '', token: '' });
      expect(cleared.connected).toBe(false);
    } finally {
      if (prevAddr !== undefined) process.env.ANTIGRAVITY_LS_ADDRESS = prevAddr;
      if (prevTok !== undefined) process.env.ANTIGRAVITY_CSRF_TOKEN = prevTok;
    }

    const saved = env.state.saveConfig({
      geminiRoot: path.join(env.root, 'CustomGemini'),
      customDirectories: [
        {
          id: 'c1',
          label: 'Shared Workspaces',
          path: path.join(env.root, 'Workspaces'),
          role: 'workspace',
          scanOnDashboard: true,
        },
        {
          id: 'c2',
          label: 'Duplicate Path',
          path: path.join(env.root, 'Workspaces'),
          role: 'custom',
          scanOnDashboard: false,
        },
      ],
    });
    expect(saved.geminiRoot).toBe(path.resolve(env.root, 'CustomGemini'));
    expect(saved.customDirectories.length).toBe(1);
    expect(saved.customDirectories[0].role).toBe('workspace');

    const clearedGemini = env.state.saveConfig({ geminiRoot: '' });
    expect(clearedGemini.geminiRoot).toBeUndefined();
  });
});

describe('Protobuf raw_summary & multi-DB conversation rebind', () => {
  it('patches f9/f17 projectId & workspace URI in raw_summary while updating both GUI and CLI SQLite DBs', async () => {
    const env = createFixtureEnv();
    const projSvc = new ProjectsConversationsService(env.paths, env.state);
    const targetProj = projSvc.createProject({
      name: 'Target OBD',
      folderPath: path.join(env.root, 'Projects', 'TargetOBD'),
    });

    // Helper to build wire fields with valid protobuf varint lengths
    const encVarint = (v: number): Buffer => {
      const bytes: number[] = [];
      let n = v;
      do {
        let b = n & 0x7f;
        n >>>= 7;
        if (n > 0) b |= 0x80;
        bytes.push(b);
      } while (n > 0);
      return Buffer.from(bytes);
    };
    const strField = (field: number, val: string): Buffer => {
      const payload = Buffer.from(val, 'utf8');
      return Buffer.concat([encVarint((field << 3) | 2), encVarint(payload.length), payload]);
    };
    const subField = (field: number, inner: Buffer): Buffer =>
      Buffer.concat([encVarint((field << 3) | 2), encVarint(inner.length), inner]);

    const oldUri = pathToFolderUri(env.workspaceRoot);
    const titleField = strField(1, 'SampleProject');
    const f9 = subField(9, strField(1, oldUri));
    const f17 = subField(
      17,
      Buffer.concat([
        subField(1, strField(1, oldUri)),
        strField(6, env.convId),
        strField(7, oldUri),
        strField(18, env.projId),
      ]),
    );
    const rawSample = Buffer.concat([titleField, f9, f17]);

    const patchedDirect = patchConversationSummaryProto(rawSample, {
      projectId: targetProj.id,
      workspaceUri: targetProj.folderUris[0],
    });
    const patchedStr = patchedDirect.toString('utf8');
    expect(patchedStr).toContain('SampleProject');
    expect(patchedStr).toContain(targetProj.id);
    expect(patchedStr).toContain(targetProj.folderUris[0]);
    expect(patchedStr).not.toContain(env.projId);
    expect(patchedStr).not.toContain(oldUri);

    // Put raw_summary + shared UUID row in both GUI and CLI DBs
    const setupGuiDb = () => {
      const db = new DatabaseSync(env.paths.summariesDb);
      db.exec('ALTER TABLE conversation_summaries ADD COLUMN raw_summary BLOB');
      db.prepare('UPDATE conversation_summaries SET raw_summary = ? WHERE conversation_id = ?').run(
        rawSample,
        env.convId,
      );
      db.close();
    };
    const setupCliDb = () => {
      fs.mkdirSync(path.dirname(env.paths.cliSummariesDb), { recursive: true });
      const db = new DatabaseSync(env.paths.cliSummariesDb);
      db.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id text PRIMARY KEY,
          title text NOT NULL DEFAULT "",
          preview text NOT NULL DEFAULT "",
          step_count integer NOT NULL DEFAULT 0,
          last_modified_time datetime NOT NULL,
          workspace_uris text NOT NULL,
          status text NOT NULL DEFAULT "",
          source text NOT NULL DEFAULT "",
          project_id text NOT NULL DEFAULT "",
          parent_conversation_id text NOT NULL DEFAULT "",
          group_id text NOT NULL DEFAULT "",
          raw_summary BLOB
        );
      `);
      db.prepare(
        'INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        env.convId,
        'SampleProject',
        'Preview',
        12,
        '2026-12-01T10:00:00Z',
        JSON.stringify([oldUri]),
        'RUN_STATE_IDLE',
        '',
        env.projId,
        '',
        '',
        rawSample,
      );
      db.close();
    };

    setupGuiDb();
    setupCliDb();

    // Also create per-conversation trajectory DB with trajectory_metadata_blob
    fs.mkdirSync(env.paths.conversationsDir, { recursive: true });
    const trajDbPath = path.join(env.paths.conversationsDir, `${env.convId}.db`);
    const trajBlob = Buffer.concat([
      subField(1, strField(1, oldUri)),
      strField(6, env.convId),
      strField(7, oldUri),
      strField(18, env.projId),
    ]);
    const tdb = new DatabaseSync(trajDbPath);
    tdb.exec('CREATE TABLE trajectory_metadata_blob (id text PRIMARY KEY, data blob);');
    tdb.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('main', trajBlob);
    tdb.close();

    const moveRes = (await projSvc.moveConversationToProject({
      conversationId: env.convId,
      targetProjectId: targetProj.id,
      mode: 'rebind_sqlite',
    })) as { updatedDbPaths?: string[]; updatedTrajectoryDbs?: string[] };

    expect(moveRes.updatedDbPaths?.length).toBe(2);
    expect(moveRes.updatedTrajectoryDbs).toContain(trajDbPath);

    const tro = new DatabaseSync(trajDbPath, { readOnly: true });
    const trajRow = tro
      .prepare('SELECT data FROM trajectory_metadata_blob WHERE id = ?')
      .get('main') as { data: Uint8Array };
    tro.close();
    const trajStr = Buffer.from(trajRow.data).toString('utf8');
    expect(trajStr).toContain(targetProj.id);
    expect(trajStr).toContain(targetProj.folderUris[0]);
    expect(trajStr).not.toContain(env.projId);

    for (const dbPath of [env.paths.summariesDb, env.paths.cliSummariesDb]) {
      const ro = new DatabaseSync(dbPath, { readOnly: true });
      const row = ro
        .prepare('SELECT project_id, workspace_uris, raw_summary FROM conversation_summaries WHERE conversation_id = ?')
        .get(env.convId) as { project_id: string; workspace_uris: string; raw_summary: Uint8Array };
      ro.close();
      expect(row.project_id).toBe(targetProj.id);
      expect(row.workspace_uris).toBe(JSON.stringify(targetProj.folderUris));
      const blobStr = Buffer.from(row.raw_summary).toString('utf8');
      expect(blobStr).toContain(targetProj.id);
      expect(blobStr).toContain(targetProj.folderUris[0]);
      expect(blobStr).not.toContain(env.projId);
    }
  });
});

describe('SQLite backup retention pruning', () => {
  it('retains only the keepLatest newest .bak-* snapshots', () => {
    const dir = makeTempDir('bak-prune-test-');
    const dbFile = path.join(dir, 'sample.db');
    fs.writeFileSync(dbFile, 'sqlite-dummy', 'utf8');
    // Seed 4 older deterministic timestamps
    fs.writeFileSync(`${dbFile}.bak-2026-01-01T00-00-00-000Z`, 'old1', 'utf8');
    fs.writeFileSync(`${dbFile}.bak-2026-01-02T00-00-00-000Z`, 'old2', 'utf8');
    fs.writeFileSync(`${dbFile}.bak-2026-01-03T00-00-00-000Z`, 'old3', 'utf8');
    fs.writeFileSync(`${dbFile}.bak-2026-01-04T00-00-00-000Z`, 'old4', 'utf8');

    const latest = createSqliteBackup(dbFile, 3);
    expect(fs.existsSync(latest)).toBe(true);

    const remaining = fs
      .readdirSync(dir)
      .filter((n) => n.startsWith('sample.db.bak-'))
      .sort();
    expect(remaining.length).toBe(3);
    expect(remaining).not.toContain('sample.db.bak-2026-01-01T00-00-00-000Z');
    expect(remaining).not.toContain('sample.db.bak-2026-01-02T00-00-00-000Z');
  });
});

describe('Garbage scanning and cleanup', () => {
  function buildMockSummariesProto(ids: string[]): Buffer {
    const outerFields = ids.map((id) => {
      const innerEntry = encodeWireFields([
        { field: 1, wireType: 2, lenBytes: Buffer.from(id, 'utf8') },
        { field: 2, wireType: 2, lenBytes: Buffer.from(`Title ${id.slice(0, 8)}`, 'utf8') },
      ]);
      return { field: 1, wireType: 2 as const, lenBytes: innerEntry };
    });
    return encodeWireFields(outerFields);
  }

  it('prunes targeted summary cache entries from agyhub_summaries_proto.pb cleanly', () => {
    const dir = makeTempDir('proto-prune-test-');
    const protoPath = path.join(dir, 'agyhub_summaries_proto.pb');
    const keepId = '11111111-2222-3333-4444-555555555555';
    const dead1 = 'b4b304a7-7fc5-4fb6-bf28-01333f18b042';
    const dead2 = '01d4973c-586f-4888-bec8-cb9413dd25fa';
    fs.writeFileSync(protoPath, buildMockSummariesProto([keepId, dead1, dead2]));

    expect(countProtoCacheHits(protoPath, new Set([keepId, dead1, dead2]))).toBe(3);

    const res = pruneSummariesProtoFile(protoPath, new Set([dead1, dead2]));
    expect(res.removed).toBe(2);
    expect(res.remaining).toBe(1);
    expect(
      fs.readdirSync(dir).some((name) => name.startsWith('agyhub_summaries_proto.pb.bak-')),
    ).toBe(true);

    expect(countProtoCacheHits(protoPath, new Set([keepId]))).toBe(1);
    expect(countProtoCacheHits(protoPath, new Set([dead1, dead2]))).toBe(0);
  });

  it('scans and cleans ghost stubs, dead locks, and stale backups without touching orphans by default', async () => {
    const env = createFixtureEnv();
    const ghostId = 'b4b304a7-7fc5-4fb6-bf28-01333f18b042';

    // Add 0 B subagent ghost stub in SQLite referencing real convId as parent
    const db = new DatabaseSync(env.paths.summariesDb);
    db.prepare(
      `INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      ghostId,
      ghostId,
      '',
      146,
      '2026-11-20T10:00:00Z',
      '[]',
      'RUN_STATE_IDLE',
      'CONVERSATION_SOURCE_INTERACTIVE',
      '',
      env.convId,
      '',
    );
    db.close();

    // Seed agyhub_summaries_proto.pb with both live + ghost entries
    const protoPath = path.join(env.paths.antigravityDir, 'agyhub_summaries_proto.pb');
    fs.writeFileSync(protoPath, buildMockSummariesProto([env.convId, ghostId]));

    // Seed presence locks: one for ghostId, one leftover orphan lock, and one active env.convId lock
    const presenceDir = path.join(env.paths.antigravityDir, 'presence');
    fs.mkdirSync(presenceDir, { recursive: true });
    const deadGhostLockPath = path.join(presenceDir, `${ghostId}.lock`);
    const deadOrphanLockPath = path.join(presenceDir, '99999999-0000-0000-0000-000000000099.lock');
    const liveLockPath = path.join(presenceDir, `${env.convId}.lock`);
    fs.writeFileSync(deadGhostLockPath, 'lock-ghost', 'utf8');
    fs.writeFileSync(deadOrphanLockPath, 'lock-orphan', 'utf8');
    fs.writeFileSync(liveLockPath, 'lock-live', 'utf8');

    // Seed 4 SQLite backups (1 oldest should be flagged stale since keepLatest=3)
    const bakNames = [
      'summaries.db.bak-2026-01-01T00-00-00-000Z',
      'summaries.db.bak-2026-01-02T00-00-00-000Z',
      'summaries.db.bak-2026-01-03T00-00-00-000Z',
      'summaries.db.bak-2026-01-04T00-00-00-000Z',
    ];
    for (const n of bakNames) {
      fs.writeFileSync(path.join(path.dirname(env.paths.summariesDb), n), 'bak', 'utf8');
    }

    const svc = new ProjectsConversationsService(env.paths);
    const listedBefore = await svc.listProjectsAndConversations({ includeArchived: true });
    const ghostEntry = listedBefore.conversations.find((c) => c.id === ghostId);
    const liveEntry = listedBefore.conversations.find((c) => c.id === env.convId);
    expect(ghostEntry?.isGarbageStub).toBe(true);
    expect(liveEntry?.isGarbageStub).toBe(false);

    const reportBefore = svc.scanGarbage(listedBefore.conversations);
    expect(reportBefore.ghostIds).toEqual([ghostId]);
    expect(reportBefore.protoCacheHits).toBe(1);
    expect(reportBefore.deadLocks.sort()).toEqual([deadGhostLockPath, deadOrphanLockPath].sort());
    expect(reportBefore.staleBackups.length).toBe(1);
    expect(reportBefore.orphanIds).toEqual([env.orphanId]);

    const res = await svc.cleanGarbage({
      cleanGhosts: true,
      cleanLocks: true,
      cleanBackups: true,
      cleanOrphans: false,
    });

    expect(res.removedGhostIds).toEqual([ghostId]);
    expect(res.protoCacheEntriesRemoved).toBe(1);
    expect(res.removedLocks).toBe(1);
    expect(res.removedBackups).toBe(1);
    expect(res.removedOrphans).toEqual([]);

    // Verify SQLite & proto preserved live conversation and removed ghost
    expect(countProtoCacheHits(protoPath, new Set([env.convId]))).toBe(1);
    expect(countProtoCacheHits(protoPath, new Set([ghostId]))).toBe(0);
    expect(fs.existsSync(deadGhostLockPath)).toBe(false);
    expect(fs.existsSync(deadOrphanLockPath)).toBe(false);
    expect(fs.existsSync(liveLockPath)).toBe(true);
    // Orphan brain untouched because cleanOrphans = false
    expect(fs.existsSync(path.join(env.paths.brainDir, env.orphanId, 'notes.md'))).toBe(true);

    const listedAfter = await svc.listProjectsAndConversations({ includeArchived: true });
    expect(listedAfter.conversations.some((c) => c.id === ghostId)).toBe(false);
    expect(listedAfter.conversations.some((c) => c.id === env.convId)).toBe(true);
  });
});

describe('Embedded XM chiptune module parser', () => {
  it('parses embedded imploder.xm patterns, instruments, and delta-PCM samples', () => {
    const raw = decodeBase64Bytes(IMPLODER_XM_BASE64);
    expect(raw.byteLength).toBe(97947);
    const mod = parseXmModule(raw);
    expect(mod.title).toBe('imploder remix');
    expect(mod.channelCount).toBe(10);
    expect(mod.patternCount).toBe(42);
    expect(mod.songLength).toBe(64);
    expect(mod.instrumentCount).toBe(14);
    expect(mod.linearPeriods).toBe(true);
    expect(mod.defaultTempo).toBe(3);
    expect(mod.defaultBpm).toBe(112);

    const activeSamples = mod.instruments.flatMap((inst) => inst.samples);
    expect(activeSamples.length).toBe(8);
    expect(activeSamples.some((s) => s.loopType === 2)).toBe(true);
    expect(activeSamples[0].pcm.length).toBe(10514);
  });

  it('supports Rewind/Fast Forward seekOrder and SONG/PATTERN/OFF repeat modes', () => {
    const mod = parseXmModule(decodeBase64Bytes(IMPLODER_XM_BASE64));
    const player = new XmAudioPlayer(mod);

    expect(player.getPositionInfo().order).toBe(0);
    player.seekOrder(1);
    expect(player.getPositionInfo().order).toBe(1);

    // Seeking backward from start wraps in song mode
    player.seekOrder(-2);
    expect(player.getPositionInfo().order).toBe(mod.songLength - 1);

    // Mid-pattern rewind snaps back to start of same pattern first
    player.seekOrder(1); // back to 0
    player.stepTicks(12 * mod.defaultTempo); // advance ~12 rows into order 0
    expect(player.getPositionInfo().order).toBe(0);
    expect(player.getPositionInfo().row).toBeGreaterThan(8);
    player.seekOrder(-1);
    expect(player.getPositionInfo().order).toBe(0);
    expect(player.getPositionInfo().row).toBe(0);

    // Pattern repeat stays on current order past 64 rows
    player.setRepeatMode('pattern');
    player.seekOrder(2);
    player.stepTicks(70 * mod.defaultTempo);
    expect(player.getPositionInfo().order).toBe(2);

    // Repeat OFF stops cleanly and fires onEnded after last order
    let ended = false;
    player.setRepeatMode('off');
    player.onEnded = () => {
      ended = true;
    };
    player.seekOrder(mod.songLength - 1 - player.getPositionInfo().order);
    expect(player.getPositionInfo().order).toBe(mod.songLength - 1);
    player.stepTicks(90 * mod.defaultTempo);
    expect(ended).toBe(true);
    expect(player.getPositionInfo().order).toBe(0);
  });
});

describe('In-place project and folder rename', () => {
  it('renames project name + disk folder in-place and syncs SQLite, raw_summary, trajectory DB, bookmarks, and Vault links', () => {
    const env = createFixtureEnv();
    const svc = new ProjectsConversationsService(env.paths, env.state);
    const projectsRoot = path.join(env.root, 'Projects');
    const oldDir = path.join(projectsRoot, 'old-name');
    fs.mkdirSync(path.join(oldDir, '.agents', 'skills'), { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'README.md'), '# Old Project\n', 'utf8');

    const proj = svc.createProject({ name: 'Old Name', folderPath: oldDir });
    const oldUri = pathToFolderUri(oldDir);

    // Register a workspace skill junction record + mock raw_summary + trajectory DB row bound to proj.id
    env.state.upsertLinkRecord({
      name: 'my-skill',
      scope: 'workspace',
      scopePath: oldDir,
      linkPath: path.join(oldDir, '.agents', 'skills', 'my-skill'),
      vaultSkillPath: path.join(env.vaultRoot, 'skills', 'my-skill'),
      createdAt: '2026-12-01T00:00:00Z',
    });

    const encVarint = (n: number): Buffer => {
      const out: number[] = [];
      let v = n;
      while (v >= 0x80) {
        out.push((v & 0x7f) | 0x80);
        v >>>= 7;
      }
      out.push(v);
      return Buffer.from(out);
    };
    const strField = (field: number, val: string): Buffer => {
      const p = Buffer.from(val, 'utf8');
      return Buffer.concat([encVarint((field << 3) | 2), encVarint(p.length), p]);
    };
    const subField = (field: number, inner: Buffer): Buffer =>
      Buffer.concat([encVarint((field << 3) | 2), encVarint(inner.length), inner]);

    const f9 = subField(9, strField(1, oldUri));
    const trajInner = Buffer.concat([
      subField(1, strField(1, oldUri)),
      strField(6, env.convId),
      strField(7, oldUri),
      strField(18, proj.id),
    ]);
    const f17 = subField(17, trajInner);
    const rawSummaryBlob = Buffer.concat([strField(1, 'Renamed Conv'), f9, f17]);

    const rw = new DatabaseSync(env.paths.summariesDb);
    rw.exec('ALTER TABLE conversation_summaries ADD COLUMN raw_summary BLOB');
    rw.prepare(
      'UPDATE conversation_summaries SET project_id = ?, workspace_uris = ?, raw_summary = ? WHERE conversation_id = ?',
    ).run(proj.id, JSON.stringify([oldUri]), rawSummaryBlob, env.convId);
    rw.close();

    fs.mkdirSync(env.paths.conversationsDir, { recursive: true });
    const trajDb = new DatabaseSync(path.join(env.paths.conversationsDir, `${env.convId}.db`));
    trajDb.exec('CREATE TABLE trajectory_metadata_blob (id text PRIMARY KEY, data BLOB)');
    trajDb.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('meta-1', trajInner);
    trajDb.close();

    // Perform instant in-place folder + project rename
    const newDir = path.join(projectsRoot, 'New Shiny Name');
    const updated = svc.renameOrUpdateProject({
      projectId: proj.id,
      name: 'New Shiny Name',
      folderPath: newDir,
      renameFolderOnDisk: true,
    });

    expect(updated.name).toBe('New Shiny Name');
    expect(updated.workspacePaths).toEqual([newDir]);
    expect(fs.existsSync(oldDir)).toBe(false);
    expect(fs.existsSync(path.join(newDir, 'README.md'))).toBe(true);

    // Verify JSON, SQLite, raw_summary protobuf, trajectory DB, bookmarks, and Vault links
    const jsonRec = JSON.parse(
      fs.readFileSync(path.join(env.paths.projectsDir, `${proj.id}.json`), 'utf8'),
    );
    const newUri = pathToFolderUri(newDir);
    expect(jsonRec.name).toBe('New Shiny Name');
    expect(jsonRec.projectResources.resources[0].folderUri).toBe(newUri);

    const ro = new DatabaseSync(env.paths.summariesDb, { readOnly: true });
    const row = ro
      .prepare('SELECT workspace_uris, raw_summary FROM conversation_summaries WHERE conversation_id = ?')
      .get(env.convId) as { workspace_uris: string; raw_summary: Uint8Array };
    ro.close();
    expect(row.workspace_uris).toBe(JSON.stringify([newUri]));
    expect(Buffer.from(row.raw_summary).toString('utf8')).toContain(newUri);
    expect(Buffer.from(row.raw_summary).toString('utf8')).not.toContain(oldUri);

    const tro = new DatabaseSync(path.join(env.paths.conversationsDir, `${env.convId}.db`), {
      readOnly: true,
    });
    const trow = tro.prepare('SELECT data FROM trajectory_metadata_blob WHERE id = ?').get('meta-1') as {
      data: Uint8Array;
    };
    tro.close();
    expect(Buffer.from(trow.data).toString('utf8')).toContain(newUri);
    expect(Buffer.from(trow.data).toString('utf8')).not.toContain(oldUri);

    const cfg = env.state.getConfig();
    expect(cfg.workspaceBookmarks).toContain(newDir);
    expect(cfg.workspaceBookmarks).not.toContain(oldDir);

    const links = env.state.getLinksIndex();
    expect(links.some((l) => l.scopePath === newDir && l.linkPath.startsWith(newDir))).toBe(true);

    // Windows case-only folder rename test + destination conflict guard
    if (process.platform === 'win32') {
      const caseDir = path.join(projectsRoot, 'new shiny name');
      const caseRenamed = svc.renameOrUpdateProject({
        projectId: proj.id,
        name: 'new shiny name',
        folderPath: caseDir,
        renameFolderOnDisk: true,
      });
      expect(caseRenamed.workspacePaths[0]).toBe(caseDir);
      expect(fs.existsSync(path.join(caseDir, 'README.md'))).toBe(true);
    }

    const collisionDir = path.join(projectsRoot, 'AlreadyExists');
    fs.mkdirSync(collisionDir, { recursive: true });
    expect(() =>
      svc.renameOrUpdateProject({
        projectId: proj.id,
        folderPath: collisionDir,
        renameFolderOnDisk: true,
      }),
    ).toThrow(/already exists/i);
  });

  it('syncs agyhub_summaries_proto.pb via updateHubSummariesProto and rewrites brain artifacts natively', async () => {
    const env = createFixtureEnv();
    const svc = new ProjectsConversationsService(env.paths, env.state);
    const oldWs = makeTempDir('agy-old-ws-');
    const newWs = makeTempDir('agy-new-ws-');

    const oldProj = svc.createProject({ name: 'OldWS', folderPath: oldWs });
    const newProj = svc.createProject({ name: 'NewWS', folderPath: newWs });

    // Seed an existing report in newWs and leave another missing
    fs.mkdirSync(path.join(newWs, 'reports'), { recursive: true });
    fs.writeFileSync(path.join(newWs, 'reports', 'Report 1.pdf'), 'pdf-bytes', 'utf8');

    // Populate agyhub_summaries_proto.pb with an entry for env.convId
    const hubProtoPath = path.join(env.paths.antigravityDir, 'agyhub_summaries_proto.pb');
    const baseSummary = encodeWireFields([
      { field: 1, wireType: 2, lenBytes: Buffer.from('Sample Test Conversation', 'utf8') },
    ]);
    const rawSummary = patchConversationSummaryProto(baseSummary, {
      projectId: oldProj.id,
      workspaceUri: oldProj.folderUris[0],
    });
    const entryBytes = encodeWireFields([
      { field: 1, wireType: 2, lenBytes: Buffer.from(env.convId, 'utf8') },
      { field: 2, wireType: 2, lenBytes: rawSummary },
    ]);
    fs.writeFileSync(
      hubProtoPath,
      encodeWireFields([{ field: 1, wireType: 2, lenBytes: entryBytes }]),
    );

    // Seed brain/<convId> with artifacts and .system_generated
    const srcBrain = path.join(env.paths.brainDir, env.convId);
    fs.mkdirSync(path.join(srcBrain, '.system_generated', 'logs'), { recursive: true });
    fs.mkdirSync(path.join(srcBrain, 'scratch'), { recursive: true });
    fs.writeFileSync(path.join(srcBrain, '.system_generated', 'logs', 'transcript.jsonl'), 'log');
    fs.writeFileSync(path.join(srcBrain, 'scratch', 'tool.py'), 'print(1)');
    fs.writeFileSync(
      path.join(srcBrain, 'implementation_plan.md'),
      [
        `Brain link: [tool](file:///c%3A/demo/brain/${env.convId}/scratch/tool.py)`,
        `Workspace URI: [pdf](${oldProj.folderUris[0]}/reports/Report%201.pdf#L1-L5)`,
        `Workspace Win: \`${path.join(oldWs, 'reports', 'Report 1.pdf')}\``,
        `Missing: [miss](${oldProj.folderUris[0]}/missing.txt)`,
      ].join('\n'),
      'utf8',
    );

    // Test copyBrainNative -> copies directly to root, skips .system_generated, preserves existing
    const newConvId = '99999999-8888-7777-6666-555555555555';
    const dstBrain = path.join(env.paths.brainDir, newConvId);
    fs.mkdirSync(dstBrain, { recursive: true });
    fs.writeFileSync(path.join(dstBrain, 'scratch_keep.txt'), 'keep');
    fs.writeFileSync(path.join(srcBrain, 'scratch_keep.txt'), 'do-not-overwrite');
    const copied = copyBrainNative(srcBrain, dstBrain);
    expect(copied).toBe(4);
    expect(fs.readFileSync(path.join(dstBrain, 'scratch_keep.txt'), 'utf8')).toBe('keep');
    expect(fs.existsSync(path.join(dstBrain, '.system_generated'))).toBe(false);
    expect(fs.existsSync(path.join(dstBrain, 'scratch', 'tool.py'))).toBe(true);
    expect(fs.existsSync(path.join(dstBrain, 'implementation_plan.md'))).toBe(true);

    const rw = rewriteBrainMarkdownLinks(dstBrain, {
      oldConvId: env.convId,
      newConvId,
      oldWorkspacePath: oldWs,
      targetWorkspacePath: newWs,
      backup: false,
    });
    expect(rw).toEqual({ filesUpdated: 1, linksUpdated: 3, skippedMissing: 1 });
    const rewrittenMd = fs.readFileSync(path.join(dstBrain, 'implementation_plan.md'), 'utf8');
    expect(rewrittenMd).toContain(`brain/${newConvId}/scratch/tool.py`);
    expect(rewrittenMd).toContain(`${newProj.folderUris[0]}/reports/Report%201.pdf#L1-L5`);
    expect(rewrittenMd).toContain(path.join(newWs, 'reports', 'Report 1.pdf'));
    expect(rewrittenMd).toContain(`${oldProj.folderUris[0]}/missing.txt`);

    // Test rebind_sqlite via moveConversationToProject updates hub proto AND brain/*.md
    const db = new DatabaseSync(env.paths.summariesDb);
    db.prepare('UPDATE conversation_summaries SET project_id = ?, workspace_uris = ? WHERE conversation_id = ?').run(
      oldProj.id,
      JSON.stringify(oldProj.folderUris),
      env.convId,
    );
    db.close();

    const moveRes = await svc.moveConversationToProject({
      conversationId: env.convId,
      targetProjectId: newProj.id,
      mode: 'rebind_sqlite',
    });
    expect(moveRes.updatedHubProto).toEqual({ updated: 1 });
    expect(moveRes.rewrittenBrainFiles).toBe(1);
    expect(moveRes.rewrittenBrainLinks).toBe(2);
    expect(fs.readFileSync(hubProtoPath).toString('utf8')).toContain(newProj.id);
    expect(fs.readFileSync(path.join(srcBrain, 'implementation_plan.md'), 'utf8')).toContain(
      path.join(newWs, 'reports', 'Report 1.pdf'),
    );

    // Direct updateHubSummariesProto no-op when empty
    expect(updateHubSummariesProto(hubProtoPath, new Map())).toEqual({ updated: 0 });
  });
});

describe('Amiga MOD & XM multi-track playlist', () => {
  it('parses embedded h0ffman_-_drop_the_panic.mod as Track 1 and imploder.xm as Track 2 and steps playback ticks', () => {
    expect(AMIGA_TRACKS[0]?.id).toBe('drop-the-panic');
    expect(AMIGA_TRACKS[1]?.id).toBe('imploder');

    const mod = parseModuleBytes(decodeBase64Bytes(DROP_THE_PANIC_MOD_BASE64));
    expect(mod.channelCount).toBeGreaterThanOrEqual(4);
    expect(mod.songLength).toBeGreaterThan(0);
    expect(mod.patterns.length).toBeGreaterThan(0);
    expect(mod.instruments.length).toBe(31);

    const modPlayer = new XmAudioPlayer(mod);
    modPlayer.stepTicks(24);
    expect(modPlayer.getPositionInfo().totalOrders).toBe(mod.songLength);

    const xm = parseModuleBytes(decodeBase64Bytes(IMPLODER_XM_BASE64));
    expect(xm.songLength).toBeGreaterThan(0);
    expect(xm.patterns.length).toBeGreaterThan(0);
  });
});

describe('Subagent parent tracking, transcript search, and Markdown export', () => {
  it('links parent/child subagents, searches transcripts/plans, and exports Markdown into vault/exports', async () => {
    const env = createFixtureEnv();
    const svc = new ProjectsConversationsService(env.paths, env.state);

    // Insert a child subagent referencing env.convId
    const childId = '22222222-3333-4444-5555-666666666666';
    const childBrain = path.join(env.paths.brainDir, childId);
    fs.mkdirSync(childBrain, { recursive: true });
    fs.writeFileSync(path.join(childBrain, 'notes.md'), 'Subagent notes about CAN bus framing\n', 'utf8');
    const db = new DatabaseSync(env.paths.summariesDb);
    db.prepare(
      `INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      childId,
      childId,
      'Child work',
      1,
      '2026-12-01T10:05:00Z',
      '[]',
      'RUN_STATE_IDLE',
      'CONVERSATION_SOURCE_INTERACTIVE',
      env.projId,
      env.convId,
      '',
    );
    db.close();

    const listed = await svc.listProjectsAndConversations({ includeArchived: true });
    const parent = listed.conversations.find((c) => c.id === env.convId);
    const child = listed.conversations.find((c) => c.id === childId);
    expect(parent?.childCount).toBe(1);
    expect(child?.parentConversationId).toBe(env.convId);
    expect(child?.parentTitle).toBe('Sample Test Conversation');

    // Full-text search across transcript.jsonl & brain/*.md
    const mdMatches = await svc.searchTranscripts({ query: 'CAN bus framing', projectId: env.projId });
    expect(mdMatches.length).toBe(1);
    expect(mdMatches[0].conversationId).toBe(childId);
    expect(mdMatches[0].stepIndex).toBe(-1);

    const noMatchesInOtherProj = await svc.searchTranscripts({
      query: 'CAN bus framing',
      projectId: 'outside-of-project',
    });
    expect(noMatchesInOtherProj).toHaveLength(0);

    // Markdown export to <vaultRoot>/exports/*.md
    const exported = await svc.exportConversationMarkdown(env.convId);
    expect(fs.existsSync(exported.outputPath)).toBe(true);
    expect(exported.outputPath.startsWith(path.join(env.vaultRoot, 'exports'))).toBe(true);
    expect(exported.markdown).toContain('# Sample Test Conversation');
    expect(exported.markdown).toContain('## Brain Artifacts');
    expect(exported.markdown).toContain('## Transcript');
    expect(exported.stepCount).toBeGreaterThan(0);
  });
});

describe('FolderTreeService (Global Personal, Workspace & Unified Conversation trees)', () => {
  it('builds annotated global, workspace, and conversation folder trees and formats ASCII tree output', async () => {
    const env = createFixtureEnv();
    const svc = new ProjectsConversationsService(env.paths, env.state);
    svc.createProject({ name: 'FixtureWS', folderPath: env.workspaceRoot });
    const treeSvc = new FolderTreeService(env.paths, env.state, svc);

    // 1. Global Personal (~/.gemini) tree with Role Annotations & heavy-dir filtering
    fs.mkdirSync(path.join(env.paths.geminiRoot, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(env.paths.geminiRoot, 'node_modules', 'pkg', 'index.js'), 'x', 'utf8');

    const globalTree = await treeSvc.inspectTree({
      scopeKind: 'global_gemini',
      maxDepth: 4,
      hideHeavy: true,
    });
    expect(globalTree.roots).toHaveLength(1);
    const rootChildren = globalTree.roots[0].children ?? [];
    expect(rootChildren.some((c) => c.name === 'node_modules')).toBe(false);
    const configNode = rootChildren.find((c) => c.name === 'config');
    expect(configNode?.antigravityRole?.label).toBe('Project Registry & Settings');
    const projectsNode = configNode?.children?.find((c) => c.name === 'projects');
    expect(projectsNode?.antigravityRole?.label).toBe('Workspace UUID JSONs');

    // 2. Unified Conversation Tree combining brain/, conversations/.db, annotations/.pbtxt
    fs.mkdirSync(env.paths.conversationsDir, { recursive: true });
    fs.writeFileSync(path.join(env.paths.conversationsDir, `${env.convId}.db`), 'dbbytes', 'utf8');
    fs.mkdirSync(env.paths.annotationsDir, { recursive: true });
    fs.writeFileSync(path.join(env.paths.annotationsDir, `${env.convId}.pbtxt`), 'title:"Test"', 'utf8');

    const convTree = await treeSvc.inspectTree({
      scopeKind: 'conversation',
      targetId: env.convId,
      maxDepth: 4,
    });
    expect(convTree.roots.some((r) => r.name.includes(`brain/${env.convId}`))).toBe(true);
    expect(convTree.roots.some((r) => r.name.includes(`conversations/${env.convId}.db`))).toBe(true);
    expect(convTree.roots.some((r) => r.name.includes(`annotations/${env.convId}.pbtxt`))).toBe(true);

    const ascii = formatAsciiFolderTree(convTree.roots);
    expect(ascii).toContain('plan.md');
    expect(ascii).toContain('transcript.jsonl');

    // 3. Workspace tree
    fs.mkdirSync(path.join(env.workspaceRoot, 'src'), { recursive: true });
    fs.writeFileSync(path.join(env.workspaceRoot, 'src', 'app.ts'), 'export const x = 1;', 'utf8');
    const wsTree = await treeSvc.inspectTree({
      scopeKind: 'workspace',
      targetId: env.workspaceRoot,
      maxDepth: 3,
    });
    expect(wsTree.roots[0].children?.some((c) => c.name === 'src')).toBe(true);
  });

  it('reads UTF-8 text preview, detects truncation and binary files, and blocks paths outside managed roots', () => {
    const env = createFixtureEnv();
    const svc = new ProjectsConversationsService(env.paths, env.state);
    svc.createProject({ name: 'FixtureWS', folderPath: env.workspaceRoot });
    const treeSvc = new FolderTreeService(env.paths, env.state, svc);

    const yamlPath = path.join(env.workspaceRoot, 'config.yaml');
    fs.writeFileSync(yamlPath, 'mode: local\ntargets:\n  - skills\n', 'utf8');
    const preview = treeSvc.readFilePreview(yamlPath);
    expect(preview.isBinary).toBe(false);
    expect(preview.truncated).toBe(false);
    expect(preview.totalLines).toBe(4);
    expect(preview.content).toContain('mode: local');

    // Truncation at maxBytes=1024
    const bigPath = path.join(env.workspaceRoot, 'big.log');
    fs.writeFileSync(bigPath, 'A'.repeat(2048), 'utf8');
    const trunc = treeSvc.readFilePreview(bigPath, 1024);
    expect(trunc.truncated).toBe(true);
    expect(trunc.content.length).toBe(1024);

    // Binary file detection
    const binPath = path.join(env.workspaceRoot, 'data.pb');
    fs.writeFileSync(binPath, Buffer.from([0x08, 0x00, 0x12, 0x03]));
    const binPrev = treeSvc.readFilePreview(binPath);
    expect(binPrev.isBinary).toBe(true);
    expect(binPrev.content).toBe('');

    // Outside-root guard
    const outsideDir = makeTempDir('agy-outside-preview-');
    const outsideFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(outsideFile, 'nope', 'utf8');
    expect(() => treeSvc.readFilePreview(outsideFile)).toThrow(/Access denied/i);
  });
});

describe('ScheduledTasksService (Scheduled sidecar detection, annotation & updates)', () => {
  it('parses and builds schedule args with CRON_TZ and --reuse-conversation', () => {
    const parsed = parseScheduleArgs([
      'CRON_TZ=Europe/Athens 0 */6 * * *',
      '--reuse-conversation',
      'agentapi',
      'new-conversation',
      '--',
      'Run the audit',
    ]);
    expect(parsed.cronTz).toBe('Europe/Athens');
    expect(parsed.cronExpression).toBe('0 */6 * * *');
    expect(parsed.reuseConversation).toBe(true);
    expect(parsed.prompt).toBe('Run the audit');

    const rebuilt = buildScheduleArgs({
      cronSchedule: 'CRON_TZ=UTC 30 9 * * 1-5',
      reuseConversation: false,
      prompt: 'Check status',
    });
    expect(rebuilt).toEqual(['CRON_TZ=UTC 30 9 * * 1-5', 'agentapi', 'new-conversation', '--', 'Check status']);

    expect(() =>
      buildScheduleArgs({ cronSchedule: 'not a cron', reuseConversation: false, prompt: 'x' }),
    ).toThrow(/Invalid 5-field cron/i);
  });

  it('detects scheduled sidecars, annotates projects/conversations, detects legacy path mismatches, and updates schedule + syncs project paths', async () => {
    const env = createFixtureEnv();
    const svc = new ProjectsConversationsService(env.paths, env.state);
    const createdProj = svc.createProject({ name: 'ansible-secrets-audit', folderPath: env.workspaceRoot });

    const sidecarId = 'ansible-secrets-audit';
    const sidecarDir = path.join(env.paths.configDir, 'sidecars', sidecarId);
    fs.mkdirSync(sidecarDir, { recursive: true });
    const staleFolder = path.join(path.dirname(env.workspaceRoot), 'legacy-location', 'ansible-secrets-audit');
    fs.writeFileSync(
      path.join(sidecarDir, 'sidecar.json'),
      JSON.stringify({
        builtin: 'schedule',
        args: [
          'CRON_TZ=Europe/Athens 0 */6 * * *',
          'agentapi',
          'new-conversation',
          '--',
          `Run audit in ${staleFolder}`,
        ],
        restart_policy: 'always',
        display_name: 'Ansible Audit',
        description: 'Every 6h',
        agent_permissions: {
          workspace_uris: [pathToFolderUri(staleFolder)],
          access_grants: [staleFolder],
        },
      }),
      'utf8',
    );

    fs.mkdirSync(env.paths.configDir, { recursive: true });
    fs.writeFileSync(
      path.join(env.paths.configDir, 'config.json'),
      JSON.stringify({
        sidecars: {
          [sidecarId]: {
            enabled: true,
            projectId: createdProj.id,
            resolvedPermissions: {
              workspaceUris: [pathToFolderUri(staleFolder)],
              accessGrants: [staleFolder],
            },
          },
        },
      }),
      'utf8',
    );

    const eventsDir = path.join(env.paths.antigravityDir, 'sidecar_data', sidecarId, 'events');
    fs.mkdirSync(eventsDir, { recursive: true });
    fs.writeFileSync(
      path.join(eventsDir, '00001.json'),
      JSON.stringify({
        timestampMs: String(Date.now()),
        payload: { newConversation: { conversationId: env.convId } },
      }),
      'utf8',
    );

    const { projects, conversations } = await svc.listProjectsAndConversations({ includeArchived: true });
    const schedSvc = new ScheduledTasksService(env.paths);
    const tasks = schedSvc.listScheduledTasks(projects, conversations);

    expect(tasks).toHaveLength(1);
    expect(tasks[0].sidecarId).toBe(sidecarId);
    expect(tasks[0].enabled).toBe(true);
    expect(tasks[0].projectId).toBe(createdProj.id);
    expect(tasks[0].hasLegacyPathMismatch).toBe(true);
    expect(tasks[0].spawnedConversationIds).toContain(env.convId.toLowerCase());

    schedSvc.annotateProjectsAndConversations(projects, conversations, tasks);
    const projEntry = projects.find((p) => p.id === createdProj.id);
    const convEntry = conversations.find((c) => c.id === env.convId);
    expect(projEntry?.scheduledSidecarId).toBe(sidecarId);
    expect(projEntry?.scheduledCron).toBe('CRON_TZ=Europe/Athens 0 */6 * * *');
    expect(convEntry?.scheduledSidecarId).toBe(sidecarId);

    const updated = schedSvc.updateScheduledTask(
      {
        sidecarId,
        enabled: false,
        cronSchedule: 'CRON_TZ=Europe/Athens 0 */12 * * *',
        reuseConversation: true,
        syncPathsToProject: true,
        projectId: createdProj.id,
      },
      projects,
      conversations,
    );

    expect(updated.enabled).toBe(false);
    expect(updated.reuseConversation).toBe(true);
    expect(updated.cronSchedule).toBe('CRON_TZ=Europe/Athens 0 */12 * * *');
    expect(updated.hasLegacyPathMismatch).toBe(false);
    expect(updated.accessGrants).toEqual([path.resolve(env.workspaceRoot)]);
    expect(updated.prompt).toContain(path.resolve(env.workspaceRoot));

    const updatedProjJson = JSON.parse(
      fs.readFileSync(path.join(env.paths.projectsDir, `${createdProj.id}.json`), 'utf8'),
    ) as { sidecar?: { sidecarId?: string } };
    expect(updatedProjJson.sidecar?.sidecarId).toBe(sidecarId);

    // Rename project folder and confirm sidecar paths auto-sync
    const renamedPath = path.join(path.dirname(env.workspaceRoot), 'ansible-secrets-audit-renamed');
    svc.renameOrUpdateProject({
      projectId: createdProj.id,
      name: 'ansible-secrets-audit-renamed',
      folderPath: renamedPath,
      renameFolderOnDisk: true,
    });

    const reloaded = await svc.listProjectsAndConversations({ includeArchived: true });
    const afterRename = schedSvc.listScheduledTasks(reloaded.projects, reloaded.conversations);
    expect(afterRename[0].hasLegacyPathMismatch).toBe(false);
    expect(afterRename[0].accessGrants).toEqual([path.resolve(renamedPath)]);
    expect(afterRename[0].prompt).toContain(path.resolve(renamedPath));
  });
});

describe('TokenMetricsService (Trajectory telemetry, mtime cache, customization budgets & export)', () => {
  it('parses conversation DB telemetry, tracks compactions, caches by mtime+size, scans customization budgets, toggles plugins, and exports CSV/JSON', async () => {
    const env = createFixtureEnv();
    const svc = new ProjectsConversationsService(env.paths, env.state);
    const createdProj = svc.createProject({ name: 'TokenWorkspace', folderPath: env.workspaceRoot });

    // Create minimal protobuf encoder for test DB blobs
    const varint = (n: number): Buffer => {
      const out: number[] = [];
      let v = BigInt(n);
      while (v >= 0x80n) {
        out.push(Number((v & 0x7fn) | 0x80n));
        v >>= 7n;
      }
      out.push(Number(v));
      return Buffer.from(out);
    };
    const kvVarint = (field: number, val: number) =>
      Buffer.concat([varint((field << 3) | 0), varint(val)]);
    const kvBytes = (field: number, data: Buffer | string) => {
      const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
      return Buffer.concat([varint((field << 3) | 2), varint(buf.length), buf]);
    };

    fs.mkdirSync(env.paths.conversationsDir, { recursive: true });
    const dbPath = path.join(env.paths.conversationsDir, `${env.convId}.db`);
    const convDb = new DatabaseSync(dbPath);
    convDb.exec(`
      CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob, size integer NOT NULL DEFAULT 0);
      CREATE TABLE steps (idx integer PRIMARY KEY, metadata blob, error_details blob);
    `);

    const gmInner = Buffer.concat([kvVarint(1, 1318), kvBytes(28, 'gemini-3.8-flash-high')]);
    convDb.prepare('INSERT INTO gen_metadata VALUES (?, ?, ?)').run(0, kvBytes(3, gmInner), 0);

    const makeLlmMeta = (latencyMs: number, promptTok: number, outTok: number, thinkTok: number) =>
      kvBytes(
        9,
        Buffer.concat([
          kvVarint(1, 1318),
          kvVarint(2, latencyMs),
          kvVarint(3, outTok + thinkTok),
          kvVarint(5, promptTok),
          kvVarint(9, outTok),
          kvVarint(10, thinkTok),
        ]),
      );
    const makeToolMeta = (toolName: string) => kvBytes(4, kvBytes(2, toolName));

    // Step 1: 40K prompt -> Step 2: 120K prompt -> Step 3: 25K prompt (compaction drop!)
    convDb.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(0, makeLlmMeta(1500, 40000, 300, 500), null);
    convDb.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(1, makeToolMeta('run_command'), null);
    convDb.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(2, makeLlmMeta(2500, 120000, 400, 600), null);
    convDb
      .prepare('INSERT INTO steps VALUES (?, ?, ?)')
      .run(3, makeToolMeta('run_command'), Buffer.from([1, 2]));
    convDb.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(4, makeLlmMeta(1000, 25000, 200, 100), null);
    convDb.close();

    // Workspace + global + plugin customizations
    fs.writeFileSync(path.join(env.workspaceRoot, 'GEMINI.md'), 'Always validate inputs.\n'.repeat(20), 'utf8');
    const wsSkillDir = path.join(env.workspaceRoot, '.agents', 'skills', 'ws-helper');
    fs.mkdirSync(wsSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(wsSkillDir, 'SKILL.md'),
      '---\nname: ws-helper\ndescription: Helps inspect workspace artifacts and status.\n---\nBody\n',
      'utf8',
    );
    const plugDir = path.join(env.paths.pluginsDir, 'demo-plugin');
    fs.mkdirSync(path.join(plugDir, 'skills', 'demo-skill'), { recursive: true });
    fs.writeFileSync(
      path.join(plugDir, 'skills', 'demo-skill', 'SKILL.md'),
      '---\nname: demo-skill\ndescription: Demo plugin capability description text.\n---\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(plugDir, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { demoMcp: { command: 'node', args: ['srv.js'] } } }),
      'utf8',
    );
    fs.mkdirSync(env.paths.configDir, { recursive: true });
    fs.writeFileSync(
      path.join(env.paths.configDir, 'config.json'),
      JSON.stringify({ plugins: { 'demo-plugin': { enabled: true } } }),
      'utf8',
    );

    // Move conv into createdProj so project rollup maps cleanly
    const db = new DatabaseSync(env.paths.summariesDb);
    db.prepare('UPDATE conversation_summaries SET project_id = ? WHERE conversation_id = ?').run(
      createdProj.id,
      env.convId,
    );
    db.close();

    const { projects, conversations } = await svc.listProjectsAndConversations({ includeArchived: true });
    const tmSvc = new TokenMetricsService(env.paths, env.state);

    // Cold scan (cacheMisses = 1)
    const ov1 = tmSvc.getOverview(projects, conversations, { workspacePath: env.workspaceRoot });
    expect(ov1.cacheMisses).toBe(1);
    expect(ov1.cacheHits).toBe(0);
    expect(ov1.totalLlmCalls).toBe(3);
    expect(ov1.totalPromptTokens).toBe(185000);
    expect(ov1.totalOutputTokens).toBe(900);
    expect(ov1.totalThinkingTokens).toBe(1200);
    expect(ov1.peakContextTokens).toBe(120000);
    expect(ov1.totalCompactions).toBe(1);
    expect(ov1.totalToolCalls).toBe(2);
    expect(ov1.totalToolErrors).toBe(1);
    expect(ov1.byModel[0].model).toBe('gemini-3.8-flash-high');
    expect(ov1.customizationBudget.rulesTokens).toBeGreaterThan(20);
    expect(ov1.customizationBudget.skillsTokens).toBeGreaterThan(10);
    expect(ov1.customizationBudget.mcpTokens).toBeGreaterThan(20);

    // Second scan hits cache (cacheHits = 1, cacheMisses = 0)
    const ov2 = tmSvc.getOverview(projects, conversations, { workspacePath: env.workspaceRoot });
    expect(ov2.cacheHits).toBe(1);
    expect(ov2.cacheMisses).toBe(0);

    // Annotate rollups + export CSV & JSON
    tmSvc.annotateProjectsAndConversations(projects, conversations, ov2);
    expect(projects.find((p) => p.id === createdProj.id)?.tokenMetrics?.promptTokens).toBe(185000);
    expect(conversations.find((c) => c.id === env.convId)?.tokenMetrics?.compactions).toBe(1);

    const csvOut = tmSvc.exportReport(ov2, 'csv', true);
    expect(csvOut.content).toContain('gemini-3.8-flash-high');
    expect(csvOut.savedPath && fs.existsSync(csvOut.savedPath)).toBe(true);

    // Toggle plugin disabled -> reduces skill & mcp customization budget tokens
    tmSvc.setPluginEnabled('demo-plugin', false);
    const afterDisable = tmSvc.scanCustomizationBudget(env.workspaceRoot);
    expect(afterDisable.plugins.find((p) => p.pluginId === 'demo-plugin')?.enabled).toBe(false);
    expect(afterDisable.otherTotalTokens).toBeLessThan(ov1.customizationBudget.otherTotalTokens);
  });

  it('syncs model pricing rates from online LiteLLM catalog JSON and falls back cleanly offline', async () => {
    const env = createFixtureEnv();
    const tmSvc = new TokenMetricsService(env.paths, env.state);

    const parsed = parseLiteLlmPricingCatalog({
      'gemini-3.8-flash': { input_cost_per_token: 0.00000075, output_cost_per_token: 0.00000375 },
      'gemini-pro-latest': { input_cost_per_token: 0.000002, output_cost_per_token: 0.000012 },
      'claude-sonnet-4-5': { input_cost_per_token: 0.000003, output_cost_per_token: 0.000015 },
    });
    expect(parsed.find((r) => r.pattern === '3.8-flash')?.inputPerMillionUsd).toBe(0.75);
    expect(parsed.find((r) => r.pattern === 'pro')?.outputPerMillionUsd).toBe(12);
    expect(parsed.find((r) => r.pattern === 'claude-sonnet')?.outputPerMillionUsd).toBe(15);

    const okFetch = async () =>
      new Response(
        JSON.stringify({
          'gemini-3.8-flash': { input_cost_per_token: 0.0000008, output_cost_per_token: 0.000004 },
          'gemini-flash-latest': { input_cost_per_token: 0.0000008, output_cost_per_token: 0.000004 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const resOk = await tmSvc.syncPricingOnline(true, okFetch as unknown as typeof fetch);
    expect(resOk.synced).toBe(true);
    expect(resOk.source).toBe('litellm-online');
    expect(resOk.rates.find((r) => r.pattern === '3.8-flash')?.inputPerMillionUsd).toBe(0.8);
    expect(env.state.getConfig().pricingSource).toBe('litellm-online');

    const failFetch = async () => {
      throw new Error('offline timeout');
    };
    const resFail = await tmSvc.syncPricingOnline(true, failFetch as unknown as typeof fetch);
    expect(resFail.synced).toBe(false);
    expect(resFail.error).toContain('offline timeout');
    expect(resFail.rates.length).toBeGreaterThan(0);
  });
});

describe('ProjectArtifactsService (_shared skip, reflected .artifacts/ junctions, .gitignore & backup routing)', () => {
  it('skips _shared in unregistered scan, creates .artifacts junctions, updates .gitignore, and routes backups/exports into project .artifacts/', async () => {
    const env = createFixtureEnv();
    const svc = new ProjectsConversationsService(env.paths, env.state);
    const backupSvc = new BackupManagerService(env.paths, env.state, svc);
    const paSvc = new ProjectArtifactsService(env.paths, env.state);

    const cfg = env.state.getConfig();
    fs.mkdirSync(path.join(cfg.projectsRoot, '_shared', 'platform-tools'), { recursive: true });
    const projDir = path.join(cfg.projectsRoot, 'SampleGitProj');
    fs.mkdirSync(path.join(projDir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(projDir, '.gitignore'), 'dist/\n', 'utf8');

    const proj = svc.createProject({ name: 'SampleGitProj', folderPath: projDir });

    // _shared must never appear as an unregistered project folder
    const unreg = svc.scanUnregisteredProjectFolders(cfg.projectsRoot);
    expect(unreg.some((u) => u.name === '_shared')).toBe(false);

    // Rebind env.convId into SampleGitProj & create a legacy flat backup first
    const db = new DatabaseSync(env.paths.summariesDb);
    db.prepare('UPDATE conversation_summaries SET project_id = ? WHERE conversation_id = ?').run(
      proj.id,
      env.convId,
    );
    db.close();

    // Disable routing temporarily to simulate a legacy flat backup in Backups/conversations/
    env.state.saveConfig({ routeBackupsAndExportsToProject: false });
    const flatBackup = await backupSvc.backupConversation({ conversationId: env.convId, format: 'zip' });
    expect(flatBackup.archivePath.startsWith(cfg.backupRoot)).toBe(true);

    // Re-enable routing & sync .artifacts/
    env.state.saveConfig({ routeBackupsAndExportsToProject: true });
    const { projects, conversations } = await svc.listProjectsAndConversations({ includeArchived: true });
    const syncRes = paSvc.syncProjectArtifacts(projects, conversations, { relocateExistingBackups: true });

    expect(syncRes.syncedProjects).toHaveLength(1);
    expect(syncRes.totalJunctionsCreated).toBe(1);
    expect(syncRes.totalMovedBackups).toBe(1);
    expect(syncRes.syncedProjects[0].gitignoreUpdated).toBe(true);

    const gitignore = fs.readFileSync(path.join(projDir, '.gitignore'), 'utf8');
    expect(gitignore).toContain('.artifacts/');

    // Relocated backup lives inside projDir/.artifacts/backups and manifest points there
    const relocatedPath = env.state.getBackups().find((b) => b.id === flatBackup.id)?.archivePath;
    expect(relocatedPath).toContain(path.join(projDir, '.artifacts', 'backups'));
    expect(relocatedPath && fs.existsSync(relocatedPath)).toBe(true);

    // Junction points to live brain dir & new export routes into .artifacts/exports/
    const brainSubdir = path.join(projDir, '.artifacts', 'brain');
    const brainLinks = fs.readdirSync(brainSubdir);
    expect(brainLinks).toHaveLength(1);
    expect(fs.existsSync(path.join(brainSubdir, brainLinks[0], 'plan.md'))).toBe(true);

    const exported = await svc.exportConversationMarkdown(env.convId);
    expect(exported.outputPath).toContain(path.join(projDir, '.artifacts', 'exports'));
    expect(fs.existsSync(exported.outputPath)).toBe(true);
  });
});

describe('LinkRewriterService & recursive protobuf path rewriter (v1.2.1)', () => {
  it('rewrites all 4+ path encodings with longest-prefix precedence, boundary safety, and no double-rewrite', () => {
    const rules = [
      {
        oldPath: 'C:\\Users\\demo\\Documents\\antigravity\\ERB',
        newPath: 'C:\\Users\\demo\\Documents\\{{{Antigravity}}}\\Projects',
      },
      {
        oldPath: 'C:\\Users\\demo\\Documents\\antigravity\\ERB\\ansible-secrets-audit',
        newPath: 'C:\\Users\\demo\\Documents\\{{{Antigravity}}}\\Projects\\ansible-secrets-audit',
      },
      {
        oldPath: 'C:\\Users\\demo\\Documents\\antigravity\\ERB\\.agents',
        newPath: 'C:\\Users\\demo\\Documents\\{{{Antigravity}}}\\Projects\\_shared\\.agents',
      },
      {
        oldPath: 'C:\\Users\\demo\\Documents\\{{{Antigravity}}}\\Projects\\ERB Projects\\LLM Agent - AAP Risk Agent',
        newPath: 'C:\\Users\\demo\\Documents\\{{{Antigravity}}}\\Projects\\LLM Agent - AAP Risk Agent',
      },
    ];

    const input = [
      'PDF: [report](file:///C:/Users/demo/Documents/antigravity/ERB/ansible-secrets-audit/reports/latest.pdf)',
      'Encoded: file:///c%3A/Users/demo/Documents/antigravity/ERB/.agents/skills/a.md',
      'Spaced: file:///c%3A/Users/demo/Documents/%7B%7B%7BAntigravity%7D%7D%7D/Projects/ERB%20Projects/LLM%20Agent%20-%20AAP%20Risk%20Agent/app.py',
      'Win: C:\\Users\\demo\\Documents\\antigravity\\ERB\\ansible-secrets-audit\\run.ps1',
      'Json2: "C:\\\\Users\\\\demo\\\\Documents\\\\antigravity\\\\ERB\\\\notes.txt"',
      'Json4: "C:\\\\\\\\Users\\\\\\\\demo\\\\\\\\Documents\\\\\\\\antigravity\\\\\\\\ERB\\\\\\\\.agents\\\\\\\\x.md"',
      'Fwd: C:/Users/demo/Documents/antigravity/ERB/README.md',
      'Wsl: /mnt/c/Users/demo/Documents/antigravity/ERB/ansible-secrets-audit/run.sh',
      'BoundaryKeep: C:\\Users\\demo\\Documents\\antigravity\\ERB_backup\\keep.txt',
    ].join('\n');

    const res = rewriteTextAllPathForms(input, rules);
    expect(res.replacements).toBe(8);
    expect(res.text).toContain(
      'file:///C:/Users/demo/Documents/%7B%7B%7BAntigravity%7D%7D%7D/Projects/ansible-secrets-audit/reports/latest.pdf',
    );
    expect(res.text).toContain(
      'file:///c%3A/Users/demo/Documents/%7B%7B%7BAntigravity%7D%7D%7D/Projects/_shared/.agents/skills/a.md',
    );
    expect(res.text).toContain(
      'file:///c%3A/Users/demo/Documents/%7B%7B%7BAntigravity%7D%7D%7D/Projects/LLM%20Agent%20-%20AAP%20Risk%20Agent/app.py',
    );
    expect(res.text).toContain(
      'C:\\Users\\demo\\Documents\\{{{Antigravity}}}\\Projects\\ansible-secrets-audit\\run.ps1',
    );
    expect(res.text).toContain(
      '"C:\\\\Users\\\\demo\\\\Documents\\\\{{{Antigravity}}}\\\\Projects\\\\notes.txt"',
    );
    expect(res.text).toContain(
      '"C:\\\\\\\\Users\\\\\\\\demo\\\\\\\\Documents\\\\\\\\{{{Antigravity}}}\\\\\\\\Projects\\\\\\\\_shared\\\\\\\\.agents\\\\\\\\x.md"',
    );
    expect(res.text).toContain(
      'C:/Users/demo/Documents/{{{Antigravity}}}/Projects/README.md',
    );
    expect(res.text).toContain(
      '/mnt/c/Users/demo/Documents/{{{Antigravity}}}/Projects/ansible-secrets-audit/run.sh',
    );
    // Boundary safety: ERB_backup must NOT be touched
    expect(res.text).toContain('C:\\Users\\demo\\Documents\\antigravity\\ERB_backup\\keep.txt');

    // Single-pass safety when oldPath is a prefix of newPath
    const nestedPrefix = rewriteTextAllPathForms('C:\\Work\\App\\index.ts', [
      { oldPath: 'C:\\Work\\App', newPath: 'C:\\Work\\App\\v2' },
    ]);
    expect(nestedPrefix.replacements).toBe(1);
    expect(nestedPrefix.text).toBe('C:\\Work\\App\\v2\\index.ts');
  });

  it('losslessly rewrites strings inside multi-level nested protobufs and recalculates varint lengths', () => {
    const oldLink = 'See [pdf](file:///C:/Old/ERB/report.pdf) now.';
    const newLink =
      'See [pdf](file:///C:/Users/demo/Documents/%7B%7B%7BAntigravity%7D%7D%7D/Projects/ansible-secrets-audit/report.pdf) now.';

    // Build a 3-level nested protobuf with varints, fixed64, binary bytes, and leaf strings
    const level3 = encodeWireFields([
      { field: 1, wireType: 0, varintVal: 42n },
      { field: 2, wireType: 2, lenBytes: Buffer.from(oldLink, 'utf8') },
      { field: 3, wireType: 2, lenBytes: Buffer.from([0x00, 0xff, 0x01, 0xfe]) },
      { field: 4, wireType: 2, lenBytes: Buffer.from('\x1b[32mDir: C:\\Old\\ERB\x1b[0m', 'utf8') },
    ]);
    const level2 = encodeWireFields([
      { field: 4, wireType: 2, lenBytes: level3 },
      { field: 5, wireType: 1, fixedBytes: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]) },
    ]);
    const level1 = encodeWireFields([
      { field: 1, wireType: 0, varintVal: 999n },
      { field: 10, wireType: 2, lenBytes: level2 },
    ]);

    const patched = rewriteProtoStringsRecursive(level1, (s) =>
      rewriteTextAllPathForms(s, [
        {
          oldPath: 'C:\\Old\\ERB',
          newPath: 'C:\\Users\\demo\\Documents\\{{{Antigravity}}}\\Projects\\ansible-secrets-audit',
        },
      ]).text,
    );

    expect(patched.changed).toBe(true);
    expect(patched.buf.length).toBeGreaterThan(level1.length);

    // Re-decode all 3 levels and confirm exact field fidelity
    const dec1 = decodeWireFields(patched.buf);
    expect(dec1[0].varintVal).toBe(999n);
    const dec2 = decodeWireFields(dec1[1].lenBytes!);
    expect(dec2[1].fixedBytes).toEqual(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
    const dec3 = decodeWireFields(dec2[0].lenBytes!);
    expect(dec3[0].varintVal).toBe(42n);
    expect(dec3[1].lenBytes!.toString('utf8')).toBe(newLink);
    expect(dec3[2].lenBytes).toEqual(Buffer.from([0x00, 0xff, 0x01, 0xfe]));
    expect(dec3[3].lenBytes!.toString('utf8')).toBe(
      '\x1b[32mDir: C:\\Users\\demo\\Documents\\{{{Antigravity}}}\\Projects\\ansible-secrets-audit\x1b[0m',
    );
  });

  it('repairs SQLite steps DBs, brain/*.md, transcripts, workspace files, and skills while honoring exclusions and backups', () => {
    const env = createFixtureEnv();
    const oldRoot = path.join(env.root, 'OldERB', 'audit-proj');
    const newRoot = path.join(env.root, 'Projects', 'audit-proj');
    const excludedId = '55a97971-6a52-4327-b41d-043f14273cae';
    const archiveDir = path.join(env.root, 'Backups', '_pre_link_rewrite');

    fs.mkdirSync(env.paths.conversationsDir, { recursive: true });
    fs.mkdirSync(newRoot, { recursive: true });
    fs.mkdirSync(path.join(env.paths.brainDir, excludedId, '.system_generated', 'logs'), {
      recursive: true,
    });
    fs.mkdirSync(path.join(env.paths.globalSkillsDir, 'audit-skill'), { recursive: true });

    const oldUri = pathToFolderUri(oldRoot);
    const newUri = pathToFolderUri(newRoot);

    const makeConvDb = (convId: string) => {
      const dbPath = path.join(env.paths.conversationsDir, `${convId}.db`);
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE steps (
          idx INTEGER PRIMARY KEY,
          step_payload BLOB,
          render_info BLOB,
          metadata BLOB
        );
      `);
      const payload = encodeWireFields([
        {
          field: 2,
          wireType: 2,
          lenBytes: encodeWireFields([
            {
              field: 1,
              wireType: 2,
              lenBytes: Buffer.from(`[report.pdf](${oldUri}/reports/report.pdf)`, 'utf8'),
            },
          ]),
        },
      ]);
      const meta = encodeWireFields([
        { field: 1, wireType: 2, lenBytes: Buffer.from(`${oldRoot}\\reports\\report.pdf`, 'utf8') },
      ]);
      db.prepare('INSERT INTO steps (idx, step_payload, render_info, metadata) VALUES (?, ?, ?, ?)').run(
        0,
        payload,
        null,
        meta,
      );
      db.close();
      return dbPath;
    };

    const targetDbPath = makeConvDb(env.convId);
    const excludedDbPath = makeConvDb(excludedId);

    // Populate brain, transcript, workspace, and global skill with legacy paths
    const brainPlan = path.join(env.paths.brainDir, env.convId, 'plan.md');
    fs.writeFileSync(brainPlan, `Open [report](${oldUri}/reports/report.pdf)\nPath: ${oldRoot}\\run.ps1\n`, 'utf8');
    const excludedBrainPlan = path.join(env.paths.brainDir, excludedId, 'plan.md');
    fs.writeFileSync(excludedBrainPlan, `Historical doc: ${oldRoot}\\run.ps1\n`, 'utf8');

    const transcriptFile = path.join(
      env.paths.brainDir,
      env.convId,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    fs.writeFileSync(
      transcriptFile,
      `${JSON.stringify({ step_index: 0, content: `Ran ${oldRoot}\\run.ps1` })}\n`,
      'utf8',
    );

    const wsScript = path.join(newRoot, 'run.ps1');
    fs.writeFileSync(wsScript, `$Root = "${oldRoot}"\n`, 'utf8');

    const skillMd = path.join(env.paths.globalSkillsDir, 'audit-skill', 'SKILL.md');
    fs.writeFileSync(skillMd, `Run script in ${oldRoot}\\scripts\\audit.py\n`, 'utf8');

    const svc = new LinkRewriterService(env.paths);
    const rules = [{ oldPath: oldRoot, newPath: newRoot }];

    // 1. Dry-run preview must NOT mutate any file
    const dryRes = svc.repairLegacyLinks({
      rules,
      workspaceDirs: [newRoot],
      excludeConversationIds: [excludedId],
      dryRun: true,
    });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.chatDbsPatched).toBe(1);
    expect(dryRes.stepBlobsUpdated).toBe(2);
    expect(dryRes.brainFilesUpdated).toBe(1);
    expect(dryRes.transcriptFilesUpdated).toBe(1);
    expect(dryRes.workspaceFilesUpdated).toBe(1);
    expect(dryRes.skillFilesUpdated).toBe(1);
    expect(fs.readFileSync(brainPlan, 'utf8')).toContain(oldRoot);

    // 2. Live apply updates everything except excluded conversation and creates backups
    const liveRes = svc.repairLegacyLinks({
      rules,
      workspaceDirs: [newRoot],
      excludeConversationIds: [excludedId],
      backupArchiveDir: archiveDir,
      dryRun: false,
    });
    expect(liveRes.dryRun).toBe(false);
    expect(liveRes.chatDbsPatched).toBe(1);
    expect(liveRes.stepBlobsUpdated).toBe(2);
    expect(liveRes.brainFilesUpdated).toBe(1);
    expect(liveRes.transcriptFilesUpdated).toBe(1);
    expect(liveRes.workspaceFilesUpdated).toBe(1);
    expect(liveRes.skillFilesUpdated).toBe(1);
    expect(liveRes.warnings).toHaveLength(0);

    // Verify target DB updated + .bak created
    const roTarget = new DatabaseSync(targetDbPath, { readOnly: true });
    const rowTarget = roTarget.prepare('SELECT step_payload, metadata FROM steps WHERE idx = 0').get() as {
      step_payload: Uint8Array;
      metadata: Uint8Array;
    };
    roTarget.close();
    expect(Buffer.from(rowTarget.step_payload).toString('utf8')).toContain(`${newUri}/reports/report.pdf`);
    expect(Buffer.from(rowTarget.metadata).toString('utf8')).toContain(`${newRoot}\\reports\\report.pdf`);
    const bakFiles = fs
      .readdirSync(env.paths.conversationsDir)
      .filter((f) => f.startsWith(`${env.convId}.db.bak-`));
    expect(bakFiles.length).toBeGreaterThanOrEqual(1);

    // Verify excluded DB and excluded brain untouched
    const roExcl = new DatabaseSync(excludedDbPath, { readOnly: true });
    const rowExcl = roExcl.prepare('SELECT metadata FROM steps WHERE idx = 0').get() as {
      metadata: Uint8Array;
    };
    roExcl.close();
    expect(Buffer.from(rowExcl.metadata).toString('utf8')).toContain(oldRoot);
    expect(fs.readFileSync(excludedBrainPlan, 'utf8')).toContain(oldRoot);

    // Verify rewritten text files + backup snapshots in archiveDir
    expect(fs.readFileSync(brainPlan, 'utf8')).toContain(`${newUri}/reports/report.pdf`);
    expect(fs.readFileSync(brainPlan, 'utf8')).toContain(`${newRoot}\\run.ps1`);
    expect(fs.readFileSync(transcriptFile, 'utf8')).toContain(newRoot.replace(/\\/g, '\\\\'));
    expect(fs.readFileSync(wsScript, 'utf8')).toContain(`$Root = "${newRoot}"`);
    expect(fs.readFileSync(skillMd, 'utf8')).toContain(`${newRoot}\\scripts\\audit.py`);
    expect(fs.existsSync(path.join(archiveDir, 'global_skills', 'audit-skill', 'SKILL.md'))).toBe(true);

    // 3. Re-running returns 0 changes (idempotent)
    const rerun = patchConversationStepBlobs(env.paths, rules, {
      excludeConversationIds: [excludedId],
      dryRun: true,
    });
    expect(rerun.dbsPatched).toBe(0);
    expect(rerun.blobsUpdated).toBe(0);
  });
});

describe('Multi-Folder Project Support & Management (v1.5.1)', () => {
  it('supports add, unlink (non-destructive), setPrimary, secondary rename/migrate, multi-root FolderTree, multi-folder Backup, and LLM Export rules across all folders', async () => {
    const env = createFixtureEnv();
    const svc = new ProjectsConversationsService(env.paths, env.state);
    const migrator = new ProjectMigratorService(env.paths, env.state, svc);
    const backupSvc = new BackupManagerService(env.paths, env.state, svc);
    const treeSvc = new FolderTreeService(env.paths, env.state, svc);
    const llmSvc = new LlmExporterService(svc);

    // Create primary + secondary folders with distinct rules & files
    const folderA = path.join(env.root, 'Projects', 'MultiPrimary');
    const folderB = path.join(env.root, 'ExtraDrive', 'test2');
    const folderC = path.join(env.root, 'ExtraDrive', 'third-auto-created');
    fs.mkdirSync(path.join(folderA, '.agents', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(folderB, '.agents', 'rules'), { recursive: true });
    fs.writeFileSync(path.join(folderA, 'primary.txt'), 'hello primary', 'utf8');
    fs.writeFileSync(path.join(folderA, '.agents', 'rules', 'alpha.md'), '# Rule Alpha\nPrimary rule.', 'utf8');
    fs.writeFileSync(path.join(folderB, 'secondary.txt'), 'hello secondary', 'utf8');
    fs.writeFileSync(path.join(folderB, '.agents', 'rules', 'beta.md'), '# Rule Beta\nSecondary rule.', 'utf8');

    const proj = svc.createProject({ name: 'Various', folderPath: folderA });
    // Rebind fixture conversation to this project so SQLite workspace_uris sync is verified
    await svc.moveConversationToProject({
      conversationId: env.convId,
      targetProjectId: proj.id,
      mode: 'rebind_sqlite',
    });

    // 1. Add secondary folder (existing) and verify duplicate rejection
    const afterAddB = svc.addProjectFolder({ projectId: proj.id, folderPath: folderB });
    expect(afterAddB.workspacePaths).toHaveLength(2);
    expect(afterAddB.workspacePaths.map((p) => path.resolve(p).toLowerCase())).toEqual([
      path.resolve(folderA).toLowerCase(),
      path.resolve(folderB).toLowerCase(),
    ]);
    expect(() => svc.addProjectFolder({ projectId: proj.id, folderPath: folderB })).toThrow(
      /already attached/i,
    );

    // Verify SQLite workspace_uris holds BOTH URIs
    const readConvWorkspaceUris = (): string[] => {
      const ro = new DatabaseSync(env.paths.summariesDb, { readOnly: true });
      const row = ro
        .prepare('SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?')
        .get(env.convId) as { workspace_uris: string };
      ro.close();
      return JSON.parse(row.workspace_uris) as string[];
    };
    expect(readConvWorkspaceUris()).toHaveLength(2);

    // 2. FolderTreeService returns BOTH folders as roots, and filters when folderPath is specified
    const multiTree = await treeSvc.inspectTree({ scopeKind: 'workspace', targetId: proj.id });
    expect(multiTree.roots).toHaveLength(2);
    expect(multiTree.subtitle).toContain('2 folders:');
    const singleTree = await treeSvc.inspectTree({
      scopeKind: 'workspace',
      targetId: proj.id,
      folderPath: folderB,
    });
    expect(singleTree.roots).toHaveLength(1);
    expect(path.resolve(singleTree.roots[0].fullPath).toLowerCase()).toBe(
      path.resolve(folderB).toLowerCase(),
    );

    // 3. LlmExporterService collects rules across ALL folders in project mode
    const exportDir = path.join(env.root, 'llm-export-out');
    const expRes = await llmSvc.exportForLlm({
      sourceKind: 'project',
      targetId: proj.id,
      format: 'single_markdown',
      outputPackage: 'folder',
      outputDir: exportDir,
      includeProjectRules: true,
      dryRun: false,
    });
    expect(expRes.primaryFilePath).toBeTruthy();
    const exportedMd = fs.readFileSync(expRes.primaryFilePath!, 'utf8');
    expect(exportedMd).toContain('Primary rule.');
    expect(exportedMd).toContain('Secondary rule.');
    expect(exportedMd).toContain('Project Folders (2)');

    // 4. BackupManagerService archives BOTH folders under workspaces/
    const bakRec = await backupSvc.backupProject({
      projectId: proj.id,
      format: 'zip',
      includeWorkspace: true,
      excludeHeavyBuildDirs: true,
    });
    const tarList = execFileSync('tar', ['-t', '-f', bakRec.archivePath], { encoding: 'utf8' });
    expect(tarList).toContain('workspaces/');
    expect(tarList).toContain('primary.txt');
    expect(tarList).toContain('secondary.txt');

    // 5. Rename secondary folder in-place while preserving primary folder
    const folderBRenamed = path.join(env.root, 'ExtraDrive', 'test2-renamed');
    const afterRenameB = svc.renameOrUpdateProject({
      projectId: proj.id,
      sourceFolderPath: folderB,
      folderPath: folderBRenamed,
      renameFolderOnDisk: true,
    });
    expect(afterRenameB.workspacePaths).toHaveLength(2);
    expect(path.resolve(afterRenameB.workspacePaths[0]).toLowerCase()).toBe(
      path.resolve(folderA).toLowerCase(),
    );
    expect(path.resolve(afterRenameB.workspacePaths[1]).toLowerCase()).toBe(
      path.resolve(folderBRenamed).toLowerCase(),
    );
    expect(fs.existsSync(path.join(folderBRenamed, 'secondary.txt'))).toBe(true);
    expect(readConvWorkspaceUris()).toHaveLength(2);

    // 6. Migrate secondary folder to a new destination while preserving primary folder
    const folderBMigrated = path.join(env.root, 'MigratedDrive', 'test2-migrated');
    const migRes = await migrator.migrateProjectFolder({
      projectId: proj.id,
      sourceFolderPath: folderBRenamed,
      targetFolderPath: folderBMigrated,
      sourceMode: 'keep_source',
    });
    expect(path.resolve(migRes.sourcePath).toLowerCase()).toBe(
      path.resolve(folderBRenamed).toLowerCase(),
    );
    expect(fs.existsSync(path.join(folderBMigrated, 'secondary.txt'))).toBe(true);
    const afterMig = svc.readProjects().get(proj.id)!;
    expect(afterMig.workspacePaths).toHaveLength(2);
    expect(path.resolve(afterMig.workspacePaths[0]).toLowerCase()).toBe(
      path.resolve(folderA).toLowerCase(),
    );
    expect(path.resolve(afterMig.workspacePaths[1]).toLowerCase()).toBe(
      path.resolve(folderBMigrated).toLowerCase(),
    );

    // 7. Add third folder with createFolderIfMissing + makePrimary, then setPrimary back to folderA
    const afterAddC = svc.addProjectFolder({
      projectId: proj.id,
      folderPath: folderC,
      createFolderIfMissing: true,
      makePrimary: true,
    });
    expect(fs.existsSync(folderC)).toBe(true);
    expect(afterAddC.workspacePaths).toHaveLength(3);
    expect(path.resolve(afterAddC.workspacePaths[0]).toLowerCase()).toBe(
      path.resolve(folderC).toLowerCase(),
    );

    const afterPromoteA = svc.setPrimaryProjectFolder({ projectId: proj.id, folderPath: folderA });
    expect(path.resolve(afterPromoteA.workspacePaths[0]).toLowerCase()).toBe(
      path.resolve(folderA).toLowerCase(),
    );

    // 8. Unlink secondary folders without deleting disk files; guard last remaining folder
    const afterUnlinkC = svc.removeProjectFolder({ projectId: proj.id, folderPath: folderC });
    expect(afterUnlinkC.workspacePaths).toHaveLength(2);
    expect(fs.existsSync(folderC)).toBe(true);

    // Safety: deleting an empty multi-folder project with deleteFolderFromDisk=true must refuse
    const emptyMultiProj = svc.createProject({ name: 'EmptyMulti', folderPath: folderC });
    svc.addProjectFolder({ projectId: emptyMultiProj.id, folderPath: folderBMigrated });
    await expect(
      svc.deleteProject({ projectId: emptyMultiProj.id, deleteFolderFromDisk: true }),
    ).rejects.toThrow(/multi-folder/i);

    // Unlink down to 1 folder, then removing the last folder must throw
    const afterUnlinkB = svc.removeProjectFolder({
      projectId: proj.id,
      folderPath: folderBMigrated,
    });
    expect(afterUnlinkB.workspacePaths).toHaveLength(1);
    expect(fs.existsSync(path.join(folderBMigrated, 'secondary.txt'))).toBe(true);
    expect(() => svc.removeProjectFolder({ projectId: proj.id, folderPath: folderA })).toThrow(
      /last remaining folder/i,
    );
  });
});
