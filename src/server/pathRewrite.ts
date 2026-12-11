import type { PathRewriteRule } from '../shared/types.js';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function trimTrailingSeps(p: string): string {
  const trimmed = p.trim();
  if (/^[a-zA-Z]:[\\/]?$/.test(trimmed)) return trimmed.slice(0, 2);
  return trimmed.replace(/[\\/]+$/, '');
}

function splitPathSegments(rawPath: string): { drive: string | null; segments: string[] } {
  const cleaned = trimTrailingSeps(rawPath).replace(/\\/g, '/');
  const driveMatch = cleaned.match(/^([a-zA-Z]):(?:\/(.*))?$/);
  if (driveMatch) {
    const rest = (driveMatch[2] ?? '').split('/').filter(Boolean);
    return { drive: driveMatch[1], segments: rest };
  }
  const leadingSlash = cleaned.startsWith('/');
  const segs = cleaned.split('/').filter(Boolean);
  return { drive: leadingSlash ? '/' : null, segments: segs };
}

function encodeUriSegment(seg: string): string {
  return encodeURIComponent(seg).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Builds a regex pattern for a single URI path segment matching either literal characters
 * or their `%XX` percent-encoded equivalents (case-insensitive).
 */
function buildUriSegmentPattern(seg: string): string {
  let out = '';
  for (const ch of seg) {
    const encoded = encodeUriSegment(ch);
    if (encoded !== ch) {
      out += `(?:${escapeRegExp(ch)}|${escapeRegExp(encoded)})`;
    } else {
      out += escapeRegExp(ch);
    }
  }
  return out;
}

const BOUNDARY_LOOKAHEAD =
  '(?=$|[\\\\/:"\'`\\)\\]\\}\\s,;#?<>|\\x1b]|%2f|%5c|\\.(?=$|[\\s"\'`\\)\\],;\\x1b]))';

interface CompiledRule {
  oldPath: string;
  newPath: string;
  driveKey: string; // e.g. 'c:' or '/' or ''
  newWin: string;
  newWinEsc2: string;
  newWinEsc4: string;
  newWinEsc8: string;
  newFwd: string;
  newWsl: string | null;
  newUriEncodedDrive: string;
  newUriPlainDrive: string;
  uriBodyPattern: string; // everything AFTER `file:///`
  localBodyPattern: string; // everything AFTER driveKey (or full path if no driveKey)
  wslBodyPattern: string | null; // everything AFTER `/mnt/<drive>/`
  quickToken: string | null;
}

function pickQuickToken(segments: string[]): string | null {
  // Prefer the last segment's longest plain ASCII token (never percent-encoded in URIs).
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const tokens = segments[i].match(/[A-Za-z0-9._-]+/g);
    if (tokens && tokens.length > 0) {
      tokens.sort((a, b) => b.length - a.length);
      if (tokens[0].length >= 2) return tokens[0].toLowerCase();
    }
  }
  return null;
}

function compileRules(rules: PathRewriteRule[]): CompiledRule[] {
  const normalized = rules
    .map((r) => ({
      oldPath: trimTrailingSeps(r.oldPath),
      newPath: trimTrailingSeps(r.newPath),
    }))
    .filter(
      (r) =>
        r.oldPath.length > 0 &&
        r.newPath.length > 0 &&
        r.oldPath.toLowerCase() !== r.newPath.toLowerCase(),
    );

  // Deduplicate by lowercased Windows-normalized oldPath, then sort longest-first
  const dedup = new Map<string, { oldPath: string; newPath: string }>();
  for (const r of normalized) {
    const key = r.oldPath.replace(/\//g, '\\').toLowerCase();
    if (!dedup.has(key)) dedup.set(key, r);
  }

  const sorted = Array.from(dedup.values()).sort((a, b) => b.oldPath.length - a.oldPath.length);

  return sorted
    .map((r) => {
      const oldParts = splitPathSegments(r.oldPath);
      const newParts = splitPathSegments(r.newPath);
      if (oldParts.segments.length === 0) return null;

      const newDrive =
        newParts.drive && newParts.drive !== '/' ? `${newParts.drive.toUpperCase()}:` : '';
      const newPrefixWin = newDrive || (newParts.drive === '/' ? '\\' : '');
      const newPrefixFwd = newDrive || (newParts.drive === '/' ? '/' : '');

      const newWin = newDrive
        ? [newDrive, ...newParts.segments].join('\\')
        : `${newPrefixWin}${newParts.segments.join('\\')}`;
      const newWinEsc2 = newDrive
        ? [newDrive, ...newParts.segments].join('\\\\')
        : `${newPrefixWin ? '\\\\' : ''}${newParts.segments.join('\\\\')}`;
      const newWinEsc4 = newDrive
        ? [newDrive, ...newParts.segments].join('\\\\\\\\')
        : `${newPrefixWin ? '\\\\\\\\' : ''}${newParts.segments.join('\\\\\\\\')}`;
      const newWinEsc8 = newDrive
        ? [newDrive, ...newParts.segments].join('\\\\\\\\\\\\\\\\')
        : `${newPrefixWin ? '\\\\\\\\\\\\\\\\' : ''}${newParts.segments.join('\\\\\\\\\\\\\\\\')}`;
      const newFwd = newDrive
        ? [newDrive, ...newParts.segments].join('/')
        : `${newPrefixFwd}${newParts.segments.join('/')}`;
      const newWsl =
        newParts.drive && newParts.drive !== '/'
          ? `/mnt/${newParts.drive.toLowerCase()}/${newParts.segments.join('/')}`
          : null;

      const encodedNewSegs = newParts.segments.map(encodeUriSegment).join('/');
      const newUriEncodedDrive =
        newParts.drive && newParts.drive !== '/'
          ? `file:///${newParts.drive.toLowerCase()}%3A/${encodedNewSegs}`
          : `file:///${encodedNewSegs}`;
      const newUriPlainDrive =
        newParts.drive && newParts.drive !== '/'
          ? `file:///${newParts.drive.toUpperCase()}:/${encodedNewSegs}`
          : `file:///${encodedNewSegs}`;

      const driveKey =
        oldParts.drive && oldParts.drive !== '/'
          ? `${oldParts.drive.toLowerCase()}:`
          : oldParts.drive === '/'
            ? '/'
            : '';

      const uriDrivePat =
        oldParts.drive && oldParts.drive !== '/'
          ? `${escapeRegExp(oldParts.drive)}(?::|%3A)`
          : '';
      const uriSegsPat = oldParts.segments.map(buildUriSegmentPattern).join('\\/');
      const uriBodyPattern = uriDrivePat
        ? `${uriDrivePat}\\/${uriSegsPat}${BOUNDARY_LOOKAHEAD}`
        : `${uriSegsPat}${BOUNDARY_LOOKAHEAD}`;

      const oldSegsEsc = oldParts.segments.map(escapeRegExp);
      const sepPat = '[\\\\/]{1,8}';
      const localBodyPattern = driveKey
        ? driveKey === '/'
          ? `${oldSegsEsc.join(sepPat)}${BOUNDARY_LOOKAHEAD}`
          : `${sepPat}${oldSegsEsc.join(sepPat)}${BOUNDARY_LOOKAHEAD}`
        : `${oldSegsEsc.join(sepPat)}${BOUNDARY_LOOKAHEAD}`;
      const wslBodyPattern =
        oldParts.drive && oldParts.drive !== '/'
          ? `${oldSegsEsc.join('\\/')}${BOUNDARY_LOOKAHEAD}`
          : null;

      return {
        oldPath: r.oldPath,
        newPath: r.newPath,
        driveKey,
        newWin,
        newWinEsc2,
        newWinEsc4,
        newWinEsc8,
        newFwd,
        newWsl,
        newUriEncodedDrive,
        newUriPlainDrive,
        uriBodyPattern,
        localBodyPattern,
        wslBodyPattern,
        quickToken: pickQuickToken(oldParts.segments),
      };
    })
    .filter((item): item is CompiledRule => item !== null);
}

export interface CompiledPathRewriter {
  (text: string): { text: string; replacements: number };
  mayMatch(text: string): boolean;
}

/**
 * Compiles `rules` once into a fast single-pass prefix-factored multi-encoding string rewriter.
 * Handles `file:///` URIs (`c:` and `c%3A`, percent-encoded or raw), quad-escaped `\\\\`,
 * double-escaped `\\`, standard Windows `\`, forward-slash `/`, and mixed separators in a
 * single left-to-right scan (longest prefix first) so replacements are never double-rewritten.
 */
export function createPathRewriter(rules: PathRewriteRule[]): CompiledPathRewriter {
  const compiled = compileRules(rules);
  if (compiled.length === 0) {
    const noop = ((text: string) => ({ text, replacements: 0 })) as CompiledPathRewriter;
    noop.mayMatch = () => false;
    return noop;
  }

  // Build fast substring pre-filter (zero false negatives)
  let quickRe: RegExp | null = null;
  if (compiled.every((r) => r.quickToken !== null)) {
    const rawTokens = Array.from(new Set(compiled.map((r) => r.quickToken!)));
    // Drop tokens that already contain a shorter token in the set
    const minimalTokens = rawTokens.filter(
      (tok) => !rawTokens.some((other) => other.length < tok.length && tok.includes(other)),
    );
    if (minimalTokens.length > 0) {
      quickRe = new RegExp(minimalTokens.map(escapeRegExp).join('|'), 'i');
    }
  }

  // Build prefix-factored single-pass master regex:
  //   1. `file:///` followed by URI bodies (longest rule first)
  //   2. Each driveKey (e.g. `c:`) followed by local bodies (longest rule first)
  const groupToRuleIdx: number[] = [];
  const topBranches: string[] = [];

  // Branch 1: file:/// URIs
  const uriBranches: string[] = [];
  for (let i = 0; i < compiled.length; i += 1) {
    groupToRuleIdx.push(i);
    uriBranches.push(`(${compiled[i].uriBodyPattern})`);
  }
  topBranches.push(`file:\\/\\/\\/(?:${uriBranches.join('|')})`);

  // Branch 2: WSL /mnt/<drive>/ paths grouped by drive letter
  const byWslDrive = new Map<string, number[]>();
  for (let i = 0; i < compiled.length; i += 1) {
    if (compiled[i].wslBodyPattern && compiled[i].driveKey.endsWith(':')) {
      const letter = compiled[i].driveKey[0];
      const arr = byWslDrive.get(letter) ?? [];
      arr.push(i);
      byWslDrive.set(letter, arr);
    }
  }
  for (const [letter, indices] of byWslDrive.entries()) {
    const wslBranches: string[] = [];
    for (const ruleIdx of indices) {
      groupToRuleIdx.push(ruleIdx);
      wslBranches.push(`(${compiled[ruleIdx].wslBodyPattern!})`);
    }
    topBranches.push(`\\/mnt\\/${escapeRegExp(letter)}\\/(?:${wslBranches.join('|')})`);
  }

  // Branch 3+: local paths grouped by driveKey
  const byDrive = new Map<string, number[]>();
  for (let i = 0; i < compiled.length; i += 1) {
    const dk = compiled[i].driveKey;
    const arr = byDrive.get(dk) ?? [];
    arr.push(i);
    byDrive.set(dk, arr);
  }
  for (const [dk, indices] of byDrive.entries()) {
    const localBranches: string[] = [];
    for (const ruleIdx of indices) {
      groupToRuleIdx.push(ruleIdx);
      localBranches.push(`(${compiled[ruleIdx].localBodyPattern})`);
    }
    if (dk) {
      topBranches.push(`${escapeRegExp(dk)}(?:${localBranches.join('|')})`);
    } else {
      topBranches.push(`(?:${localBranches.join('|')})`);
    }
  }

  const masterRe = new RegExp(topBranches.join('|'), 'gi');
  const groupCount = groupToRuleIdx.length;

  const mayMatch = (text: string): boolean => {
    if (!text) return false;
    return quickRe ? quickRe.test(text) : true;
  };

  const fn = ((text: string): { text: string; replacements: number } => {
    if (!text || !mayMatch(text)) return { text, replacements: 0 };
    let replacements = 0;
    const next = text.replace(masterRe, (match, ...args) => {
      let ruleIdx = -1;
      for (let g = 0; g < groupCount; g += 1) {
        if (args[g] !== undefined) {
          ruleIdx = groupToRuleIdx[g];
          break;
        }
      }
      if (ruleIdx < 0) return match;
      const rule = compiled[ruleIdx];

      let replacement: string;
      if (/^file:\/\/\//i.test(match)) {
        const usedEncodedColon = /%3a/i.test(match);
        replacement = usedEncodedColon ? rule.newUriEncodedDrive : rule.newUriPlainDrive;
        if (!usedEncodedColon && /^file:\/\/\/[a-z]:/.test(match)) {
          replacement = replacement.replace(
            /^file:\/\/\/([A-Z]):/,
            (_, d: string) => `file:///${d.toLowerCase()}:`,
          );
        }
      } else if (/^\/mnt\/[a-z]\//i.test(match) && rule.newWsl) {
        replacement = rule.newWsl;
      } else if (match.includes('\\\\\\\\\\\\\\\\')) {
        replacement = rule.newWinEsc8;
      } else if (match.includes('\\\\\\\\')) {
        replacement = rule.newWinEsc4;
      } else if (match.includes('\\\\')) {
        replacement = rule.newWinEsc2;
      } else if (match.includes('\\') && !match.includes('/')) {
        replacement = rule.newWin;
      } else if (match.includes('/') && !match.includes('\\')) {
        replacement = rule.newFwd;
      } else {
        const backslashes = (match.match(/\\/g) || []).length;
        const slashes = (match.match(/\//g) || []).length;
        replacement = slashes > backslashes ? rule.newFwd : rule.newWin;
      }

      if (replacement !== match) {
        replacements += 1;
        return replacement;
      }
      return match;
    });

    return { text: next, replacements };
  }) as CompiledPathRewriter;

  fn.mayMatch = mayMatch;
  return fn;
}

/**
 * Convenience wrapper that rewrites all occurrences of `rules` in `text` across all path encodings.
 */
export function rewriteTextAllPathForms(
  text: string,
  rules: PathRewriteRule[],
): { text: string; replacements: number } {
  return createPathRewriter(rules)(text);
}
