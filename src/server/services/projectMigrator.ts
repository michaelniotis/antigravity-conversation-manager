import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MigrateSourceMode } from '../../shared/types.js';
import {
  folderUriToPath,
  type GeminiPaths,
  isPathInside,
  pathToFolderUri,
} from '../paths.js';
import { patchConversationStepBlobs, syncProjectWorkspaceUrisInDbs } from '../protoPatch.js';
import type { PluginStateStore } from '../state.js';
import { rewriteBrainMarkdownLinks } from './brainArtifacts.js';
import type { ProjectsConversationsService } from './projectsConversations.js';
import { syncSidecarPathsForProject } from './scheduledTasks.js';

export interface MigrationResult {
  projectId: string;
  projectName: string;
  sourcePath: string;
  targetPath: string;
  sourceMode: MigrateSourceMode;
  filesCopied: number;
  bytesCopied: number;
  junctionsRecreated: number;
  projectJsonPath: string;
  cleanupWarning: string | null;
}

function clearReadOnlyRecursive(dirPath: string): void {
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const child = path.join(cur, entry.name);
      try {
        const st = fs.lstatSync(child);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          try {
            fs.chmodSync(child, 0o777);
          } catch {
            // ignore
          }
          stack.push(child);
        } else if (st.isFile()) {
          try {
            fs.chmodSync(child, 0o666);
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore
      }
    }
  }
  try {
    fs.chmodSync(dirPath, 0o777);
  } catch {
    // ignore
  }
}

function sha256FileStream(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export class ProjectMigratorService {
  constructor(
    private readonly paths: GeminiPaths,
    private readonly state: PluginStateStore,
    private readonly projectsService: ProjectsConversationsService,
  ) {}

  protected removeSourceDirSafe(dirPath: string): { removed: boolean; error?: string } {
    try {
      clearReadOnlyRecursive(dirPath);
      fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
      return { removed: !fs.existsSync(dirPath) };
    } catch (err) {
      return {
        removed: false,
        error: (err as Error).message || String(err),
      };
    }
  }

  async migrateProjectFolder(params: {
    projectId: string;
    targetFolderPath: string;
    sourceFolderPath?: string;
    sourceMode?: MigrateSourceMode;
    newName?: string;
  }): Promise<MigrationResult> {
    const sourceMode: MigrateSourceMode = params.sourceMode ?? 'keep_source';
    const projectJsonPath = path.join(this.paths.projectsDir, `${params.projectId}.json`);
    if (!fs.existsSync(projectJsonPath)) {
      throw new Error(`Project config not found: ${projectJsonPath}`);
    }

    const rawProj = JSON.parse(fs.readFileSync(projectJsonPath, 'utf8')) as {
      id?: string;
      name?: string;
      projectResources?: { resources?: Array<{ folderUri?: string }> };
      [key: string]: unknown;
    };

    const existingResources = Array.isArray(rawProj.projectResources?.resources)
      ? [...rawProj.projectResources!.resources!]
      : [];
    let targetIdx = 0;
    if (params.sourceFolderPath?.trim()) {
      const normSource = path.resolve(params.sourceFolderPath.trim()).toLowerCase();
      targetIdx = existingResources.findIndex(
        (r) => r?.folderUri && path.resolve(folderUriToPath(r.folderUri)).toLowerCase() === normSource,
      );
      if (targetIdx < 0) {
        throw new Error(
          `Source folder "${params.sourceFolderPath.trim()}" is not attached to project "${rawProj.name || params.projectId}".`,
        );
      }
    }

    const selectedUri = existingResources[targetIdx]?.folderUri;
    if (!selectedUri) {
      throw new Error(`Project "${rawProj.name || params.projectId}" has no folderUri to migrate.`);
    }

    const sourceResolved = path.resolve(folderUriToPath(selectedUri));
    const targetResolved = path.resolve(params.targetFolderPath.trim());

    const otherConflict = existingResources.some(
      (r, idx) =>
        idx !== targetIdx &&
        r?.folderUri &&
        path.resolve(folderUriToPath(r.folderUri)).toLowerCase() === targetResolved.toLowerCase(),
    );
    if (otherConflict) {
      throw new Error(`Target folder is already attached to this project: ${targetResolved}`);
    }

    if (!fs.existsSync(sourceResolved)) {
      throw new Error(`Source project folder does not exist: ${sourceResolved}`);
    }
    const sourceLstat = fs.lstatSync(sourceResolved);
    if (sourceLstat.isSymbolicLink() || !sourceLstat.isDirectory()) {
      throw new Error(`Source project path is a symlink or non-directory: ${sourceResolved}`);
    }

    if (sourceResolved.toLowerCase() === targetResolved.toLowerCase()) {
      throw new Error('Target folder must differ from the current project folder.');
    }
    if (isPathInside(sourceResolved, targetResolved)) {
      throw new Error('Target folder cannot be inside the source project folder.');
    }
    if (isPathInside(targetResolved, sourceResolved)) {
      throw new Error('Source folder cannot be inside the target folder.');
    }

    if (fs.existsSync(targetResolved)) {
      const existing = fs.readdirSync(targetResolved);
      if (existing.length > 0) {
        throw new Error(`Target folder already exists and is not empty: ${targetResolved}`);
      }
    }

    // Refuse if project has a running conversation
    const { conversations } = await this.projectsService.listProjectsAndConversations({
      projectId: params.projectId,
      includeArchived: true,
    });
    if (conversations.some((c) => c.runState === 'RUN_STATE_RUNNING')) {
      throw new Error(
        `Project "${rawProj.name || params.projectId}" has an active RUN_STATE_RUNNING conversation; stop it before migrating.`,
      );
    }

    fs.mkdirSync(targetResolved, { recursive: true });

    let filesCopied = 0;
    let bytesCopied = 0;
    let junctionsRecreated = 0;
    const copiedFiles: Array<{ src: string; dest: string; size: number }> = [];

    const copyTree = (srcDir: string, destDir: string) => {
      fs.mkdirSync(destDir, { recursive: true });
      const dirStat = fs.statSync(srcDir);
      const entries = fs.readdirSync(srcDir, { withFileTypes: true });

      for (const entry of entries) {
        const srcChild = path.join(srcDir, entry.name);
        const destChild = path.join(destDir, entry.name);
        const st = fs.lstatSync(srcChild);

        if (st.isSymbolicLink()) {
          const rawTarget = fs.readlinkSync(srcChild);
          const resolvedTarget = path.resolve(path.dirname(srcChild), rawTarget);
          let finalTarget = resolvedTarget;

          if (isPathInside(sourceResolved, resolvedTarget)) {
            const relInside = path.relative(sourceResolved, resolvedTarget);
            finalTarget = path.join(targetResolved, relInside);
          }

          const targetIsDir =
            fs.existsSync(resolvedTarget) && fs.statSync(resolvedTarget).isDirectory();
          const symType =
            process.platform === 'win32'
              ? targetIsDir
                ? 'junction'
                : 'file'
              : targetIsDir
                ? 'dir'
                : 'file';

          try {
            fs.symlinkSync(finalTarget, destChild, symType);
            junctionsRecreated += 1;

            // Keep Vault links-index in sync if this was a workspace skill junction
            const vaultRoot = this.state.getConfig().vaultRoot;
            const vaultSkillsDir = path.join(vaultRoot, 'skills');
            if (isPathInside(vaultSkillsDir, finalTarget)) {
              this.state.removeLinkRecord(srcChild);
              this.state.upsertLinkRecord({
                name: entry.name,
                scope: 'workspace',
                scopePath: path.dirname(destChild),
                linkPath: destChild,
                vaultSkillPath: finalTarget,
                createdAt: new Date().toISOString(),
              });
            }
          } catch {
            // If file symlink fails on Windows without Dev Mode and target exists, copy regular file
            if (!targetIsDir && fs.existsSync(resolvedTarget)) {
              fs.copyFileSync(resolvedTarget, destChild);
              const copiedStat = fs.statSync(destChild);
              filesCopied += 1;
              bytesCopied += copiedStat.size;
            }
          }
          continue;
        }

        if (st.isDirectory()) {
          copyTree(srcChild, destChild);
        } else if (st.isFile()) {
          try {
            fs.copyFileSync(srcChild, destChild);
            try {
              fs.utimesSync(destChild, st.atime, st.mtime);
            } catch {
              try {
                fs.chmodSync(destChild, 0o666);
                fs.utimesSync(destChild, st.atime, st.mtime);
              } catch {
                // ignore timestamp errors
              }
            }
            filesCopied += 1;
            bytesCopied += st.size;
            copiedFiles.push({ src: srcChild, dest: destChild, size: st.size });
          } catch (err) {
            if (entry.name.toLowerCase() === 'desktop.ini' || entry.name === '.DS_Store') {
              continue;
            }
            throw err;
          }
        }
      }

      try {
        fs.utimesSync(destDir, dirStat.atime, dirStat.mtime);
      } catch {
        // ignore
      }
    };

    copyTree(sourceResolved, targetResolved);

    // Verify all copied files (size + SHA-256)
    for (const item of copiedFiles) {
      const destStat = fs.statSync(item.dest);
      if (destStat.size !== item.size) {
        throw new Error(`Verification size mismatch on ${item.dest}`);
      }
      const [srcHash, destHash] = await Promise.all([
        sha256FileStream(item.src),
        sha256FileStream(item.dest),
      ]);
      if (srcHash !== destHash) {
        throw new Error(`Verification SHA-256 mismatch on ${item.dest}`);
      }
    }

    // Atomically update ~/.gemini/config/projects/<id>.json (preserving all other folders)
    const newFolderUri = pathToFolderUri(targetResolved);
    if (params.newName?.trim()) {
      rawProj.name = params.newName.trim();
    }
    if (existingResources[targetIdx]) {
      existingResources[targetIdx] = { ...existingResources[targetIdx], folderUri: newFolderUri };
    } else {
      existingResources.push({ folderUri: newFolderUri });
    }
    rawProj.projectResources = {
      ...(rawProj.projectResources ?? {}),
      resources: existingResources,
    };
    const tmpJson = `${projectJsonPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpJson, JSON.stringify(rawProj, null, 2), 'utf8');
    fs.renameSync(tmpJson, projectJsonPath);

    // Sync workspace_uris (all folders), raw_summary protobuf & trajectory_metadata_blob (with rotated .bak first)
    const allFolderUris = existingResources.map((r) => r.folderUri || '').filter(Boolean);
    syncProjectWorkspaceUrisInDbs(this.paths, params.projectId, allFolderUris);
    syncSidecarPathsForProject(this.paths, params.projectId, sourceResolved, targetResolved);
    const convIds = conversations.map((c) => c.id);
    if (convIds.length > 0) {
      patchConversationStepBlobs(
        this.paths,
        [{ oldPath: sourceResolved, newPath: targetResolved }],
        { conversationIds: convIds, backup: true },
      );
      for (const conv of conversations) {
        if (conv.brainPath && fs.existsSync(conv.brainPath)) {
          rewriteBrainMarkdownLinks(conv.brainPath, {
            oldWorkspacePath: sourceResolved,
            targetWorkspacePath: targetResolved,
            backup: true,
          });
        }
      }
    }

    // Update workspace bookmarks
    const config = this.state.getConfig();
    const updatedBookmarks = config.workspaceBookmarks.map((b) =>
      path.resolve(b).toLowerCase() === sourceResolved.toLowerCase() ? targetResolved : b,
    );
    if (!updatedBookmarks.some((b) => path.resolve(b).toLowerCase() === targetResolved.toLowerCase())) {
      updatedBookmarks.push(targetResolved);
    }
    this.state.saveConfig({ workspaceBookmarks: updatedBookmarks });

    // Apply sourceMode
    let cleanupWarning: string | null = null;
    if (sourceMode === 'delete_source') {
      const cleanup = this.removeSourceDirSafe(sourceResolved);
      if (!cleanup.removed) {
        cleanupWarning = `Project files were copied & verified and config was updated, but removing the old source folder failed (${cleanup.error || 'locked by another process'}). You can delete "${sourceResolved}" manually.`;
      }
    } else if (sourceMode === 'leave_junction') {
      const cleanup = this.removeSourceDirSafe(sourceResolved);
      if (!cleanup.removed) {
        cleanupWarning = `Project files were copied & verified and config was updated, but replacing the old source folder with an NTFS junction failed (${cleanup.error || 'locked by another process'}).`;
      } else {
        fs.symlinkSync(
          targetResolved,
          sourceResolved,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
      }
    }

    return {
      projectId: params.projectId,
      projectName: String(rawProj.name || params.projectId),
      sourcePath: sourceResolved,
      targetPath: targetResolved,
      sourceMode,
      filesCopied,
      bytesCopied,
      junctionsRecreated,
      projectJsonPath,
      cleanupWarning,
    };
  }
}
