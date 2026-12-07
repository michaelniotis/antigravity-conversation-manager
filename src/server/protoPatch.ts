import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteBackup, type GeminiPaths } from './paths.js';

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

function decodeWireFields(buf: Buffer): WireField[] {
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

/**
 * Updates `workspace_uris`, binary `raw_summary` blobs across GUI + CLI summary DBs,
 * and per-conversation `trajectory_metadata_blob` SQLite files for all conversations
 * belonging to `projectId` (creating rotated `.bak-*` snapshots first).
 */
export function syncProjectWorkspaceUriInDbs(
  paths: GeminiPaths,
  projectId: string,
  newFolderUri: string,
): number {
  const syncedConvIds = new Set<string>();
  const newWorkspaceUris = JSON.stringify([newFolderUri]);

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
        if (matchingRows.some((mr) => mr.raw_summary && mr.raw_summary.length > 0)) {
          const stmtRaw = rw.prepare(
            'UPDATE conversation_summaries SET raw_summary = ? WHERE conversation_id = ?',
          );
          for (const mr of matchingRows) {
            if (!mr.raw_summary || mr.raw_summary.length === 0) continue;
            try {
              const patched = patchConversationSummaryProto(mr.raw_summary, {
                workspaceUri: newFolderUri,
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

  if (syncedConvIds.size > 0) {
    patchTrajectoryDbFiles(paths, Array.from(syncedConvIds), {
      workspaceUri: newFolderUri,
    });
  }

  return syncedConvIds.size;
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
