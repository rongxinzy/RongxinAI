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
const activeResumeAbortControllers = new Set<AbortController>();
const systemResumeListeners = new Set<() => void>();

/**
 * Subscribe an HTTP/SSE idle guard to OS wake-up notifications from
 * `powerMonitor.on('resume')`. Returns an unsubscribe callback.
 */
export function onPiHttpSystemResume(listener: () => void): () => void {
  systemResumeListeners.add(listener);
  return () => {
    systemResumeListeners.delete(listener);
  };
}

/**
 * Called on OS resume (`powerMonitor.on('resume')`) to abort stalled in-flight
 * HTTP/SSE requests immediately instead of waiting 300-600s for TCP/idle
 * timeouts, letting Pi's native retry reconnect right away.
 */
export function notifyPiHttpSystemResume(): number {
  const controllers = [...activeResumeAbortControllers];
  activeResumeAbortControllers.clear();
  const reason = new Error('Connection interrupted by system resume');
  for (const controller of controllers) {
    if (!controller.signal.aborted) {
      controller.abort(reason);
    }
  }
  for (const listener of [...systemResumeListeners]) {
    try {
      listener();
    } catch (error) {
      console.warn('[PiRuntime] HTTP resume listener failed:', error);
    }
  }
  if (controllers.length > 0) {
    console.log(
      `[PiRuntime] system resume detected; aborted ${controllers.length} in-flight HTTP/SSE stream(s) for immediate retry`,
    );
  }
  return controllers.length;
}

function wrapTrackedSseResponse(response: Response, onDone: () => void): Response {
  const upstreamBody = response.body;
  if (!upstreamBody) {
    onDone();
    return response;
  }
  const reader = upstreamBody.getReader();
  const trackedBody = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            onDone();
            controller.close();
            return;
          }
          controller.enqueue(value);
        } catch (error) {
          onDone();
          controller.error(error);
        }
      },
      async cancel(reason) {
        onDone();
        await reader.cancel(reason).catch((): undefined => undefined);
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(trackedBody, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function createResumeGuardedFetch(dispatcher: Agent): typeof fetch {
  return async (input, init) => {
    const resumeController = new AbortController();
    activeResumeAbortControllers.add(resumeController);

    const callerSignal = init?.signal ?? undefined;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      activeResumeAbortControllers.delete(resumeController);
      callerSignal?.removeEventListener('abort', cleanup);
      resumeController.signal.removeEventListener('abort', cleanup);
    };
    resumeController.signal.addEventListener('abort', cleanup, { once: true });
    if (callerSignal) {
      if (callerSignal.aborted) {
        cleanup();
      } else {
        callerSignal.addEventListener('abort', cleanup, { once: true });
      }
    }

    const signal = callerSignal
      ? AbortSignal.any([callerSignal, resumeController.signal])
      : resumeController.signal;

    let keepTrackedForSse = false;
    try {
      const response = (await undiciFetch(
        input as Parameters<typeof undiciFetch>[0],
        {
          ...(init as Parameters<typeof undiciFetch>[1]),
          signal,
          dispatcher,
        } as Parameters<typeof undiciFetch>[1],
      )) as unknown as Response;
      const contentType = response?.headers?.get?.('content-type') ?? '';
      const isSseWithBody =
        contentType.toLowerCase().includes('text/event-stream') &&
        !signal.aborted &&
        Boolean(response?.body);
      if (isSseWithBody) {
        keepTrackedForSse = true;
        return wrapTrackedSseResponse(response, cleanup);
      }
      return response;
    } finally {
      if (!keepTrackedForSse) {
        cleanup();
      }
    }
  };
}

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
 * local-inference idle timeout and OS-resume abort wiring. Never mutates
 * undici's process-wide global dispatcher so remote cloud models and unrelated
 * requests remain unaffected.
 */
export function createLocalHttpIdleFetch(): typeof fetch {
  const dispatcher = createLocalIdleDispatcher();
  return createResumeGuardedFetch(dispatcher);
}

/** Shared scoped fetch for local inference models. */
export function getLocalHttpIdleFetch(): typeof fetch {
  cachedLocalDispatcher ??= createLocalIdleDispatcher();
  return createResumeGuardedFetch(cachedLocalDispatcher);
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
