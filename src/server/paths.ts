import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DriveUsage } from '../shared/types.js';

const execFileAsync = promisify(execFile);

export interface GeminiPaths {
  geminiRoot: string;
  configDir: string;
  projectsDir: string;
  globalSkillsDir: string;
  pluginsDir: string;
  antigravityDir: string;
  brainDir: string;
  recordingsDir: string;
  conversationsDir: string;
  annotationsDir: string;
  summariesDb: string;
  cliDir: string;
  cliBrainDir: string;
  cliConversationsDir: string;
  cliSummariesDb: string;
}

export function getGeminiPaths(overrideRoot?: string): GeminiPaths {
  const trimmedOverride = overrideRoot?.trim();
  const envGemini = process.env.GEMINI_ROOT?.trim();
  const geminiRoot = path.resolve(
    trimmedOverride || envGemini || path.join(os.homedir(), '.gemini'),
  );
  const configDir = path.join(geminiRoot, 'config');
  const antigravityDir = path.join(geminiRoot, 'antigravity');
  const cliDir = path.join(geminiRoot, 'antigravity-cli');

  return {
    geminiRoot,
    configDir,
    projectsDir: path.join(configDir, 'projects'),
    globalSkillsDir: path.join(configDir, 'skills'),
    pluginsDir: path.join(configDir, 'plugins'),
    antigravityDir,
    brainDir: path.join(antigravityDir, 'brain'),
    recordingsDir: path.join(antigravityDir, 'browser_recordings'),
    conversationsDir: path.join(antigravityDir, 'conversations'),
    annotationsDir: path.join(antigravityDir, 'annotations'),
    summariesDb: path.join(antigravityDir, 'conversation_summaries.db'),
    cliDir,
    cliBrainDir: path.join(cliDir, 'brain'),
    cliConversationsDir: path.join(cliDir, 'conversations'),
    cliSummariesDb: path.join(cliDir, 'conversation_summaries.db'),
  };
}

export function folderUriToPath(uri: string): string {
  if (!uri) return '';
  if (!uri.startsWith('file://')) return uri;
  try {
    const parsed = new URL(uri);
    let decoded = decodeURIComponent(parsed.pathname);
    // Windows file:///c%3A/... -> /c:/... -> C:\...
    if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(decoded)) {
      decoded = decoded.slice(1);
      decoded = decoded[0].toUpperCase() + decoded.slice(1);
      return path.win32.normalize(decoded);
    }
    return decoded;
  } catch {
    return uri;
  }
}

export function pathToFolderUri(localPath: string): string {
  const resolved = path.resolve(localPath);
  if (process.platform === 'win32' || /^[a-zA-Z]:/.test(resolved)) {
    const normalized = resolved.replace(/\\/g, '/');
    const match = normalized.match(/^([a-zA-Z]):(.*)$/);
    if (match) {
      const drive = match[1].toLowerCase();
      const restSegments = match[2]
        .split('/')
        .map((seg) =>
          encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
        )
        .join('/');
      return `file:///${drive}%3A${restSegments}`;
    }
  }
  const segments = resolved
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `file://${segments}`;
}

export function slugifyProjectName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || 'unassigned-project';
}

export function safeDirSize(targetPath: string): { bytes: number; fileCount: number } {
  if (!fs.existsSync(targetPath)) {
    return { bytes: 0, fileCount: 0 };
  }
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(targetPath);
  } catch {
    return { bytes: 0, fileCount: 0 };
  }
  if (stat.isSymbolicLink()) {
    return { bytes: 0, fileCount: 0 };
  }
  if (stat.isFile()) {
    return { bytes: stat.size, fileCount: 1 };
  }
  if (!stat.isDirectory()) {
    return { bytes: 0, fileCount: 0 };
  }

  let bytes = 0;
  let fileCount = 0;
  const stack = [targetPath];

  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const child = path.join(current, entry.name);
      try {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          stack.push(child);
        } else if (entry.isFile()) {
          const st = fs.lstatSync(child);
          bytes += st.size;
          fileCount += 1;
        }
      } catch {
        // Ignore unreadable transient files
      }
    }
  }
  return { bytes, fileCount };
}

let cachedDrives: { timestamp: number; data: DriveUsage[] } | null = null;

export async function getDriveUsages(): Promise<DriveUsage[]> {
  if (cachedDrives && Date.now() - cachedDrives.timestamp < 30_000) {
    return cachedDrives.data;
  }

  const drives: DriveUsage[] = [];
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-Volume | Where-Object { $_.DriveLetter } | Select-Object DriveLetter, FileSystemLabel, SizeRemaining, Size | ConvertTo-Json -Compress',
        ],
        { timeout: 5000, windowsHide: true },
      );
      const parsed = JSON.parse(stdout.trim() || '[]');
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      for (const row of rows) {
        if (!row?.DriveLetter || !row.Size) continue;
        drives.push({
          letter: `${String(row.DriveLetter).toUpperCase()}:`,
          label: String(row.FileSystemLabel || 'Local Disk'),
          freeBytes: Number(row.SizeRemaining || 0),
          totalBytes: Number(row.Size || 0),
        });
      }
    } catch {
      for (const letter of ['C', 'D', 'E']) {
        const root = `${letter}:\\`;
        if (!fs.existsSync(root)) continue;
        try {
          const st = fs.statfsSync(root);
          drives.push({
            letter: `${letter}:`,
            label: 'Local Disk',
            freeBytes: Number(st.bavail) * Number(st.bsize),
            totalBytes: Number(st.blocks) * Number(st.bsize),
          });
        } catch {
          // ignore
        }
      }
    }
  } else {
    try {
      const st = fs.statfsSync('/');
      drives.push({
        letter: '/',
        label: 'Root',
        freeBytes: Number(st.bavail) * Number(st.bsize),
        totalBytes: Number(st.blocks) * Number(st.bsize),
      });
    } catch {
      // ignore
    }
  }

  cachedDrives = { timestamp: Date.now(), data: drives };
  return drives;
}

export function getDefaultVaultRoot(): string {
  if (process.platform === 'win32') {
    return fs.existsSync('D:\\') ? 'D:\\AntigravityVault' : path.join(os.homedir(), 'AntigravityVault');
  }
  return path.join(os.homedir(), 'AntigravityVault');
}

export function getDefaultBackupRoot(vaultRoot: string = getDefaultVaultRoot()): string {
  if (process.platform === 'win32') {
    const oneDriveGemini = path.join(os.homedir(), 'OneDrive', 'Documents', '{{{Gemini}}}');
    if (fs.existsSync(oneDriveGemini)) {
      return path.join(oneDriveGemini, 'Backups');
    }
  }
  return path.join(vaultRoot, 'backups');
}

export function getDefaultProjectsRoot(vaultRoot: string = getDefaultVaultRoot()): string {
  if (process.platform === 'win32') {
    const gProjects = 'G:\\My Drive\\{{{Antigravity}}}\\Projects';
    if (fs.existsSync(gProjects)) return gProjects;
    const gParent = 'G:\\My Drive\\{{{Antigravity}}}';
    if (fs.existsSync(gParent)) return path.join(gParent, 'Projects');
  }
  return path.join(vaultRoot, 'Projects');
}

export function getGenericPortableVaultRoot(): string {
  return path.join(os.homedir(), 'AntigravityVault');
}

export function getGenericDirectoryPreset() {
  const vaultRoot = getGenericPortableVaultRoot();
  return {
    geminiRoot: path.join(os.homedir(), '.gemini'),
    vaultRoot,
    projectsRoot: path.join(vaultRoot, 'Projects'),
    backupRoot: path.join(vaultRoot, 'backups'),
  };
}

export function getAutoDetectedDirectoryPreset() {
  const vaultRoot = getDefaultVaultRoot();
  return {
    geminiRoot: process.env.GEMINI_ROOT?.trim() || path.join(os.homedir(), '.gemini'),
    vaultRoot,
    projectsRoot: getDefaultProjectsRoot(vaultRoot),
    backupRoot: getDefaultBackupRoot(vaultRoot),
  };
}

export function isPathInside(parentPath: string, candidatePath: string): boolean {
  const parent = path.resolve(parentPath).toLowerCase();
  const child = path.resolve(candidatePath).toLowerCase();
  return child === parent || child.startsWith(parent + path.sep);
}

/**
 * Removes older `.bak-*` snapshots beside a SQLite database, keeping at most `keepLatest` newest copies.
 */
export function pruneSqliteBackups(dbPath: string, keepLatest = 3): number {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) return 0;
  const prefix = `${path.basename(dbPath)}.bak-`;
  const candidates = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.startsWith(prefix))
    .map((d) => d.name)
    .sort((a, b) => b.localeCompare(a));

  let removed = 0;
  for (const stale of candidates.slice(Math.max(0, keepLatest))) {
    try {
      fs.unlinkSync(path.join(dir, stale));
      removed += 1;
    } catch {
      // ignore busy backup file
    }
  }
  return removed;
}

/**
 * Copies `dbPath` to `<dbPath>.bak-<timestamp>` and prunes older snapshots beyond `keepLatest`.
 */
export function createSqliteBackup(dbPath: string, keepLatest = 3): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${dbPath}.bak-${stamp}`;
  fs.copyFileSync(dbPath, backupPath);
  pruneSqliteBackups(dbPath, keepLatest);
  return backupPath;
}
