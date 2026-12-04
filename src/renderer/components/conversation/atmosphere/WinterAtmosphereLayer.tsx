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

const HOME_FLAKE_COUNT = 44;
const SESSION_FLAKE_COUNT = 32;
const SESSION_SNOW_BAND_PX = 240;
const BUCKET_PX = 4;
const MAX_DRIFT_PX = 10;
const IDLE_RESUME_MS = 5_000;

export interface WinterAtmosphereLayerProps {
  mode?: 'home' | 'session';
  /** Pause the rAF snowfall loop (e.g. while AI is actively streaming) while preserving the static drift. */
  paused?: boolean;
}

/** Organic multi-frequency snowbank height cap along [0, 1], tapering smoothly to 0 at rounded corners. */
const computeDriftCap = (u: number): number => {
  const edgeTaper = Math.pow(Math.sin(u * Math.PI), 0.72);
  const undulation =
    0.64 +
    0.22 * Math.sin(u * Math.PI * 3.4 + 0.5) +
    0.14 * Math.cos(u * Math.PI * 7.2 - 0.8) +
    0.08 * Math.sin(u * Math.PI * 13.0 + 1.4);
  return Math.max(0, edgeTaper * undulation * MAX_DRIFT_PX);
};

/**
 * Quiet Winter ambient layer for Home and idle Session stages:
 * - Home: skylight + warm hearth atmosphere, full-stage snowfall, snowdrift on composer, toggle pill
 * - Session: subtle lower-band snowfall fading out above the composer (transcript stays 100% clean),
 *   idle-driven snowbank accumulation on the composer top rim that gently melts while typing and
 *   pauses rAF while streaming (zero frame competition)
 */
export const WinterAtmosphereLayer: React.FC<WinterAtmosphereLayerProps> = ({
  mode = 'home',
  paused = false,
}) => {
  const { enabled, toggle } = useWinterAtmosphere();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isHome = mode === 'home';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled) return;

    const parent = canvas.parentElement;
    if (!parent) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const flakeCount = isHome ? HOME_FLAKE_COUNT : SESSION_FLAKE_COUNT;
    let width = 0;
    let height = 0;
    let rafId = 0;
    const flakes: SnowFlake[] = [];
    let ledge: LedgeRect | null = null;
    let drift = new Float32Array(0);
    let driftScratch = new Float32Array(0);
    // Start idle so empty windows & idle sessions begin gently gathering snow right away.
    let lastComposerActivityAt = -IDLE_RESUME_MS;
    let activityFade = 1;

    let snowFill = 'currentColor';
    let driftFill = 'currentColor';
    let driftBaseFill = 'currentColor';
    let driftRimFill = 'currentColor';
    let warmFill = 'currentColor';
    let alphaScale = 0.55;
    let darkMode = false;

    const samplePalette = () => {
      darkMode = isDarkAppearance();
      snowFill = readThemeTokenColor(darkMode ? '--zy-text-primary' : '--zy-primary');
      driftFill = readThemeTokenColor(darkMode ? '--zy-text-primary' : '--card');
      driftBaseFill = readThemeTokenColor(darkMode ? '--zy-surface-subtle' : '--zy-accent');
      driftRimFill = readThemeTokenColor(darkMode ? '--zy-text-primary' : '--zy-primary');
      warmFill = readThemeTokenColor('--zy-warning');
      alphaScale = darkMode ? 0.62 : 0.52;
    };

    const seedGentleDrift = (bucketCount: number) => {
      drift = new Float32Array(bucketCount);
      driftScratch = new Float32Array(bucketCount);
      // Begin with a natural light dusting (~42% of full idle snowbank) that grows while idle.
      for (let i = 0; i < bucketCount; i++) {
        const u = bucketCount > 1 ? i / (bucketCount - 1) : 0.5;
        drift[i] = computeDriftCap(u) * 0.42;
      }
    };

    const getSnowBandTop = (): number => {
      if (isHome) return 0;
      const viewTop = ledge ? ledge.top - parent.scrollTop : height;
      return Math.max(0, viewTop - SESSION_SNOW_BAND_PX);
    };

    const respawnFlake = (f: SnowFlake, randomY = false) => {
      const bandTop = getSnowBandTop();
      const viewTop = ledge ? ledge.top - parent.scrollTop : height;
      f.x = Math.random() * width;
      if (randomY) {
        const maxY = isHome ? height : Math.max(bandTop + 20, viewTop - 6);
        f.y = bandTop + Math.random() * Math.max(12, maxY - bandTop);
      } else {
        f.y = isHome ? -6 : bandTop - Math.random() * 12;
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
      const inset = 18;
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
      const nextBuckets = Math.max(12, Math.ceil(span / BUCKET_PX));
      if (Math.abs(nextBuckets - drift.length) > 2) {
        seedGentleDrift(nextBuckets);
      }
    };

    const depositSnow = (x: number, amount: number) => {
      if (!ledge || drift.length === 0) return;
      const startX = ledge.left + ledge.inset;
      const span = ledge.right - ledge.left - ledge.inset * 2;
      if (span <= 0) return;
      const centerIdx = Math.round(((x - startX) / span) * (drift.length - 1));
      const spread = 5;
      for (let d = -spread; d <= spread; d++) {
        const idx = centerIdx + d;
        if (idx < 0 || idx >= drift.length) continue;
        const u = drift.length > 1 ? idx / (drift.length - 1) : 0.5;
        const edgeCap = computeDriftCap(u);
        const weight = Math.exp(-(d * d) / 7.5);
        drift[idx] = Math.min(edgeCap, drift[idx] + amount * weight);
      }
    };

    const drawSnowDrift = (diffuse: boolean) => {
      if (!ledge || drift.length < 3) return;
      const startX = ledge.left + ledge.inset;
      const span = ledge.right - ledge.left - ledge.inset * 2;
      const baseY = ledge.top - parent.scrollTop + 1.5;
      if (baseY < -24 || baseY > height + 24) return;

      if (diffuse) {
        // Gentle diffusion keeps the snow ridge pillowy while preserving organic peaks.
        for (let i = 1; i < drift.length - 1; i++) {
          driftScratch[i] = drift[i] * 0.94 + (drift[i - 1] + drift[i + 1]) * 0.03;
        }
        driftScratch[0] = 0;
        driftScratch[drift.length - 1] = 0;
        drift.set(driftScratch);
      }

      let maxHeight = 0;
      for (let i = 0; i < drift.length; i++) {
        if (drift[i] > maxHeight) maxHeight = drift[i];
      }
      if (maxHeight < 0.25) return;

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

      // Sculpted rim contour so the snowbank separates cleanly on both dark & light canvases.
      traceRidge();
      ctx.globalAlpha = darkMode ? 0.34 : 0.36;
      ctx.strokeStyle = driftRimFill;
      ctx.lineWidth = darkMode ? 1.0 : 1.3;
      ctx.stroke();

      // Pillowy snow body with a subtle vertical gradient (bright crest → cool settled base).
      const bodyGrad = ctx.createLinearGradient(0, baseY - maxHeight, 0, baseY);
      bodyGrad.addColorStop(0, driftFill);
      bodyGrad.addColorStop(1, darkMode ? driftFill : driftBaseFill);
      traceRidge();
      ctx.globalAlpha = darkMode ? 0.92 : 0.98;
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    const renderStaticDrift = () => {
      if (!width || !height) return;
      ctx.clearRect(0, 0, width, height);
      drawSnowDrift(false);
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
        for (let i = 0; i < flakeCount; i++) {
          const flake: SnowFlake = {
            x: 0,
            y: 0,
            r: 0.85 + Math.random() * 1.35,
            vy: 0.22 + Math.random() * 0.32,
            vx: (Math.random() - 0.5) * 0.14,
            phase: Math.random() * Math.PI * 2,
            alpha: 0.26 + Math.random() * 0.48,
            warm: isHome && Math.random() < 0.08,
          };
          respawnFlake(flake, true);
          if (
            ledge &&
            flake.x > ledge.left &&
            flake.x < ledge.right &&
            flake.y > ledge.top &&
            flake.y < ledge.bottom
          ) {
            flake.y = Math.max(getSnowBandTop(), ledge.top - 10 - Math.random() * 80);
          }
          flakes.push(flake);
        }
      }

      if (paused) {
        renderStaticDrift();
      }
    };

    const noteComposerActivity = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.theme-composer-surface')) {
        lastComposerActivityAt = performance.now();
      }
    };

    samplePalette();
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(parent);
    const composerEl = parent.querySelector<HTMLElement>('.theme-composer-surface');
    if (composerEl) ro.observe(composerEl);

    const onScroll = () => {
      measureLedge();
      if (paused) renderStaticDrift();
    };
    parent.addEventListener('scroll', onScroll, { passive: true });
    parent.addEventListener('keydown', noteComposerActivity, true);
    parent.addEventListener('input', noteComposerActivity, true);
    parent.addEventListener('pointerdown', noteComposerActivity, true);

    const mo = new MutationObserver(() => {
      samplePalette();
      if (paused) renderStaticDrift();
    });
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });

    const tick = (t: number) => {
      rafId = window.requestAnimationFrame(tick);
      if (document.hidden || !width || !height) return;

      const isIdle = t - lastComposerActivityAt >= IDLE_RESUME_MS;
      const targetFade = isIdle ? 1 : 0.14;
      activityFade += (targetFade - activityFade) * 0.06;

      if (!isIdle && drift.length > 0) {
        // Gently melt accumulated snow while the user is actively typing in the composer.
        for (let i = 0; i < drift.length; i++) {
          if (drift[i] > 0) {
            drift[i] = Math.max(0, drift[i] - 0.045);
          }
        }
      }

      ctx.clearRect(0, 0, width, height);

      const bandTop = getSnowBandTop();
      const viewTop = ledge ? ledge.top - parent.scrollTop : -1;
      const viewBottom = ledge ? ledge.bottom - parent.scrollTop : -1;

      for (const f of flakes) {
        f.y += f.vy;
        f.x += f.vx + Math.sin(t * 0.00045 + f.phase) * 0.15;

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
            if (isIdle) {
              depositSnow(f.x, 0.34 + f.r * 0.18);
            }
            respawnFlake(f);
            continue;
          }

          // Never let a drifting flake pass through the composer interior.
          if (f.x > ledge.left - 2 && f.x < ledge.right + 2 && f.y > viewTop && f.y < viewBottom) {
            respawnFlake(f);
            continue;
          }
        }

        if (f.y > height + 6) {
          respawnFlake(f);
        }
        if (f.x < -8) f.x = width + 8;
        if (f.x > width + 8) f.x = -8;

        const fadeTop = isHome ? 1 : Math.min(1, Math.max(0, (f.y - bandTop) / 100));
        const fadeBottom = Math.min(1, Math.max(0, (height - f.y) / 96));
        const flakeAlpha = f.alpha * alphaScale * fadeTop * fadeBottom * activityFade;
        if (flakeAlpha <= 0.01) continue;

        ctx.globalAlpha = flakeAlpha;
        ctx.fillStyle = f.warm ? warmFill : snowFill;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }

      drawSnowDrift(isIdle);
      ctx.globalAlpha = 1;
    };

    if (paused) {
      renderStaticDrift();
    } else {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      mo.disconnect();
      parent.removeEventListener('scroll', onScroll);
      parent.removeEventListener('keydown', noteComposerActivity, true);
      parent.removeEventListener('input', noteComposerActivity, true);
      parent.removeEventListener('pointerdown', noteComposerActivity, true);
      ctx.clearRect(0, 0, width, height);
    };
  }, [enabled, isHome, paused]);

  return (
    <>
      {isHome ? (
        <div
          aria-hidden="true"
          className="theme-home-atmosphere pointer-events-none absolute inset-0 z-0"
          style={{ opacity: enabled ? 1 : 0.45 }}
        />
      ) : null}
      {enabled ? (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[3] h-full w-full"
        />
      ) : null}
      {isHome ? (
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
      ) : null}
    </>
  );
};
