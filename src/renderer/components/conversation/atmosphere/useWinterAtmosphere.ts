import { useCallback, useSyncExternalStore } from 'react';

const STORAGE_KEY = 'zhiyuan:winter-atmosphere-enabled';
const listeners = new Set<() => void>();
const frostListeners = new Set<(level: number) => void>();

/** Snowdrift average fill ratio [0..1] above which corner rime frost begins to crystallize. */
export const FROST_ONSET_RATIO = 0.48;

/** Fraction of full snowdrift height knocked off by a single typing keystroke (~7 keys to clear full snow). */
export const KEYSTROKE_MELT_FRACTION = 0.14;

const IGNORED_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'Escape',
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Dead',
]);

/** Only actual keyboard input (including IME composition keys) knocks snow down; pure modifiers/navigation do not. */
export function isSnowMeltingKey(key: string): boolean {
  if (!key || IGNORED_KEYS.has(key)) return false;
  if (/^F\d{1,2}$/.test(key)) return false;
  return true;
}

/** Compute target corner-frost intensity [0..1] from normalized snowdrift thickness [0..1]. */
export function computeFrostTargetFromSnow(snowRatio: number): number {
  if (!Number.isFinite(snowRatio) || snowRatio <= FROST_ONSET_RATIO) return 0;
  const normalized = (snowRatio - FROST_ONSET_RATIO) / (1 - FROST_ONSET_RATIO);
  const clamped = Math.min(1, Math.max(0, normalized));
  // Smoothstep curve so frost blooms softly after snow thickens.
  return clamped * clamped * (3 - 2 * clamped);
}

let frostLevel = 0;

export function getWinterFrostLevel(): number {
  return frostLevel;
}

export function setWinterFrostLevel(next: number): void {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(next) ? next : 0));
  if (Math.abs(clamped - frostLevel) < 0.004 && clamped !== 0 && clamped !== 1) return;
  if (clamped === frostLevel) return;
  frostLevel = clamped;
  for (const listener of frostListeners) listener(frostLevel);
}

export function subscribeWinterFrostLevel(listener: (level: number) => void): () => void {
  frostListeners.add(listener);
  return () => {
    frostListeners.delete(listener);
  };
}

function readInitialEnabled(): boolean {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === '0') return false;
    if (stored === '1') return true;
  } catch {
    // Ignore storage failures in restricted contexts.
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return true;
}

let enabledState: boolean | null = null;

function getSnapshot(): boolean {
  if (enabledState === null) {
    enabledState = readInitialEnabled();
  }
  return enabledState;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setWinterAtmosphereEnabled(next: boolean): void {
  enabledState = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
  } catch {
    // Ignore storage failures.
  }
  for (const listener of listeners) listener();
}

export function useWinterAtmosphere() {
  const enabled = useSyncExternalStore(subscribe, getSnapshot, () => true);
  const toggle = useCallback(() => {
    setWinterAtmosphereEnabled(!getSnapshot());
  }, []);
  return { enabled, toggle };
}

/** Read a registered theme CSS custom property directly for canvas rendering. */
export function readThemeTokenColor(cssVar: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'currentColor';
  return (
    getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim() || 'currentColor'
  );
}

export function isDarkAppearance(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('dark');
}
