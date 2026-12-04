import { useCallback, useSyncExternalStore } from 'react';

const STORAGE_KEY = 'zhiyuan:winter-atmosphere-enabled';
const listeners = new Set<() => void>();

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

export function setWinterAtmosphereEnabled(next: boolean): void {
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
