import { describe, expect, it } from 'vitest';
import { DROP_THE_PANIC_MOD_BASE64 } from '../src/app/assets/dropThePanicTrack.js';
import { IMPLODER_XM_BASE64 } from '../src/app/assets/imploderTrack.js';
import { NOTHING_MOD_BASE64 } from '../src/app/assets/nothingTrack.js';
import { decodeBase64Bytes, parseModuleBytes, XmAudioPlayer } from '../src/app/audio/xmPlayer.js';

function maxAbs(buf: Float32Array): number {
  let m = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = Math.abs(buf[i]);
    if (v > m) m = v;
  }
  return m;
}

describe('MOD & XM audio parser/player', () => {
  it('parses Drop The Panic MOD with all 31 samples and correct Amiga note mapping', () => {
    const mod = parseModuleBytes(decodeBase64Bytes(DROP_THE_PANIC_MOD_BASE64));
    expect(mod.title).toBe('Drop The Panic');
    expect(mod.channelCount).toBe(4);
    expect(mod.songLength).toBe(54);
    expect(mod.linearPeriods).toBe(false);
    expect(mod.instruments).toHaveLength(31);
    expect(mod.instruments[15].samples[0].pcm.length).toBe(61988);

    // Order 0 -> Pattern 1, Row 0, Ch 1: period 180 -> XM note 64 (C-4 = note 49 = period 428)
    const pat1 = mod.patterns[mod.orderTable[0]];
    const cell = pat1.data[1];
    expect(cell.note).toBe(64);
    expect(cell.instrument).toBe(16);
    expect(cell.effect).toBe(0x0e);
    expect(cell.param).toBe(0xa1);
  });

  it('renders non-zero intro audio for Drop The Panic via EAx fine volume slide up', () => {
    const mod = parseModuleBytes(decodeBase64Bytes(DROP_THE_PANIC_MOD_BASE64));
    const player = new XmAudioPlayer(mod);
    const left = new Float32Array(44100 * 3);
    const right = new Float32Array(44100 * 3);
    player.renderFrames(left, right, 44100);

    expect(Math.max(maxAbs(left), maxAbs(right))).toBeGreaterThan(0.01);
  });

  it('handles E6x pattern loops and EDx note delay without errors', () => {
    const mod = parseModuleBytes(decodeBase64Bytes(DROP_THE_PANIC_MOD_BASE64));
    const player = new XmAudioPlayer(mod);
    // Jump to order 35 (pattern 34) which contains E60/E61 loops
    player.seekOrder(35);
    const left = new Float32Array(44100 * 2);
    const right = new Float32Array(44100 * 2);
    player.renderFrames(left, right, 44100);
    expect(Math.max(maxAbs(left), maxAbs(right))).toBeGreaterThan(0.01);
  });

  it('continues to parse and render IMPLODER.XM (linearPeriods: true)', () => {
    const xm = parseModuleBytes(decodeBase64Bytes(IMPLODER_XM_BASE64));
    expect(xm.linearPeriods).toBe(true);
    const player = new XmAudioPlayer(xm);
    const left = new Float32Array(44100);
    const right = new Float32Array(44100);
    player.renderFrames(left, right, 44100);
    expect(Math.max(maxAbs(left), maxAbs(right))).toBeGreaterThan(0.01);
  });

  it('parses and renders 15-sample Soundtracker NOTHING.MOD ("Cracked!") cleanly', () => {
    const mod = parseModuleBytes(decodeBase64Bytes(NOTHING_MOD_BASE64));
    expect(mod.title).toBe('Cracked!');
    expect(mod.tracker).toContain('Soundtracker');
    expect(mod.channelCount).toBe(4);
    expect(mod.songLength).toBe(25);
    expect(mod.instruments).toHaveLength(15);
    expect(mod.instruments[0].samples[0].pcm.length).toBe(6500);
    expect(mod.linearPeriods).toBe(false);

    const player = new XmAudioPlayer(mod);
    const left = new Float32Array(44100 * 6);
    const right = new Float32Array(44100 * 6);
    player.renderFrames(left, right, 44100);

    const peak = Math.max(maxAbs(left), maxAbs(right));
    expect(Number.isFinite(peak)).toBe(true);
    expect(peak).toBeGreaterThan(0.05);
    expect(peak).toBeLessThanOrEqual(1.0);

    const bands = player.getSpectrumBands(21);
    expect(bands).toHaveLength(21);
    expect(bands.some((b) => b > 0.05)).toBe(true);
    expect(bands.every((b) => b >= 0 && b <= 1)).toBe(true);
  });
});
