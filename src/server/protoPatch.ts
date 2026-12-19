import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PathRewriteRule } from '../shared/types.js';
import { createSqliteBackup, type GeminiPaths } from './paths.js';
import { createPathRewriter } from './pathRewrite.js';

interface WireField {
  field: number;
  wireType: number;
  varintVal?: bigint;
  fixedBytes?: Buffer;
  lenBytes?: Buffer;
}

function encodeVarint(value: number | bigint): Buffer {
  let v = typeof value === 'bigint' ? value : BigInt(value);
  const out: number[] = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) byte |= 0x80;
    out.push(byte);
  } while (v > 0n);
  return Buffer.from(out);
}

function readVarint(buf: Buffer, offset: number): { value: bigint; next: number } {
  let value = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    value |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return { value, next: pos };
    }
    shift += 7n;
    if (shift > 70n) {
      throw new Error('Malformed protobuf varint');
    }
  }
  throw new Error('Truncated protobuf varint');
}

export function decodeWireFields(buf: Buffer): WireField[] {
  const fields: WireField[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    const field = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (field <= 0) {
      throw new Error(`Invalid protobuf field number: ${field}`);
    }
    if (wireType === 0) {
      const val = readVarint(buf, pos);
      pos = val.next;
      fields.push({ field, wireType, varintVal: val.value });
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) throw new Error('Truncated 64-bit protobuf field');
      fields.push({ field, wireType, fixedBytes: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wireType === 2) {
      const len = readVarint(buf, pos);
      const n = Number(len.value);
      pos = len.next;
      if (n < 0 || pos + n > buf.length) throw new Error('Truncated length-delimited protobuf field');
      fields.push({ field, wireType, lenBytes: buf.subarray(pos, pos + n) });
      pos += n;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) throw new Error('Truncated 32-bit protobuf field');
      fields.push({ field, wireType, fixedBytes: buf.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      throw new Error(`Unsupported protobuf wireType: ${wireType}`);
    }
  }
  return fields;
}

export function encodeWireFields(fields: WireField[]): Buffer {
  const chunks: Buffer[] = [];
  for (const f of fields) {
    chunks.push(encodeVarint((BigInt(f.field) << 3n) | BigInt(f.wireType)));
    if (f.wireType === 0) {
      chunks.push(encodeVarint(f.varintVal ?? 0n));
    } else if (f.wireType === 2) {
      const payload = f.lenBytes ?? Buffer.alloc(0);
      chunks.push(encodeVarint(payload.length));
      chunks.push(payload);
    } else if (f.fixedBytes) {
      chunks.push(f.fixedBytes);
    }
  }
  return Buffer.concat(chunks);
}

function upsertBytesField(fields: WireField[], fieldNum: number, payload: Buffer | null): WireField[] {
  const filtered = fields.filter((f) => f.field !== fieldNum);
  if (payload !== null) {
    filtered.push({ field: fieldNum, wireType: 2, lenBytes: payload });
  }
  return filtered;
}

function patchUriHolderSubmessage(raw: Buffer | undefined, workspaceUri: string): Buffer | null {
  if (!workspaceUri) {
    if (!raw) return null;
    const fields = decodeWireFields(raw).filter((f) => f.field !== 1);
    return fields.length > 0 ? encodeWireFields(fields) : null;
  }
  const fields = raw ? decodeWireFields(raw) : [];
  return encodeWireFields(upsertBytesField(fields, 1, Buffer.from(workspaceUri, 'utf8')));
}

function patchTrajectoryMetaFields(
  fields: WireField[],
  opts: { projectId?: string; workspaceUri?: string },
): WireField[] {
  let next = fields;
  if (opts.workspaceUri !== undefined) {
    const existingInnerF1 = next.find((f) => f.field === 1 && f.wireType === 2);
    if (existingInnerF1 || opts.workspaceUri) {
      const patchedInnerF1 = patchUriHolderSubmessage(existingInnerF1?.lenBytes, opts.workspaceUri);
      next = upsertBytesField(next, 1, patchedInnerF1);
    }
    next = upsertBytesField(
      next,
      7,
      opts.workspaceUri ? Buffer.from(opts.workspaceUri, 'utf8') : null,
    );
  }
  if (opts.projectId !== undefined) {
    next = upsertBytesField(
      next,
      18,
      opts.projectId ? Buffer.from(opts.projectId, 'utf8') : null,
    );
  }
  return next;
}

/**
 * Patches Antigravity's serialized ConversationSummary protobuf (`conversation_summaries.raw_summary`).
 */
export function patchConversationSummaryProto(
  rawInput: Uint8Array | Buffer,
  opts: { projectId?: string; workspaceUri?: string },
): Buffer {
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput);
  if (buf.length === 0) return buf;

  let topFields = decodeWireFields(buf);

  if (opts.workspaceUri !== undefined) {
    const existingF9 = topFields.find((f) => f.field === 9 && f.wireType === 2);
    if (existingF9 || opts.workspaceUri) {
      const patchedF9 = patchUriHolderSubmessage(existingF9?.lenBytes, opts.workspaceUri);
      topFields = upsertBytesField(topFields, 9, patchedF9);
    }
  }

  if (opts.projectId !== undefined || opts.workspaceUri !== undefined) {
    const existingF17 = topFields.find((f) => f.field === 17 && f.wireType === 2);
    const f17Fields = patchTrajectoryMetaFields(
      existingF17?.lenBytes ? decodeWireFields(existingF17.lenBytes) : [],
      opts,
    );
    topFields = upsertBytesField(topFields, 17, encodeWireFields(f17Fields));
  }

  return encodeWireFields(topFields);
}

/**
 * Patches Antigravity's per-conversation trajectory metadata blob (`conversations/<id>.db -> trajectory_metadata_blob`).
 */
export function patchTrajectoryMetadataProto(
  rawInput: Uint8Array | Buffer,
  opts: { projectId?: string; workspaceUri?: string },
): Buffer {
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput);
  if (buf.length === 0) return buf;
  const fields = decodeWireFields(buf);
  return encodeWireFields(patchTrajectoryMetaFields(fields, opts));
}

/**
 * Safely updates `trajectory_metadata_blob` across GUI and CLI per-conversation `.db` files with `.bak-*` and WAL checkpoint.
 */
export function patchTrajectoryDbFiles(
  paths: Pick<GeminiPaths, 'conversationsDir' | 'cliConversationsDir'>,
  conversationIds: string[],
  opts: { projectId?: string; workspaceUri?: string },
): string[] {
  const updated: string[] = [];
  for (const id of conversationIds) {
    for (const dir of [paths.conversationsDir, paths.cliConversationsDir]) {
      const dbPath = path.join(dir, `${id}.db`);
      if (!fs.existsSync(dbPath)) continue;
      try {
        const ro = new DatabaseSync(dbPath, { readOnly: true });
        let rows: Array<{ id: string; data?: Uint8Array | null }> = [];
        try {
          rows = ro.prepare('SELECT id, data FROM trajectory_metadata_blob').all() as Array<{
            id: string;
            data?: Uint8Array | null;
          }>;
        } catch {
          rows = [];
        } finally {
          ro.close();
        }
        const validRows = rows.filter((r) => r.data && r.data.length > 0);
        if (validRows.length === 0) continue;

        createSqliteBackup(dbPath);

        const rw = new DatabaseSync(dbPath);
        try {
          rw.exec('PRAGMA busy_timeout = 3000;');
          rw.exec('BEGIN;');
          const stmt = rw.prepare('UPDATE trajectory_metadata_blob SET data = ? WHERE id = ?');
          for (const r of validRows) {
            const patched = patchTrajectoryMetadataProto(r.data!, opts);
            stmt.run(patched, r.id);
          }
          rw.exec('COMMIT;');
          try {
            rw.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          } catch {
            // ignore
          }
        } catch (err) {
          try {
            rw.exec('ROLLBACK;');
          } catch {
            // ignore
          }
          throw err;
        } finally {
          rw.close();
        }
        updated.push(dbPath);
      } catch {
        // Non-fatal if per-conversation trajectory DB is locked by an active session
      }
    }
  }
  return updated;
}

export function collectProjectConversationIds(
  paths: Pick<GeminiPaths, 'summariesDb' | 'cliSummariesDb'>,
  projectId: string,
): string[] {
  const ids = new Set<string>();
  for (const dbPath of [paths.summariesDb, paths.cliSummariesDb]) {
    if (!fs.existsSync(dbPath)) continue;
    try {
      const ro = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const rows = ro
          .prepare('SELECT conversation_id FROM conversation_summaries WHERE project_id = ?')
          .all(projectId) as Array<{ conversation_id: string }>;
        for (const r of rows) {
          if (r.conversation_id) ids.add(r.conversation_id);
        }
      } finally {
        ro.close();
      }
    } catch {
      // ignore locked/missing db
    }
  }
  return Array.from(ids);
}

/**
 * Updates `workspace_uris` (preserving all multi-folder URIs), binary `raw_summary` blobs across
 * GUI + CLI summary DBs, and per-conversation `trajectory_metadata_blob` SQLite files for all
 * conversations belonging to `projectId` (creating rotated `.bak-*` snapshots first).
 */
export function syncProjectWorkspaceUrisInDbs(
  paths: GeminiPaths,
  projectId: string,
  folderUris: string[],
): number {
  const cleanUris = folderUris.map((u) => u.trim()).filter(Boolean);
  const syncedConvIds = new Set<string>();
  const newWorkspaceUris = cleanUris.length > 0 ? JSON.stringify(cleanUris) : '';
  const primaryFolderUri = cleanUris[0] ?? '';

  for (const dbPath of [paths.summariesDb, paths.cliSummariesDb]) {
    if (!fs.existsSync(dbPath)) continue;
    try {
      const ro = new DatabaseSync(dbPath, { readOnly: true });
      let matchingRows: Array<{ conversation_id: string; raw_summary?: Uint8Array | null }> = [];
      try {
        matchingRows = ro
          .prepare(
            'SELECT conversation_id, raw_summary FROM conversation_summaries WHERE project_id = ?',
          )
          .all(projectId) as Array<{
          conversation_id: string;
          raw_summary?: Uint8Array | null;
        }>;
      } catch {
        matchingRows = ro
          .prepare('SELECT conversation_id FROM conversation_summaries WHERE project_id = ?')
          .all(projectId) as Array<{ conversation_id: string }>;
      } finally {
        ro.close();
      }
      if (matchingRows.length === 0) continue;
      for (const mr of matchingRows) syncedConvIds.add(mr.conversation_id);

      createSqliteBackup(dbPath);
      const rw = new DatabaseSync(dbPath);
      try {
        rw.exec('PRAGMA busy_timeout = 3000;');
        rw.exec('BEGIN;');
        rw.prepare('UPDATE conversation_summaries SET workspace_uris = ? WHERE project_id = ?').run(
          newWorkspaceUris,
          projectId,
        );
        if (primaryFolderUri && matchingRows.some((mr) => mr.raw_summary && mr.raw_summary.length > 0)) {
          const stmtRaw = rw.prepare(
            'UPDATE conversation_summaries SET raw_summary = ? WHERE conversation_id = ?',
          );
          for (const mr of matchingRows) {
            if (!mr.raw_summary || mr.raw_summary.length === 0) continue;
            try {
              const patched = patchConversationSummaryProto(mr.raw_summary, {
                workspaceUri: primaryFolderUri,
              });
              stmtRaw.run(patched, mr.conversation_id);
            } catch {
              // ignore non-protobuf row
            }
          }
        }
        rw.exec('COMMIT;');
        try {
          rw.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
          // ignore
        }
      } catch (err) {
        try {
          rw.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      } finally {
        rw.close();
      }
    } catch {
      // Non-fatal if DB locked
    }
  }

  if (primaryFolderUri && syncedConvIds.size > 0) {
    patchTrajectoryDbFiles(paths, Array.from(syncedConvIds), {
      workspaceUri: primaryFolderUri,
    });
  }

  return syncedConvIds.size;
}

export function syncProjectWorkspaceUriInDbs(
  paths: GeminiPaths,
  projectId: string,
  newFolderUri: string,
): number {
  return syncProjectWorkspaceUrisInDbs(paths, projectId, newFolderUri ? [newFolderUri] : []);
}

const ENTRY_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractSummaryEntryKeyId(entryBytes: Buffer): string | null {
  try {
    const entryFields = decodeWireFields(entryBytes);
    const keyField = entryFields.find((f) => f.field === 1 && f.wireType === 2 && f.lenBytes);
    if (!keyField?.lenBytes) return null;
    const candidate = keyField.lenBytes.toString('utf8').trim();
    return ENTRY_UUID_RE.test(candidate) ? candidate.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Counts how many top-level `field 1` summary entries in `agyhub_summaries_proto.pb` match `candidateIds`.
 */
export function countProtoCacheHits(protoPath: string, candidateIds: Set<string>): number {
  if (!fs.existsSync(protoPath) || candidateIds.size === 0) return 0;
  try {
    const lowerSet = new Set(Array.from(candidateIds, (id) => id.toLowerCase()));
    const fields = decodeWireFields(fs.readFileSync(protoPath));
    let hits = 0;
    for (const f of fields) {
      if (f.field === 1 && f.wireType === 2 && f.lenBytes) {
        const keyId = extractSummaryEntryKeyId(f.lenBytes);
        if (keyId && lowerSet.has(keyId)) hits += 1;
      }
    }
    return hits;
  } catch {
    return 0;
  }
}

/**
 * Removes matching conversation IDs from Antigravity's binary summary cache (`agyhub_summaries_proto.pb`),
 * creating a rotated `.bak-*` backup before writing atomically.
 */
export function pruneSummariesProtoFile(
  protoPath: string,
  removeIds: Set<string>,
): { removed: number; remaining: number } {
  if (!fs.existsSync(protoPath) || removeIds.size === 0) {
    return { removed: 0, remaining: 0 };
  }
  try {
    const lowerRemove = new Set(Array.from(removeIds, (id) => id.toLowerCase()));
    const buf = fs.readFileSync(protoPath);
    const topFields = decodeWireFields(buf);
    const kept: WireField[] = [];
    let removed = 0;
    let remaining = 0;

    for (const f of topFields) {
      if (f.field === 1 && f.wireType === 2 && f.lenBytes) {
        const keyId = extractSummaryEntryKeyId(f.lenBytes);
        if (keyId && lowerRemove.has(keyId)) {
          removed += 1;
          continue;
        }
        remaining += 1;
      }
      kept.push(f);
    }

    if (removed > 0) {
      createSqliteBackup(protoPath, 3);
      const nextBuf = encodeWireFields(kept);
      const tmp = `${protoPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, nextBuf);
      fs.renameSync(tmp, protoPath);
    }
    return { removed, remaining };
  } catch {
    return { removed: 0, remaining: 0 };
  }
}

export interface HubSummaryProjectUpdate {
  projectId?: string;
  workspaceUri?: string;
}

/**
 * Updates matching conversation entries in Antigravity's binary summary cache
 * (`agyhub_summaries_proto.pb`), rewriting nested `field 2` (`raw_summary`) via
 * `patchConversationSummaryProto` and creating a rotated `.bak-*` backup before writing atomically.
 */
export function updateHubSummariesProto(
  protoPath: string,
  updatesByConvId: Map<string, HubSummaryProjectUpdate>,
): { updated: number } {
  if (!fs.existsSync(protoPath) || updatesByConvId.size === 0) {
    return { updated: 0 };
  }
  try {
    const lowerMap = new Map<string, HubSummaryProjectUpdate>(
      Array.from(updatesByConvId.entries(), ([id, val]) => [id.toLowerCase(), val]),
    );
    const buf = fs.readFileSync(protoPath);
    const topFields = decodeWireFields(buf);
    const nextTop: WireField[] = [];
    let updated = 0;

    for (const f of topFields) {
      if (f.field === 1 && f.wireType === 2 && f.lenBytes) {
        const keyId = extractSummaryEntryKeyId(f.lenBytes);
        const target = keyId ? lowerMap.get(keyId) : undefined;
        if (target) {
          const entryFields = decodeWireFields(f.lenBytes);
          const rawSummaryField = entryFields.find((sub) => sub.field === 2 && sub.wireType === 2);
          if (rawSummaryField?.lenBytes) {
            const patchedRaw = patchConversationSummaryProto(rawSummaryField.lenBytes, target);
            const nextEntry = upsertBytesField(entryFields, 2, patchedRaw);
            nextTop.push({ ...f, lenBytes: encodeWireFields(nextEntry) });
            updated += 1;
            continue;
          }
        }
      }
      nextTop.push(f);
    }

    if (updated > 0) {
      createSqliteBackup(protoPath, 3);
      const nextBuf = encodeWireFields(nextTop);
      const tmp = `${protoPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, nextBuf);
      fs.renameSync(tmp, protoPath);
    }
    return { updated };
  } catch {
    return { updated: 0 };
  }
}

function isValidUtf8NoNul(payload: Buffer): boolean {
  if (payload.length === 0 || payload.includes(0)) return false;
  const str = payload.toString('utf8');
  return Buffer.from(str, 'utf8').equals(payload);
}

function isStrictPrintableUtf8(payload: Buffer): boolean {
  if (!isValidUtf8NoNul(payload)) return false;
  const str = payload.toString('utf8');
  return !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(str);
}

/**
 * Losslessly walks a serialized protobuf message and rewrites every UTF-8 leaf string
 * via `replaceStr`, recalculating exact varint byte lengths on every modified parent envelope.
 * Returns `{ buf, changed }` where `buf` is verified to re-parse cleanly via `decodeWireFields`.
 */
export function rewriteProtoStringsRecursive(
  buf: Buffer,
  replaceStr: (s: string) => string,
  maxDepth = 24,
  mayMatch?: (s: string) => boolean,
): { buf: Buffer; changed: boolean } {
  if (buf.length === 0 || maxDepth <= 0) {
    return { buf, changed: false };
  }
  if (mayMatch && !mayMatch(buf.toString('utf8'))) {
    return { buf, changed: false };
  }

  let fields: WireField[];
  try {
    fields = decodeWireFields(buf);
  } catch {
    return { buf, changed: false };
  }

  let anyChanged = false;
  const nextFields: WireField[] = fields.map((f) => {
    if (f.wireType !== 2 || !f.lenBytes || f.lenBytes.length === 0) {
      return f;
    }

    const payload = f.lenBytes;
    if (mayMatch && !mayMatch(payload.toString('utf8'))) {
      return f;
    }

    // 1. Check whether payload parses cleanly as a nested protobuf submessage.
    let parsedAsProto = false;
    if (maxDepth > 1) {
      try {
        decodeWireFields(payload);
        parsedAsProto = true;
      } catch {
        parsedAsProto = false;
      }
    }

    if (parsedAsProto) {
      const nested = rewriteProtoStringsRecursive(payload, replaceStr, maxDepth - 1, mayMatch);
      if (nested.changed) {
        anyChanged = true;
        return { ...f, lenBytes: nested.buf };
      }
      // Never flatten a binary protobuf submessage into a leaf string;
      // only fall back to leaf replacement if it has zero non-whitespace control bytes.
      if (!isStrictPrintableUtf8(payload)) {
        return f;
      }
    } else {
      // Provably NOT a protobuf message -> any valid NUL-free UTF-8 payload (including
      // terminal outputs with ANSI ESC / literal U+FFFD / Ctrl-Z) is a safe leaf string.
      if (!isValidUtf8NoNul(payload)) {
        return f;
      }
    }

    const orig = payload.toString('utf8');
    const replaced = replaceStr(orig);
    if (replaced !== orig) {
      anyChanged = true;
      return { ...f, lenBytes: Buffer.from(replaced, 'utf8') };
    }

    return f;
  });

  if (!anyChanged) {
    return { buf, changed: false };
  }

  const nextBuf = encodeWireFields(nextFields);
  // Safety gate: guarantee resulting buffer parses cleanly as valid protobuf wire format
  decodeWireFields(nextBuf);
  return { buf: nextBuf, changed: true };
}

export interface PatchStepBlobsOptions {
  conversationIds?: string[];
  excludeConversationIds?: string[];
  backup?: boolean;
  dryRun?: boolean;
}

export interface PatchStepBlobsResult {
  dbsScanned: number;
  dbsPatched: number;
  blobsUpdated: number;
  replacements: number;
  patchedDbPaths: string[];
  warnings: string[];
}

const STEP_BLOB_COLUMNS = [
  'step_payload',
  'render_info',
  'metadata',
  'task_details',
  'error_details',
  'permissions',
] as const;

/**
 * Losslessly rewrites legacy path references inside per-conversation SQLite `steps` protobuf blobs
 * (`step_payload`, `render_info`, `metadata`, `task_details`, `error_details`, `permissions`)
 * and `trajectory_metadata_blob` across GUI and CLI conversation DBs.
 * Creates rotated `.bak-*` snapshots before mutating each DB and runs updates in a single transaction.
 */
export function patchConversationStepBlobs(
  paths: Pick<GeminiPaths, 'conversationsDir' | 'cliConversationsDir'>,
  rules: PathRewriteRule[],
  opts: PatchStepBlobsOptions = {},
): PatchStepBlobsResult {
  const result: PatchStepBlobsResult = {
    dbsScanned: 0,
    dbsPatched: 0,
    blobsUpdated: 0,
    replacements: 0,
    patchedDbPaths: [],
    warnings: [],
  };

  if (rules.length === 0) return result;
  const rewriter = createPathRewriter(rules);

  const includeSet = opts.conversationIds
    ? new Set(opts.conversationIds.map((id) => id.toLowerCase()))
    : null;
  const excludeSet = new Set(
    (opts.excludeConversationIds ?? []).map((id) => id.toLowerCase()),
  );
  const dryRun = opts.dryRun === true;
  const shouldBackup = opts.backup !== false;

  const dbTargets: string[] = [];
  for (const dir of [paths.conversationsDir, paths.cliConversationsDir]) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.db')) continue;
      const convId = entry.name.slice(0, -3).toLowerCase();
      if (includeSet && !includeSet.has(convId)) continue;
      if (excludeSet.has(convId)) continue;
      dbTargets.push(path.join(dir, entry.name));
    }
  }

  for (const dbPath of dbTargets) {
    result.dbsScanned += 1;
    let stepUpdates: Array<{ rowId: number | bigint; col: string; data: Buffer }> = [];
    let metaUpdates: Array<{ id: string; data: Buffer }> = [];
    let pkCol = 'rowid';
    let dbReplacements = 0;

    try {
      const ro = new DatabaseSync(dbPath, { readOnly: true });
      try {
        // 1. Inspect `steps` table
        const tables = ro
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all() as Array<{ name: string }>;
        const tableNames = new Set(tables.map((t) => t.name));

        if (tableNames.has('steps')) {
          const colsInfo = ro.prepare('PRAGMA table_info(steps)').all() as Array<{
            name: string;
            pk: number;
          }>;
          const colNames = new Set(colsInfo.map((c) => c.name));
          const pkEntry = colsInfo.find((c) => c.pk === 1);
          pkCol = pkEntry?.name || 'rowid';

          const targetCols = STEP_BLOB_COLUMNS.filter((c) => colNames.has(c));
          if (targetCols.length > 0) {
            const selectSql = `SELECT ${pkCol} AS __pk, ${targetCols.join(', ')} FROM steps`;
            const rows = ro.prepare(selectSql).all() as Array<Record<string, unknown>>;
            for (const row of rows) {
              const rowKey = row.__pk as number | bigint;
              for (const col of targetCols) {
                const rawVal = row[col];
                if (!rawVal || !(rawVal instanceof Uint8Array) || rawVal.length === 0) continue;
                const origBuf = Buffer.from(rawVal);
                // Fast pre-check before decoding protobuf wire tree
                if (!rewriter.mayMatch(origBuf.toString('utf8'))) continue;
                let colRepls = 0;
                const patched = rewriteProtoStringsRecursive(
                  origBuf,
                  (s) => {
                    const r = rewriter(s);
                    colRepls += r.replacements;
                    return r.text;
                  },
                  24,
                  rewriter.mayMatch,
                );
                if (patched.changed) {
                  stepUpdates.push({ rowId: rowKey, col, data: patched.buf });
                  dbReplacements += colRepls;
                }
              }
            }
          }
        }

        // 2. Inspect `trajectory_metadata_blob` table if present
        if (tableNames.has('trajectory_metadata_blob')) {
          const metaRows = ro
            .prepare('SELECT id, data FROM trajectory_metadata_blob')
            .all() as Array<{ id: string; data?: Uint8Array | null }>;
          for (const mr of metaRows) {
            if (!mr.data || mr.data.length === 0) continue;
            const origBuf = Buffer.from(mr.data);
            if (!rewriter.mayMatch(origBuf.toString('utf8'))) continue;
            let metaRepls = 0;
            const patched = rewriteProtoStringsRecursive(
              origBuf,
              (s) => {
                const r = rewriter(s);
                metaRepls += r.replacements;
                return r.text;
              },
              24,
              rewriter.mayMatch,
            );
            if (patched.changed) {
              metaUpdates.push({ id: mr.id, data: patched.buf });
              dbReplacements += metaRepls;
            }
          }
        }
      } finally {
        ro.close();
      }

      const totalDbBlobs = stepUpdates.length + metaUpdates.length;
      if (totalDbBlobs === 0) continue;

      if (!dryRun) {
        if (shouldBackup) {
          createSqliteBackup(dbPath, 3);
        }
        const rw = new DatabaseSync(dbPath);
        try {
          rw.exec('PRAGMA busy_timeout = 3000;');
          rw.exec('BEGIN;');
          const stmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
          for (const upd of stepUpdates) {
            let stmt = stmtCache.get(upd.col);
            if (!stmt) {
              stmt = rw.prepare(`UPDATE steps SET ${upd.col} = ? WHERE ${pkCol} = ?`);
              stmtCache.set(upd.col, stmt);
            }
            stmt.run(upd.data, upd.rowId);
          }
          if (metaUpdates.length > 0) {
            const metaStmt = rw.prepare('UPDATE trajectory_metadata_blob SET data = ? WHERE id = ?');
            for (const mu of metaUpdates) {
              metaStmt.run(mu.data, mu.id);
            }
          }
          rw.exec('COMMIT;');
          try {
            rw.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          } catch {
            // ignore if WAL inactive
          }
        } catch (err) {
          try {
            rw.exec('ROLLBACK;');
          } catch {
            // ignore
          }
          throw err;
        } finally {
          rw.close();
        }
      }

      result.dbsPatched += 1;
      result.blobsUpdated += totalDbBlobs;
      result.replacements += dbReplacements;
      result.patchedDbPaths.push(dbPath);
    } catch (err) {
      result.warnings.push(`DB ${path.basename(dbPath)}: ${(err as Error).message}`);
    }
  }

  return result;
}
