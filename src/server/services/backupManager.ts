import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { BackupFormat, BackupRecord, ConversationEntry } from '../../shared/types.js';
import { type GeminiPaths, slugifyProjectName } from '../paths.js';
import type { PluginStateStore } from '../state.js';
import type { ProjectsConversationsService } from './projectsConversations.js';
import { getProjectArtifactsSubdir } from './projectArtifacts.js';

const execFileAsync = promisify(execFile);

const HEAVY_BUILD_DIRS = new Set([
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  'target',
  '.next',
]);

function copyDirClean(
  src: string,
  dest: string,
  options?: { excludeNames?: Set<string> },
): number {
  if (!fs.existsSync(src)) return 0;
  let count = 0;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (options?.excludeNames?.has(entry.name)) continue;
    const srcChild = path.join(src, entry.name);
    const destChild = path.join(dest, entry.name);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(srcChild);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      count += copyDirClean(srcChild, destChild, options);
    } else if (st.isFile()) {
      fs.copyFileSync(srcChild, destChild);
      count += 1;
    }
  }
  return count;
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function getTarExecutable(): string {
  if (process.platform === 'win32') {
    const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (fs.existsSync(sysTar)) return sysTar;
    return 'tar.exe';
  }
  return 'tar';
}

export class BackupManagerService {
  constructor(
    private readonly paths: GeminiPaths,
    private readonly state: PluginStateStore,
    private readonly projectsService: ProjectsConversationsService,
  ) {}

  getBackupsWithStatus(): BackupRecord[] {
    return this.state.getBackups().map((rec) => ({
      ...rec,
      fileStillExists: fs.existsSync(rec.archivePath),
    }));
  }

  private stageConversationInto(conv: ConversationEntry, stageConvDir: string): number {
    let files = 0;
    fs.mkdirSync(stageConvDir, { recursive: true });
    fs.writeFileSync(
      path.join(stageConvDir, 'conversation.json'),
      JSON.stringify(conv, null, 2),
      'utf8',
    );
    files += 1;

    if (conv.brainPath && fs.existsSync(conv.brainPath)) {
      files += copyDirClean(conv.brainPath, path.join(stageConvDir, 'brain'));
    }

    const convBase =
      conv.source === 'antigravity-cli'
        ? this.paths.cliConversationsDir
        : this.paths.conversationsDir;
    for (const ext of ['.db', '.pb']) {
      const dbFile = path.join(convBase, `${conv.id}${ext}`);
      if (fs.existsSync(dbFile)) {
        const destDir = path.join(stageConvDir, 'conversations');
        fs.mkdirSync(destDir, { recursive: true });
        fs.copyFileSync(dbFile, path.join(destDir, `${conv.id}${ext}`));
        files += 1;
      }
    }

    const annotationFile = path.join(this.paths.annotationsDir, `${conv.id}.pbtxt`);
    if (fs.existsSync(annotationFile)) {
      const destDir = path.join(stageConvDir, 'annotations');
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(annotationFile, path.join(destDir, `${conv.id}.pbtxt`));
      files += 1;
    }

    const recDir = path.join(this.paths.recordingsDir, conv.id);
    if (fs.existsSync(recDir)) {
      files += copyDirClean(recDir, path.join(stageConvDir, 'browser_recordings'));
    }

    return files;
  }

  private async compressStagingDir(
    stagingDir: string,
    archivePath: string,
    format: BackupFormat,
  ): Promise<{ bytes: number; sha256: string }> {
    fs.mkdirSync(path.dirname(archivePath), { recursive: true });
    if (fs.existsSync(archivePath)) {
      fs.rmSync(archivePath, { force: true });
    }

    const tarBin = getTarExecutable();
    const args =
      format === 'zip'
        ? ['-a', '-c', '-f', archivePath, '-C', stagingDir, '.']
        : ['-c', '-z', '-f', archivePath, '-C', stagingDir, '.'];

    await execFileAsync(tarBin, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    await execFileAsync(tarBin, ['-t', '-f', archivePath], {
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });

    const st = fs.statSync(archivePath);
    if (st.size === 0) {
      throw new Error(`Generated archive is empty: ${archivePath}`);
    }
    const sha256 = await sha256File(archivePath);
    return { bytes: st.size, sha256 };
  }

  async backupConversation(params: {
    conversationId: string;
    format?: BackupFormat;
    outputDir?: string;
  }): Promise<BackupRecord> {
    const format: BackupFormat = params.format ?? 'zip';
    const { conversations } = await this.projectsService.listProjectsAndConversations({
      includeArchived: true,
    });
    const conv = conversations.find((c) => c.id === params.conversationId);
    if (!conv) {
      throw new Error(`Conversation not found: ${params.conversationId}`);
    }

    const cfg = this.state.getConfig();
    const useProjectArtifacts =
      !params.outputDir?.trim() &&
      (cfg.routeBackupsAndExportsToProject ?? true) &&
      Boolean(conv.workspacePath && fs.existsSync(conv.workspacePath));
    const backupRoot = params.outputDir?.trim()
      ? path.resolve(params.outputDir.trim())
      : useProjectArtifacts
        ? getProjectArtifactsSubdir(conv.workspacePath!, 'backups')
        : path.join(cfg.backupRoot, 'conversations');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const slug = slugifyProjectName(conv.title).slice(0, 48);
    const ext = format === 'zip' ? 'zip' : 'tar.gz';
    const archivePath = path.join(backupRoot, `${slug}_${conv.id.slice(0, 8)}_${stamp}.${ext}`);

    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-backup-conv-'));
    try {
      const itemCount = this.stageConversationInto(conv, staging);
      fs.writeFileSync(
        path.join(staging, 'backup-manifest.json'),
        JSON.stringify(
          {
            kind: 'conversation',
            conversationId: conv.id,
            title: conv.title,
            projectId: conv.projectId,
            projectName: conv.projectName,
            createdAt: new Date().toISOString(),
            itemCount,
          },
          null,
          2,
        ),
        'utf8',
      );

      const { bytes, sha256 } = await this.compressStagingDir(staging, archivePath, format);
      const record: BackupRecord = {
        id: crypto.randomUUID(),
        kind: 'conversation',
        targetId: conv.id,
        targetName: conv.title,
        format,
        archivePath,
        bytes,
        sha256,
        includesWorkspace: false,
        itemCount,
        createdAt: new Date().toISOString(),
        fileStillExists: true,
      };
      this.state.appendBackupRecord(record);
      return record;
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  async backupProject(params: {
    projectId: string;
    format?: BackupFormat;
    includeWorkspace?: boolean;
    excludeHeavyBuildDirs?: boolean;
    outputDir?: string;
  }): Promise<BackupRecord> {
    const format: BackupFormat = params.format ?? 'zip';
    const includeWorkspace = Boolean(params.includeWorkspace);
    const excludeHeavy = params.excludeHeavyBuildDirs !== false;

    const { projects, conversations } = await this.projectsService.listProjectsAndConversations({
      includeArchived: true,
    });
    const project = projects.find((p) => p.id === params.projectId);
    if (!project) {
      throw new Error(`Project not found: ${params.projectId}`);
    }

    const projConversations = conversations.filter((c) => c.projectId === params.projectId);
    const cfg = this.state.getConfig();
    const projWs = project.workspacePaths[0];
    const useProjectArtifacts =
      !params.outputDir?.trim() &&
      (cfg.routeBackupsAndExportsToProject ?? true) &&
      Boolean(projWs && fs.existsSync(projWs));
    const backupRoot = params.outputDir?.trim()
      ? path.resolve(params.outputDir.trim())
      : useProjectArtifacts
        ? getProjectArtifactsSubdir(projWs!, 'backups')
        : path.join(cfg.backupRoot, 'projects');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const slug = slugifyProjectName(project.name).slice(0, 48);
    const ext = format === 'zip' ? 'zip' : 'tar.gz';
    const archivePath = path.join(backupRoot, `${slug}_${stamp}.${ext}`);

    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-backup-proj-'));
    try {
      let itemCount = 0;
      const projJson = path.join(this.paths.projectsDir, `${project.id}.json`);
      if (fs.existsSync(projJson)) {
        fs.copyFileSync(projJson, path.join(staging, `${project.id}.json`));
        itemCount += 1;
      }

      for (const conv of projConversations) {
        itemCount += this.stageConversationInto(
          conv,
          path.join(staging, 'conversations', conv.id),
        );
      }

      if (includeWorkspace && project.workspacePaths.length > 0) {
        const existingWorkspaces = project.workspacePaths.filter((wp) => fs.existsSync(wp));
        if (existingWorkspaces.length === 1 && project.workspacePaths.length === 1) {
          itemCount += copyDirClean(existingWorkspaces[0], path.join(staging, 'workspace'), {
            excludeNames: excludeHeavy ? HEAVY_BUILD_DIRS : undefined,
          });
        } else if (existingWorkspaces.length > 0) {
          const usedDirNames = new Set<string>();
          for (let i = 0; i < existingWorkspaces.length; i += 1) {
            const wp = existingWorkspaces[i];
            const baseSlug = slugifyProjectName(path.basename(wp) || `folder_${i + 1}`).slice(0, 40);
            let folderKey = `${String(i + 1).padStart(2, '0')}_${baseSlug}`;
            let suffix = 2;
            while (usedDirNames.has(folderKey.toLowerCase())) {
              folderKey = `${String(i + 1).padStart(2, '0')}_${baseSlug}_${suffix}`;
              suffix += 1;
            }
            usedDirNames.add(folderKey.toLowerCase());
            itemCount += copyDirClean(wp, path.join(staging, 'workspaces', folderKey), {
              excludeNames: excludeHeavy ? HEAVY_BUILD_DIRS : undefined,
            });
          }
        }
      }

      fs.writeFileSync(
        path.join(staging, 'backup-manifest.json'),
        JSON.stringify(
          {
            kind: 'project',
            projectId: project.id,
            projectName: project.name,
            workspacePaths: project.workspacePaths,
            conversationCount: projConversations.length,
            includeWorkspace,
            excludeHeavyBuildDirs: excludeHeavy,
            createdAt: new Date().toISOString(),
            itemCount,
          },
          null,
          2,
        ),
        'utf8',
      );

      const { bytes, sha256 } = await this.compressStagingDir(staging, archivePath, format);
      const record: BackupRecord = {
        id: crypto.randomUUID(),
        kind: 'project',
        targetId: project.id,
        targetName: project.name,
        format,
        archivePath,
        bytes,
        sha256,
        includesWorkspace: includeWorkspace,
        itemCount,
        createdAt: new Date().toISOString(),
        fileStillExists: true,
      };
      this.state.appendBackupRecord(record);
      return record;
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
}
