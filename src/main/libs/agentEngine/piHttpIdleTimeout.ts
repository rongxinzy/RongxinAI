import { EventEmitter } from 'node:events';
import { Agent, fetch as undiciFetch } from 'undici';

/**
 * HTTP idle ceiling for local inference on the embedded Pi runtime. Local
 * inference servers emit nothing during prompt evaluation, so undici's 300s
 * default bodyTimeout and the Pi SDK's 300s default request timeout would both
 * cut healthy long turns early.
 */
export const PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS = 600_000;

/** Pi SDK default HTTP idle timeout (300s), preserved for remote cloud models. */
export const PI_DEFAULT_HTTP_IDLE_TIMEOUT_MS = 300_000;

/** Structural subset of the Pi SDK SettingsManager used here. */
export interface PiHttpIdleTimeoutSettingsManager {
  setHttpIdleTimeoutMs?(timeoutMs: number): void;
}

let cachedLocalDispatcher: Agent | null = null;

function createLocalIdleDispatcher(): Agent {
  const dispatcher = new Agent({
    bodyTimeout: PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS,
    headersTimeout: PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS,
  });
  if (
    dispatcher instanceof EventEmitter ||
    typeof (dispatcher as { on?: unknown }).on === 'function'
  ) {
    (dispatcher as unknown as EventEmitter).on('error', () => {});
  }
  return dispatcher;
}

/**
 * Creates a fetch implementation backed by a scoped undici Agent with the 600s
 * local-inference idle timeout. Never mutates undici's process-wide global
 * dispatcher so remote cloud models and unrelated requests remain unaffected.
 */
export function createLocalHttpIdleFetch(): typeof fetch {
  const dispatcher = createLocalIdleDispatcher();
  return (input, init) =>
    undiciFetch(
      input as Parameters<typeof undiciFetch>[0],
      {
        ...(init as Parameters<typeof undiciFetch>[1]),
        dispatcher,
      } as Parameters<typeof undiciFetch>[1],
    ) as unknown as Promise<Response>;
}

/** Shared scoped fetch for local inference models. */
export function getLocalHttpIdleFetch(): typeof fetch {
  cachedLocalDispatcher ??= createLocalIdleDispatcher();
  const dispatcher = cachedLocalDispatcher;
  return (input, init) =>
    undiciFetch(
      input as Parameters<typeof undiciFetch>[0],
      {
        ...(init as Parameters<typeof undiciFetch>[1]),
        dispatcher,
      } as Parameters<typeof undiciFetch>[1],
    ) as unknown as Promise<Response>;
}

/**
 * Configure Pi SettingsManager's per-request HTTP idle timeout: 600s for local
 * inference models and Pi's 300s default for remote cloud models.
 *
 * Returns true when the local 600s timeout was applied.
 */
export function applyPiEmbeddedHttpIdleTimeout(
  settingsManager: PiHttpIdleTimeoutSettingsManager | null,
  options?: { isLocal?: boolean },
): boolean {
  const isLocal = options?.isLocal === true;
  const timeoutMs = isLocal ? PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS : PI_DEFAULT_HTTP_IDLE_TIMEOUT_MS;
  settingsManager?.setHttpIdleTimeoutMs?.(timeoutMs);
  if (isLocal) {
    console.log(
      `[PiRuntime] raised the embedded HTTP idle timeout to ${PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS / 1000}s for local model`,
    );
  }
  return isLocal;
}
