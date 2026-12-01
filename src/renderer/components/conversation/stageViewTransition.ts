import { flushSync } from 'react-dom';

interface StageViewTransitionOptions {
  /** Optional element resolver to receive programmatic focus after the transition finishes. */
  focusTarget?: () => HTMLElement | null;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (callback: () => void) => {
    ready: Promise<void>;
    finished: Promise<void>;
  };
};

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function applyFocus(focusTarget?: () => HTMLElement | null): void {
  const target = focusTarget?.();
  if (target && typeof target.focus === 'function') {
    target.focus({ preventScroll: true });
  }
}

/**
 * Runs a same-document View Transition for Home <-> Session stage choreography.
 * Falls back cleanly when the API is unavailable or when reduced motion is enabled,
 * and routes programmatic focus after the transition completes.
 */
export function runStageViewTransition(
  updateDom: () => void,
  options?: StageViewTransitionOptions,
): void {
  const doc = typeof document !== 'undefined' ? (document as DocumentWithViewTransition) : null;
  if (!doc || typeof doc.startViewTransition !== 'function' || prefersReducedMotion()) {
    updateDom();
    applyFocus(options?.focusTarget);
    return;
  }

  try {
    const transition = doc.startViewTransition(() => {
      flushSync(updateDom);
    });
    // Prevent unhandled rejections if a rapid subsequent transition aborts this one.
    transition.ready.catch(() => {});
    transition.finished
      .catch(() => {})
      .finally(() => {
        applyFocus(options?.focusTarget);
      });
  } catch {
    updateDom();
    applyFocus(options?.focusTarget);
  }
}
