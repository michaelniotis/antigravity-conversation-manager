import fs from 'node:fs';
import path from 'node:path';
import { createSqliteBackup, pathToFolderUri } from '../paths.js';

export interface RewriteBrainLinksOptions {
  oldConvId?: string;
  newConvId?: string;
  oldWorkspacePath?: string;
  targetWorkspacePath?: string;
  backup?: boolean;
}

export interface RewriteBrainLinksResult {
  filesUpdated: number;
  linksUpdated: number;
  skippedMissing: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Recursively copies `brain/<oldId>` contents directly into `brain/<newId>/`,
 * skipping `.system_generated`, `.vault-archived.json`, symlinks, and any file
 * that already exists in `dstDir`.
 */
export function copyBrainNative(srcDir: string, dstDir: string): number {
  if (!fs.existsSync(srcDir)) return 0;
  let copied = 0;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.system_generated' || entry.name === '.vault-archived.json') {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(srcPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      copied += copyBrainNative(srcPath, dstPath);
    } else if (stat.isFile() && !fs.existsSync(dstPath)) {
      fs.copyFileSync(srcPath, dstPath);
      copied += 1;
    }
  }
  return copied;
}

function collectMarkdownFiles(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.system_generated') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectMarkdownFiles(fullPath, out);
    } else if (
      entry.isFile() &&
      (/\.md$/i.test(entry.name) || /\.md\.resolved(?:\.\d+)?$/i.test(entry.name))
    ) {
      out.push(fullPath);
    }
  }
}

/**
 * Rewrites `brain/<oldConvId>` references to `brain/<newConvId>` unconditionally, and
 * rewrites `oldWorkspacePath` (`file:///` URIs and Windows paths) to `targetWorkspacePath`
 * in `.md` / `.md.resolved*` files when the target file or directory exists on disk.
 */
export function rewriteBrainMarkdownLinks(
  brainDir: string,
  opts: RewriteBrainLinksOptions = {},
): RewriteBrainLinksResult {
  const {
    oldConvId = '',
    newConvId = '',
    oldWorkspacePath = '',
    targetWorkspacePath = '',
    backup = false,
  } = opts;

  let filesUpdated = 0;
  let linksUpdated = 0;
  let skippedMissing = 0;

  if (!brainDir || !fs.existsSync(brainDir)) {
    return { filesUpdated, linksUpdated, skippedMissing };
  }

  const mdFiles: string[] = [];
  collectMarkdownFiles(brainDir, mdFiles);

  const normOldWs = oldWorkspacePath ? path.resolve(oldWorkspacePath) : '';
  const normTgtWs = targetWorkspacePath ? path.resolve(targetWorkspacePath) : '';
  const shouldRewriteWs = Boolean(
    normOldWs && normTgtWs && normOldWs.toLowerCase() !== normTgtWs.toLowerCase(),
  );

  let oldWsUriRe: RegExp | null = null;
  let oldWsWinRe: RegExp | null = null;

  if (shouldRewriteWs) {
    const fwd = normOldWs.replace(/\\/g, '/').replace(/^([a-zA-Z]):/, (_, d: string) => `${d}(?::|%3A)`);
    const encodedSegs = fwd
      .split('/')
      .map((seg, idx) =>
        idx === 0 ? seg : `(?:${escapeRegExp(seg)}|${escapeRegExp(encodeURIComponent(seg))})`,
      )
      .join('\\/+');
    oldWsUriRe = new RegExp(
      `file:\\/\\/\\/${encodedSegs}((?:\\/[^\\s"')\\]\`<>#]*)?)(#[^\\s"')\\]\`<>]*)?`,
      'gi',
    );
    const winPat = normOldWs.split(/[\\/]+/).map(escapeRegExp).join('\\\\+');
    oldWsWinRe = new RegExp(
      `${winPat}(?=$|[\\\\/"'\\)\\]\\s\`,.;:])((?:\\\\+[^\`"\\r\\n<>|?*]+)?)`,
      'gi',
    );
  }

  const convRe =
    oldConvId && newConvId && oldConvId.toLowerCase() !== newConvId.toLowerCase()
      ? new RegExp(
          `(brain(?:\\\\+|\\/+))${escapeRegExp(oldConvId)}(?=$|[\\\\/#"'\\)\\]\\s\`])`,
          'gi',
        )
      : null;

  for (const filePath of mdFiles) {
    const orig = fs.readFileSync(filePath, 'utf8');
    let next = orig;
    let fileReplaces = 0;

    if (convRe) {
      next = next.replace(convRe, (_m, sep: string) => {
        fileReplaces += 1;
        return `${sep}${newConvId}`;
      });
    }

    if (shouldRewriteWs && oldWsUriRe && oldWsWinRe) {
      next = next.replace(oldWsUriRe, (match, rawRel = '', hash = '') => {
        let decRel = '';
        try {
          decRel = decodeURIComponent(rawRel).replace(/^\/+/, '');
        } catch {
          decRel = rawRel.replace(/^\/+/, '');
        }
        const relWin = decRel.replace(/\//g, '\\');
        const candidate = relWin ? path.join(normTgtWs, relWin) : normTgtWs;
        if (!fs.existsSync(candidate)) {
          skippedMissing += 1;
          return match;
        }
        const newUri = pathToFolderUri(candidate) + hash;
        if (newUri !== match) {
          fileReplaces += 1;
          return newUri;
        }
        return match;
      });

      next = next.replace(oldWsWinRe, (match, rest = '') => {
        const mTail = rest.match(/^(.*?)([.,;:)\]]*)$/);
        let rel = (mTail ? mTail[1] : rest).replace(/^\\+/, '');
        let tail = mTail ? mTail[2] : '';
        let candidate = rel ? path.join(normTgtWs, rel) : normTgtWs;

        if (!fs.existsSync(candidate) && rel.includes(' ')) {
          const parts = rel.split(/(\s+)/);
          for (let k = parts.length - 1; k >= 1; k -= 2) {
            const subRel = parts.slice(0, k).join('').replace(/[.,;:)\]]+$/, '');
            const subCand = path.join(normTgtWs, subRel);
            if (fs.existsSync(subCand)) {
              tail = rel.slice(subRel.length) + tail;
              rel = subRel;
              candidate = subCand;
              break;
            }
          }
        }

        if (!fs.existsSync(candidate)) {
          skippedMissing += 1;
          return match;
        }
        const replaced = (rel ? path.join(normTgtWs, rel) : normTgtWs) + tail;
        if (replaced !== match) {
          fileReplaces += 1;
          return replaced;
        }
        return match;
      });
    }

    if (fileReplaces > 0 && next !== orig) {
      if (backup) {
        createSqliteBackup(filePath, 3);
      }
      fs.writeFileSync(filePath, next, 'utf8');
      filesUpdated += 1;
      linksUpdated += fileReplaces;
    }
  }

  return { filesUpdated, linksUpdated, skippedMissing };
}
