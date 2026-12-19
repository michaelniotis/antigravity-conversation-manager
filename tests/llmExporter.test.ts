import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { getGeminiPaths, pathToFolderUri } from '../src/server/paths.js';
import { PluginStateStore } from '../src/server/state.js';
import { ProjectsConversationsService } from '../src/server/services/projectsConversations.js';
import { BackupManagerService } from '../src/server/services/backupManager.js';
import { createStorageManagerServer } from '../src/server/server.js';
import {
  LlmExporterService,
  cleanAntigravityLinks,
  estimateTokensFromBytes,
  pairStepsIntoTurns,
  parseTranscriptJsonl,
  stripYamlFrontmatter,
} from '../src/server/services/llmExporter.js';

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function getTarBin(): string {
  if (process.platform === 'win32') {
    const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    return fs.existsSync(sysTar) ? sysTar : 'tar.exe';
  }
  return 'tar';
}

function createLlmExportFixture() {
  delete process.env.ANTIGRAVITY_LS_ADDRESS;
  delete process.env.ANTIGRAVITY_CSRF_TOKEN;

  const root = makeTempDir('agy-llm-export-test-');
  const geminiRoot = path.join(root, '.gemini');
  const vaultRoot = path.join(root, 'Vault');
  const workspaceRoot = path.join(root, 'HomeServers');
  const dataDir = path.join(root, 'plugin_data');
  const paths = getGeminiPaths(geminiRoot);

  fs.mkdirSync(paths.projectsDir, { recursive: true });
  fs.mkdirSync(paths.globalSkillsDir, { recursive: true });
  fs.mkdirSync(paths.brainDir, { recursive: true });
  fs.mkdirSync(paths.recordingsDir, { recursive: true });
  fs.mkdirSync(paths.conversationsDir, { recursive: true });
  fs.mkdirSync(paths.annotationsDir, { recursive: true });
  fs.mkdirSync(paths.cliBrainDir, { recursive: true });
  fs.mkdirSync(workspaceRoot, { recursive: true });

  // Workspace rules, skills, workflows (with YAML frontmatter + file:/// links to verify cleaning)
  fs.mkdirSync(path.join(workspaceRoot, '.agent', 'rules'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceRoot, '.agent', 'rules', 'infra-standards.md'),
    '---\napplyTo: "**"\n---\n\n# Infrastructure Standards\nAlways verify [inventory.yml](file:///C:/Users/demo/inventory.yml) before deploying.\n',
    'utf8',
  );
  fs.mkdirSync(path.join(workspaceRoot, '.agent', 'skills', 'docker-audit'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceRoot, '.agent', 'skills', 'docker-audit', 'SKILL.md'),
    '---\nname: docker-audit\ndescription: Audit container compose files\n---\n\nInspect compose.yaml and report exposed ports.\n',
    'utf8',
  );
  fs.mkdirSync(path.join(workspaceRoot, '.agent', 'workflows'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceRoot, '.agent', 'workflows', 'backup-verify.md'),
    '---\nmode: agent\n---\n\n# Backup Verify\n1. Check latest snapshots\n2. Validate checksums\n',
    'utf8',
  );

  const projId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const emptyProjId = 'ffffffff-1111-4222-8333-444444444444';
  const wsUri = pathToFolderUri(workspaceRoot);
  fs.writeFileSync(
    path.join(paths.projectsDir, `${projId}.json`),
    JSON.stringify({
      id: projId,
      name: 'Home Servers',
      projectResources: { resources: [{ folderUri: wsUri }] },
    }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(paths.projectsDir, `${emptyProjId}.json`),
    JSON.stringify({
      id: emptyProjId,
      name: 'Empty Project',
      projectResources: { resources: [] },
    }),
    'utf8',
  );

  const convId = '11111111-2222-4333-8444-555555555555';
  const convNoTranscriptId = '22222222-3333-4444-8555-666666666666';
  const archivedConvId = '33333333-4444-4555-8666-777777777777';
  const subagentConvId = '44444444-5555-4666-8777-888888888888';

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
      conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source, project_id, parent_conversation_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insert.run(
    convId,
    'Proxmox Cluster Planning',
    'Set up 3-node Proxmox cluster with ZFS.',
    4,
    '2026-12-10T10:00:00Z',
    JSON.stringify([wsUri]),
    'RUN_STATE_IDLE',
    'CONVERSATION_SOURCE_INTERACTIVE',
    projId,
    '',
  );
  insert.run(
    convNoTranscriptId,
    'UPS Alerting Notes',
    'NUT server configuration notes.',
    1,
    '2026-12-09T09:00:00Z',
    JSON.stringify([wsUri]),
    'RUN_STATE_IDLE',
    'CONVERSATION_SOURCE_INTERACTIVE',
    projId,
    '',
  );
  insert.run(
    archivedConvId,
    'Legacy Router Config',
    'Old router notes.',
    2,
    '2026-11-01T08:00:00Z',
    JSON.stringify([wsUri]),
    'RUN_STATE_IDLE',
    'CONVERSATION_SOURCE_INTERACTIVE',
    projId,
    '',
  );
  insert.run(
    subagentConvId,
    'Subagent Disk Check',
    'Helper subagent run.',
    2,
    '2026-12-10T10:05:00Z',
    JSON.stringify([wsUri]),
    'RUN_STATE_IDLE',
    'CONVERSATION_SOURCE_INTERACTIVE',
    projId,
    convId,
  );
  db.close();

  // Mark archivedConvId as archived in annotations
  fs.writeFileSync(
    path.join(paths.annotationsDir, `${archivedConvId}.pbtxt`),
    'title: "Legacy Router Config"\narchived: true\n',
    'utf8',
  );

  // Main conversation brain + transcript
  const brain1 = path.join(paths.brainDir, convId);
  fs.mkdirSync(path.join(brain1, '.system_generated', 'logs'), { recursive: true });
  fs.writeFileSync(
    path.join(brain1, 'implementation_plan.md'),
    '# Cluster Plan\nReview [network.md](file:///C:/Users/demo/.gemini/antigravity/brain/111/network.md) and ![topology](file:///C:/Users/demo/topo.png).\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(brain1, '.system_generated', 'logs', 'transcript.jsonl'),
    [
      JSON.stringify({
        step_index: 0,
        source: 'USER',
        type: 'USER_INPUT',
        created_at: '2026-12-10T09:50:00Z',
        content: 'How should I configure corosync for 3 nodes?',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'GENERIC',
        created_at: '2026-12-10T09:51:00Z',
        content: 'Use a dedicated VLAN for corosync and see [plan](file:///C:/Users/demo/plan.md).',
        tool_calls: [
          { name: 'read_file', args: { Path: 'C:\\config\\corosync.conf' } },
          { name: 'read_file', args: { Path: 'C:\\config\\hosts' } },
          { name: 'edit_file', args: { Path: 'C:\\config\\corosync.conf' } },
        ],
      }),
    ].join('\n'),
    'utf8',
  );

  // Second conversation: brain artifact only (no transcript.jsonl)
  const brain2 = path.join(paths.brainDir, convNoTranscriptId);
  fs.mkdirSync(brain2, { recursive: true });
  fs.writeFileSync(path.join(brain2, 'ups_notes.md'), '# UPS Notes\nConfigure upsmon.conf.\n', 'utf8');

  // Archived & subagent brains so they aren't flagged as 0 B garbage stubs
  for (const id of [archivedConvId, subagentConvId]) {
    const b = path.join(paths.brainDir, id);
    fs.mkdirSync(path.join(b, '.system_generated', 'logs'), { recursive: true });
    fs.writeFileSync(
      path.join(b, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        JSON.stringify({ step_index: 0, source: 'USER', type: 'USER_INPUT', content: `Prompt for ${id}` }),
        JSON.stringify({ step_index: 1, source: 'MODEL', type: 'GENERIC', content: `Answer for ${id}` }),
      ].join('\n'),
      'utf8',
    );
  }

  const state = new PluginStateStore(dataDir);
  state.saveConfig({
    vaultRoot,
    projectsRoot: path.join(root, 'Projects'),
    backupRoot: path.join(root, 'Backups'),
  });

  const projectsService = new ProjectsConversationsService(paths, state);
  const backupService = new BackupManagerService(paths, state, projectsService);
  const exporter = new LlmExporterService(projectsService);

  return {
    root,
    geminiRoot,
    dataDir,
    paths,
    state,
    workspaceRoot,
    projId,
    emptyProjId,
    convId,
    convNoTranscriptId,
    archivedConvId,
    subagentConvId,
    projectsService,
    backupService,
    exporter,
  };
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

describe('LlmExporter helper utilities', () => {
  it('cleans Antigravity file:/// links, backticked labels, image links, bare URIs, backtick-wrapped URIs, fragments, and malformed encoding safely', () => {
    const input =
      'See [plan.md](file:///C:/Users/demo/plan.md), [`code.ts`](file:///C:/Users/demo/code.ts#L1-L5), ![diagram](file:///C:/Users/demo/topo.png), bare file:///C:/Users/demo/notes%20v1.md#L10, backticked `file:///C:/Users/demo/wrapped.md`, and bad file:///C:/Users/%E0%A4%A/broken.md.';
    const cleaned = cleanAntigravityLinks(input);
    expect(cleaned).toContain('`plan.md`');
    expect(cleaned).toContain('`code.ts`');
    expect(cleaned).not.toContain('``code.ts``');
    expect(cleaned).toContain('[Image: diagram]');
    expect(cleaned).toContain('`notes v1.md`,');
    expect(cleaned).toContain('backticked `wrapped.md`,');
    expect(cleaned).not.toContain('``wrapped.md``');
    expect(cleaned).toContain('`broken.md`.');
    expect(cleaned).not.toContain('file:///');
  });

  it('safely skips malformed, null, and primitive JSONL transcript lines', () => {
    const dir = makeTempDir('agy-jsonl-edge-');
    const file = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(
      file,
      [
        '{not-json',
        'null',
        '123',
        '"just-a-string"',
        '[]',
        JSON.stringify({ step_index: 0, source: 'SYSTEM', content: '' }),
        JSON.stringify({ step_index: 1, source: 'USER', content: 'Hello', tool_calls: 'not-an-array' }),
        JSON.stringify({ step_index: 2, source: 'MODEL', content: 'World', tool_calls: [null, { name: 'read_file' }] }),
      ].join('\n'),
      'utf8',
    );
    const steps = parseTranscriptJsonl(file);
    expect(steps).toHaveLength(3);
    const turns = pairStepsIntoTurns(steps, true);
    expect(turns).toHaveLength(1);
    expect(turns[0].userText).toBe('Hello');
    expect(turns[0].assistantMarkdown).toContain('World');
    expect(turns[0].assistantMarkdown).toContain('`read_file`');
  });

  it('strips YAML frontmatter cleanly and estimates tokens', () => {
    const res = stripYamlFrontmatter('---\nname: test\n---\n\n# Body\nHello');
    expect(res.frontmatter).toContain('name: test');
    expect(res.body.trim()).toBe('# Body\nHello');
    expect(estimateTokensFromBytes(0)).toBe(0);
    expect(estimateTokensFromBytes(400)).toBe(100);
  });

  it('produces clean Q&A by default and concise tool summaries when enabled', () => {
    const steps = [
      { stepIndex: 0, source: 'USER', type: 'USER_INPUT', createdAt: '2026-12-10T10:00:00Z', content: 'Check disk', toolCalls: [] },
      {
        stepIndex: 1,
        source: 'MODEL',
        type: 'GENERIC',
        createdAt: '2026-12-10T10:01:00Z',
        content: 'All disks healthy.',
        toolCalls: [{ name: 'run_command' }, { name: 'run_command' }, { name: 'read_file' }],
      },
    ];
    const cleanTurns = pairStepsIntoTurns(steps, false);
    expect(cleanTurns).toHaveLength(1);
    expect(cleanTurns[0].assistantMarkdown).toBe('All disks healthy.');
    expect(cleanTurns[0].assistantMarkdown).not.toContain('Tools used');

    const withTools = pairStepsIntoTurns(steps, true);
    expect(withTools[0].assistantMarkdown).toContain('Tools used: `run_command` (2), `read_file`');

    // Leading tool-only model step with includeToolSummaries=false must not fabricate an empty turn
    const leadingToolSteps = [
      {
        stepIndex: 0,
        source: 'MODEL',
        type: 'TOOL_CALL',
        createdAt: '2026-12-10T09:59:00Z',
        content: '',
        toolCalls: [{ name: 'read_file' }],
      },
      ...steps,
    ];
    const cleanNoPhantom = pairStepsIntoTurns(leadingToolSteps, false);
    expect(cleanNoPhantom).toHaveLength(1);
    expect(cleanNoPhantom[0].userText).toBe('Check disk');
    expect(cleanNoPhantom[0].assistantMarkdown).toBe('All disks healthy.');
  });
});

describe('LlmExporterService', () => {
  it('enforces required outputDir and zero-write dry-run preview before exporting Single Markdown (.md)', async () => {
    const fx = createLlmExportFixture();

    await expect(
      fx.exporter.exportForLlm({
        sourceKind: 'project',
        targetId: fx.projId,
        format: 'single_markdown',
        outputDir: '   ',
        dryRun: true,
      }),
    ).rejects.toThrow(/outputDir/i);

    const fileInsteadOfDir = path.join(fx.root, 'not-a-dir.txt');
    fs.writeFileSync(fileInsteadOfDir, 'hello', 'utf8');
    await expect(
      fx.exporter.exportForLlm({
        sourceKind: 'project',
        targetId: fx.projId,
        format: 'single_markdown',
        outputDir: fileInsteadOfDir,
        dryRun: true,
      }),
    ).rejects.toThrow(/existing file/i);

    const outDir = path.join(fx.root, 'Exports', 'SingleMd');

    // Step 1: Mandatory dry-run writes ZERO files and does not create outDir
    const dry = await fx.exporter.exportForLlm({
      sourceKind: 'project',
      targetId: fx.projId,
      format: 'single_markdown',
      outputDir: outDir,
      dryRun: true,
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.copyableText).toBeNull();
    expect(fs.existsSync(outDir)).toBe(false);
    expect(dry.conversationsExported).toBe(2); // excludes archived & subagent by default
    expect(dry.artifactsExported).toBe(2);
    expect(dry.rulesIncluded).toBe(1);
    expect(dry.skillsIncluded).toBe(1);
    expect(dry.workflowsIncluded).toBe(1);
    expect(dry.estimatedTokens).toBeGreaterThan(0);
    expect(dry.plannedFiles).toHaveLength(1);
    expect(dry.plannedFiles[0].relativePath).toBe('Home-Servers_llm-export.md');
    expect(dry.plannedFiles[0].action).toBe('create');
    expect(dry.warnings.length).toBeGreaterThanOrEqual(1); // convNoTranscriptId warning

    // Step 2: Live export writes Single Markdown
    const live = await fx.exporter.exportForLlm({
      sourceKind: 'project',
      targetId: fx.projId,
      format: 'single_markdown',
      outputDir: outDir,
      dryRun: false,
    });
    expect(live.dryRun).toBe(false);
    expect(live.primaryFilePath && fs.existsSync(live.primaryFilePath)).toBe(true);
    expect(live.copyableText).toBeTruthy();

    const md = fs.readFileSync(live.primaryFilePath!, 'utf8');
    expect(md).toContain('# LLM Context Handoff — Home Servers');
    expect(md).toContain('## Project Rules, Skills & Workflows');
    expect(md).toContain('### Rule: infra-standards');
    expect(md).toContain('### Skill: docker-audit');
    expect(md).toContain('### Workflow: backup-verify');
    expect(md).toContain('Proxmox Cluster Planning');
    expect(md).toContain('`inventory.yml`');
    expect(md).toContain('[Image: topology]');
    expect(md).not.toContain('file:///');
    expect(md).not.toContain('applyTo:');
    expect(md).not.toContain('Tools used:'); // clean Q&A default
    // Zero Copilot-specific branding
    expect(md).not.toMatch(/copilot|workspaceStorage|state\.vscdb|\.github\/|OneDrive/i);
  });

  it('exports Flat Folder of numbered top-level .md files with no subdirectories', async () => {
    const fx = createLlmExportFixture();
    const outDir = path.join(fx.root, 'Exports', 'FlatFolder');

    const res = await fx.exporter.exportForLlm({
      sourceKind: 'project',
      targetId: fx.projId,
      format: 'flat_markdown',
      outputDir: outDir,
      dryRun: false,
    });

    expect(res.outputPath).toBe(outDir);
    expect(res.copyableText).toBeNull();
    const entries = fs.readdirSync(outDir, { withFileTypes: true });
    expect(entries.every((e) => e.isFile() && e.name.endsWith('.md'))).toBe(true);
    const names = entries.map((e) => e.name);
    expect(names).toContain('00_HANDOFF_OVERVIEW.md');
    expect(names.some((n) => n.startsWith('01_chat_01_'))).toBe(true);
    expect(names.some((n) => n.startsWith('02_artifact_'))).toBe(true);
    expect(names).toContain('03_rule_infra-standards.md');
    expect(names).toContain('03_skill_docker-audit.md');
    expect(names).toContain('03_workflow_backup-verify.md');

    const overview = fs.readFileSync(path.join(outDir, '00_HANDOFF_OVERVIEW.md'), 'utf8');
    expect(overview).toContain('## Included Files');
    expect(overview).not.toMatch(/copilot|workspaceStorage|\.github\//i);
  });

  it('exports Structured JSON (.json) respecting all 4 content toggles', async () => {
    const fx = createLlmExportFixture();
    const outDirDefault = path.join(fx.root, 'Exports', 'JsonDefault');

    const resOn = await fx.exporter.exportForLlm({
      sourceKind: 'conversation',
      targetId: fx.convId,
      format: 'json',
      outputDir: outDirDefault,
      includeHandoffHeader: true,
      includeBrainArtifacts: true,
      includeProjectRules: true,
      includeToolSummaries: true,
      dryRun: false,
    });

    const jsonText = fs.readFileSync(resOn.primaryFilePath!, 'utf8');
    expect(jsonText).not.toContain('file:///');
    expect(jsonText).not.toMatch(/copilot|workspaceStorage|\.github\//i);

    const parsed = JSON.parse(jsonText) as {
      schema: string;
      handoffInstructions: string | null;
      projectContext: { rules: unknown[]; skills: unknown[]; workflows: unknown[] };
      conversations: Array<{
        turns: Array<{ assistant: string; toolsUsed?: string[] }>;
        artifacts: Array<{ name: string; content: string }>;
      }>;
    };
    expect(parsed.schema).toBe('antigravity-llm-export/v1');
    expect(parsed.handoffInstructions).toContain('LLM Context Handoff');
    expect(parsed.projectContext.rules).toHaveLength(1);
    expect(parsed.projectContext.skills).toHaveLength(1);
    expect(parsed.projectContext.workflows).toHaveLength(1);
    expect(parsed.conversations[0].artifacts).toHaveLength(1);
    expect(parsed.conversations[0].turns[0].toolsUsed).toEqual(['read_file', 'edit_file']);
    expect(parsed.conversations[0].turns[0].assistant).toContain('Tools used:');

    // Now test toggling OFF handoff, artifacts, rules, and tools
    const outDirMinimal = path.join(fx.root, 'Exports', 'JsonMinimal');
    const resOff = await fx.exporter.exportForLlm({
      sourceKind: 'conversation',
      targetId: fx.convId,
      format: 'json',
      outputDir: outDirMinimal,
      includeHandoffHeader: false,
      includeBrainArtifacts: false,
      includeProjectRules: false,
      includeToolSummaries: false,
      dryRun: false,
    });

    const minimal = JSON.parse(fs.readFileSync(resOff.primaryFilePath!, 'utf8')) as {
      handoffInstructions: string | null;
      projectContext: { rules: unknown[]; skills: unknown[]; workflows: unknown[] };
      conversations: Array<{
        turns: Array<{ assistant: string; toolsUsed?: string[] }>;
        artifacts: unknown[];
      }>;
    };
    expect(minimal.handoffInstructions).toBeNull();
    expect(minimal.projectContext.rules).toHaveLength(0);
    expect(minimal.projectContext.skills).toHaveLength(0);
    expect(minimal.projectContext.workflows).toHaveLength(0);
    expect(minimal.conversations[0].artifacts).toHaveLength(0);
    expect(minimal.conversations[0].turns[0].toolsUsed).toBeUndefined();
    expect(minimal.conversations[0].turns[0].assistant).not.toContain('Tools used:');
  });

  it('supports .zip packaging strictly inside outputDir with backup-on-overwrite', async () => {
    const fx = createLlmExportFixture();
    const outDir = path.join(fx.root, 'Exports', 'ZipOut');

    const first = await fx.exporter.exportForLlm({
      sourceKind: 'project',
      targetId: fx.projId,
      format: 'flat_markdown',
      outputPackage: 'zip',
      outputDir: outDir,
      dryRun: false,
    });

    expect(first.archivePath).toBe(path.join(outDir, 'Home-Servers_llm-export.zip'));
    expect(first.archivePath && fs.existsSync(first.archivePath)).toBe(true);

    const listing = execFileSync(getTarBin(), ['-t', '-f', first.archivePath!], {
      encoding: 'utf8',
    });
    expect(listing).toContain('00_HANDOFF_OVERVIEW.md');
    expect(listing).toContain('03_rule_infra-standards.md');

    // Second dry-run sees existing zip and plans overwrite_with_backup
    const dryAgain = await fx.exporter.exportForLlm({
      sourceKind: 'project',
      targetId: fx.projId,
      format: 'flat_markdown',
      outputPackage: 'zip',
      outputDir: outDir,
      dryRun: true,
    });
    expect(dryAgain.plannedFiles[0].action).toBe('overwrite_with_backup');

    // Second live export creates .bak-* backup
    const second = await fx.exporter.exportForLlm({
      sourceKind: 'project',
      targetId: fx.projId,
      format: 'flat_markdown',
      outputPackage: 'zip',
      outputDir: outDir,
      dryRun: false,
    });
    expect(second.plannedFiles[0].backupPath && fs.existsSync(second.plannedFiles[0].backupPath)).toBe(true);
  });

  it('supports bulk selection, project archived/subagent filters, empty project, and backup archives (.zip & .tar.gz)', async () => {
    const fx = createLlmExportFixture();

    // Project with archived + subagents enabled exports all 4 conversations
    const allProj = await fx.exporter.exportForLlm({
      sourceKind: 'project',
      targetId: fx.projId,
      format: 'single_markdown',
      outputDir: path.join(fx.root, 'Exports', 'AllProj'),
      includeArchived: true,
      includeSubagents: true,
      dryRun: true,
    });
    expect(allProj.conversationsExported).toBe(4);

    // Bulk selection (including warning when an unknown ID is skipped)
    const bulkRes = await fx.exporter.exportForLlm({
      sourceKind: 'conversations_bulk',
      conversationIds: [fx.convId, fx.archivedConvId, '00000000-0000-4000-8000-000000000000'],
      format: 'single_markdown',
      outputDir: path.join(fx.root, 'Exports', 'BulkOut'),
      dryRun: false,
    });
    expect(bulkRes.conversationsExported).toBe(2);
    expect(bulkRes.warnings.some((w) => /not found and skipped/i.test(w))).toBe(true);
    expect(fs.readFileSync(bulkRes.primaryFilePath!, 'utf8')).toContain('Legacy Router Config');

    // Empty project handles 0 conversations cleanly with a warning
    const emptyRes = await fx.exporter.exportForLlm({
      sourceKind: 'project',
      targetId: fx.emptyProjId,
      format: 'single_markdown',
      outputDir: path.join(fx.root, 'Exports', 'EmptyProj'),
      dryRun: false,
    });
    expect(emptyRes.conversationsExported).toBe(0);
    expect(emptyRes.warnings.some((w) => /0 matching conversations/i.test(w))).toBe(true);

    // Backup archive (.zip and .tar.gz) input
    const backupOut = path.join(fx.root, 'Backups');
    const zipBackup = await fx.backupService.backupProject({
      projectId: fx.projId,
      format: 'zip',
      includeWorkspace: true,
      excludeHeavyBuildDirs: true,
      outputDir: backupOut,
    });
    const tarBackup = await fx.backupService.backupConversation({
      conversationId: fx.convId,
      format: 'tar.gz',
      outputDir: backupOut,
    });

    const fromZip = await fx.exporter.exportForLlm({
      sourceKind: 'backup_archive',
      sourceFilePath: zipBackup.archivePath,
      format: 'single_markdown',
      outputDir: path.join(fx.root, 'Exports', 'FromZip'),
      dryRun: false,
    });
    expect(fromZip.conversationsExported).toBeGreaterThanOrEqual(2);
    expect(fromZip.rulesIncluded).toBe(1);
    expect(fs.readFileSync(fromZip.primaryFilePath!, 'utf8')).toContain('Proxmox Cluster Planning');

    const fromTar = await fx.exporter.exportForLlm({
      sourceKind: 'backup_archive',
      sourceFilePath: tarBackup.archivePath,
      format: 'json',
      outputDir: path.join(fx.root, 'Exports', 'FromTar'),
      dryRun: false,
    });
    expect(fromTar.conversationsExported).toBe(1);
    expect(fs.readFileSync(fromTar.primaryFilePath!, 'utf8')).toContain('Proxmox Cluster Planning');
  });

  it('deduplicates conversations present in both GUI and CLI summary DBs during project export', async () => {
    const fx = createLlmExportFixture();

    // Seed a duplicate CLI summary row for fx.convId in the same project
    fs.mkdirSync(path.dirname(fx.paths.cliSummariesDb), { recursive: true });
    const cliDb = new DatabaseSync(fx.paths.cliSummariesDb);
    cliDb.exec(`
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
    cliDb
      .prepare(
        `INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        fx.convId,
        'Proxmox Cluster Planning (CLI Duplicate)',
        'CLI copy',
        4,
        '2026-12-10T10:00:00Z',
        JSON.stringify([pathToFolderUri(fx.workspaceRoot)]),
        'RUN_STATE_IDLE',
        'CONVERSATION_SOURCE_INTERACTIVE',
        fx.projId,
        '',
        '',
      );
    cliDb.close();

    const dry = await fx.exporter.exportForLlm({
      sourceKind: 'project',
      targetId: fx.projId,
      format: 'flat_markdown',
      outputDir: path.join(fx.root, 'Exports', 'DedupProj'),
      dryRun: true,
    });
    expect(dry.conversationsExported).toBe(2);
    const chatFiles = dry.plannedFiles.filter((f) => f.category === 'transcript');
    expect(chatFiles).toHaveLength(2);
    expect(chatFiles.some((f) => f.relativePath.includes('CLI-Duplicate'))).toBe(false);
  });

  it('wires LlmExporterService on createStorageManagerServer and removes CopilotMigratorService', () => {
    const fx = createLlmExportFixture();
    const srv = createStorageManagerServer({
      geminiRoot: fx.geminiRoot,
      dataDir: fx.dataDir,
    });
    expect(srv.llmExporterService).toBeInstanceOf(LlmExporterService);
    expect('copilotMigratorService' in srv).toBe(false);
  });
});
