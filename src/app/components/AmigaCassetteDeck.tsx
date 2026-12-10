import React, { useEffect, useRef, useState } from 'react';
import type { XmRepeatMode } from '../audio/xmParser';

const EQ_BAND_COUNT = 21;
const EQ_SEG_COUNT = 14;

const EQ_COLOR_STOPS: Array<{ t: number; rgb: [number, number, number] }> = [
  { t: 0.0, rgb: [0, 232, 255] }, // Bottom: electric cyan
  { t: 0.36, rgb: [45, 130, 255] }, // Lower-mid: cobalt blue
  { t: 0.68, rgb: [152, 74, 224] }, // Upper-mid: violet
  { t: 1.0, rgb: [255, 0, 128] }, // Peak: hot magenta/pink
];

function computeLedSegmentColor(rowFromBottom: number, totalRows: number): string {
  const t = totalRows > 1 ? rowFromBottom / (totalRows - 1) : 0;
  for (let i = 0; i < EQ_COLOR_STOPS.length - 1; i++) {
    const a = EQ_COLOR_STOPS[i];
    const b = EQ_COLOR_STOPS[i + 1];
    if (t >= a.t && t <= b.t) {
      const f = (t - a.t) / Math.max(1e-6, b.t - a.t);
      const r = Math.round(a.rgb[0] + (b.rgb[0] - a.rgb[0]) * f);
      const g = Math.round(a.rgb[1] + (b.rgb[1] - a.rgb[1]) * f);
      const bl = Math.round(a.rgb[2] + (b.rgb[2] - a.rgb[2]) * f);
      return `rgb(${r},${g},${bl})`;
    }
  }
  return '#ff0080';
}

const EQ_ROW_COLORS: string[] = Array.from({ length: EQ_SEG_COUNT }, (_, row) =>
  computeLedSegmentColor(row, EQ_SEG_COUNT),
);

interface AmigaCassetteDeckProps {
  musicState: 'playing' | 'blocked' | 'paused';
  musicVolume: number;
  repeatMode: XmRepeatMode;
  trackName?: string;
  cassetteLabel?: string;
  trackIndex?: number;
  trackCount?: number;
  order: number;
  totalOrders: number;
  channelLevels: number[];
  onTogglePlay: () => void;
  onSeekOrder: (delta: number) => void;
  onCycleRepeat: () => void;
  onCycleTrack?: () => void;
  onChangeVolume: (vol: number) => void;
}

export const AmigaCassetteDeck: React.FC<AmigaCassetteDeckProps> = ({
  musicState,
  musicVolume,
  repeatMode,
  trackName = 'DROP_PANIC.MOD',
  cassetteLabel = 'DROP THE PANIC.MOD',
  trackIndex = 0,
  trackCount = 2,
  order,
  totalOrders,
  channelLevels,
  onTogglePlay,
  onSeekOrder,
  onCycleRepeat,
  onCycleTrack,
  onChangeVolume,
}) => {
  const [scrubDir, setScrubDir] = useState<-1 | 0 | 1>(0);
  const [reelAngle, setReelAngle] = useState<number>(0);
  const scrubIntervalRef = useRef<number | null>(null);
  const onSeekRef = useRef(onSeekOrder);
  onSeekRef.current = onSeekOrder;

  useEffect(() => {
    if (scrubDir === 0) return;
    const stop = () => {
      if (scrubIntervalRef.current !== null) {
        window.clearInterval(scrubIntervalRef.current);
        scrubIntervalRef.current = null;
      }
      setScrubDir(0);
    };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, [scrubDir]);

  useEffect(() => {
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || (musicState !== 'playing' && scrubDir === 0)) return;

    let rafId = 0;
    const step = () => {
      const delta = scrubDir !== 0 ? scrubDir * 9.5 : 2.1;
      setReelAngle((prev) => (prev + delta + 360) % 360);
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [musicState, scrubDir]);

  const startScrub = (dir: -1 | 1) => {
    if (scrubIntervalRef.current !== null) {
      window.clearInterval(scrubIntervalRef.current);
    }
    setScrubDir(dir);
    onSeekRef.current(dir);
    scrubIntervalRef.current = window.setInterval(() => {
      onSeekRef.current(dir);
    }, 140);
  };

  const safeTotal = Math.max(1, totalOrders);
  const safeOrder = Math.max(0, Math.min(safeTotal - 1, order));
  const posLabel = `${String(safeOrder + 1).padStart(2, '0')}/${String(safeTotal).padStart(2, '0')}`;
  const ratio = safeTotal > 1 ? safeOrder / (safeTotal - 1) : 0;
  const leftTapeR = (24 - ratio * 11).toFixed(1);
  const rightTapeR = (13 + ratio * 11).toFixed(1);

  const stateTag =
    scrubDir > 0
      ? 'FF >>'
      : scrubDir < 0
        ? '<< REW'
        : musicState === 'playing'
          ? 'PLAY'
          : musicState === 'blocked'
            ? 'CLICK'
            : 'STOP';

  const rptShort = repeatMode === 'song' ? 'SNG' : repeatMode === 'pattern' ? 'PAT' : 'OFF';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10, gap: 4 }}>
        <span className="truncate" style={{ color: '#fde68a', fontWeight: 700 }} title={cassetteLabel}>
          MOD: {trackName}
        </span>
        {trackCount > 1 && onCycleTrack && (
          <button
            type="button"
            onClick={onCycleTrack}
            title={`Switch module (${trackIndex + 1}/${trackCount})`}
            style={{
              padding: '1px 5px',
              fontSize: 9,
              fontWeight: 700,
              fontFamily: 'inherit',
              border: '1px solid #f59e0b',
              background: '#2a1906',
              color: '#fde68a',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            TAPE {trackIndex + 1}/{trackCount} &raquo;
          </button>
        )}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10 }}>
        <span style={{ color: '#5ad2f4', fontSize: 9 }}>STATUS</span>
        <span style={{ color: musicState === 'playing' ? '#6ee7b7' : '#8db6f8', fontWeight: 700 }}>
          {stateTag} &bull; {posLabel}
        </span>
      </div>

      {/* Animated SVG Amiga Cassette Shell */}
      <svg
        viewBox="0 0 220 94"
        aria-label="Commodore Amiga Cassette Deck"
        style={{
          width: '100%',
          height: 'auto',
          display: 'block',
          background: '#020810',
          border: '1px solid #14556b',
          borderRadius: 2,
        }}
      >
        <defs>
          <linearGradient id="amigaCassetteShell" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#122b44" />
            <stop offset="100%" stopColor="#061422" />
          </linearGradient>
          <linearGradient id="amigaCassetteLabel" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#d97706" />
            <stop offset="50%" stopColor="#fbbf24" />
            <stop offset="100%" stopColor="#f59e0b" />
          </linearGradient>
        </defs>

        <rect x="4" y="4" width="212" height="86" rx="5" fill="url(#amigaCassetteShell)" stroke="#22b8cf" strokeWidth="1.5" />
        <circle cx="12" cy="12" r="2" fill="#5ad2f4" opacity="0.7" />
        <circle cx="208" cy="12" r="2" fill="#5ad2f4" opacity="0.7" />
        <circle cx="12" cy="82" r="2" fill="#5ad2f4" opacity="0.7" />
        <circle cx="208" cy="82" r="2" fill="#5ad2f4" opacity="0.7" />

        <rect x="18" y="10" width="184" height="22" rx="2" fill="url(#amigaCassetteLabel)" />
        <rect x="20" y="12" width="180" height="4" fill="#03131d" opacity="0.22" />
        <text x="24" y="25" fill="#03131d" fontSize="8" fontWeight="900" fontFamily="monospace">
          {cassetteLabel}
        </text>
        <text x="196" y="25" textAnchor="end" fill="#03131d" fontSize="8" fontWeight="900" fontFamily="monospace">
          {posLabel}
        </text>

        <rect x="28" y="36" width="164" height="36" rx="4" fill="#020810" stroke="#22b8cf" strokeWidth="1" />
        <rect x="94" y="47" width="32" height="14" rx="2" fill="#071829" stroke="#165e75" strokeWidth="1" />
        <line x1="100" y1="54" x2="120" y2="54" stroke="#f59e0b" strokeWidth="1" strokeDasharray="2 2" />

        <circle cx="64" cy="54" r={leftTapeR} fill="#2a1608" stroke="#78350f" strokeWidth="1" />
        <circle cx="156" cy="54" r={rightTapeR} fill="#2a1608" stroke="#78350f" strokeWidth="1" />

        <g transform={`translate(64 54) rotate(${reelAngle.toFixed(1)})`}>
          <circle cx="0" cy="0" r="10" fill="#d9ebff" stroke="#22b8cf" strokeWidth="1" />
          <circle cx="0" cy="0" r="4" fill="#030a14" />
          <rect x="-1.2" y="-9.5" width="2.4" height="4" fill="#030a14" />
          <rect x="-1.2" y="5.5" width="2.4" height="4" fill="#030a14" />
          <rect x="-9.5" y="-1.2" width="4" height="2.4" fill="#030a14" />
          <rect x="5.5" y="-1.2" width="4" height="2.4" fill="#030a14" />
        </g>

        <g transform={`translate(156 54) rotate(${reelAngle.toFixed(1)})`}>
          <circle cx="0" cy="0" r="10" fill="#d9ebff" stroke="#22b8cf" strokeWidth="1" />
          <circle cx="0" cy="0" r="4" fill="#030a14" />
          <rect x="-1.2" y="-9.5" width="2.4" height="4" fill="#030a14" />
          <rect x="-1.2" y="5.5" width="2.4" height="4" fill="#030a14" />
          <rect x="-9.5" y="-1.2" width="4" height="2.4" fill="#030a14" />
          <rect x="5.5" y="-1.2" width="4" height="2.4" fill="#030a14" />
        </g>

        <polygon points="48,90 58,76 162,76 172,90" fill="#0a1f33" stroke="#22b8cf" strokeWidth="1" />
        <circle cx="72" cy="83" r="2.2" fill="#f59e0b" />
        <circle cx="148" cy="83" r="2.2" fill="#f59e0b" />
      </svg>

      {/* Transport Buttons */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 3 }}>
        <button
          type="button"
          title="Rewind pattern (hold to scrub backward) [ [ ]"
          onPointerDown={() => startScrub(-1)}
          style={{
            padding: '3px 2px',
            fontSize: 10,
            fontWeight: 700,
            fontFamily: 'inherit',
            border: '1px solid #22b8cf',
            background: scrubDir === -1 ? '#1b7f98' : '#082235',
            color: scrubDir === -1 ? '#03131d' : '#7ce7ff',
            cursor: 'pointer',
          }}
        >
          &laquo; REW
        </button>
        <button
          type="button"
          title="Play / Pause XM (M)"
          onClick={onTogglePlay}
          style={{
            padding: '3px 2px',
            fontSize: 10,
            fontWeight: 800,
            fontFamily: 'inherit',
            border: '1px solid #22b8cf',
            background: musicState === 'playing' ? '#13809e' : '#082235',
            color: musicState === 'playing' ? '#03131d' : '#fde68a',
            cursor: 'pointer',
          }}
        >
          {musicState === 'playing' ? '|| PAUSE' : '> PLAY'}
        </button>
        <button
          type="button"
          title="Fast Forward pattern (hold to scrub forward) [ ] ]"
          onPointerDown={() => startScrub(1)}
          style={{
            padding: '3px 2px',
            fontSize: 10,
            fontWeight: 700,
            fontFamily: 'inherit',
            border: '1px solid #22b8cf',
            background: scrubDir === 1 ? '#1b7f98' : '#082235',
            color: scrubDir === 1 ? '#03131d' : '#7ce7ff',
            cursor: 'pointer',
          }}
        >
          FF &raquo;
        </button>
        <button
          type="button"
          title={`Repeat mode: ${repeatMode.toUpperCase()} (R to cycle SONG / PATTERN / OFF)`}
          onClick={onCycleRepeat}
          style={{
            padding: '3px 2px',
            fontSize: 10,
            fontWeight: 700,
            fontFamily: 'inherit',
            border: '1px solid #f59e0b',
            background: repeatMode === 'off' ? '#081826' : '#2a1906',
            color: repeatMode === 'off' ? '#8db6f8' : '#fde68a',
            cursor: 'pointer',
          }}
        >
          RPT:{rptShort}
        </button>
      </div>

      {/* 21-Band Segmented Cyan-to-Magenta LED Equalizer */}
      <svg
        viewBox="0 0 212 56"
        aria-label="21-band segmented LED audio equalizer"
        style={{
          width: '100%',
          height: 52,
          display: 'block',
          background: '#000000',
          border: '1px solid #14556b',
          borderRadius: 2,
        }}
      >
        <rect x="0" y="0" width="212" height="56" fill="#000000" />
        {Array.from({ length: EQ_BAND_COUNT }, (_, col) => {
          const rawLevel =
            musicState === 'playing'
              ? Math.max(0.05, Math.min(1, channelLevels[col] ?? 0.05))
              : 0.05;
          const litSegments =
            musicState === 'playing' ? Math.max(1, Math.round(rawLevel * EQ_SEG_COUNT)) : 1;
          const x = 4 + col * 9.76;
          return Array.from({ length: litSegments }, (__, seg) => {
            const y = 51.5 - seg * 3.4 - 2.1;
            return (
              <rect
                key={`${col}-${seg}`}
                x={x.toFixed(2)}
                y={y.toFixed(2)}
                width="7.2"
                height="2.1"
                rx="0.4"
                fill={EQ_ROW_COLORS[seg]}
              />
            );
          });
        })}
      </svg>

      {/* Volume Slider */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 10, color: '#5ad2f4' }}>VOL</span>
        <input
          type="range"
          aria-label="XM music volume"
          min={0}
          max={100}
          value={Math.round(musicVolume * 100)}
          onChange={(e) => onChangeVolume(Number(e.target.value) / 100)}
          style={{ flex: 1, accentColor: '#22b8cf', height: 12, cursor: 'pointer' }}
        />
        <span style={{ fontSize: 10, color: '#fde68a', width: 28, textAlign: 'right' }}>
          {Math.round(musicVolume * 100)}%
        </span>
      </div>
    </div>
  );
};
