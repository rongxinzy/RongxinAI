import { flushSync } from 'react-dom';

interface StageViewTransitionOptions {
  /** Optional element resolver to receive programmatic focus after the transition finishes. */
  focusTarget?: () => HTMLElement | null;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (callback: () => void) => {
    ready: Promise<void>;
    updateCallbackDone?: Promise<void>;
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
 *
 * Returns a promise that resolves once `updateDom` has executed, so callers that
 * depend on the committed state (e.g., replacing a temp session after IPC start)
 * can await it without racing against `document.startViewTransition`'s async callback.
 */
export function runStageViewTransition(
  updateDom: () => void,
  options?: StageViewTransitionOptions,
): Promise<void> {
  const doc = typeof document !== 'undefined' ? (document as DocumentWithViewTransition) : null;
  if (!doc || typeof doc.startViewTransition !== 'function' || prefersReducedMotion()) {
    updateDom();
    applyFocus(options?.focusTarget);
    return Promise.resolve();
  }

  let domUpdated = false;
  let resolveUpdate!: () => void;
  const updateDone = new Promise<void>(resolve => {
    resolveUpdate = resolve;
  });

  const commitOnce = (sync: boolean) => {
    if (domUpdated) return;
    domUpdated = true;
    try {
      if (sync) {
        flushSync(updateDom);
      } else {
        updateDom();
      }
    } finally {
      resolveUpdate();
    }
  };

  try {
    const transition = doc.startViewTransition(() => {
      commitOnce(true);
    });
    // Prevent unhandled rejections if a rapid subsequent transition aborts this one.
    transition.ready.catch(() => {});
    transition.updateCallbackDone
      ?.catch(() => {})
      .finally(() => {
        commitOnce(false);
      });
    transition.finished
      .catch(() => {})
      .finally(() => {
        commitOnce(false);
        applyFocus(options?.focusTarget);
      });
  } catch {
    commitOnce(false);
    applyFocus(options?.focusTarget);
  }

  return updateDone;
}
