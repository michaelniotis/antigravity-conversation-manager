export type XmRepeatMode = 'song' | 'pattern' | 'off';

export interface XmPatternCell {
  note: number;
  instrument: number;
  volCol: number;
  effect: number;
  param: number;
}

export interface XmSample {
  length: number;
  loopStart: number;
  loopLength: number;
  loopType: 0 | 1 | 2;
  volume: number;
  finetune: number;
  panning: number;
  relNote: number;
  pcm: Float32Array;
}

export interface XmInstrument {
  name: string;
  samples: XmSample[];
  noteToSample: Uint8Array;
}

export interface XmModule {
  title: string;
  tracker: string;
  songLength: number;
  restartPosition: number;
  channelCount: number;
  patternCount: number;
  instrumentCount: number;
  linearPeriods: boolean;
  defaultTempo: number;
  defaultBpm: number;
  orderTable: Uint8Array;
  patterns: Array<{ rows: number; data: XmPatternCell[] }>;
  instruments: XmInstrument[];
}

export function decodeBase64Bytes(b64: string): Uint8Array {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  for (let i = 0; i < len && start + i < bytes.length; i++) {
    const c = bytes[start + i];
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out.trimEnd();
}

export function parseXmModule(bytes: Uint8Array): XmModule {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sig = readAscii(bytes, 0, 17);
  if (!sig.startsWith('Extended Module:')) {
    throw new Error(`Unsupported module header: ${sig}`);
  }

  const title = readAscii(bytes, 17, 20);
  const tracker = readAscii(bytes, 38, 20);
  const hdrSize = view.getUint32(60, true);
  const songLength = view.getUint16(64, true);
  const restartPosition = view.getUint16(66, true);
  const channelCount = view.getUint16(68, true);
  const patternCount = view.getUint16(70, true);
  const instrumentCount = view.getUint16(72, true);
  const flags = view.getUint16(74, true);
  const defaultTempo = Math.max(1, view.getUint16(76, true) || 6);
  const defaultBpm = Math.max(32, view.getUint16(78, true) || 125);
  const orderTable = bytes.slice(80, 80 + Math.max(1, songLength));

  let pos = 60 + hdrSize;
  const patterns: Array<{ rows: number; data: XmPatternCell[] }> = [];

  for (let p = 0; p < patternCount; p++) {
    const pHdrLen = view.getUint32(pos, true);
    const rows = view.getUint16(pos + 5, true) || 64;
    const packedLen = view.getUint16(pos + 7, true);
    let q = pos + pHdrLen;
    const end = q + packedLen;
    const cells: XmPatternCell[] = new Array(rows * channelCount);

    for (let idx = 0; idx < cells.length; idx++) {
      if (q >= end) {
        cells[idx] = { note: 0, instrument: 0, volCol: 0, effect: 0, param: 0 };
        continue;
      }
      const flag = bytes[q++];
      if (flag & 0x80) {
        const note = flag & 0x01 ? bytes[q++] : 0;
        const instrument = flag & 0x02 ? bytes[q++] : 0;
        const volCol = flag & 0x04 ? bytes[q++] : 0;
        const effect = flag & 0x08 ? bytes[q++] : 0;
        const param = flag & 0x10 ? bytes[q++] : 0;
        cells[idx] = { note, instrument, volCol, effect, param };
      } else {
        const instrument = bytes[q++] ?? 0;
        const volCol = bytes[q++] ?? 0;
        const effect = bytes[q++] ?? 0;
        const param = bytes[q++] ?? 0;
        cells[idx] = { note: flag, instrument, volCol, effect, param };
      }
    }
    patterns.push({ rows, data: cells });
    pos = end;
  }

  const instruments: XmInstrument[] = [];
  for (let i = 0; i < instrumentCount; i++) {
    const instSize = view.getUint32(pos, true);
    const name = readAscii(bytes, pos + 4, 22);
    const numSamples = view.getUint16(pos + 27, true);
    const noteToSample = new Uint8Array(96);

    if (numSamples > 0) {
      const sampleHdrSize = view.getUint32(pos + 29, true);
      for (let n = 0; n < 96 && pos + 33 + n < bytes.length; n++) {
        noteToSample[n] = bytes[pos + 33 + n];
      }
      let sHdrPos = pos + instSize;
      let dataPos = sHdrPos + numSamples * sampleHdrSize;
      const samples: XmSample[] = [];

      for (let s = 0; s < numSamples; s++) {
        const byteLen = view.getUint32(sHdrPos, true);
        const loopStartBytes = view.getUint32(sHdrPos + 4, true);
        const loopLenBytes = view.getUint32(sHdrPos + 8, true);
        const volume = Math.min(64, bytes[sHdrPos + 12]);
        const finetune = view.getInt8(sHdrPos + 13);
        const type = bytes[sHdrPos + 14];
        const panning = bytes[sHdrPos + 15];
        const relNote = view.getInt8(sHdrPos + 16);
        const bits16 = Boolean(type & 0x10);
        const rawLoopType = type & 0x03;
        const loopType: 0 | 1 | 2 = rawLoopType === 2 ? 2 : rawLoopType === 1 ? 1 : 0;

        const sampleLen = bits16 ? byteLen >> 1 : byteLen;
        const loopStart = bits16 ? loopStartBytes >> 1 : loopStartBytes;
        const loopLength = bits16 ? loopLenBytes >> 1 : loopLenBytes;
        const pcm = new Float32Array(sampleLen);

        if (bits16) {
          let prev = 0;
          for (let k = 0; k < sampleLen && dataPos + k * 2 + 1 < bytes.length; k++) {
            const delta = view.getInt16(dataPos + k * 2, true);
            prev = ((prev + delta) << 16) >> 16;
            pcm[k] = prev / 32768;
          }
        } else {
          let prev = 0;
          for (let k = 0; k < sampleLen && dataPos + k < bytes.length; k++) {
            const delta = view.getInt8(dataPos + k);
            prev = ((prev + delta) << 24) >> 24;
            pcm[k] = prev / 128;
          }
        }

        samples.push({
          length: sampleLen,
          loopStart,
          loopLength: loopType > 0 && loopLength > 0 ? loopLength : 0,
          loopType: loopType > 0 && loopLength > 0 ? loopType : 0,
          volume,
          finetune,
          panning,
          relNote,
          pcm,
        });

        dataPos += byteLen;
        sHdrPos += sampleHdrSize;
      }

      instruments.push({ name, samples, noteToSample });
      pos = dataPos;
    } else {
      instruments.push({ name, samples: [], noteToSample });
      pos += instSize;
    }
  }

  return {
    title,
    tracker,
    songLength,
    restartPosition,
    channelCount,
    patternCount,
    instrumentCount,
    linearPeriods: Boolean(flags & 1),
    defaultTempo,
    defaultBpm,
    orderTable,
    patterns,
    instruments,
  };
}

const MOD_CHANNEL_TAGS: Record<string, number> = {
  'M.K.': 4,
  'M!K!': 4,
  FLT4: 4,
  '4CHN': 4,
  '6CHN': 6,
  '8CHN': 8,
  OCTA: 8,
  CD81: 8,
  '16CH': 16,
  '32CH': 32,
};

function detectModChannels(bytes: Uint8Array): number {
  if (bytes.length < 1084) return 0;
  const tag = readAscii(bytes, 1080, 4);
  if (MOD_CHANNEL_TAGS[tag]) return MOD_CHANNEL_TAGS[tag];
  const chnMatch = /^(\d{1,2})CH$/i.exec(tag) || /^(\d)CHN$/i.exec(tag);
  if (chnMatch) {
    const n = Number(chnMatch[1]);
    if (n >= 1 && n <= 32) return n;
  }
  return 0;
}

function amigaPeriodToXmNote(period: number): number {
  if (period <= 0) return 0;
  // ProTracker C-2 (period 428) corresponds to XM C-4 (note 49, 8363 Hz)
  const note = Math.round(12 * Math.log2(6848 / period)) + 1;
  return Math.max(1, Math.min(96, note));
}

function detectM15Soundtracker(bytes: Uint8Array): boolean {
  if (bytes.length < 600) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sampleBytes = 0;
  for (let i = 0; i < 15; i++) {
    const off = 20 + i * 30;
    const len = view.getUint16(off + 22, false) * 2;
    const vol = bytes[off + 25];
    if (vol > 64) return false;
    sampleBytes += len;
  }
  const songLen = bytes[470];
  if (songLen < 1 || songLen > 128) return false;
  let maxPattern = 0;
  for (let i = 0; i < 128; i++) {
    const ord = bytes[472 + i];
    if (ord > 127) return false;
    if (ord > maxPattern) maxPattern = ord;
  }
  const minTotalSize = 600 + (maxPattern + 1) * 1024;
  return minTotalSize + sampleBytes <= bytes.length + 64 && sampleBytes > 0;
}

export function parseModModule(bytes: Uint8Array): XmModule {
  let channelCount = detectModChannels(bytes);
  let isM15 = false;
  if (channelCount === 0) {
    if (detectM15Soundtracker(bytes)) {
      channelCount = 4;
      isM15 = true;
    } else {
      throw new Error('Unsupported ProTracker MOD signature');
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const title = readAscii(bytes, 0, 20);
  const tag = isM15 ? 'M15' : readAscii(bytes, 1080, 4);
  const sampleCount = isM15 ? 15 : 31;
  const songLenOffset = isM15 ? 470 : 950;
  const metaByteOffset = isM15 ? 471 : 951;
  const orderOffset = isM15 ? 472 : 952;
  const patternOffset = isM15 ? 600 : 1084;

  const sampleMeta: Array<{
    name: string;
    length: number;
    finetune: number;
    volume: number;
    loopStart: number;
    loopLength: number;
  }> = [];

  for (let i = 0; i < sampleCount; i++) {
    const off = 20 + i * 30;
    const name = readAscii(bytes, off, 22);
    const length = view.getUint16(off + 22, false) * 2;
    const rawFine = bytes[off + 24] & 0x0f;
    const signedFine = rawFine >= 8 ? rawFine - 16 : rawFine;
    const volume = Math.min(64, bytes[off + 25]);
    const loopStart = view.getUint16(off + 26, false) * 2;
    const loopLength = view.getUint16(off + 28, false) * 2;
    sampleMeta.push({
      name,
      length,
      finetune: signedFine * 16,
      volume,
      loopStart,
      loopLength,
    });
  }

  const songLength = Math.max(1, Math.min(128, bytes[songLenOffset] || 1));
  const rawMetaByte = bytes[metaByteOffset] ?? 0;
  const restartPosition = !isM15 && rawMetaByte < songLength ? rawMetaByte : 0;
  const defaultBpm = isM15 && rawMetaByte >= 32 && rawMetaByte <= 240 ? rawMetaByte : 125;
  const orderTable = bytes.slice(orderOffset, orderOffset + 128);

  let maxPattern = 0;
  for (let i = 0; i < songLength; i++) {
    if (orderTable[i] > maxPattern) maxPattern = orderTable[i];
  }
  const patternCount = maxPattern + 1;

  let pos = patternOffset;
  const patterns: Array<{ rows: number; data: XmPatternCell[] }> = [];
  for (let p = 0; p < patternCount; p++) {
    const rows = 64;
    const cells: XmPatternCell[] = new Array(rows * channelCount);
    for (let idx = 0; idx < cells.length; idx++) {
      if (pos + 3 >= bytes.length) {
        cells[idx] = { note: 0, instrument: 0, volCol: 0, effect: 0, param: 0 };
        continue;
      }
      const b0 = bytes[pos];
      const b1 = bytes[pos + 1];
      const b2 = bytes[pos + 2];
      const b3 = bytes[pos + 3];
      pos += 4;
      const period = ((b0 & 0x0f) << 8) | b1;
      const instrument = (b0 & 0xf0) | ((b2 >> 4) & 0x0f);
      const effect = b2 & 0x0f;
      const param = b3;
      cells[idx] = {
        note: amigaPeriodToXmNote(period),
        instrument,
        volCol: 0,
        effect,
        param,
      };
    }
    patterns.push({ rows, data: cells });
  }

  const noteToSample = new Uint8Array(96);
  const instruments: XmInstrument[] = sampleMeta.map((meta) => {
    const avail = Math.max(0, Math.min(meta.length, bytes.length - pos));
    const pcm = new Float32Array(avail);
    for (let k = 0; k < avail; k++) {
      pcm[k] = view.getInt8(pos + k) / 128;
    }
    pos += meta.length;

    const hasLoop = meta.loopLength > 2 && meta.loopStart < avail;
    const sample: XmSample = {
      length: avail,
      loopStart: hasLoop ? meta.loopStart : 0,
      loopLength: hasLoop ? Math.min(meta.loopLength, avail - meta.loopStart) : 0,
      loopType: hasLoop ? 1 : 0,
      volume: meta.volume,
      finetune: meta.finetune,
      panning: 128,
      relNote: 0,
      pcm,
    };
    return {
      name: meta.name,
      samples: avail > 0 ? [sample] : [],
      noteToSample,
    };
  });

  return {
    title,
    tracker: isM15 ? 'Soundtracker (15-sample)' : `ProTracker (${tag})`,
    songLength,
    restartPosition,
    channelCount,
    patternCount,
    instrumentCount: instruments.length,
    linearPeriods: false,
    defaultTempo: 6,
    defaultBpm,
    orderTable: orderTable.slice(0, songLength),
    patterns,
    instruments,
  };
}

export function parseModuleBytes(bytes: Uint8Array): XmModule {
  const sig = readAscii(bytes, 0, 17);
  if (sig.startsWith('Extended Module:')) {
    return parseXmModule(bytes);
  }
  return parseModModule(bytes);
}
