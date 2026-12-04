import React, { useEffect, useRef } from 'react';

import {
  isDarkAppearance,
  readThemeTokenColor,
  useWinterAtmosphere,
} from './useWinterAtmosphere';

/**
 * Draw a crisp 6-fold hexagonal snowflake crystal (strict 60-degree lattice
 * symmetry) rather than random branching, so corner frost reads unmistakably
 * as delicate winter ice crystals instead of cobwebs.
 */
function drawSnowflakeCrystal(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  rotation: number,
  alpha: number,
  detailed: boolean,
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Delicate inner hexagonal ice core.
  const coreR = radius * 0.17;
  ctx.globalAlpha = alpha * 0.72;
  ctx.lineWidth = 0.6;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    const x = Math.cos(a) * coreR;
    const y = Math.sin(a) * coreR;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.stroke();

  // Six primary arms at exact 60-degree intervals with symmetric chevron barbs.
  const barbAngle = Math.PI / 3;
  const tiers = detailed
    ? [
        { t: 0.36, len: 0.26, w: 0.62, a: 0.85 },
        { t: 0.6, len: 0.32, w: 0.56, a: 0.8 },
        { t: 0.81, len: 0.18, w: 0.48, a: 0.7 },
      ]
    : [
        { t: 0.46, len: 0.28, w: 0.56, a: 0.8 },
        { t: 0.76, len: 0.18, w: 0.48, a: 0.68 },
      ];

  for (let i = 0; i < 6; i++) {
    ctx.save();
    ctx.rotate((i * Math.PI) / 3);

    // Primary arm
    ctx.globalAlpha = alpha;
    ctx.lineWidth = detailed ? 0.8 : 0.68;
    ctx.beginPath();
    ctx.moveTo(coreR * 0.5, 0);
    ctx.lineTo(radius, 0);
    ctx.stroke();

    // Symmetric 60-degree crystalline barbs along the arm
    for (const tier of tiers) {
      const bx = radius * tier.t;
      const bLen = radius * tier.len;
      ctx.globalAlpha = alpha * tier.a;
      ctx.lineWidth = tier.w;
      ctx.beginPath();
      ctx.moveTo(bx, 0);
      ctx.lineTo(bx + Math.cos(barbAngle) * bLen, Math.sin(barbAngle) * bLen);
      ctx.moveTo(bx, 0);
      ctx.lineTo(bx + Math.cos(-barbAngle) * bLen, Math.sin(-barbAngle) * bLen);
      ctx.stroke();
    }

    ctx.restore();
  }

  ctx.restore();
}

/**
 * Draw a tiny 4-point ice glint dot along the frosted edge.
 */
function drawIceGlint(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  alpha: number,
) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(x, y, size, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Refined Quiet Winter frost overlay along the composer corners and edges:
 * - Soft, airy frost mist hugging the rim (never muddy)
 * - Crisp 60-degree hexagonal snowflake crystals partially clipped by corners
 * - Radially cleared center so typing and controls remain 100% crisp
 */
export const ComposerFrostOverlay: React.FC = () => {
  const { enabled } = useWinterAtmosphere();
  const canvasRef = useRef<HTMLCanvasElement>(null);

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
      const frostColor = readThemeTokenColor(dark ? '--zy-text-primary' : '--zy-primary');
      const baseAlpha = dark ? 0.24 : 0.3;

      const w = rect.width;
      const h = rect.height;

      // 1. Ultra-subtle top rim ice sheen + corner frost mist.
      const topSheen = ctx.createLinearGradient(0, 0, 0, 18);
      topSheen.addColorStop(0, frostColor);
      topSheen.addColorStop(1, 'transparent');
      ctx.globalAlpha = dark ? 0.05 : 0.055;
      ctx.fillStyle = topSheen;
      ctx.fillRect(0, 0, w, 18);

      const mistZones: [number, number, number, number][] = [
        [w - 4, 4, 138, baseAlpha * 0.24],
        [w - 6, h - 4, 118, baseAlpha * 0.18],
        [4, 4, 108, baseAlpha * 0.16],
        [4, h - 4, 96, baseAlpha * 0.14],
      ];
      for (const [cx, cy, r, a] of mistZones) {
        const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
        g.addColorStop(0, frostColor);
        g.addColorStop(0.55, frostColor);
        g.addColorStop(1, 'transparent');
        ctx.globalAlpha = a * 0.45;
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }

      // 2. Asymmetric, crisp 6-fold snowflake crystals peeking from corners.
      ctx.strokeStyle = frostColor;
      ctx.fillStyle = frostColor;

      // Right-top cluster (primary focal ornament, softly cropped by corner radius)
      drawSnowflakeCrystal(ctx, w - 10, 10, 56, 0.26, baseAlpha * 0.95, true);
      drawSnowflakeCrystal(ctx, w - 66, 8, 22, 0.62, baseAlpha * 0.55, false);
      drawSnowflakeCrystal(ctx, w - 14, 68, 19, 0.12, baseAlpha * 0.48, false);

      // Right-bottom gentle crystal
      drawSnowflakeCrystal(ctx, w - 8, h - 8, 36, 0.44, baseAlpha * 0.62, true);

      // Left-top & left-bottom lighter balance
      drawSnowflakeCrystal(ctx, 8, 10, 38, 0.35, baseAlpha * 0.55, true);
      drawSnowflakeCrystal(ctx, 54, 10, 16, 0.78, baseAlpha * 0.35, false);
      drawSnowflakeCrystal(ctx, 10, h - 8, 28, 0.18, baseAlpha * 0.46, false);

      // 3. Tiny ice-dust glints strictly along the left & right rim bands.
      const glints: [number, number, number, number][] = [
        [w - 42, 26, 1.1, baseAlpha * 0.75],
        [w - 86, 16, 0.9, baseAlpha * 0.48],
        [w - 28, 48, 0.85, baseAlpha * 0.6],
        [w - 52, h - 20, 1.0, baseAlpha * 0.52],
        [w - 24, h - 36, 0.8, baseAlpha * 0.58],
        [34, 24, 0.95, baseAlpha * 0.5],
        [22, 46, 0.8, baseAlpha * 0.42],
        [44, h - 18, 0.9, baseAlpha * 0.44],
      ];
      for (const [gx, gy, gr, ga] of glints) {
        drawIceGlint(ctx, gx, gy, gr, ga);
      }

      // 4. Gently clear the center band so text input stays 100% unobstructed.
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = 1;
      ctx.translate(w / 2, h / 2);
      ctx.scale(1, Math.max(0.28, h / Math.max(1, w)));
      const clearRadius = w * 0.44;
      const maskGrad = ctx.createRadialGradient(0, 0, clearRadius * 0.52, 0, 0, clearRadius);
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

    return () => {
      ro.disconnect();
      mo.disconnect();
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
