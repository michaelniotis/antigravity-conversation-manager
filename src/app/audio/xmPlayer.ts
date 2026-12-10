import type { XmModule, XmPatternCell, XmRepeatMode, XmSample } from './xmParser.js';
export {
  decodeBase64Bytes,
  parseModModule,
  parseModuleBytes,
  parseXmModule,
  type XmInstrument,
  type XmModule,
  type XmPatternCell,
  type XmRepeatMode,
  type XmSample,
} from './xmParser.js';

interface AudioBufferEventLike {
  outputBuffer: {
    sampleRate: number;
    getChannelData: (channel: number) => Float32Array;
  };
}

interface GainNodeLike {
  gain: { value: number };
  connect: (dest: unknown) => void;
  disconnect: () => void;
}

interface ScriptProcessorLike {
  onaudioprocess: ((ev: AudioBufferEventLike) => void) | null;
  connect: (dest: unknown) => void;
  disconnect: () => void;
}

interface AnalyserNodeLike {
  fftSize: number;
  frequencyBinCount: number;
  smoothingTimeConstant: number;
  minDecibels: number;
  maxDecibels: number;
  getByteFrequencyData: (array: Uint8Array) => void;
  connect?: (dest: unknown) => void;
  disconnect: () => void;
}

interface AudioContextLike {
  state: string;
  destination: unknown;
  createGain: () => GainNodeLike;
  createScriptProcessor: (bufferSize: number, inputs: number, outputs: number) => ScriptProcessorLike;
  createAnalyser?: () => AnalyserNodeLike;
  resume: () => Promise<void>;
  suspend: () => Promise<void>;
  close: () => Promise<void>;
}

interface ChannelState {
  active: boolean;
  sample: XmSample | null;
  instIdx: number;
  note: number;
  samplePos: number;
  loopDir: 1 | -1;
  period: number;
  targetPeriod: number;
  volume: number;
  pan: number;
  effect: number;
  param: number;
  volCol: number;
  lastPortaUp: number;
  lastPortaDown: number;
  lastTonePorta: number;
  lastVibSpeed: number;
  lastVibDepth: number;
  vibPos: number;
  lastVolSlide: number;
  lastOffset: number;
  delayTick: number;
  delayedCell: XmPatternCell | null;
  meter: number;
}

export class XmAudioPlayer {
  readonly module: XmModule;
  onEnded?: () => void;
  private ctx: AudioContextLike | null = null;
  private processor: ScriptProcessorLike | null = null;
  private gainNode: GainNodeLike | null = null;
  private analyser: AnalyserNodeLike | null = null;
  private freqBins: Uint8Array | null = null;
  private smoothedBands: number[] = [];
  private playing = false;
  private masterVolume = 0.65;
  private repeatMode: XmRepeatMode = 'song';
  private speed: number;
  private bpm: number;
  private orderPos = 0;
  private row = 0;
  private tick = 0;
  private samplesUntilTick = 0;
  private pendingJumpOrder: number | null = null;
  private pendingBreakRow: number | null = null;
  private patternLoopRow = 0;
  private patternLoopCount = 0;
  private pendingLoopRow: number | null = null;
  private channels: ChannelState[] = [];

  constructor(module: XmModule) {
    this.module = module;
    this.speed = module.defaultTempo;
    this.bpm = module.defaultBpm;
    this.resetSong();
  }

  private createChannels(): ChannelState[] {
    return Array.from({ length: this.module.channelCount }, (_, idx) => ({
      active: false,
      sample: null,
      instIdx: 0,
      note: 0,
      samplePos: 0,
      loopDir: 1,
      period: 4608,
      targetPeriod: 4608,
      volume: 64,
      pan: this.module.channelCount === 4 ? (idx % 4 === 0 || idx % 4 === 3 ? 0.25 : 0.75) : idx % 2 === 0 ? 0.34 : 0.66,
      effect: 0,
      param: 0,
      volCol: 0,
      lastPortaUp: 0,
      lastPortaDown: 0,
      lastTonePorta: 0,
      lastVibSpeed: 0,
      lastVibDepth: 0,
      vibPos: 0,
      lastVolSlide: 0,
      lastOffset: 0,
      delayTick: 0,
      delayedCell: null,
      meter: 0,
    }));
  }

  resetSong(): void {
    this.speed = this.module.defaultTempo;
    this.bpm = this.module.defaultBpm;
    this.orderPos = 0;
    this.row = 0;
    this.tick = 0;
    this.samplesUntilTick = 0;
    this.pendingJumpOrder = null;
    this.pendingBreakRow = null;
    this.patternLoopRow = 0;
    this.patternLoopCount = 0;
    this.pendingLoopRow = null;
    this.channels = this.createChannels();
  }

  isPlaying(): boolean {
    return this.playing && this.ctx?.state === 'running';
  }

  getStateLabel(): 'playing' | 'blocked' | 'paused' {
    if (!this.playing) return 'paused';
    return this.ctx?.state === 'running' ? 'playing' : 'blocked';
  }

  getChannelLevels(): number[] {
    return this.channels.map((ch) => Math.min(1, ch.meter));
  }

  getSpectrumBands(bandCount = 21): number[] {
    const count = Math.max(4, Math.min(64, Math.floor(bandCount)));
    if (this.smoothedBands.length !== count) {
      this.smoothedBands = new Array(count).fill(0);
    }

    const raw = new Array<number>(count).fill(0);
    let usedAnalyser = false;

    if (this.analyser && this.freqBins && this.playing) {
      this.analyser.getByteFrequencyData(this.freqBins);
      const binCount = this.freqBins.length;
      let peakBin = 0;
      for (let i = 0; i < binCount; i++) {
        if (this.freqBins[i] > peakBin) peakBin = this.freqBins[i];
      }
      if (peakBin > 0) {
        usedAnalyser = true;
        // Map musically relevant FFT bins (skipping DC, up to ~16kHz) logarithmically across columns
        const maxUsefulBin = Math.max(2, Math.floor(binCount * 0.85));
        for (let b = 0; b < count; b++) {
          const t0 = b / count;
          const t1 = (b + 1) / count;
          const i0 = Math.max(1, Math.floor(Math.pow(maxUsefulBin, t0)));
          const i1 = Math.max(i0 + 1, Math.ceil(Math.pow(maxUsefulBin, t1)));
          let sum = 0;
          let hits = 0;
          for (let bin = i0; bin < Math.min(binCount, i1); bin++) {
            sum += this.freqBins[bin] / 255;
            hits++;
          }
          // Gentle emphasis toward upper mids/highs so hi-hats & melody sparkle cleanly
          const tilt = 0.86 + 0.24 * (b / Math.max(1, count - 1));
          raw[b] = Math.min(1, (hits > 0 ? sum / hits : 0) * tilt);
        }
      }
    }

    if (!usedAnalyser) {
      // Fallback: pitch-to-band projection from active tracker channels + harmonic overtone
      for (const ch of this.channels) {
        if (ch.meter <= 0.005) continue;
        const hz = ch.active ? this.periodToHz(ch.period) : 220;
        const center = Math.max(
          0,
          Math.min(count - 1, ((Math.log2(Math.max(55, hz)) - Math.log2(55)) / Math.log2(8800 / 55)) * (count - 1)),
        );
        const harmonicCenter = Math.min(count - 1, center + count * 0.28);
        const amp = Math.min(1, ch.meter * 1.35);
        for (let b = 0; b < count; b++) {
          const d1 = b - center;
          const d2 = b - harmonicCenter;
          const contrib = amp * (Math.exp(-(d1 * d1) / 3.2) + 0.45 * Math.exp(-(d2 * d2) / 4.5));
          raw[b] = Math.min(1, raw[b] + contrib);
        }
      }
    }

    // Spatial blur + fast-attack / phosphor-decay smoothing
    for (let b = 0; b < count; b++) {
      const left = b > 0 ? raw[b - 1] : raw[b];
      const right = b < count - 1 ? raw[b + 1] : raw[b];
      const blended = Math.min(1, raw[b] * 0.76 + (left + right) * 0.12);
      const prev = this.smoothedBands[b] ?? 0;
      this.smoothedBands[b] = blended >= prev ? blended : prev * 0.72 + blended * 0.28;
    }

    return [...this.smoothedBands];
  }

  getPositionInfo(): {
    order: number;
    totalOrders: number;
    row: number;
    bpm: number;
    speed: number;
    repeatMode: XmRepeatMode;
  } {
    return {
      order: this.orderPos,
      totalOrders: this.module.songLength,
      row: this.row,
      bpm: this.bpm,
      speed: this.speed,
      repeatMode: this.repeatMode,
    };
  }

  getRepeatMode(): XmRepeatMode {
    return this.repeatMode;
  }

  setRepeatMode(mode: XmRepeatMode): void {
    this.repeatMode = mode;
  }

  seekOrder(delta: number): number {
    const total = Math.max(1, this.module.songLength);
    let next = this.orderPos;

    if (delta === -1 && this.row > 8) {
      // First press mid-pattern snaps back to the start of the current pattern
      next = this.orderPos;
    } else {
      next = this.orderPos + delta;
      if (next >= total) {
        next = this.repeatMode === 'off' ? total - 1 : next % total;
      } else if (next < 0) {
        next = this.repeatMode === 'off' ? 0 : ((next % total) + total) % total;
      }
    }

    this.orderPos = next;
    this.row = 0;
    this.tick = 0;
    this.samplesUntilTick = 0;
    this.patternLoopRow = 0;
    this.patternLoopCount = 0;
    this.pendingLoopRow = null;
    for (const ch of this.channels) {
      ch.active = false;
      ch.delayTick = 0;
      ch.delayedCell = null;
      ch.meter = 0;
    }
    return this.orderPos;
  }

  renderFrames(left: Float32Array, right: Float32Array, sampleRate = 44100): void {
    this.playing = true;
    this.mixAudio(left, right, sampleRate);
  }

  stepTicks(count: number): void {
    this.playing = true;
    for (let i = 0; i < count && this.playing; i++) {
      this.processTick();
    }
  }

  setVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.gainNode) {
      this.gainNode.gain.value = this.masterVolume;
    }
  }

  private ensureAudioGraph(): AudioContextLike | null {
    const g = globalThis as unknown as {
      AudioContext?: new () => AudioContextLike;
      webkitAudioContext?: new () => AudioContextLike;
    };
    const AudioCtx = g.AudioContext || g.webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.masterVolume;
      this.processor = this.ctx.createScriptProcessor(2048, 0, 2);
      this.processor.onaudioprocess = (ev) => {
        const left = ev.outputBuffer.getChannelData(0);
        const right = ev.outputBuffer.getChannelData(1);
        this.mixAudio(left, right, ev.outputBuffer.sampleRate);
      };
      this.processor.connect(this.gainNode);
      if (typeof this.ctx.createAnalyser === 'function') {
        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 128;
        this.analyser.smoothingTimeConstant = 0.7;
        this.analyser.minDecibels = -88;
        this.analyser.maxDecibels = -16;
        this.freqBins = new Uint8Array(this.analyser.frequencyBinCount);
        this.processor.connect(this.analyser);
      }
      this.gainNode.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  async start(): Promise<'playing' | 'blocked' | 'paused'> {
    const ctx = this.ensureAudioGraph();
    if (!ctx) return 'paused';
    this.playing = true;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return 'blocked';
      }
    }
    return ctx.state === 'running' ? 'playing' : 'blocked';
  }

  async tryResume(): Promise<'playing' | 'blocked' | 'paused'> {
    if (!this.playing) return 'paused';
    if (!this.ctx) return this.start();
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        return 'blocked';
      }
    }
    return this.ctx.state === 'running' ? 'playing' : 'blocked';
  }

  stop(): void {
    this.playing = false;
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend();
    }
    for (const ch of this.channels) {
      ch.meter = 0;
    }
    this.smoothedBands.fill(0);
  }

  dispose(): void {
    this.playing = false;
    try {
      this.processor?.disconnect();
      this.analyser?.disconnect();
      this.gainNode?.disconnect();
      void this.ctx?.close();
    } catch {
      // ignore teardown errors
    }
    this.processor = null;
    this.analyser = null;
    this.freqBins = null;
    this.gainNode = null;
    this.ctx = null;
    this.smoothedBands = [];
  }

  private noteToPeriod(note: number, sample: XmSample): number {
    const realNote = note - 1 + sample.relNote;
    if (this.module.linearPeriods) {
      return Math.max(1, 7680 - realNote * 64 - sample.finetune / 2);
    }
    const base = 1712 * Math.pow(2, -(realNote - 48) / 12) * Math.pow(2, -sample.finetune / (12 * 128));
    return Math.max(28, base);
  }

  private periodToHz(period: number): number {
    if (this.module.linearPeriods) {
      return 8363 * Math.pow(2, (4608 - period) / 768);
    }
    return (8363 * 1712) / Math.max(28, period);
  }

  private triggerNoteAndVolume(c: number, ch: ChannelState, cell: XmPatternCell): void {
    if (cell.instrument > 0) {
      ch.instIdx = cell.instrument;
    }

    const inst = ch.instIdx > 0 ? this.module.instruments[ch.instIdx - 1] : undefined;
    const isTonePorta = cell.effect === 0x03 || (cell.volCol >= 0xf0 && cell.volCol <= 0xff);

    if (cell.note === 97) {
      ch.active = false;
      return;
    }

    if (cell.note > 0 && cell.note < 97 && inst && inst.samples.length > 0) {
      const sIdx = inst.noteToSample[cell.note - 1] ?? 0;
      const sample = inst.samples[sIdx] ?? inst.samples[0];
      if (sample && sample.length > 0) {
        const p = this.noteToPeriod(cell.note, sample);
        ch.targetPeriod = p;
        if (!isTonePorta || !ch.active) {
          ch.sample = sample;
          ch.note = cell.note;
          ch.period = p;
          ch.samplePos = 0;
          ch.loopDir = 1;
          ch.active = true;
          ch.vibPos = 0;
        }
        if (cell.instrument > 0) {
          ch.volume = sample.volume;
          ch.pan = (c % 2 === 0 ? 0.3 : 0.7) * 0.7 + (sample.panning / 255) * 0.3;
        }
      }
    } else if (cell.instrument > 0 && ch.sample) {
      ch.volume = ch.sample.volume;
    }

    // Tick-0 volume column
    if (cell.volCol >= 0x10 && cell.volCol <= 0x50) {
      ch.volume = cell.volCol - 0x10;
    } else if (cell.volCol >= 0x80 && cell.volCol <= 0x8f) {
      ch.volume = Math.max(0, ch.volume - (cell.volCol & 0x0f));
    } else if (cell.volCol >= 0x90 && cell.volCol <= 0x9f) {
      ch.volume = Math.min(64, ch.volume + (cell.volCol & 0x0f));
    }
  }

  private processRow(): void {
    const patternIdx = this.module.orderTable[this.orderPos] ?? 0;
    const pattern = this.module.patterns[patternIdx];
    if (!pattern) return;

    const rowOffset = this.row * this.module.channelCount;
    for (let c = 0; c < this.module.channelCount; c++) {
      const cell = pattern.data[rowOffset + c];
      if (!cell) continue;
      const ch = this.channels[c];
      ch.effect = cell.effect;
      ch.param = cell.param;
      ch.volCol = cell.volCol;
      ch.delayTick = 0;
      ch.delayedCell = null;

      // EDx: Note Delay — defer note/instrument trigger until tick x
      if (cell.effect === 0x0e && ((cell.param >> 4) & 0x0f) === 0x0d) {
        const delay = cell.param & 0x0f;
        if (delay > 0) {
          ch.delayTick = delay;
          ch.delayedCell = cell;
          continue;
        }
      }

      this.triggerNoteAndVolume(c, ch, cell);
      if (cell.note === 97) continue;

      // Tick-0 effects
      switch (cell.effect) {
        case 0x01:
          if (cell.param > 0) ch.lastPortaUp = cell.param;
          break;
        case 0x02:
          if (cell.param > 0) ch.lastPortaDown = cell.param;
          break;
        case 0x03:
          if (cell.param > 0) ch.lastTonePorta = cell.param;
          break;
        case 0x04:
          if (cell.param & 0xf0) ch.lastVibSpeed = (cell.param >> 4) & 0x0f;
          if (cell.param & 0x0f) ch.lastVibDepth = cell.param & 0x0f;
          break;
        case 0x09: {
          const offsetParam = cell.param > 0 ? cell.param : ch.lastOffset;
          if (cell.param > 0) ch.lastOffset = cell.param;
          const byteOffset = offsetParam * 256;
          if (ch.sample && byteOffset < ch.sample.length) {
            ch.samplePos = byteOffset;
          } else {
            ch.active = false;
          }
          break;
        }
        case 0x0a:
          if (cell.param > 0) ch.lastVolSlide = cell.param;
          break;
        case 0x0b:
          this.pendingJumpOrder = cell.param;
          break;
        case 0x0c:
          ch.volume = Math.max(0, Math.min(64, cell.param));
          break;
        case 0x0d:
          this.pendingBreakRow = Math.min(
            63,
            ((cell.param >> 4) & 0x0f) * 10 + (cell.param & 0x0f),
          );
          break;
        case 0x0e: {
          const sub = (cell.param >> 4) & 0x0f;
          const arg = cell.param & 0x0f;
          if (sub === 0x01) {
            ch.period = Math.max(1, ch.period - arg * 4);
          } else if (sub === 0x02) {
            ch.period = Math.min(10000, ch.period + arg * 4);
          } else if (sub === 0x06) {
            if (arg === 0) {
              this.patternLoopRow = this.row;
            } else {
              if (this.patternLoopCount === 0) {
                this.patternLoopCount = arg;
                this.pendingLoopRow = this.patternLoopRow;
              } else {
                this.patternLoopCount -= 1;
                if (this.patternLoopCount > 0) {
                  this.pendingLoopRow = this.patternLoopRow;
                }
              }
            }
          } else if (sub === 0x0a) {
            ch.volume = Math.min(64, ch.volume + arg);
          } else if (sub === 0x0b) {
            ch.volume = Math.max(0, ch.volume - arg);
          } else if (sub === 0x0c && arg === 0) {
            ch.volume = 0;
          }
          break;
        }
        case 0x0f:
          if (cell.param > 0) {
            if (cell.param < 32) this.speed = cell.param;
            else this.bpm = cell.param;
          }
          break;
        default:
          break;
      }
    }
  }

  private processTick(): void {
    if (this.tick === 0) {
      this.processRow();
    } else {
      for (let c = 0; c < this.channels.length; c++) {
        const ch = this.channels[c];
        if (ch.delayedCell && this.tick === ch.delayTick) {
          this.triggerNoteAndVolume(c, ch, ch.delayedCell);
          ch.delayedCell = null;
          ch.delayTick = 0;
        }

        // Volume column slides on tick > 0
        if (ch.volCol >= 0x60 && ch.volCol <= 0x6f) {
          ch.volume = Math.max(0, ch.volume - (ch.volCol & 0x0f));
        } else if (ch.volCol >= 0x70 && ch.volCol <= 0x7f) {
          ch.volume = Math.min(64, ch.volume + (ch.volCol & 0x0f));
        }

        switch (ch.effect) {
          case 0x01:
            ch.period = Math.max(1, ch.period - ch.lastPortaUp * 4);
            break;
          case 0x02:
            ch.period = Math.min(10000, ch.period + ch.lastPortaDown * 4);
            break;
          case 0x03: {
            const step = ch.lastTonePorta * 4;
            if (ch.period < ch.targetPeriod) {
              ch.period = Math.min(ch.targetPeriod, ch.period + step);
            } else if (ch.period > ch.targetPeriod) {
              ch.period = Math.max(ch.targetPeriod, ch.period - step);
            }
            break;
          }
          case 0x04:
            ch.vibPos = (ch.vibPos + ch.lastVibSpeed) & 63;
            break;
          case 0x0a: {
            const up = (ch.lastVolSlide >> 4) & 0x0f;
            const down = ch.lastVolSlide & 0x0f;
            if (up > 0) ch.volume = Math.min(64, ch.volume + up);
            else ch.volume = Math.max(0, ch.volume - down);
            break;
          }
          case 0x0e: {
            const sub = (ch.param >> 4) & 0x0f;
            const arg = ch.param & 0x0f;
            if (sub === 0x09 && arg > 0 && this.tick % arg === 0) {
              ch.samplePos = 0;
              ch.loopDir = 1;
              ch.active = Boolean(ch.sample);
            } else if (sub === 0x0c && this.tick === arg) {
              ch.volume = 0;
            }
            break;
          }
          default:
            break;
        }
      }
    }

    this.tick += 1;
    if (this.tick >= this.speed) {
      this.tick = 0;
      const jumpOrder = this.pendingJumpOrder;
      const breakRow = this.pendingBreakRow;
      const loopRow = this.pendingLoopRow;
      this.pendingJumpOrder = null;
      this.pendingBreakRow = null;
      this.pendingLoopRow = null;

      if (loopRow !== null && jumpOrder === null && breakRow === null) {
        this.row = loopRow;
        return;
      }

      if (jumpOrder !== null || breakRow !== null) {
        this.patternLoopRow = 0;
        this.patternLoopCount = 0;
        if (this.repeatMode === 'pattern') {
          this.row = breakRow ?? 0;
          return;
        }
        const targetOrder =
          jumpOrder !== null
            ? jumpOrder
            : this.orderPos + 1 >= this.module.songLength
              ? this.module.restartPosition < this.module.songLength
                ? this.module.restartPosition
                : 0
              : this.orderPos + 1;
        if (jumpOrder === null && this.orderPos + 1 >= this.module.songLength && this.repeatMode === 'off') {
          this.resetSong();
          this.stop();
          this.onEnded?.();
          return;
        }
        this.orderPos = Math.max(0, Math.min(this.module.songLength - 1, targetOrder));
        this.row = breakRow ?? 0;
        return;
      }

      const curPatIdx = this.module.orderTable[this.orderPos] ?? 0;
      const curRows = this.module.patterns[curPatIdx]?.rows || 64;
      this.row += 1;
      if (this.row >= curRows) {
        this.row = 0;
        this.patternLoopRow = 0;
        this.patternLoopCount = 0;
        if (this.repeatMode === 'pattern') {
          return;
        }
        if (this.orderPos + 1 >= this.module.songLength) {
          if (this.repeatMode === 'off') {
            this.resetSong();
            this.stop();
            this.onEnded?.();
            return;
          }
          this.orderPos =
            this.module.restartPosition < this.module.songLength ? this.module.restartPosition : 0;
        } else {
          this.orderPos += 1;
        }
      }
    }
  }

  private effectivePeriod(ch: ChannelState): number {
    let p = ch.period;
    if (ch.effect === 0x00 && ch.param !== 0 && this.tick > 0) {
      const m = this.tick % 3;
      const semi = m === 1 ? (ch.param >> 4) & 0x0f : m === 2 ? ch.param & 0x0f : 0;
      p = Math.max(1, p - semi * 64);
    } else if (ch.effect === 0x04) {
      p += Math.sin((ch.vibPos * Math.PI * 2) / 64) * ch.lastVibDepth * 8;
    }
    return Math.max(1, p);
  }

  private mixAudio(left: Float32Array, right: Float32Array, sampleRate: number): void {
    left.fill(0);
    right.fill(0);
    if (!this.playing) return;

    for (const ch of this.channels) {
      ch.meter *= 0.85;
    }

    const total = left.length;
    for (let i = 0; i < total; i++) {
      if (this.samplesUntilTick <= 0) {
        this.processTick();
        this.samplesUntilTick += Math.max(64, (sampleRate * 2.5) / Math.max(32, this.bpm));
      }
      this.samplesUntilTick -= 1;

      let lSum = 0;
      let rSum = 0;

      for (const ch of this.channels) {
        if (!ch.active || !ch.sample || ch.volume <= 0) continue;
        const s = ch.sample;
        const idx0 = Math.floor(ch.samplePos);
        if (idx0 < 0 || idx0 >= s.length) {
          ch.active = false;
          continue;
        }
        const frac = ch.samplePos - idx0;
        const idx1 = Math.min(s.length - 1, idx0 + 1);
        const val = s.pcm[idx0] * (1 - frac) + s.pcm[idx1] * frac;
        const amp = (ch.volume / 64) * 0.24;
        const out = val * amp;

        lSum += out * (1 - ch.pan * 0.7);
        rSum += out * (0.3 + ch.pan * 0.7);
        const absOut = Math.abs(out) * 3.8;
        if (absOut > ch.meter) ch.meter = absOut;

        const step = this.periodToHz(this.effectivePeriod(ch)) / sampleRate;
        ch.samplePos += step * ch.loopDir;

        if (s.loopType === 0) {
          if (ch.samplePos >= s.length) ch.active = false;
        } else if (s.loopType === 1) {
          const loopEnd = Math.min(s.length, s.loopStart + s.loopLength);
          if (loopEnd > s.loopStart && ch.samplePos >= loopEnd) {
            ch.samplePos =
              s.loopStart + ((ch.samplePos - s.loopStart) % (loopEnd - s.loopStart));
          } else if (ch.samplePos >= s.length) {
            ch.active = false;
          }
        } else {
          // Ping-Pong bidirectional loop
          const loopEnd = Math.min(s.length, s.loopStart + s.loopLength);
          if (loopEnd > s.loopStart) {
            if (ch.samplePos >= loopEnd) {
              ch.samplePos = loopEnd - 0.001;
              ch.loopDir = -1;
            } else if (ch.loopDir === -1 && ch.samplePos <= s.loopStart) {
              ch.samplePos = s.loopStart + 0.001;
              ch.loopDir = 1;
            }
          } else if (ch.samplePos >= s.length) {
            ch.active = false;
          }
        }
      }

      left[i] = Math.tanh(lSum);
      right[i] = Math.tanh(rSum);
    }
  }
}
