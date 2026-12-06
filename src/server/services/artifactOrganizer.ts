import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ArchiveMode,
  ArchivedManifestRecord,
  ArtifactCategory,
  ArtifactItem,
  ConversationEntry,
} from '../../shared/types.js';
import { type GeminiPaths, slugifyProjectName } from '../paths.js';
import type { PluginStateStore } from '../state.js';

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex');
}

function classifyRelativePath(rel: string, isRecordingRoot = false): ArtifactCategory {
  if (isRecordingRoot) return 'recording';
  const normalized = rel.replace(/\\/g, '/').toLowerCase();
  if (normalized.startsWith('.system_generated/')) return 'system';
  if (normalized.startsWith('.user_uploaded/')) return 'upload';
  if (normalized.startsWith('scratch/')) {
    if (/\.(png|jpg|jpeg|webp|gif)$/i.test(normalized)) return 'screenshot';
    if (/\.(webm|mp4|mkv)$/i.test(normalized)) return 'recording';
    return 'script';
  }
  if (normalized.startsWith('browser_sandbox/')) {
    if (/\.(webm|mp4|mkv)$/i.test(normalized)) return 'recording';
    return 'screenshot';
  }
  if (/\.(webm|mp4|mkv)$/i.test(normalized)) return 'recording';
  if (/\.(png|jpg|jpeg|webp|gif|svg)$/i.test(normalized)) return 'screenshot';
  if (normalized.endsWith('.md')) return 'plan';
  return 'script';
}

export class ArtifactOrganizerService {
  constructor(
    private readonly paths: GeminiPaths,
    private readonly state: PluginStateStore,
  ) {}

  scanArtifacts(
    conversations: ConversationEntry[],
    filters?: {
      conversationId?: string;
      projectId?: string;
      category?: ArtifactCategory;
      includeSystem?: boolean;
      minBytes?: number;
    },
  ): ArtifactItem[] {
    const convMap = new Map<string, ConversationEntry>();
    for (const c of conversations) {
      if (!convMap.has(c.id)) convMap.set(c.id, c);
    }

    const manifest = this.state.getArchiveManifest();
    const manifestBySource = new Map<string, ArchivedManifestRecord>();
    for (const rec of manifest) {
      if (!rec.restoredAt) {
        manifestBySource.set(path.resolve(rec.originalPath).toLowerCase(), rec);
      }
    }

    const items: ArtifactItem[] = [];

    const walkDir = (
      rootDir: string,
      conversationId: string,
      source: 'antigravity' | 'antigravity-cli',
      isRecordingRoot = false,
    ) => {
      if (!fs.existsSync(rootDir)) return;
      const conv = convMap.get(conversationId);
      const projectId = conv?.projectId || 'outside-of-project';
      const projectName = conv?.projectName || projectId;
      const convTitle = conv?.title || conversationId;
      const runState = conv?.runState || 'RUN_STATE_IDLE';

      const stack = [rootDir];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(cur, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          const fullPath = path.join(cur, entry.name);
          const rel = path.relative(rootDir, fullPath);
          let lstat: fs.Stats;
          try {
            lstat = fs.lstatSync(fullPath);
          } catch {
            continue;
          }

          if (lstat.isSymbolicLink()) {
            let symTarget: string | null = null;
            try {
              symTarget = path.resolve(path.dirname(fullPath), fs.readlinkSync(fullPath));
            } catch {
              symTarget = null;
            }
            const category = classifyRelativePath(rel, isRecordingRoot);
            if (category === 'system' && !filters?.includeSystem) continue;
            items.push({
              id: `${source}:${conversationId}:${rel}`,
              conversationId,
              conversationTitle: convTitle,
              projectId,
              projectName,
              source,
              category,
              name: entry.name,
              relativePath: rel,
              fullPath,
              bytes: 0,
              modifiedAt: lstat.mtime.toISOString(),
              isSymlink: true,
              symlinkTarget: symTarget,
              isProtected: category === 'system',
              runState,
              archivedRecordId:
                manifestBySource.get(path.resolve(fullPath).toLowerCase())?.id ?? null,
            });
            continue;
          }

          if (lstat.isDirectory()) {
            if (entry.name === '.system_generated' && !filters?.includeSystem) {
              continue;
            }
            stack.push(fullPath);
            continue;
          }

          if (!lstat.isFile()) continue;
          if (entry.name.endsWith('.metadata.json') || entry.name === '.vault-archived.json') {
            continue;
          }

          const category = classifyRelativePath(rel, isRecordingRoot);
          if (category === 'system' && !filters?.includeSystem) continue;

          items.push({
            id: `${source}:${conversationId}:${rel}`,
            conversationId,
            conversationTitle: convTitle,
            projectId,
            projectName,
            source,
            category,
            name: entry.name,
            relativePath: rel,
            fullPath,
            bytes: lstat.size,
            modifiedAt: lstat.mtime.toISOString(),
            isSymlink: false,
            symlinkTarget: null,
            isProtected: category === 'system',
            runState,
            archivedRecordId:
              manifestBySource.get(path.resolve(fullPath).toLowerCase())?.id ?? null,
          });
        }
      }
    };

    const scanBrainRoot = (brainRoot: string, source: 'antigravity' | 'antigravity-cli') => {
      if (!fs.existsSync(brainRoot)) return;
      for (const d of fs.readdirSync(brainRoot, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        if (filters?.conversationId && d.name !== filters.conversationId) continue;
        walkDir(path.join(brainRoot, d.name), d.name, source, false);
      }
    };

    scanBrainRoot(this.paths.brainDir, 'antigravity');
    scanBrainRoot(this.paths.cliBrainDir, 'antigravity-cli');

    if (fs.existsSync(this.paths.recordingsDir)) {
      for (const d of fs.readdirSync(this.paths.recordingsDir, { withFileTypes: true })) {
        if (d.isDirectory()) {
          if (filters?.conversationId && d.name !== filters.conversationId) continue;
          walkDir(path.join(this.paths.recordingsDir, d.name), d.name, 'antigravity', true);
        }
      }
    }

    return items
      .filter((item) => {
        if (filters?.projectId && item.projectId !== filters.projectId) return false;
        if (filters?.category && item.category !== filters.category) return false;
        if (typeof filters?.minBytes === 'number' && item.bytes < filters.minBytes) return false;
        return true;
      })
      .sort((a, b) => b.bytes - a.bytes);
  }

  getManifestWithStatus(): ArchivedManifestRecord[] {
    return this.state
      .getArchiveManifest()
      .map((rec) => ({
        ...rec,
        sourceStillExists: fs.existsSync(rec.originalPath),
      }))
      .sort((a, b) => Date.parse(b.archivedAt) - Date.parse(a.archivedAt));
  }

  archiveArtifacts(
    items: ArtifactItem[],
    options?: {
      mode?: ArchiveMode;
      allowActiveConversation?: boolean;
      writeMarker?: boolean;
    },
  ): { archived: ArchivedManifestRecord[]; warnings: string[]; bytesFreed: number } {
    const config = this.state.getConfig();
    const mode = options?.mode ?? config.defaultArchiveMode;
    const writeMarker = options?.writeMarker ?? config.writeArchivedMarkers;
    const dateStamp = new Date().toISOString().slice(0, 10);

    const archived: ArchivedManifestRecord[] = [];
    const warnings: string[] = [];
    let bytesFreed = 0;

    for (const item of items) {
      if (item.isProtected) {
        warnings.push(`Skipped protected system file: ${item.fullPath}`);
        continue;
      }
      if (item.runState === 'RUN_STATE_RUNNING' && !options?.allowActiveConversation) {
        warnings.push(
          `Skipped active RUN_STATE_RUNNING conversation file: ${item.name} (${item.conversationId})`,
        );
        continue;
      }
      if (!fs.existsSync(item.fullPath)) {
        warnings.push(`Missing source file: ${item.fullPath}`);
        continue;
      }
      const lstat = fs.lstatSync(item.fullPath);
      if (lstat.isSymbolicLink() || !lstat.isFile()) {
        warnings.push(`Skipped non-regular file or symlink: ${item.fullPath}`);
        continue;
      }

      const projectSlug = slugifyProjectName(item.projectName);
      const destDir = path.join(
        config.vaultRoot,
        'artifacts',
        projectSlug,
        dateStamp,
        item.conversationId,
      );
      const destPath = path.join(destDir, item.relativePath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });

      const srcHash = sha256File(item.fullPath);
      fs.copyFileSync(item.fullPath, destPath);
      const destHash = sha256File(destPath);
      if (srcHash !== destHash) {
        fs.rmSync(destPath, { force: true });
        throw new Error(`Checksum mismatch while archiving ${item.fullPath} -> ${destPath}`);
      }

      let finalMode: ArchiveMode = mode;
      if (mode === 'move_index') {
        fs.unlinkSync(item.fullPath);
        bytesFreed += item.bytes;
        if (writeMarker) {
          const markerPath = path.join(path.dirname(item.fullPath), '.vault-archived.json');
          const existingMarkers: Array<Record<string, unknown>> = fs.existsSync(markerPath)
            ? (JSON.parse(fs.readFileSync(markerPath, 'utf8')) as Array<Record<string, unknown>>)
            : [];
          existingMarkers.push({
            name: item.name,
            vaultPath: destPath,
            sha256: srcHash,
            archivedAt: new Date().toISOString(),
          });
          fs.writeFileSync(markerPath, JSON.stringify(existingMarkers, null, 2), 'utf8');
        }
      } else if (mode === 'move_symlink') {
        fs.unlinkSync(item.fullPath);
        try {
          fs.symlinkSync(destPath, item.fullPath, 'file');
          bytesFreed += item.bytes;
        } catch (err) {
          // On Windows without Developer Mode, file symlinks throw EPERM. Keep index mode safely!
          finalMode = 'move_index';
          bytesFreed += item.bytes;
          warnings.push(
            `File symlink unavailable for ${item.name} (${(err as Error).message}); fell back cleanly to Move + Index Record.`,
          );
        }
      }

      archived.push({
        id: crypto.randomUUID(),
        conversationId: item.conversationId,
        projectId: item.projectId,
        projectName: item.projectName,
        category: item.category,
        name: item.name,
        originalPath: item.fullPath,
        vaultPath: destPath,
        bytes: item.bytes,
        sha256: srcHash,
        mode: finalMode,
        archivedAt: new Date().toISOString(),
        restoredAt: null,
        sourceStillExists: finalMode === 'copy_only',
      });
    }

    if (archived.length > 0) {
      this.state.appendArchiveRecords(archived);
    }

    return { archived, warnings, bytesFreed };
  }

  restoreArchivedArtifact(recordId: string): ArchivedManifestRecord {
    const manifest = this.state.getArchiveManifest();
    const record = manifest.find((r) => r.id === recordId);
    if (!record) {
      throw new Error(`Archive record not found: ${recordId}`);
    }
    if (!fs.existsSync(record.vaultPath)) {
      throw new Error(`Archived file missing in Vault: ${record.vaultPath}`);
    }

    fs.mkdirSync(path.dirname(record.originalPath), { recursive: true });
    if (fs.existsSync(record.originalPath)) {
      const st = fs.lstatSync(record.originalPath);
      if (st.isSymbolicLink()) {
        fs.unlinkSync(record.originalPath);
      } else {
        throw new Error(`Original path already exists: ${record.originalPath}`);
      }
    }

    fs.copyFileSync(record.vaultPath, record.originalPath);
    const restoredHash = sha256File(record.originalPath);
    if (restoredHash !== record.sha256) {
      throw new Error(`Checksum mismatch restoring ${record.vaultPath}`);
    }

    const updated = this.state.markArchiveRestored(recordId);
    return updated ?? { ...record, restoredAt: new Date().toISOString(), sourceStillExists: true };
  }
}
