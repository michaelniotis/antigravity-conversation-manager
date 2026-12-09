import React, { useEffect, useRef, useState } from 'react';
import {
  type GlyphMap,
  SCROLLER_FONTS,
  type ScrollerFontId,
} from '../assets/scrollerBitmapFont';
import { WARRIOR_MEDALLION_DATA_URL } from '../assets/warriorMedallion';
import { formatBytes } from '../utils';

interface AmigaHeroBannerProps {
  activeLabel: string;
  showFullHero: boolean;
  conversationCount: number;
  trackedBytes: number;
  garbageCount: number;
  scrollerFont?: ScrollerFontId;
  onChangeScrollerFont?: (font: ScrollerFontId) => void;
}

const SCROLL_TEXT =
  '   CONVERSATION MANAGER   ***   BY MICHAEL NIOTIS   ***   GITHUB.COM/MICHAELNIOTIS/ANTIGRAVITY-CONVERSATION-MANAGER   ***   ANTIGRAVITY VAULT & SQLITE ORGANIZER   ';

function drawSineChar(
  ctx: CanvasRenderingContext2D,
  ch: string,
  x: number,
  y: number,
  angle: number,
  flipSpin: number,
  alpha: number,
  mirrored: boolean,
  fontImg: HTMLImageElement | null,
  glyphMap: GlyphMap | undefined,
  drawSize: number,
): void {
  ctx.save();
  ctx.translate(x, y);
  if (mirrored) ctx.scale(1, -0.58);
  ctx.rotate(angle);
  ctx.scale(flipSpin, 1);
  ctx.globalAlpha = alpha;

  const slot = fontImg && glyphMap ? glyphMap[ch.toUpperCase()] : undefined;
  if (fontImg && slot) {
    const half = drawSize / 2;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(fontImg, slot[0] * 32, slot[1] * 32, 32, 32, -half, -half, drawSize, drawSize);
    ctx.restore();
    return;
  }

  ctx.font = '900 32px Impact, "Arial Black", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const grad = ctx.createLinearGradient(0, -16, 0, 16);
  grad.addColorStop(0.0, '#1d4f60');
  grad.addColorStop(0.28, '#5ea8bf');
  grad.addColorStop(0.5, '#f4fbff');
  grad.addColorStop(0.72, '#c8b8ff');
  grad.addColorStop(1.0, '#362d7a');

  ctx.lineWidth = 4;
  ctx.strokeStyle = '#02060d';
  ctx.strokeText(ch, 0, 0);
  ctx.fillStyle = grad;
  ctx.fillText(ch, 0, 0);
  ctx.restore();
}

export const AmigaHeroBanner: React.FC<AmigaHeroBannerProps> = ({
  activeLabel,
  showFullHero,
  conversationCount,
  trackedBytes,
  garbageCount,
  scrollerFont = 'blue-dither',
  onChangeScrollerFont,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollerFontRef = useRef<ScrollerFontId>(scrollerFont);
  scrollerFontRef.current = scrollerFont;
  const [wideViewport, setWideViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 720 : true,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 720px)');
    const sync = () => setWideViewport(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const renderCanvas = showFullHero && wideViewport;

  useEffect(() => {
    if (!renderCanvas) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const portraitImg = new Image();
    let portraitReady = false;
    portraitImg.onload = () => {
      portraitReady = true;
    };
    portraitImg.src = WARRIOR_MEDALLION_DATA_URL;

    const fontImages = new Map<ScrollerFontId, { img: HTMLImageElement; ready: boolean }>();
    for (const opt of SCROLLER_FONTS) {
      if (!opt.dataUrl) continue;
      const img = new Image();
      const entry = { img, ready: false };
      img.onload = () => {
        entry.ready = true;
      };
      img.src = opt.dataUrl;
      fontImages.set(opt.id, entry);
    }

    const stars = Array.from({ length: 110 }, () => ({
      x: Math.random(),
      y: Math.random(),
      z: 0.3 + Math.random() * 0.7,
      tw: Math.random() * Math.PI * 2,
    }));

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let scrollPx = 0;
    let t = 0;
    let rafId = 0;

    const drawFrame = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth || 640;
      const h = canvas.clientHeight || 200;
      const targetW = Math.floor(w * dpr);
      const targetH = Math.floor(h * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      const bg = ctx.createRadialGradient(w * 0.42, h * 0.45, 10, w * 0.45, h * 0.5, w * 0.8);
      bg.addColorStop(0, '#072a68');
      bg.addColorStop(0.52, '#030d24');
      bg.addColorStop(1, '#010308');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      for (const s of stars) {
        if (!reducedMotion) {
          s.x -= 0.00055 * s.z;
          if (s.x < 0) s.x = 1;
        }
        const alpha = 0.35 + 0.5 * Math.sin(t * 2 + s.tw);
        ctx.fillStyle = `rgba(180, 225, 255, ${alpha.toFixed(2)})`;
        const size = s.z > 0.75 ? 2 : 1;
        ctx.fillRect(s.x * w, s.y * h, size, size);
      }

      // Sinus Scroller Zone (left 72%)
      const scrollerW = w * 0.72;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, scrollerW + 6, h);
      ctx.clip();

      const activeFontOpt =
        SCROLLER_FONTS.find((f) => f.id === scrollerFontRef.current) ?? SCROLLER_FONTS[0];
      const loadedFont = fontImages.get(activeFontOpt.id);
      const activeImg = loadedFont?.ready ? loadedFont.img : null;
      const charStep = activeImg ? activeFontOpt.charStep : 23;
      const drawSize = activeImg ? activeFontOpt.drawSize : 32;
      const cullMargin = drawSize + 6;
      const totalWidth = SCROLL_TEXT.length * charStep;
      const mirrorFloor = h * 0.76;

      for (let i = 0; i < SCROLL_TEXT.length; i++) {
        const ch = SCROLL_TEXT[i];
        if (ch === ' ') continue;
        const cx = (((i * charStep - scrollPx) % totalWidth) + totalWidth) % totalWidth - charStep;
        if (cx < -cullMargin || cx > scrollerW + cullMargin) continue;

        const waveArg = cx * 0.0145 + t * 2.7;
        const cy = h * 0.41 + Math.sin(waveArg) * 30;
        const slopeAngle = Math.atan(0.0145 * 30 * Math.cos(waveArg)) * 0.7;
        const spinPhase = Math.sin(t * 2.1 + i * 0.35);
        const flipScale = 0.78 + 0.22 * Math.abs(spinPhase);

        const reflY = mirrorFloor + (mirrorFloor - cy) * 0.36;
        drawSineChar(
          ctx,
          ch,
          cx,
          reflY,
          -slopeAngle * 0.8,
          flipScale,
          0.28,
          true,
          activeImg,
          activeFontOpt.glyphMap,
          drawSize,
        );
        drawSineChar(
          ctx,
          ch,
          cx,
          cy,
          slopeAngle,
          flipScale,
          1.0,
          false,
          activeImg,
          activeFontOpt.glyphMap,
          drawSize,
        );
      }
      ctx.restore();

      // Right Medallion Zone: glowing copper rings + 3D Y-axis coin-spinning rounded portrait
      const mx = w * 0.84;
      const my = h * 0.48 + (reducedMotion ? 0 : Math.sin(t * 2.1) * 4);
      const mr = Math.min(46, Math.max(32, h * 0.23));

      const flare = ctx.createRadialGradient(mx, my, 4, mx, my, mr * 1.9);
      flare.addColorStop(0, 'rgba(255, 225, 145, 0.75)');
      flare.addColorStop(0.42, 'rgba(245, 158, 11, 0.32)');
      flare.addColorStop(1, 'rgba(245, 158, 11, 0)');
      ctx.fillStyle = flare;
      ctx.beginPath();
      ctx.arc(mx, my, mr * 1.9, 0, Math.PI * 2);
      ctx.fill();

      for (let i = 0; i < 2; i++) {
        ctx.save();
        ctx.translate(mx, my);
        ctx.rotate(-0.2 + i * 0.28 + t * (i === 0 ? 0.35 : -0.25));
        ctx.strokeStyle = i === 0 ? 'rgba(253, 224, 138, 0.75)' : 'rgba(34, 184, 207, 0.55)';
        ctx.lineWidth = i === 0 ? 2 : 1.5;
        ctx.beginPath();
        ctx.ellipse(0, 0, mr + 15, mr - 7, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      const spinX = reducedMotion ? 1 : Math.max(0.28, Math.abs(Math.cos(t * 1.15)));
      ctx.save();
      ctx.translate(mx, my);
      ctx.scale(spinX, 1);

      ctx.fillStyle = '#d97706';
      ctx.beginPath();
      ctx.arc(0, 0, mr + 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(0, 0, mr, 0, Math.PI * 2);
      ctx.clip();
      if (portraitReady) {
        ctx.drawImage(portraitImg, -mr, -mr, mr * 2, mr * 2);
      } else {
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(-mr, -mr, mr * 2, mr * 2);
      }

      const sheen = ctx.createLinearGradient(-mr, -mr, mr, mr);
      sheen.addColorStop(0, 'rgba(255, 255, 255, 0.18)');
      sheen.addColorStop(0.5, 'rgba(255, 255, 255, 0)');
      sheen.addColorStop(1, 'rgba(245, 158, 11, 0.22)');
      ctx.fillStyle = sheen;
      ctx.fillRect(-mr, -mr, mr * 2, mr * 2);
      ctx.restore();

      ctx.save();
      ctx.translate(mx, my);
      ctx.scale(spinX, 1);
      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, mr + 1, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      ctx.restore();
    };

    const tick = () => {
      drawFrame();
      if (!reducedMotion) {
        scrollPx += 1.45;
        t += 0.016;
        rafId = requestAnimationFrame(tick);
      }
    };

    tick();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [renderCanvas]);

  return (
    <div className="amiga-panel" style={{ overflow: 'hidden', position: 'relative' }}>
      {renderCanvas ? (
        <>
          <canvas ref={canvasRef} style={{ width: '100%', height: 205, display: 'block' }} />
          {onChangeScrollerFont && (
            <label
              style={{
                position: 'absolute',
                left: 8,
                bottom: 7,
                zIndex: 2,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 10,
                color: '#7ce7ff',
                background: 'rgba(3, 13, 36, 0.78)',
                border: '1px solid #14556b',
                borderRadius: 2,
                padding: '2px 5px',
              }}
            >
              <span className="amiga-display" style={{ fontSize: 9, letterSpacing: 0.4 }}>
                FONT:
              </span>
              <select
                aria-label="Scroller Font"
                value={scrollerFont}
                onChange={(e) => onChangeScrollerFont(e.target.value as ScrollerFontId)}
                style={{
                  background: '#061829',
                  color: '#fde68a',
                  border: '1px solid #1e5f7a',
                  borderRadius: 2,
                  fontSize: 10,
                  fontFamily: 'inherit',
                  padding: '1px 4px',
                  cursor: 'pointer',
                }}
              >
                {SCROLLER_FONTS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      ) : (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '7px 12px',
            background: '#061829',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <img
              src={WARRIOR_MEDALLION_DATA_URL}
              alt="Warrior Medallion"
              style={{
                width: 22,
                height: 22,
                borderRadius: '50%',
                border: '1.5px solid #f59e0b',
                objectFit: 'cover',
              }}
            />
            <span className="amiga-display" style={{ fontWeight: 700, fontSize: 12, color: '#7ce7ff' }}>
              CONVERSATION MANAGER // <span style={{ color: '#fde68a' }}>{activeLabel}</span>
            </span>
          </div>
          <span className="amiga-display" style={{ fontSize: 11, color: '#5ad2f4' }}>
            {conversationCount} CONVS &bull; {formatBytes(trackedBytes)} &bull; {garbageCount} GARBAGE
          </span>
        </div>
      )}
      <div className="copper-bar" />
    </div>
  );
};
