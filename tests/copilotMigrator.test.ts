import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { getGeminiPaths, pathToFolderUri } from '../src/server/paths.js';
import { PluginStateStore } from '../src/server/state.js';
import { ProjectsConversationsService } from '../src/server/services/projectsConversations.js';
import { BackupManagerService } from '../src/server/services/backupManager.js';
import {
  CopilotMigratorService,
  chunkM365TranscriptMarkdown,
} from '../src/server/services/copilotMigrator.js';

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function createCopilotFixture() {
  delete process.env.ANTIGRAVITY_LS_ADDRESS;
  delete process.env.ANTIGRAVITY_CSRF_TOKEN;

  const root = makeTempDir('agy-copilot-test-');
  const geminiRoot = path.join(root, '.gemini');
  const vaultRoot = path.join(root, 'Vault');
  const workspaceRoot = path.join(root, 'SampleWorkspace');
  const dataDir = path.join(root, 'plugin_data');
  const paths = getGeminiPaths(geminiRoot);

  fs.mkdirSync(paths.projectsDir, { recursive: true });
  fs.mkdirSync(paths.globalSkillsDir, { recursive: true });
  fs.mkdirSync(paths.brainDir, { recursive: true });
  fs.mkdirSync(paths.recordingsDir, { recursive: true });
  fs.mkdirSync(paths.conversationsDir, { recursive: true });
  fs.mkdirSync(paths.cliBrainDir, { recursive: true });
  fs.mkdirSync(workspaceRoot, { recursive: true });

  // Workspace customizations (.agent/rules, .agent/skills, .agent/workflows)
  fs.mkdirSync(path.join(workspaceRoot, '.agent', 'rules'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceRoot, '.agent', 'rules', 'coding-standards.md'),
    '# Coding Standards\nAlways use strict TypeScript and write unit tests.\n',
    'utf8',
  );
  fs.mkdirSync(path.join(workspaceRoot, '.agent', 'skills', 'deploy-helper'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceRoot, '.agent', 'skills', 'deploy-helper', 'SKILL.md'),
    '---\nname: deploy-helper\ndescription: Deployment helper skill\n---\n\nRun npm run package.\n',
    'utf8',
  );
  fs.mkdirSync(path.join(workspaceRoot, '.agent', 'workflows'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceRoot, '.agent', 'workflows', 'release-check.md'),
    '# Release Check\n1. Run typecheck\n2. Run tests\n',
    'utf8',
  );
  fs.writeFileSync(path.join(workspaceRoot, 'index.ts'), 'export const hello = "world";\n', 'utf8');

  const projId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const wsUri = pathToFolderUri(workspaceRoot);
  fs.writeFileSync(
    path.join(paths.projectsDir, `${projId}.json`),
    JSON.stringify({
      id: projId,
      name: 'Sample Copilot Project',
      projectResources: {
        resources: [{ folderUri: wsUri }],
      },
    }),
    'utf8',
  );

  const convId = '11111111-2222-4333-8444-555555555555';
  const convNoTranscriptId = '22222222-3333-4444-8555-666666666666';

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
      group_id text NOT NULL DEFAULT "",
      raw_summary blob
    );
  `);
  const insert = db.prepare(`
    INSERT INTO conversation_summaries (
      conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source, project_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insert.run(
    convId,
    'API Refactor Session',
    'Refactored auth middleware and added Vitest coverage',
    4,
    '2026-12-17T10:00:00Z',
    JSON.stringify([wsUri]),
    'IDLE',
    'antigravity',
    projId,
  );
  insert.run(
    convNoTranscriptId,
    'Design Brainstorm Only',
    'Captured architecture notes in brain plan',
    1,
    '2026-12-17T09:00:00Z',
    JSON.stringify([wsUri]),
    'IDLE',
    'antigravity',
    projId,
  );
  db.close();

  // Brain & transcript for convId
  const brain1 = path.join(paths.brainDir, convId);
  const logs1 = path.join(brain1, '.system_generated', 'logs');
  fs.mkdirSync(logs1, { recursive: true });
  fs.writeFileSync(
    path.join(brain1, 'implementation_plan.md'),
    '# Implementation Plan\nSee [index.ts](file:///c:/Users/demo/SampleWorkspace/index.ts) for details.\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(logs1, 'transcript.jsonl'),
    [
      JSON.stringify({
        step_index: 0,
        source: 'USER',
        type: 'USER_INPUT',
        created_at: '2026-12-17T09:50:00Z',
        content: 'Please refactor the auth middleware.',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-17T09:51:00Z',
        content: 'I inspected the middleware and updated token verification.',
        tool_calls: [
          { name: 'read_file', args: { Path: 'src/auth.ts' } },
          { name: 'edit_file', args: { Path: 'src/auth.ts' } },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        source: 'USER',
        type: 'USER_INPUT',
        created_at: '2026-12-17T09:55:00Z',
        content: 'Add unit tests for expired tokens.',
      }),
      JSON.stringify({
        step_index: 3,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-17T09:56:00Z',
        content: 'Added Vitest unit tests covering expired JWTs.',
        tool_calls: [{ name: 'write_file', args: { Path: 'tests/auth.test.ts' } }],
      }),
    ].join('\n') + '\n',
    'utf8',
  );

  // Brain without transcript for convNoTranscriptId
  const brain2 = path.join(paths.brainDir, convNoTranscriptId);
  fs.mkdirSync(brain2, { recursive: true });
  fs.writeFileSync(path.join(brain2, 'task.md'), '- [x] Draft architecture\n', 'utf8');

  const state = new PluginStateStore(dataDir);
  state.saveConfig({
    ...state.getConfig(),
    geminiRoot,
    vaultRoot,
    backupRoot: path.join(root, 'Backups'),
    routeBackupsAndExportsToProject: true,
  });
  const projectsService = new ProjectsConversationsService(paths, state);
  const backupService = new BackupManagerService(paths, state, projectsService);
  const copilotService = new CopilotMigratorService(paths, state, projectsService);

  return {
    root,
    paths,
    state,
    workspaceRoot,
    projId,
    convId,
    convNoTranscriptId,
    projectsService,
    backupService,
    copilotService,
  };
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup issues
    }
  }
});

describe('CopilotMigratorService', () => {
  it('exports a live conversation to VS Code Copilot Chat v3 JSON with tool call formatting and fallback for missing transcript', async () => {
    const env = createCopilotFixture();
    const outDir = path.join(env.root, 'out-vscode-single');

    const res = await env.copilotService.exportOrMigrate({
      sourceKind: 'conversation',
      targetId: env.convId,
      targetPlatform: 'vscode_copilot',
      deliveryMode: 'portable_export',
      outputPackage: 'folder',
      outputDir: outDir,
      toolCallDetail: 'concise',
      requesterUsername: 'michael',
    });

    expect(res.dryRun).toBe(false);
    expect(res.conversationsConverted).toBe(1);
    expect(res.turnsConverted).toBe(2);
    expect(res.artifactsCopied).toBe(1);
    expect(res.customizationsConverted).toEqual({ rules: 1, skills: 1, workflows: 1 });

    const chatFile = path.join(outDir, 'chat-sessions', 'API-Refactor-Session_11111111.copilot-chat.json');
    expect(fs.existsSync(chatFile)).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(chatFile, 'utf8'));
    expect(parsed.version).toBe(3);
    expect(parsed.sessionId).toBe(env.convId);
    expect(parsed.requesterUsername).toBe('michael');
    expect(parsed.responderUsername).toBe('GitHub Copilot');
    expect(parsed.requests).toHaveLength(2);
    expect(parsed.requests[0].message.text).toContain('refactor the auth middleware');
    expect(parsed.requests[0].response[0].value.value).toContain('Tools used:');
    expect(parsed.requests[0].response[0].value.value).toContain('`read_file`');

    // Missing transcript fallback
    const fallbackOut = path.join(env.root, 'out-vscode-fallback');
    const fallbackRes = await env.copilotService.exportOrMigrate({
      sourceKind: 'conversation',
      targetId: env.convNoTranscriptId,
      targetPlatform: 'vscode_copilot',
      deliveryMode: 'portable_export',
      outputDir: fallbackOut,
      toolCallDetail: 'omit',
    });
    expect(fallbackRes.turnsConverted).toBe(1);
    expect(fallbackRes.warnings.some((w) => w.includes('no transcript.jsonl'))).toBe(true);
  });

  it('performs direct workspace migration with idempotent delimited merge and .bak backup', async () => {
    const env = createCopilotFixture();
    const existingInstructions = path.join(env.workspaceRoot, '.github', 'copilot-instructions.md');
    fs.mkdirSync(path.dirname(existingInstructions), { recursive: true });
    fs.writeFileSync(existingInstructions, '# Existing Team Rules\nNever delete user instructions.\n', 'utf8');

    const first = await env.copilotService.exportOrMigrate({
      sourceKind: 'project',
      targetId: env.projId,
      targetPlatform: 'vscode_copilot',
      deliveryMode: 'direct_workspace',
      targetWorkspacePath: env.workspaceRoot,
    });

    expect(first.conversationsConverted).toBe(2);
    const mergedText1 = fs.readFileSync(existingInstructions, 'utf8');
    expect(mergedText1).toContain('# Existing Team Rules');
    expect(mergedText1).toContain('<!-- ANTIGRAVITY-MIGRATION:START -->');
    expect(mergedText1).toContain('<!-- ANTIGRAVITY-MIGRATION:END -->');

    // Verify converted .github customizations
    expect(
      fs.existsSync(path.join(env.workspaceRoot, '.github', 'instructions', 'coding-standards.instructions.md')),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(env.workspaceRoot, '.github', 'skills', 'deploy-helper', 'SKILL.md')),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(env.workspaceRoot, '.github', 'prompts', 'release-check.prompt.md')),
    ).toBe(true);

    // Run a second time: must remain idempotent (only 1 delimiter block) and create .bak-*
    await env.copilotService.exportOrMigrate({
      sourceKind: 'project',
      targetId: env.projId,
      targetPlatform: 'vscode_copilot',
      deliveryMode: 'direct_workspace',
      targetWorkspacePath: env.workspaceRoot,
    });
    const mergedText2 = fs.readFileSync(existingInstructions, 'utf8');
    expect(mergedText2.match(/<!-- ANTIGRAVITY-MIGRATION:START -->/g)?.length).toBe(1);
    const githubFiles = fs.readdirSync(path.join(env.workspaceRoot, '.github'));
    expect(githubFiles.some((f) => f.startsWith('copilot-instructions.md.bak-'))).toBe(true);
  });

  it('detects VS Code workspaceStorage and safely injects sessions into chatSessions/ and state.vscdb', async () => {
    const env = createCopilotFixture();
    const fakeVsCodeRoot = path.join(env.root, 'FakeVsCodeStorage');
    const hashDir = path.join(fakeVsCodeRoot, 'abcdef123456');
    fs.mkdirSync(hashDir, { recursive: true });
    fs.writeFileSync(
      path.join(hashDir, 'workspace.json'),
      JSON.stringify({ folder: pathToFolderUri(env.workspaceRoot) }),
      'utf8',
    );

    const stateDbPath = path.join(hashDir, 'state.vscdb');
    const db = new DatabaseSync(stateDbPath);
    db.exec('CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);');
    db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run(
      'chat.ChatSessionStore.index',
      JSON.stringify({
        version: 1,
        entries: {
          '99999999-9999-4999-8999-999999999999': {
            sessionId: '99999999-9999-4999-8999-999999999999',
            title: 'Pre-existing Copilot Chat',
            lastMessageDate: 1700000000000,
          },
        },
      }),
    );
    db.close();

    const detected = await env.copilotService.detectVsCodeWorkspaces(env.workspaceRoot, [
      { edition: 'stable', root: fakeVsCodeRoot },
    ]);
    expect(detected.matches).toHaveLength(1);
    expect(detected.matches[0].storageDir).toBe(hashDir);

    const res = await env.copilotService.exportOrMigrate(
      {
        sourceKind: 'conversation',
        targetId: env.convId,
        targetPlatform: 'vscode_copilot',
        deliveryMode: 'direct_vscode_storage',
        targetWorkspacePath: env.workspaceRoot,
      },
      { vsCodeStorageRoots: [{ edition: 'stable', root: fakeVsCodeRoot }] },
    );

    expect(res.vsCodeInjectedSessions).toBe(1);
    expect(res.vsCodeStateDbBackupPath).toBeTruthy();
    expect(fs.existsSync(res.vsCodeStateDbBackupPath!)).toBe(true);
    const jsonlPath = path.join(hashDir, 'chatSessions', `${env.convId}.jsonl`);
    expect(fs.existsSync(jsonlPath)).toBe(true);
    const firstLine = JSON.parse(fs.readFileSync(jsonlPath, 'utf8').trim().split(/\r?\n/)[0]);
    expect(firstLine.kind).toBe(0);
    expect(firstLine.v.version).toBe(3);
    expect(firstLine.v.sessionId).toBe(env.convId);

    const verifyDb = new DatabaseSync(stateDbPath, { readOnly: true });
    const row = verifyDb
      .prepare(`SELECT value FROM ItemTable WHERE key = 'chat.ChatSessionStore.index'`)
      .get() as { value: string };
    verifyDb.close();
    const indexObj = JSON.parse(row.value);
    expect(indexObj.entries['99999999-9999-4999-8999-999999999999'].title).toBe(
      'Pre-existing Copilot Chat',
    );
    expect(indexObj.entries[env.convId].title).toBe('API Refactor Session');
  });

  it('exports Microsoft 365 Copilot / Copilot Studio package with <=8000-char instructions, cleaned links, and transcript chunking', async () => {
    const env = createCopilotFixture();
    // Add an oversized rule to verify 8,000-char cap
    fs.writeFileSync(
      path.join(env.workspaceRoot, '.agent', 'rules', 'huge-rule.md'),
      `# Huge Rule\n${'Rule detail line.\n'.repeat(1000)}`,
      'utf8',
    );

    const outDir = path.join(env.root, 'out-m365');
    const res = await env.copilotService.exportOrMigrate({
      sourceKind: 'project',
      targetId: env.projId,
      targetPlatform: 'm365_copilot',
      deliveryMode: 'portable_export',
      outputPackage: 'folder',
      outputDir: outDir,
    });

    expect(res.conversationsConverted).toBe(2);
    const studioPath = path.join(outDir, '00_COPILOT_STUDIO_INSTRUCTIONS.md');
    const briefPath = path.join(outDir, '01_HANDOFF_BRIEF.md');
    expect(fs.existsSync(studioPath)).toBe(true);
    expect(fs.existsSync(briefPath)).toBe(true);
    const studioText = fs.readFileSync(studioPath, 'utf8');
    expect(studioText.length).toBeLessThanOrEqual(8000);

    // Verify file:/// links were cleaned inside copied artifact Markdown
    const copiedPlan = path.join(
      outDir,
      'knowledge',
      'artifacts',
      'API-Refactor-Session_11111111',
      'implementation_plan.md',
    );
    expect(fs.existsSync(copiedPlan)).toBe(true);
    const planText = fs.readFileSync(copiedPlan, 'utf8');
    expect(planText).not.toContain('file:///');
    expect(planText).toContain('`index.ts`');

    // Verify chunking helper splits oversized transcripts cleanly
    const chunks = chunkM365TranscriptMarkdown(
      {
        id: env.convId,
        sessionUuid: env.convId,
        title: 'Large Chat',
        projectId: env.projId,
        projectName: 'Sample',
        workspacePath: null,
        source: 'antigravity',
        tags: [],
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
        preview: '',
        turns: Array.from({ length: 12 }, (_, idx) => ({
          index: idx + 1,
          userText: `Question ${idx + 1}`,
          assistantMarkdown: `Answer ${idx + 1}: ${'x'.repeat(2000)}`,
          timestampMs: Date.now(),
          toolNames: [],
        })),
        artifacts: [],
        hadTranscript: true,
      },
      6000,
    );
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0].suffix).toBe('_part01');
  });

  it('converts from an existing BackupManager .zip archive and from an exported .md file', async () => {
    const env = createCopilotFixture();

    // 1. From .zip backup archive
    const backupRec = await env.backupService.backupProject({
      projectId: env.projId,
      format: 'zip',
      includeWorkspace: true,
    });
    expect(fs.existsSync(backupRec.archivePath)).toBe(true);

    const fromZipOut = path.join(env.root, 'from-zip-vscode');
    const fromZipRes = await env.copilotService.exportOrMigrate({
      sourceKind: 'backup_archive',
      sourceFilePath: backupRec.archivePath,
      targetPlatform: 'vscode_copilot',
      deliveryMode: 'portable_export',
      outputDir: fromZipOut,
    });
    expect(fromZipRes.conversationsConverted).toBe(2);
    expect(fromZipRes.customizationsConverted.rules).toBeGreaterThanOrEqual(1);
    expect(fromZipRes.customizationsConverted.skills).toBeGreaterThanOrEqual(1);

    // 2. From exported .md file
    const mdExport = await env.projectsService.exportConversationMarkdown(env.convId);
    expect(fs.existsSync(mdExport.outputPath)).toBe(true);

    const fromMdOut = path.join(env.root, 'from-md-m365');
    const fromMdRes = await env.copilotService.exportOrMigrate({
      sourceKind: 'markdown_export',
      sourceFilePath: mdExport.outputPath,
      targetPlatform: 'm365_copilot',
      deliveryMode: 'portable_export',
      outputPackage: 'zip',
      outputDir: fromMdOut,
    });
    expect(fromMdRes.conversationsConverted).toBe(1);
    expect(fromMdRes.turnsConverted).toBe(2);
    expect(fromMdRes.archivePath).toBe(`${fromMdOut}.zip`);
    expect(fs.existsSync(`${fromMdOut}.zip`)).toBe(true);
  });

  it('performs dry-run previews without writing any files to disk', async () => {
    const env = createCopilotFixture();
    const dryOut = path.join(env.root, 'never-created-dir');

    const dryRes = await env.copilotService.exportOrMigrate({
      sourceKind: 'project',
      targetId: env.projId,
      targetPlatform: 'vscode_copilot',
      deliveryMode: 'portable_export',
      outputDir: dryOut,
      dryRun: true,
    });

    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.plannedFiles.length).toBeGreaterThan(3);
    expect(fs.existsSync(dryOut)).toBe(false);
  });

  it('detects all VS Code workspaces, multi-root .code-workspace files, and Global Empty Window even when Antigravity folder is unmatched', async () => {
    const env = createCopilotFixture();
    const fakeUserDir = path.join(env.root, 'FakeCodeUser');
    const fakeWsStorage = path.join(fakeUserDir, 'workspaceStorage');
    const fakeGlobalStorage = path.join(fakeUserDir, 'globalStorage');
    const otherFolder = path.join(env.root, 'EpikastDemo');
    fs.mkdirSync(otherFolder, { recursive: true });

    // Other VS Code workspace (different from env.workspaceRoot)
    const otherHashDir = path.join(fakeWsStorage, 'hash_other');
    fs.mkdirSync(otherHashDir, { recursive: true });
    fs.writeFileSync(
      path.join(otherHashDir, 'workspace.json'),
      JSON.stringify({ folder: pathToFolderUri(otherFolder) }),
      'utf8',
    );

    // Multi-root .code-workspace referencing env.workspaceRoot
    const codeWsFile = path.join(env.root, 'multi.code-workspace');
    fs.writeFileSync(
      codeWsFile,
      `{\n  // Multi-root comment\n  "folders": [{ "path": "./SampleWorkspace" }],\n}\n`,
      'utf8',
    );
    const multiHashDir = path.join(fakeWsStorage, 'hash_multi');
    fs.mkdirSync(multiHashDir, { recursive: true });
    fs.writeFileSync(
      path.join(multiHashDir, 'workspace.json'),
      JSON.stringify({ workspace: pathToFolderUri(codeWsFile) }),
      'utf8',
    );

    // Global Empty Window storage
    fs.mkdirSync(fakeGlobalStorage, { recursive: true });
    fs.writeFileSync(path.join(fakeGlobalStorage, 'storage.json'), '{}', 'utf8');

    // Query against an unmatched folder: MUST still return all VS Code workspaces + Global Empty Window!
    const unmatched = await env.copilotService.detectVsCodeWorkspaces(
      path.join(env.root, 'NeverOpenedInVsCode'),
      { overrideRoots: [{ edition: 'stable', root: fakeWsStorage, globalStorageDir: fakeGlobalStorage }] },
    );
    expect(unmatched.exactMatchCount).toBe(0);
    expect(unmatched.totalWorkspaceCount).toBe(2);
    expect(unmatched.matches.some((m) => m.matchKind === 'other_workspace' && m.workspacePath === otherFolder)).toBe(true);
    expect(unmatched.matches.some((m) => m.matchKind === 'global_empty_window' && m.isGlobalWindow)).toBe(true);

    // Query against env.workspaceRoot via customUserDataDir: must detect multi_root_match first
    const matched = await env.copilotService.detectVsCodeWorkspaces(env.workspaceRoot, {
      overrideRoots: [],
      customUserDataDir: fakeUserDir,
    });
    expect(matched.exactMatchCount).toBe(1);
    expect(matched.matches[0].matchKind).toBe('multi_root_match');
    expect(matched.matches[0].isMultiRoot).toBe(true);
  });

  it('injects into VS Code Global Empty Window without touching workspace .github/ and supports legacy .json format override', async () => {
    const env = createCopilotFixture();
    const fakeUserDir = path.join(env.root, 'FakeGlobalUser');
    const fakeWsStorage = path.join(fakeUserDir, 'workspaceStorage');
    const fakeGlobalStorage = path.join(fakeUserDir, 'globalStorage');
    fs.mkdirSync(fakeWsStorage, { recursive: true });
    fs.mkdirSync(fakeGlobalStorage, { recursive: true });

    const globalStateDb = path.join(fakeGlobalStorage, 'state.vscdb');
    const db = new DatabaseSync(globalStateDb);
    db.exec('CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);');
    db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run('workbench.theme', '"vs-dark"');
    db.close();

    const portableOut = path.join(env.root, 'global-handoff-out');
    const res = await env.copilotService.exportOrMigrate(
      {
        sourceKind: 'conversation',
        targetId: env.convId,
        targetPlatform: 'vscode_copilot',
        deliveryMode: 'direct_vscode_storage',
        useGlobalEmptyWindow: true,
        outputDir: portableOut,
      },
      {
        vsCodeStorageRoots: [
          { edition: 'stable', root: fakeWsStorage, globalStorageDir: fakeGlobalStorage },
        ],
      },
    );

    expect(res.vsCodeInjectedSessions).toBe(1);
    expect(
      fs.existsSync(path.join(fakeGlobalStorage, 'emptyWindowChatSessions', `${env.convId}.jsonl`)),
    ).toBe(true);
    // Original workspace must NOT have .github/ created
    expect(fs.existsSync(path.join(env.workspaceRoot, '.github'))).toBe(false);

    // Existing global state.vscdb key must remain intact alongside chat.ChatSessionStore.index
    const verifyDb = new DatabaseSync(globalStateDb, { readOnly: true });
    const themeRow = verifyDb
      .prepare(`SELECT value FROM ItemTable WHERE key = 'workbench.theme'`)
      .get() as { value: string };
    const indexRow = verifyDb
      .prepare(`SELECT value FROM ItemTable WHERE key = 'chat.ChatSessionStore.index'`)
      .get() as { value: string };
    verifyDb.close();
    expect(themeRow.value).toBe('"vs-dark"');
    expect(JSON.parse(indexRow.value).entries[env.convId].title).toBe('API Refactor Session');

    // Legacy .json format override check
    const legacyRes = await env.copilotService.exportOrMigrate(
      {
        sourceKind: 'conversation',
        targetId: env.convId,
        targetPlatform: 'vscode_copilot',
        deliveryMode: 'direct_vscode_storage',
        useGlobalEmptyWindow: true,
        vsCodeSessionFormat: 'json',
        outputDir: path.join(env.root, 'global-legacy-out'),
      },
      {
        vsCodeStorageRoots: [
          { edition: 'stable', root: fakeWsStorage, globalStorageDir: fakeGlobalStorage },
        ],
      },
    );
    expect(legacyRes.vsCodeInjectedSessions).toBe(1);
    expect(
      fs.existsSync(path.join(fakeGlobalStorage, 'emptyWindowChatSessions', `${env.convId}.json`)),
    ).toBe(true);
  });
});
