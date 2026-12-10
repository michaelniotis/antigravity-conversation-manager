import fs from 'node:fs';
import path from 'node:path';
import type {
  ConversationEntry,
  ProjectArtifactsSyncItem,
  ProjectArtifactsSyncResult,
  ProjectSummary,
} from '../../shared/types.js';
import { type GeminiPaths, slugifyProjectName } from '../paths.js';
import type { PluginStateStore } from '../state.js';

export function ensureGitignoreArtifacts(workspacePath: string): boolean {
  const gitDir = path.join(workspacePath, '.git');
  if (!fs.existsSync(gitDir)) return false;

  const gitignorePath = path.join(workspacePath, '.gitignore');
  const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  if (lines.includes('.artifacts/') || lines.includes('.artifacts')) {
    return false;
  }

  const newline = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(gitignorePath, `${existing}${newline}.artifacts/\n`, 'utf8');
  return true;
}

export function getProjectArtifactsSubdir(
  workspacePath: string,
  sub: 'brain' | 'exports' | 'backups',
): string {
  const artifactsRoot = path.join(workspacePath, '.artifacts');
  const dir = path.join(artifactsRoot, sub);
  fs.mkdirSync(dir, { recursive: true });
  ensureGitignoreArtifacts(workspacePath);
  return dir;
}

function readLinkTargetSafe(linkPath: string): string | null {
  try {
    return path.resolve(fs.readlinkSync(linkPath));
  } catch {
    return null;
  }
}

export class ProjectArtifactsService {
  constructor(
    private readonly paths: GeminiPaths,
    private readonly state: PluginStateStore,
  ) {}

  syncProjectArtifacts(
    projects: ProjectSummary[],
    conversations: ConversationEntry[],
    opts?: { projectId?: string; relocateExistingBackups?: boolean },
  ): ProjectArtifactsSyncResult {
    const warnings: string[] = [];
    const syncedProjects: ProjectArtifactsSyncItem[] = [];
    let totalJunctionsCreated = 0;
    let totalMovedBackups = 0;

    const targetProjects = projects.filter((p) => {
      if (p.isVirtual || p.workspacePaths.length === 0) return false;
      if (opts?.projectId && p.id !== opts.projectId) return false;
      return fs.existsSync(p.workspacePaths[0]);
    });

    const convById = new Map(conversations.map((c) => [c.id, c]));
    const backups = opts?.relocateExistingBackups ? [...this.state.getBackups()] : [];
    let backupsDirty = false;

    for (const proj of targetProjects) {
      const wsPath = path.resolve(proj.workspacePaths[0]);
      const artifactsRoot = path.join(wsPath, '.artifacts');
      const gitignoreUpdated = ensureGitignoreArtifacts(wsPath);
      const brainSubdir = getProjectArtifactsSubdir(wsPath, 'brain');
      getProjectArtifactsSubdir(wsPath, 'exports');
      const backupsSubdir = getProjectArtifactsSubdir(wsPath, 'backups');

      const projConvs = conversations.filter((c) => c.projectId === proj.id);
      const desiredByTarget = new Map<string, { linkName: string; conv: ConversationEntry }>();
      for (const conv of projConvs) {
        if (!conv.brainPath || !fs.existsSync(conv.brainPath)) continue;
        const slug = slugifyProjectName(conv.title || 'conversation').slice(0, 48);
        const linkName = `${slug}_${conv.id.slice(0, 8)}`;
        desiredByTarget.set(path.resolve(conv.brainPath).toLowerCase(), { linkName, conv });
      }

      let junctionsCreated = 0;
      let junctionsExisting = 0;
      let staleJunctionsRemoved = 0;

      // Clean stale junctions inside .artifacts/brain/ or rename outdated title slugs
      for (const entry of fs.readdirSync(brainSubdir, { withFileTypes: true })) {
        if (!entry.isSymbolicLink()) continue;
        const full = path.join(brainSubdir, entry.name);
        const target = readLinkTargetSafe(full);
        const desired = target ? desiredByTarget.get(target.toLowerCase()) : undefined;
        if (!desired) {
          // Prune only junctions pointing into managed Gemini/CLI brain dirs
          if (
            target &&
            (target.toLowerCase().startsWith(path.resolve(this.paths.brainDir).toLowerCase()) ||
              target.toLowerCase().startsWith(path.resolve(this.paths.cliBrainDir).toLowerCase()))
          ) {
            try {
              fs.rmdirSync(full);
              staleJunctionsRemoved++;
            } catch {
              // ignore locked junction removal
            }
          }
          continue;
        }
        if (entry.name !== desired.linkName) {
          try {
            fs.rmdirSync(full);
          } catch {
            // keep existing if cannot rename
          }
        }
      }

      // Create missing junctions
      for (const [normTarget, { linkName, conv }] of desiredByTarget.entries()) {
        const linkPath = path.join(brainSubdir, linkName);
        if (fs.existsSync(linkPath)) {
          const existingTarget = readLinkTargetSafe(linkPath);
          if (existingTarget && existingTarget.toLowerCase() === normTarget) {
            junctionsExisting++;
            continue;
          }
        }
        try {
          fs.symlinkSync(conv.brainPath!, linkPath, 'junction');
          junctionsCreated++;
          totalJunctionsCreated++;
        } catch (err) {
          warnings.push(`Failed creating junction for ${conv.id}: ${(err as Error).message}`);
        }
      }

      // Optionally relocate existing backups belonging to this project
      let movedBackups = 0;
      if (opts?.relocateExistingBackups) {
        const projConvIds = new Set(projConvs.map((c) => c.id));
        for (const rec of backups) {
          const belongs =
            (rec.kind === 'project' && rec.targetId === proj.id) ||
            (rec.kind === 'conversation' && projConvIds.has(rec.targetId));
          if (!belongs) continue;
          if (!fs.existsSync(rec.archivePath)) continue;
          const destPath = path.join(backupsSubdir, path.basename(rec.archivePath));
          if (path.resolve(rec.archivePath).toLowerCase() === path.resolve(destPath).toLowerCase()) {
            continue;
          }
          try {
            if (!fs.existsSync(destPath)) {
              fs.renameSync(rec.archivePath, destPath);
            }
            rec.archivePath = destPath;
            rec.fileStillExists = true;
            backupsDirty = true;
            movedBackups++;
            totalMovedBackups++;
          } catch {
            try {
              fs.copyFileSync(rec.archivePath, destPath);
              fs.unlinkSync(rec.archivePath);
              rec.archivePath = destPath;
              rec.fileStillExists = true;
              backupsDirty = true;
              movedBackups++;
              totalMovedBackups++;
            } catch (err) {
              warnings.push(`Could not relocate backup ${rec.archivePath}: ${(err as Error).message}`);
            }
          }
        }
      }

      // Silence unused variable guard on convById if kept for future resolution
      void convById;

      syncedProjects.push({
        projectId: proj.id,
        projectName: proj.name,
        workspacePath: wsPath,
        artifactsRoot,
        junctionsCreated,
        junctionsExisting,
        staleJunctionsRemoved,
        movedBackups,
        gitignoreUpdated,
      });
    }

    if (backupsDirty) {
      this.state.replaceBackups(backups);
    }

    return {
      syncedProjects,
      totalJunctionsCreated,
      totalMovedBackups,
      warnings,
    };
  }
}
