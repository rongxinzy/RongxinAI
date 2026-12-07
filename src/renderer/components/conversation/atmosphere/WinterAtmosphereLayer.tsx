import { Sparkles, X } from 'lucide-react';
import React, { useEffect, useRef } from 'react';

import { i18nService } from '../../../services/i18n';
import {
  computeFrostTargetFromSnow,
  isDarkAppearance,
  isSnowMeltingKey,
  KEYSTROKE_MELT_FRACTION,
  readThemeTokenColor,
  setWinterFrostLevel,
  useWinterAtmosphere,
} from './useWinterAtmosphere';

interface SnowFlake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  alpha: number;
}

interface ShakenPuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  life: number;
  maxLife: number;
}

interface LedgeRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  inset: number;
}

const HOME_FLAKE_COUNT = 42;
const SESSION_FLAKE_COUNT = 32;
const MAX_SHAKEN_PUFFS = 48;
const SNOW_BAND_PX = 196;
const BUCKET_PX = 4;
const MAX_DRIFT_PX = 6.5;
const INITIAL_DRIFT_RATIO = 0.36;
const IDLE_RESUME_MS = 5_000;

export interface WinterAtmosphereLayerProps {
  mode?: 'home' | 'session';
  /** Pause the rAF snowfall loop (e.g. while AI is actively streaming) while preserving the static drift. */
  paused?: boolean;
}

/** Organic multi-frequency snowbank height cap along [0, 1], tapering smoothly to 0 at rounded corners. */
const computeDriftCap = (u: number): number => {
  const edgeTaper = Math.pow(Math.sin(u * Math.PI), 0.55);
  const undulation =
    0.66 +
    0.2 * Math.sin(u * Math.PI * 3.8 + 0.4) +
    0.13 * Math.cos(u * Math.PI * 8.2 - 0.7) +
    0.07 * Math.sin(u * Math.PI * 14.5 + 1.2);
  return Math.max(0, edgeTaper * undulation * MAX_DRIFT_PX);
};

/**
 * Frost & Snow Dust ambient layer for Home and idle Session stages:
 * - Fine snow dust drifts gently within a low ~196px band directly above the composer
 *   (upper greeting and transcript stay 100% clean)
 * - Snow settles into a smooth borderless snowdrift on the composer's top edge
 *   (soft sky-ice blue in light mode, crisp moonlight white in dark mode)
 * - Once the snowbank thickens past the frost threshold, diagonal window-pane frost
 *   gradually crystallizes inside the composer corners via `setWinterFrostLevel`
 * - Clicking to focus does NOT clear snow; each typing keystroke knocks off a
 *   discrete share of the snowbank (~5–8 keystrokes clear a full drift, taking
 *   corner frost with it as snow drops below the frost threshold); accumulation
 *   resumes after IDLE_RESUME_MS; streaming pauses rAF completely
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
    if (!canvas || !enabled) {
      setWinterFrostLevel(0);
      return;
    }

    const parent = canvas.parentElement;
    if (!parent) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const flakeCount = isHome ? HOME_FLAKE_COUNT : SESSION_FLAKE_COUNT;
    let width = 0;
    let height = 0;
    let rafId = 0;
    let frameCount = 0;
    const flakes: SnowFlake[] = [];
    const puffs: ShakenPuff[] = [];
    let ledge: LedgeRect | null = null;
    let drift = new Float32Array(0);
    let driftScratch = new Float32Array(0);
    let driftCapSum = 0;
    // Start idle so empty windows & idle sessions begin gently gathering snow right away.
    let lastTypingAt = -IDLE_RESUME_MS;
    let pendingMeltRatio = 0;
    let activityFade = 1;
    let currentFrost = 0;

    let snowDustFill = 'currentColor';
    let driftDarkFill = 'currentColor';
    let darkMode = false;

    const samplePalette = () => {
      darkMode = isDarkAppearance();
      // Light mode uses soft glacier sky-blue token so snow & frost glow cleanly on #FFFFFF.
      snowDustFill = readThemeTokenColor(
        darkMode ? '--zy-text-primary' : '--zy-component-palette-blue-400',
      );
      driftDarkFill = readThemeTokenColor('--zy-text-primary');
    };

    const seedGentleDrift = (bucketCount: number) => {
      drift = new Float32Array(bucketCount);
      driftScratch = new Float32Array(bucketCount);
      driftCapSum = 0;
      for (let i = 0; i < bucketCount; i++) {
        const u = bucketCount > 1 ? i / (bucketCount - 1) : 0.5;
        const cap = computeDriftCap(u);
        driftCapSum += cap;
        drift[i] = cap * INITIAL_DRIFT_RATIO;
      }
      currentFrost = computeFrostTargetFromSnow(INITIAL_DRIFT_RATIO);
      setWinterFrostLevel(currentFrost);
    };

    const computeAverageSnowRatio = (): number => {
      if (drift.length === 0 || driftCapSum <= 0) return 0;
      let sum = 0;
      for (let i = 0; i < drift.length; i++) sum += drift[i];
      return Math.min(1, Math.max(0, sum / driftCapSum));
    };

    const getSnowBandTop = (): number => {
      const viewTop = ledge ? ledge.top - parent.scrollTop : height;
      return Math.max(0, viewTop - SNOW_BAND_PX);
    };

    const respawnFlake = (f: SnowFlake, randomY = false) => {
      const bandTop = getSnowBandTop();
      const viewTop = ledge ? ledge.top - parent.scrollTop : height;
      if (ledge) {
        const margin = 28;
        const minX = Math.max(4, ledge.left - margin);
        const maxX = Math.min(width - 4, ledge.right + margin);
        f.x = minX + Math.random() * Math.max(24, maxX - minX);
      } else {
        f.x = Math.random() * width;
      }
      if (randomY) {
        const maxY = Math.max(bandTop + 16, viewTop - 4);
        f.y = bandTop + Math.random() * Math.max(12, maxY - bandTop);
      } else {
        f.y = bandTop - Math.random() * 14;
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
      const spread = 8;
      for (let d = -spread; d <= spread; d++) {
        const idx = centerIdx + d;
        if (idx <= 0 || idx >= drift.length - 1) continue;
        const u = drift.length > 1 ? idx / (drift.length - 1) : 0.5;
        const edgeCap = computeDriftCap(u);
        const weight = Math.exp(-(d * d) / 18);
        drift[idx] = Math.min(edgeCap, drift[idx] + amount * weight);
      }
      // Smooth only around the deposit window (never drain globally at 60Hz).
      const lo = Math.max(1, centerIdx - spread - 1);
      const hi = Math.min(drift.length - 2, centerIdx + spread + 1);
      for (let i = lo; i <= hi; i++) {
        driftScratch[i] = drift[i] * 0.84 + (drift[i - 1] + drift[i + 1]) * 0.08;
      }
      for (let i = lo; i <= hi; i++) {
        const u = drift.length > 1 ? i / (drift.length - 1) : 0.5;
        drift[i] = Math.min(computeDriftCap(u), driftScratch[i]);
      }
      drift[0] = 0;
      drift[drift.length - 1] = 0;
    };

    const drawSnowDrift = () => {
      if (!ledge || drift.length < 3) return;
      const startX = ledge.left + ledge.inset;
      const span = ledge.right - ledge.left - ledge.inset * 2;
      const baseY = ledge.top - parent.scrollTop + 1;
      if (baseY < -24 || baseY > height + 24) return;

      let maxHeight = 0;
      for (let i = 0; i < drift.length; i++) {
        if (drift[i] > maxHeight) maxHeight = drift[i];
      }
      if (maxHeight < 0.2) return;

      const stepX = span / (drift.length - 1);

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

      // Soft, borderless snowbank: powdery ice-blue on pure white, luminous snow-white on obsidian.
      if (darkMode) {
        ctx.globalAlpha = 0.92;
        ctx.fillStyle = driftDarkFill;
        ctx.fill();
      } else {
        ctx.globalAlpha = 0.42;
        ctx.fillStyle = snowDustFill;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    const renderStaticDrift = () => {
      if (!width || !height) return;
      ctx.clearRect(0, 0, width, height);
      drawSnowDrift();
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
            r: 0.65 + Math.random() * 0.9,
            vy: 0.24 + Math.random() * 0.26,
            vx: (Math.random() - 0.5) * 0.12,
            phase: Math.random() * Math.PI * 2,
            alpha: 0.3 + Math.random() * 0.52,
          };
          respawnFlake(flake, true);
          flakes.push(flake);
        }
      }

      if (paused) {
        renderStaticDrift();
      }
    };

    const spawnShakenSnow = (count: number) => {
      if (!ledge || drift.length < 3) return;
      const startX = ledge.left + ledge.inset;
      const span = ledge.right - ledge.left - ledge.inset * 2;
      if (span <= 0) return;
      const stepX = span / (drift.length - 1);
      const viewTop = ledge.top - parent.scrollTop;

      for (let k = 0; k < count; k++) {
        if (puffs.length >= MAX_SHAKEN_PUFFS) break;
        // Sample a bucket along the snowbank; only pop snow where snow actually sits.
        const idx = 1 + Math.floor(Math.random() * (drift.length - 2));
        const depth = drift[idx];
        if (depth < 0.3) continue;
        const maxLife = 26 + Math.floor(Math.random() * 18);
        puffs.push({
          x: startX + idx * stepX + (Math.random() - 0.5) * 6,
          y: viewTop - depth,
          vx: (Math.random() - 0.5) * 1.45,
          vy: -(0.55 + Math.random() * 1.15),
          r: 0.75 + Math.random() * 1.05,
          life: maxLife,
          maxLife,
        });
      }
    };

    const onComposerKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!isSnowMeltingKey(event.key)) return;
      const target = event.target as HTMLElement | null;
      if (!target?.closest('.theme-composer-surface')) return;
      lastTypingAt = performance.now();
      pendingMeltRatio = Math.min(1.1, pendingMeltRatio + KEYSTROKE_MELT_FRACTION);
      spawnShakenSnow(7);
    };

    const onComposerPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('.theme-composer-surface')) return;
      const textLen = event.clipboardData?.getData('text')?.length ?? 1;
      lastTypingAt = performance.now();
      pendingMeltRatio = Math.min(
        1.1,
        pendingMeltRatio + Math.min(1, Math.max(KEYSTROKE_MELT_FRACTION, textLen * 0.1)),
      );
      spawnShakenSnow(Math.min(16, Math.max(7, textLen)));
    };

    samplePalette();
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(parent);
    const composerEl = parent.querySelector<HTMLElement>('.theme-composer-surface');
    if (composerEl) {
      ro.observe(composerEl);
      if (composerEl.parentElement) ro.observe(composerEl.parentElement);
    }

    const onScroll = () => {
      measureLedge();
      if (paused) renderStaticDrift();
    };
    parent.addEventListener('scroll', onScroll, { passive: true });
    parent.addEventListener('keydown', onComposerKeyDown, true);
    parent.addEventListener('paste', onComposerPaste, true);

    const mo = new MutationObserver(() => {
      samplePalette();
      if (paused) renderStaticDrift();
    });
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });

    let windowHidden = false;
    const isOccluded = () => document.hidden || windowHidden;

    const tick = (t: number) => {
      rafId = 0;
      if (isOccluded() || paused) return;
      rafId = window.requestAnimationFrame(tick);
      if (!width || !height) return;

      // Re-sync composer vertical position periodically so async layout settles (e.g. lazy session
      // transcript or footer stats) never leave the snowbank offset inside the composer.
      if (frameCount === 0 || frameCount % 20 === 0) {
        measureLedge();
      }
      frameCount++;

      const isIdle = t - lastTypingAt >= IDLE_RESUME_MS;
      const targetFade = isIdle ? 1 : 0.35;
      activityFade += (targetFade - activityFade) * 0.06;

      if (pendingMeltRatio > 0 && drift.length > 0) {
        // Ease each keystroke's snow-knock impulse over ~6 frames so typing feels tactile & progressive.
        const meltStep = Math.min(pendingMeltRatio, 0.026);
        pendingMeltRatio = Math.max(0, pendingMeltRatio - meltStep);
        for (let i = 0; i < drift.length; i++) {
          if (drift[i] > 0) {
            const u = drift.length > 1 ? i / (drift.length - 1) : 0.5;
            drift[i] = Math.max(0, drift[i] - computeDriftCap(u) * meltStep);
          }
        }
      }

      ctx.clearRect(0, 0, width, height);

      const bandTop = getSnowBandTop();
      const viewTop = ledge ? ledge.top - parent.scrollTop : -1;
      const viewBottom = ledge ? ledge.bottom - parent.scrollTop : -1;
      const alphaScale = darkMode ? 0.58 : 0.48;

      for (const f of flakes) {
        f.y += f.vy;
        f.x += f.vx + Math.sin(t * 0.00045 + f.phase) * 0.12;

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
              depositSnow(f.x, 0.78 + f.r * 0.38);
            }
            respawnFlake(f);
            continue;
          }

          // Never let snow dust pass through the composer interior.
          if (f.x > ledge.left - 2 && f.x < ledge.right + 2 && f.y > viewTop && f.y < viewBottom) {
            respawnFlake(f);
            continue;
          }
        }

        if (f.y > (ledge ? viewTop + 12 : height + 6)) {
          respawnFlake(f);
        }

        const fadeTop = Math.min(1, Math.max(0, (f.y - bandTop) / 96));
        const fadeBottom = ledge
          ? Math.min(1, Math.max(0, (viewTop + 4 - f.y) / 14))
          : Math.min(1, Math.max(0, (height - f.y) / 64));
        const flakeAlpha = f.alpha * alphaScale * fadeTop * fadeBottom * activityFade;
        if (flakeAlpha <= 0.01) continue;

        ctx.globalAlpha = flakeAlpha;
        ctx.fillStyle = snowDustFill;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }

      drawSnowDrift();

      // Render tiny snow particles shaken loose off the composer roof by keystrokes.
      if (puffs.length > 0) {
        ctx.fillStyle = darkMode ? driftDarkFill : snowDustFill;
        const baseAlpha = darkMode ? 0.88 : 0.62;
        for (let i = puffs.length - 1; i >= 0; i--) {
          const p = puffs[i];
          p.x += p.vx;
          p.y += p.vy;
          p.vx *= 0.985;
          p.vy += 0.048;
          p.life--;
          if (p.life <= 0) {
            puffs.splice(i, 1);
            continue;
          }
          const tLife = p.life / p.maxLife;
          ctx.globalAlpha = baseAlpha * tLife * tLife;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.globalAlpha = 1;

      // Corner frost tracks actual snowbank thickness: crystallizes above threshold and recedes as keys knock snow down.
      const targetFrost = computeFrostTargetFromSnow(computeAverageSnowRatio());
      const frostStep = targetFrost < currentFrost ? 0.1 : 0.025;
      currentFrost += (targetFrost - currentFrost) * frostStep;
      if (currentFrost < 0.005 && targetFrost === 0) currentFrost = 0;
      setWinterFrostLevel(currentFrost);
    };

    const syncAnimationVisibility = () => {
      if (isOccluded()) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else if (!paused && !rafId) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    document.addEventListener('visibilitychange', syncAnimationVisibility);
    const unsubscribeWindowState =
      typeof window.electron?.window?.onStateChanged === 'function'
        ? window.electron.window.onStateChanged(nextState => {
            windowHidden = Boolean(nextState.isMinimized) || nextState.isVisible === false;
            syncAnimationVisibility();
          })
        : null;

    if (paused) {
      renderStaticDrift();
    } else if (!isOccluded()) {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', syncAnimationVisibility);
      unsubscribeWindowState?.();
      ro.disconnect();
      mo.disconnect();
      parent.removeEventListener('scroll', onScroll);
      parent.removeEventListener('keydown', onComposerKeyDown, true);
      parent.removeEventListener('paste', onComposerPaste, true);
      ctx.clearRect(0, 0, width, height);
      canvas.width = 0;
      canvas.height = 0;
      setWinterFrostLevel(0);
    };
  }, [enabled, isHome, paused]);

  return (
    <>
      {isHome ? (
        <div
          aria-hidden="true"
          className="theme-home-atmosphere pointer-events-none absolute inset-0 z-0"
          style={{ opacity: enabled ? 1 : 0 }}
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
            <X className="size-3" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Sparkles className="size-3" strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      ) : null}
    </>
  );
};
