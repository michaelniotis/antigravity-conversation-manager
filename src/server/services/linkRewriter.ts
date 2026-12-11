import fs from 'node:fs';
import path from 'node:path';
import type { PathRewriteRule, RepairLinksResult } from '../../shared/types.js';
import { folderUriToPath, type GeminiPaths } from '../paths.js';
import { createPathRewriter, rewriteTextAllPathForms } from '../pathRewrite.js';
import { patchConversationStepBlobs } from '../protoPatch.js';

export { createPathRewriter, rewriteTextAllPathForms, type PathRewriteRule };

export interface RepairLegacyLinksOptions {
  rules: PathRewriteRule[];
  includeChatDbs?: boolean;
  includeBrainMarkdown?: boolean;
  includeTranscripts?: boolean;
  includeWorkspaceFiles?: boolean;
  includeGlobalSkills?: boolean;
  workspaceDirs?: string[];
  conversationIds?: string[];
  excludeConversationIds?: string[];
  backupArchiveDir?: string;
  dryRun?: boolean;
}

const SKIP_WORKSPACE_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.artifacts',
  '.next',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
]);

const TEXT_EXTENSIONS = new Set([
  '.md',
  '.txt',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.env',
  '.ps1',
  '.psm1',
  '.psd1',
  '.bat',
  '.cmd',
  '.sh',
  '.bash',
  '.py',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.html',
  '.htm',
  '.css',
  '.xml',
  '.csv',
  '.tsv',
  '.sql',
  '.log',
  '.rst',
  '.tex',
  '.j2',
  '.jinja',
  '.jinja2',
  '.properties',
  '.gitignore',
]);

const MAX_TEXT_FILE_BYTES = 15 * 1024 * 1024;

function isCandidateTextFileName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.includes('.bak-')) return false;
  if (/\.md\.resolved(?:\.\d+)?$/i.test(lower)) return true;
  if (lower === 'dockerfile' || lower === 'makefile' || lower === '.gitignore') return true;
  const ext = path.extname(lower);
  return TEXT_EXTENSIONS.has(ext);
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function sanitizeArchiveSegment(input: string): string {
  return input.replace(/[:<>:"/\\|?*]+/g, '_').replace(/^_+|_+$/g, '') || 'root';
}

function archiveFileBeforeWrite(
  filePath: string,
  backupArchiveDir: string,
  layerName: string,
  baseDir: string,
): void {
  const rel = path.relative(baseDir, filePath);
  const safeRel =
    rel && !rel.startsWith('..') && !path.isAbsolute(rel)
      ? rel
      : path.join(sanitizeArchiveSegment(path.dirname(filePath)), path.basename(filePath));
  const dest = path.join(backupArchiveDir, layerName, safeRel);
  if (fs.existsSync(dest)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(filePath, dest);
}

function atomicWriteUtf8(filePath: string, content: string): void {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

export class LinkRewriterService {
  constructor(private readonly paths: GeminiPaths) {}

  private discoverRegisteredWorkspaceDirs(): string[] {
    const dirs: string[] = [];
    const seen = new Set<string>();
    if (!fs.existsSync(this.paths.projectsDir)) return dirs;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.paths.projectsDir, { withFileTypes: true });
    } catch {
      return dirs;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
      try {
        const raw = JSON.parse(
          fs.readFileSync(path.join(this.paths.projectsDir, entry.name), 'utf8'),
        ) as { projectResources?: { resources?: Array<{ folderUri?: string }> } };
        for (const res of raw.projectResources?.resources ?? []) {
          if (!res.folderUri) continue;
          const local = path.resolve(folderUriToPath(res.folderUri));
          const key = local.toLowerCase();
          if (!seen.has(key) && fs.existsSync(local)) {
            seen.add(key);
            dirs.push(local);
          }
        }
      } catch {
        // ignore malformed project json
      }
    }
    return dirs;
  }

  private rewriteTextFile(
    filePath: string,
    rewriter: (s: string) => { text: string; replacements: number },
    opts: {
      dryRun: boolean;
      backupArchiveDir: string | null;
      layerName: string;
      baseDir: string;
      warnings: string[];
    },
  ): { changed: boolean; replacements: number } {
    try {
      const stat = fs.lstatSync(filePath);
      if (stat.isSymbolicLink() || !stat.isFile()) return { changed: false, replacements: 0 };
      if (stat.size === 0 || stat.size > MAX_TEXT_FILE_BYTES) {
        return { changed: false, replacements: 0 };
      }

      const rawBuf = fs.readFileSync(filePath);
      if (isBinaryBuffer(rawBuf)) return { changed: false, replacements: 0 };

      const orig = rawBuf.toString('utf8');
      const { text: next, replacements } = rewriter(orig);
      if (replacements === 0 || next === orig) {
        return { changed: false, replacements: 0 };
      }

      if (!opts.dryRun) {
        if (opts.backupArchiveDir) {
          archiveFileBeforeWrite(filePath, opts.backupArchiveDir, opts.layerName, opts.baseDir);
        }
        atomicWriteUtf8(filePath, next);
      }
      return { changed: true, replacements };
    } catch (err) {
      opts.warnings.push(`File ${filePath}: ${(err as Error).message}`);
      return { changed: false, replacements: 0 };
    }
  }

  private collectTextFilesRecursive(
    rootDir: string,
    opts: { skipDirs?: Set<string>; includeSystemGeneratedOnly?: boolean; skipSystemGenerated?: boolean },
    out: string[],
  ): void {
    if (!fs.existsSync(rootDir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(rootDir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (opts.skipSystemGenerated && entry.name === '.system_generated') continue;
        if (entry.name === '.user_uploaded') continue;
        if (opts.skipDirs && opts.skipDirs.has(entry.name.toLowerCase())) continue;
        this.collectTextFilesRecursive(fullPath, opts, out);
      } else if (entry.isFile() && isCandidateTextFileName(entry.name)) {
        out.push(fullPath);
      }
    }
  }

  repairLegacyLinks(opts: RepairLegacyLinksOptions): RepairLinksResult {
    const dryRun = opts.dryRun === true;
    const includeChatDbs = opts.includeChatDbs !== false;
    const includeBrainMarkdown = opts.includeBrainMarkdown !== false;
    const includeTranscripts = opts.includeTranscripts !== false;
    const includeWorkspaceFiles = opts.includeWorkspaceFiles !== false;
    const includeGlobalSkills = opts.includeGlobalSkills !== false;

    const validRules = opts.rules.filter(
      (r) =>
        r.oldPath.trim().length > 0 &&
        r.newPath.trim().length > 0 &&
        r.oldPath.trim().toLowerCase() !== r.newPath.trim().toLowerCase(),
    );

    const excludedConversationIds = Array.from(
      new Set((opts.excludeConversationIds ?? []).map((id) => id.trim()).filter(Boolean)),
    );
    const excludeSet = new Set(excludedConversationIds.map((id) => id.toLowerCase()));
    const includeConvSet = opts.conversationIds
      ? new Set(opts.conversationIds.map((id) => id.trim().toLowerCase()).filter(Boolean))
      : null;

    const backupArchiveDir =
      !dryRun && opts.backupArchiveDir?.trim() ? path.resolve(opts.backupArchiveDir.trim()) : null;

    const result: RepairLinksResult = {
      dryRun,
      rulesApplied: validRules.length,
      chatDbsScanned: 0,
      chatDbsPatched: 0,
      stepBlobsUpdated: 0,
      brainFilesUpdated: 0,
      transcriptFilesUpdated: 0,
      workspaceFilesUpdated: 0,
      skillFilesUpdated: 0,
      totalReplacements: 0,
      backupArchiveDir,
      excludedConversationIds,
      warnings: [],
    };

    if (validRules.length === 0) return result;
    const rewriter = createPathRewriter(validRules);

    // 1. Chat SQLite DBs (`steps` protobuf blobs + `trajectory_metadata_blob`)
    if (includeChatDbs) {
      const dbRes = patchConversationStepBlobs(this.paths, validRules, {
        conversationIds: opts.conversationIds,
        excludeConversationIds: excludedConversationIds,
        backup: true,
        dryRun,
      });
      result.chatDbsScanned = dbRes.dbsScanned;
      result.chatDbsPatched = dbRes.dbsPatched;
      result.stepBlobsUpdated = dbRes.blobsUpdated;
      result.totalReplacements += dbRes.replacements;
      result.warnings.push(...dbRes.warnings);
    }

    // 2 & 3. Brain artifacts (*.md / plans / scratch) & .system_generated transcripts/logs
    if (includeBrainMarkdown || includeTranscripts) {
      for (const brainRoot of [this.paths.brainDir, this.paths.cliBrainDir]) {
        if (!brainRoot || !fs.existsSync(brainRoot)) continue;
        let convDirs: fs.Dirent[];
        try {
          convDirs = fs.readdirSync(brainRoot, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of convDirs) {
          if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
          const convIdLower = entry.name.toLowerCase();
          if (includeConvSet && !includeConvSet.has(convIdLower)) continue;
          if (excludeSet.has(convIdLower)) continue;

          const convBrainDir = path.join(brainRoot, entry.name);

          if (includeBrainMarkdown) {
            const brainFiles: string[] = [];
            this.collectTextFilesRecursive(
              convBrainDir,
              { skipSystemGenerated: true },
              brainFiles,
            );
            for (const f of brainFiles) {
              const r = this.rewriteTextFile(f, rewriter, {
                dryRun,
                backupArchiveDir,
                layerName: 'brain',
                baseDir: brainRoot,
                warnings: result.warnings,
              });
              if (r.changed) {
                result.brainFilesUpdated += 1;
                result.totalReplacements += r.replacements;
              }
            }
          }

          if (includeTranscripts) {
            const sysGenDir = path.join(convBrainDir, '.system_generated');
            if (fs.existsSync(sysGenDir)) {
              const transcriptFiles: string[] = [];
              this.collectTextFilesRecursive(sysGenDir, {}, transcriptFiles);
              for (const f of transcriptFiles) {
                const r = this.rewriteTextFile(f, rewriter, {
                  dryRun,
                  backupArchiveDir,
                  layerName: 'transcripts',
                  baseDir: brainRoot,
                  warnings: result.warnings,
                });
                if (r.changed) {
                  result.transcriptFilesUpdated += 1;
                  result.totalReplacements += r.replacements;
                }
              }
            }
          }
        }
      }
    }

    // 4. Workspace files under registered projects (or explicit workspaceDirs)
    if (includeWorkspaceFiles) {
      const wsDirs =
        opts.workspaceDirs && opts.workspaceDirs.length > 0
          ? opts.workspaceDirs.map((d) => path.resolve(d)).filter((d) => fs.existsSync(d))
          : this.discoverRegisteredWorkspaceDirs();

      const visited = new Set<string>();
      for (const wsDir of wsDirs) {
        const wsKey = wsDir.toLowerCase();
        if (visited.has(wsKey)) continue;
        visited.add(wsKey);

        const wsFiles: string[] = [];
        this.collectTextFilesRecursive(
          wsDir,
          { skipDirs: SKIP_WORKSPACE_DIRS },
          wsFiles,
        );
        const wsFolderLabel = sanitizeArchiveSegment(path.basename(wsDir));
        for (const f of wsFiles) {
          const r = this.rewriteTextFile(f, rewriter, {
            dryRun,
            backupArchiveDir,
            layerName: path.join('workspaces', wsFolderLabel),
            baseDir: wsDir,
            warnings: result.warnings,
          });
          if (r.changed) {
            result.workspaceFilesUpdated += 1;
            result.totalReplacements += r.replacements;
          }
        }
      }
    }

    // 5. Global skills (~/.gemini/config/skills)
    if (includeGlobalSkills && fs.existsSync(this.paths.globalSkillsDir)) {
      const skillFiles: string[] = [];
      this.collectTextFilesRecursive(
        this.paths.globalSkillsDir,
        { skipDirs: SKIP_WORKSPACE_DIRS },
        skillFiles,
      );
      for (const f of skillFiles) {
        const r = this.rewriteTextFile(f, rewriter, {
          dryRun,
          backupArchiveDir,
          layerName: 'global_skills',
          baseDir: this.paths.globalSkillsDir,
          warnings: result.warnings,
        });
        if (r.changed) {
          result.skillFilesUpdated += 1;
          result.totalReplacements += r.replacements;
        }
      }
    }

    return result;
  }
}
