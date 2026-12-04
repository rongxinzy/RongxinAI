import React, { useEffect, useRef } from 'react';

import {
  getWinterFrostLevel,
  isDarkAppearance,
  readThemeTokenColor,
  subscribeWinterFrostLevel,
  useWinterAtmosphere,
} from './useWinterAtmosphere';

/** Deterministic PRNG so window frost crystal veins stay identical across resizes and theme switches. */
function createSeededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/**
 * Draw an organic feathery frost fern/plume growing inward from a cold glass frame edge
 * (window-pane dendritic rime frost, not a symmetrical snowflake icon).
 */
function drawFrostFern(
  ctx: CanvasRenderingContext2D,
  startX: number,
  startY: number,
  angle: number,
  length: number,
  curve: number,
  alpha: number,
  rand: () => number,
  lowDpr: boolean,
) {
  const steps = Math.max(10, Math.round(length / 4));
  let x = startX;
  let y = startY;
  let heading = angle;
  const segLen = length / steps;
  const minVeinWidth = lowDpr ? 0.68 : 0.35;
  const minNeedleWidth = lowDpr ? 0.55 : 0.3;
  const barbWidth = lowDpr ? 0.55 : 0.35;

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const taper = 1 - t * 0.85;
    heading += curve / steps + (rand() - 0.5) * 0.06;
    const nx = x + Math.cos(heading) * segLen;
    const ny = y + Math.sin(heading) * segLen;

    // Primary frost vein
    ctx.globalAlpha = alpha * taper * 0.9;
    ctx.lineWidth = Math.max(minVeinWidth, 1.05 * taper);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(nx, ny);
    ctx.stroke();

    // Feathery asymmetric side needles fanning off the crystal vein
    if (i >= 1 && i < steps - 1) {
      const needleLen = (5 + rand() * 11) * taper * (0.65 + 0.55 * Math.sin(t * Math.PI));
      for (const side of [-1, 1] as const) {
        if (rand() < 0.22) continue;
        const spread = 0.52 + rand() * 0.34;
        const nAngle = heading + side * spread;
        const ex = nx + Math.cos(nAngle) * needleLen;
        const ey = ny + Math.sin(nAngle) * needleLen;
        ctx.globalAlpha = alpha * taper * (0.42 + rand() * 0.32);
        ctx.lineWidth = Math.max(minNeedleWidth, 0.65 * taper);
        ctx.beginPath();
        ctx.moveTo(nx, ny);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Occasional fine secondary frost barb
        if (needleLen > 8 && rand() > 0.55) {
          const midX = (nx + ex) * 0.58;
          const midY = (ny + ey) * 0.58;
          const subAngle = nAngle + side * (0.4 + rand() * 0.25);
          const subLen = needleLen * 0.38;
          ctx.globalAlpha = alpha * taper * 0.32;
          ctx.lineWidth = barbWidth;
          ctx.beginPath();
          ctx.moveTo(midX, midY);
          ctx.lineTo(midX + Math.cos(subAngle) * subLen, midY + Math.sin(subAngle) * subLen);
          ctx.stroke();
        }
      }
    }

    x = nx;
    y = ny;
  }
}

/**
 * Scatter fine frosted-glass rime grain (crystalline stippling) anchored near a corner.
 */
function drawRimeGrain(
  ctx: CanvasRenderingContext2D,
  anchorX: number,
  anchorY: number,
  spreadX: number,
  spreadY: number,
  dirX: number,
  dirY: number,
  count: number,
  maxAlpha: number,
  rand: () => number,
  lowDpr: boolean,
) {
  const effectiveCount = lowDpr ? Math.round(count * 0.72) : count;
  const minRadius = lowDpr ? 0.62 : 0.45;
  for (let i = 0; i < effectiveCount; i++) {
    // Power distribution concentrates frost densely at the glass rim and feathers gently inward.
    const ux = Math.pow(rand(), 1.9);
    const uy = Math.pow(rand(), 1.7);
    const px = anchorX + dirX * ux * spreadX;
    const py = anchorY + dirY * uy * spreadY;
    const dist = Math.hypot(ux, uy);
    if (dist > 1.05) continue;
    const falloff = Math.pow(Math.max(0, 1 - dist), 1.45);
    const radius = minRadius + rand() * 0.8;
    ctx.globalAlpha = maxAlpha * falloff * (0.35 + rand() * 0.65);
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * Diagonal window-pane frost overlay inside the composer inner card (Frost & Snow Dust):
 * - Top-right primary frost plume + bottom-left subtle companion corner (center stays spotless)
 * - Combines soft frosted-glass rime mist, feathery dendritic ice veins, and fine rime grain
 * - Opacity is driven live by `WinterAtmosphereLayer` so frost only crystallizes after snowdrift
 *   thickens past the onset threshold, and clears smoothly whenever the user types
 */
export const ComposerFrostOverlay: React.FC = () => {
  const { enabled } = useWinterAtmosphere();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled) return;

    const applyFrostLevel = (level: number) => {
      canvas.style.opacity = String(level);
    };
    applyFrostLevel(getWinterFrostLevel());
    return subscribeWinterFrostLevel(applyFrostLevel);
  }, [enabled]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled) return;

    const parent = canvas.parentElement;
    if (!parent) return;

    const draw = () => {
      const rect = parent.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const dark = isDarkAppearance();
      const frostColor = readThemeTokenColor(
        dark ? '--zy-text-primary' : '--zy-component-palette-blue-400',
      );
      const w = rect.width;
      const h = rect.height;
      const rand = createSeededRandom(20261204);

      // 1. Soft frosted-glass rime haze concentrated in top-right and bottom-left corners.
      const trRadius = Math.min(w * 0.34, 210);
      const trHaze = ctx.createRadialGradient(w, 0, 4, w - 16, 14, trRadius);
      trHaze.addColorStop(0, frostColor);
      trHaze.addColorStop(0.45, frostColor);
      trHaze.addColorStop(1, 'transparent');
      ctx.globalAlpha = dark ? 0.14 : 0.16;
      ctx.fillStyle = trHaze;
      ctx.fillRect(0, 0, w, h);

      const blRadius = Math.min(w * 0.18, 118);
      const blHaze = ctx.createRadialGradient(0, h, 2, 10, h - 8, blRadius);
      blHaze.addColorStop(0, frostColor);
      blHaze.addColorStop(0.5, frostColor);
      blHaze.addColorStop(1, 'transparent');
      ctx.globalAlpha = dark ? 0.11 : 0.14;
      ctx.fillStyle = blHaze;
      ctx.fillRect(0, 0, w, h);

      // 2. Feathery window-pane frost ferns growing inward from top-right & bottom-left rims.
      ctx.strokeStyle = frostColor;
      ctx.fillStyle = frostColor;
      const lowDpr = dpr < 1.75;
      const veinAlpha = dark ? 0.42 : 0.38;

      // Top-right corner primary frost ferns (fanning inward from top edge and right edge)
      drawFrostFern(
        ctx,
        w - 4,
        2,
        Math.PI * 0.76,
        Math.min(82, h * 0.82),
        0.24,
        veinAlpha,
        rand,
        lowDpr,
      );
      drawFrostFern(
        ctx,
        w - 2,
        16,
        Math.PI * 0.92,
        Math.min(72, h * 0.72),
        -0.28,
        veinAlpha * 0.85,
        rand,
        lowDpr,
      );
      drawFrostFern(
        ctx,
        w - 26,
        0,
        Math.PI * 0.62,
        Math.min(64, h * 0.64),
        0.18,
        veinAlpha * 0.78,
        rand,
        lowDpr,
      );
      drawFrostFern(
        ctx,
        w - 64,
        0,
        Math.PI * 0.56,
        Math.min(46, h * 0.48),
        0.14,
        veinAlpha * 0.56,
        rand,
        lowDpr,
      );
      drawFrostFern(
        ctx,
        w - 104,
        0,
        Math.PI * 0.54,
        Math.min(34, h * 0.36),
        -0.12,
        veinAlpha * 0.38,
        rand,
        lowDpr,
      );
      drawFrostFern(
        ctx,
        w,
        44,
        Math.PI * 1.05,
        Math.min(54, h * 0.54),
        -0.22,
        veinAlpha * 0.65,
        rand,
        lowDpr,
      );
      drawFrostFern(
        ctx,
        w,
        h - 24,
        Math.PI * 1.12,
        Math.min(44, h * 0.44),
        0.2,
        veinAlpha * 0.45,
        rand,
        lowDpr,
      );

      // Bottom-left companion corner frost ferns (delicate, tucked behind bottom-left rim)
      drawFrostFern(
        ctx,
        2,
        h - 2,
        -Math.PI * 0.24,
        Math.min(52, h * 0.52),
        -0.2,
        veinAlpha * 0.72,
        rand,
        lowDpr,
      );
      drawFrostFern(
        ctx,
        18,
        h,
        -Math.PI * 0.42,
        Math.min(40, h * 0.42),
        0.18,
        veinAlpha * 0.52,
        rand,
        lowDpr,
      );
      drawFrostFern(
        ctx,
        0,
        h - 24,
        -Math.PI * 0.08,
        Math.min(36, h * 0.38),
        -0.16,
        veinAlpha * 0.48,
        rand,
        lowDpr,
      );

      // 3. Stippled frosted-glass rime grain across both diagonal corners.
      const grainAlpha = dark ? 0.48 : 0.44;
      drawRimeGrain(
        ctx,
        w,
        0,
        Math.min(w * 0.34, 210),
        h * 0.96,
        -1,
        1,
        210,
        grainAlpha,
        rand,
        lowDpr,
      );
      drawRimeGrain(
        ctx,
        0,
        h,
        Math.min(w * 0.18, 118),
        h * 0.62,
        1,
        -1,
        95,
        grainAlpha * 0.82,
        rand,
        lowDpr,
      );

      // 4. Keep the central typing lane 100% crisp and clear.
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = 1;
      ctx.translate(w * 0.44, h * 0.48);
      ctx.scale(1, Math.max(0.28, h / Math.max(1, w)));
      const clearRadius = w * 0.4;
      const maskGrad = ctx.createRadialGradient(0, 0, clearRadius * 0.55, 0, 0, clearRadius);
      maskGrad.addColorStop(0, frostColor);
      maskGrad.addColorStop(1, 'transparent');
      ctx.fillStyle = maskGrad;
      ctx.beginPath();
      ctx.arc(0, 0, clearRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.globalAlpha = 1;
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(parent);

    const mo = new MutationObserver(draw);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });

    const dprMedia =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(max-resolution: 1.6dppx)')
        : null;
    dprMedia?.addEventListener('change', draw);

    return () => {
      ro.disconnect();
      mo.disconnect();
      dprMedia?.removeEventListener('change', draw);
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-0 h-full w-full"
    />
  );
};
