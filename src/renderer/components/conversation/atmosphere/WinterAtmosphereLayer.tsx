import { Sparkles, X } from 'lucide-react';
import React, { useEffect, useRef } from 'react';

import { i18nService } from '../../../services/i18n';
import { isDarkAppearance, readThemeTokenColor, useWinterAtmosphere } from './useWinterAtmosphere';

interface SnowFlake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  alpha: number;
  warm: boolean;
}

interface LedgeRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  inset: number;
}

const FLAKE_COUNT = 44;
const BUCKET_PX = 4;
const MAX_DRIFT_PX = 4.6;

/**
 * Quiet Winter ambient layer for the home stage:
 * - Subtle top skylight + warm hearth radial atmosphere (theme-owned recipe)
 * - Ultra-fine falling snow micro-particles that physically land on the top
 *   edge of the composer and accumulate into a delicate thin snow drift
 * - Polite top-right toggle pill (WCAG 2.2.2 Pause, Stop, Hide)
 */
export const WinterAtmosphereLayer: React.FC = () => {
  const { enabled, toggle } = useWinterAtmosphere();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled) return;

    const parent = canvas.parentElement;
    if (!parent) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let rafId = 0;
    const flakes: SnowFlake[] = [];
    let ledge: LedgeRect | null = null;
    let drift = new Float32Array(0);
    let driftScratch = new Float32Array(0);

    let snowFill = 'currentColor';
    let driftFill = 'currentColor';
    let driftRimFill = 'currentColor';
    let warmFill = 'currentColor';
    let alphaScale = 0.55;
    let darkMode = false;

    const samplePalette = () => {
      darkMode = isDarkAppearance();
      snowFill = readThemeTokenColor(darkMode ? '--zy-text-primary' : '--zy-primary');
      driftFill = readThemeTokenColor(darkMode ? '--zy-text-primary' : '--card');
      driftRimFill = readThemeTokenColor('--zy-primary');
      warmFill = readThemeTokenColor('--zy-warning');
      alphaScale = darkMode ? 0.54 : 0.5;
    };

    const seedGentleDrift = (bucketCount: number) => {
      drift = new Float32Array(bucketCount);
      driftScratch = new Float32Array(bucketCount);
      // Start with a barely-there 0.7–1.6px natural dusting that tapers to 0 at both corners.
      for (let i = 0; i < bucketCount; i++) {
        const u = bucketCount > 1 ? i / (bucketCount - 1) : 0.5;
        const edgeTaper = Math.sin(u * Math.PI);
        const wave =
          0.75 + 0.45 * Math.sin(u * Math.PI * 3.1 + 0.6) + 0.25 * Math.cos(u * Math.PI * 5.7);
        drift[i] = Math.max(0, edgeTaper * edgeTaper * wave * 1.15);
      }
    };

    const measureLedge = () => {
      const composer = parent.querySelector<HTMLElement>('.theme-composer-surface');
      if (!composer) {
        ledge = null;
        return;
      }
      const pRect = parent.getBoundingClientRect();
      const cRect = composer.getBoundingClientRect();
      const inset = 22;
      const span = Math.max(0, cRect.width - inset * 2);
      if (span < 40) {
        ledge = null;
        return;
      }
      ledge = {
        left: cRect.left - pRect.left,
        right: cRect.right - pRect.left,
        top: cRect.top - pRect.top + parent.scrollTop,
        bottom: cRect.bottom - pRect.top + parent.scrollTop,
        inset,
      };
      const nextBuckets = Math.max(8, Math.ceil(span / BUCKET_PX));
      if (Math.abs(nextBuckets - drift.length) > 2) {
        seedGentleDrift(nextBuckets);
      }
    };

    const resize = () => {
      const rect = parent.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      measureLedge();

      if (flakes.length === 0 && width > 0 && height > 0) {
        for (let i = 0; i < FLAKE_COUNT; i++) {
          let x = Math.random() * width;
          let y = Math.random() * height;
          // Keep initial flakes out of the composer interior so it feels solid.
          if (ledge && x > ledge.left && x < ledge.right && y > ledge.top && y < ledge.bottom) {
            y = Math.random() * Math.max(12, ledge.top - 6);
          }
          flakes.push({
            x,
            y,
            r: 0.9 + Math.random() * 1.4,
            vy: 0.18 + Math.random() * 0.28,
            vx: (Math.random() - 0.5) * 0.12,
            phase: Math.random() * Math.PI * 2,
            alpha: 0.24 + Math.random() * 0.44,
            warm: Math.random() < 0.08,
          });
        }
      }
    };

    const depositSnow = (x: number, amount: number) => {
      if (!ledge || drift.length === 0) return;
      const startX = ledge.left + ledge.inset;
      const span = ledge.right - ledge.left - ledge.inset * 2;
      if (span <= 0) return;
      const centerIdx = Math.round(((x - startX) / span) * (drift.length - 1));
      const spread = 4;
      for (let d = -spread; d <= spread; d++) {
        const idx = centerIdx + d;
        if (idx < 0 || idx >= drift.length) continue;
        const u = drift.length > 1 ? idx / (drift.length - 1) : 0.5;
        const edgeCap = Math.pow(Math.sin(u * Math.PI), 0.75) * MAX_DRIFT_PX;
        const weight = Math.exp(-(d * d) / 5.5);
        drift[idx] = Math.min(edgeCap, drift[idx] + amount * weight);
      }
    };

    const drawSnowDrift = () => {
      if (!ledge || drift.length < 3) return;
      const startX = ledge.left + ledge.inset;
      const span = ledge.right - ledge.left - ledge.inset * 2;
      const baseY = ledge.top - parent.scrollTop + 1;
      if (baseY < -20 || baseY > height + 20) return;

      // Very gentle diffusion so the snow ridge always looks soft and pillowy.
      for (let i = 1; i < drift.length - 1; i++) {
        driftScratch[i] = drift[i] * 0.92 + (drift[i - 1] + drift[i + 1]) * 0.04;
      }
      driftScratch[0] = 0;
      driftScratch[drift.length - 1] = 0;
      drift.set(driftScratch);

      const stepX = span / (drift.length - 1);

      const traceRidge = () => {
        ctx.beginPath();
        ctx.moveTo(startX, baseY);
        for (let i = 0; i < drift.length - 1; i++) {
          const x0 = startX + i * stepX;
          const y0 = baseY - drift[i];
          const x1 = startX + (i + 1) * stepX;
          const y1 = baseY - drift[i + 1];
          const mx = (x0 + x1) * 0.5;
          const my = (y0 + y1) * 0.5;
          ctx.quadraticCurveTo(x0, y0, mx, my);
        }
        ctx.lineTo(startX + span, baseY);
        ctx.closePath();
      };

      // Subtle cool rim shadow underneath the snow ridge for crisp separation on light canvas.
      traceRidge();
      ctx.globalAlpha = darkMode ? 0.24 : 0.22;
      ctx.strokeStyle = driftRimFill;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Soft pillowy snow body resting on the composer's upper edge.
      traceRidge();
      ctx.globalAlpha = darkMode ? 0.72 : 0.94;
      ctx.fillStyle = driftFill;
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    samplePalette();
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(parent);

    const onScroll = () => measureLedge();
    parent.addEventListener('scroll', onScroll, { passive: true });

    const mo = new MutationObserver(samplePalette);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });

    const tick = (t: number) => {
      rafId = window.requestAnimationFrame(tick);
      if (document.hidden || !width || !height) return;

      ctx.clearRect(0, 0, width, height);

      const viewTop = ledge ? ledge.top - parent.scrollTop : -1;
      const viewBottom = ledge ? ledge.bottom - parent.scrollTop : -1;

      for (const f of flakes) {
        f.y += f.vy;
        f.x += f.vx + Math.sin(t * 0.00045 + f.phase) * 0.15;

        // Check physical landing on the composer's top edge.
        if (ledge) {
          const onLedgeX = f.x >= ledge.left + ledge.inset && f.x <= ledge.right - ledge.inset;
          const span = ledge.right - ledge.left - ledge.inset * 2;
          const idx =
            onLedgeX && span > 0
              ? Math.min(
                  drift.length - 1,
                  Math.max(
                    0,
                    Math.round(((f.x - (ledge.left + ledge.inset)) / span) * (drift.length - 1)),
                  ),
                )
              : -1;
          const surfaceY = idx >= 0 ? viewTop - drift[idx] : viewTop;

          if (onLedgeX && f.y >= surfaceY - f.r && f.y <= viewTop + 10) {
            depositSnow(f.x, 0.22 + f.r * 0.12);
            f.y = -6;
            f.x = Math.random() * width;
            continue;
          }

          // Never let a drifting flake pass through the composer body.
          if (f.x > ledge.left - 2 && f.x < ledge.right + 2 && f.y > viewTop && f.y < viewBottom) {
            f.y = -6;
            f.x = Math.random() * width;
            continue;
          }
        }

        if (f.y > height + 6) {
          f.y = -6;
          f.x = Math.random() * width;
        }
        if (f.x < -8) f.x = width + 8;
        if (f.x > width + 8) f.x = -8;

        const fadeBottom = Math.min(1, Math.max(0, (height - f.y) / 96));
        ctx.globalAlpha = f.alpha * alphaScale * fadeBottom;
        ctx.fillStyle = f.warm ? warmFill : snowFill;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Draw the delicate snow drift resting on the composer's top rim.
      drawSnowDrift();
      ctx.globalAlpha = 1;
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      mo.disconnect();
      parent.removeEventListener('scroll', onScroll);
      ctx.clearRect(0, 0, width, height);
    };
  }, [enabled]);

  return (
    <>
      <div
        aria-hidden="true"
        className="theme-home-atmosphere pointer-events-none absolute inset-0 z-0"
        style={{ opacity: enabled ? 1 : 0.45 }}
      />
      {enabled ? (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[3] h-full w-full"
        />
      ) : null}
      <button
        type="button"
        onClick={toggle}
        className="theme-home-snow-toggle absolute top-14 right-4 z-10 inline-flex items-center"
      >
        <span>{i18nService.t(enabled ? 'winterHideSnow' : 'winterShowSnow')}</span>
        {enabled ? (
          <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Sparkles className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        )}
      </button>
    </>
  );
};
