import { beforeEach, expect, test, vi } from 'vitest';
import { Agent, fetch as undiciFetch, setGlobalDispatcher } from 'undici';
import {
  applyPiEmbeddedHttpIdleTimeout,
  createLocalHttpIdleFetch,
  notifyPiHttpSystemResume,
  onPiHttpSystemResume,
  PI_DEFAULT_HTTP_IDLE_TIMEOUT_MS,
  PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS,
} from './piHttpIdleTimeout';
import { isLoopbackBaseUrl } from './piMagpiePiModel';

const hoisted = vi.hoisted(() => ({
  mockAgentInstances: [] as Array<{ options: unknown }>,
  mockUndiciFetch: vi.fn(async () => new Response('ok', { status: 200 })),
  mockSetGlobalDispatcher: vi.fn(),
}));

vi.mock('undici', () => ({
  Agent: vi.fn(function (this: { options: unknown; on: () => void }, options: unknown) {
    this.options = options;
    this.on = vi.fn();
    hoisted.mockAgentInstances.push(this);
  }),
  fetch: hoisted.mockUndiciFetch,
  setGlobalDispatcher: hoisted.mockSetGlobalDispatcher,
}));

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.mockAgentInstances.length = 0;
});

test('raises settingsManager idle timeout to 600s only for local models without touching global dispatcher', () => {
  const setHttpIdleTimeoutMs = vi.fn();

  expect(applyPiEmbeddedHttpIdleTimeout({ setHttpIdleTimeoutMs }, { isLocal: true })).toBe(true);
  expect(setHttpIdleTimeoutMs).toHaveBeenCalledWith(PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS);
  expect(setGlobalDispatcher).not.toHaveBeenCalled();

  expect(applyPiEmbeddedHttpIdleTimeout({ setHttpIdleTimeoutMs }, { isLocal: false })).toBe(false);
  expect(setHttpIdleTimeoutMs).toHaveBeenLastCalledWith(PI_DEFAULT_HTTP_IDLE_TIMEOUT_MS);

  expect(applyPiEmbeddedHttpIdleTimeout({ setHttpIdleTimeoutMs })).toBe(false);
  expect(setHttpIdleTimeoutMs).toHaveBeenLastCalledWith(PI_DEFAULT_HTTP_IDLE_TIMEOUT_MS);
  expect(setGlobalDispatcher).not.toHaveBeenCalled();
});

test('createLocalHttpIdleFetch attaches a scoped 600s undici Agent dispatcher without global side effects', async () => {
  const localFetch = createLocalHttpIdleFetch();

  expect(Agent).toHaveBeenCalledWith({
    bodyTimeout: PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS,
    headersTimeout: PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS,
  });
  expect(setGlobalDispatcher).not.toHaveBeenCalled();

  await localFetch('http://127.0.0.1:8080/v1/chat/completions', { method: 'POST' });

  expect(undiciFetch).toHaveBeenCalledWith(
    'http://127.0.0.1:8080/v1/chat/completions',
    expect.objectContaining({
      method: 'POST',
      dispatcher: hoisted.mockAgentInstances[0],
    }),
  );
  expect(setGlobalDispatcher).not.toHaveBeenCalled();
});

test('isLoopbackBaseUrl distinguishes local loopback endpoints from remote cloud URLs', () => {
  expect(isLoopbackBaseUrl('http://127.0.0.1:11434/v1')).toBe(true);
  expect(isLoopbackBaseUrl('http://localhost:8080/v1')).toBe(true);
  expect(isLoopbackBaseUrl('http://[::1]:8080/v1')).toBe(true);
  expect(isLoopbackBaseUrl('https://open.bigmodel.cn/api/paas/v4')).toBe(false);
  expect(isLoopbackBaseUrl('https://api.openai.com/v1')).toBe(false);
  expect(isLoopbackBaseUrl(undefined)).toBe(false);
  expect(isLoopbackBaseUrl('not-a-url')).toBe(false);
});

test('notifyPiHttpSystemResume aborts in-flight HTTP and active SSE streams and notifies listeners', async () => {
  const capturedSignals: Array<AbortSignal | undefined> = [];
  hoisted.mockUndiciFetch.mockImplementationOnce(
    (_input: unknown, init?: { signal?: AbortSignal }) => {
      capturedSignals.push(init?.signal);
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    },
  );
  hoisted.mockUndiciFetch.mockImplementationOnce(
    async (_input: unknown, init?: { signal?: AbortSignal }) => {
      capturedSignals.push(init?.signal);
      return new Response('data: chunk\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  );

  const listener = vi.fn();
  const unsubscribe = onPiHttpSystemResume(listener);
  const localFetch = createLocalHttpIdleFetch();

  const pendingReq = localFetch('http://127.0.0.1:8080/v1/chat/completions', { method: 'POST' });
  await localFetch('http://127.0.0.1:8080/v1/chat/completions', { method: 'POST' });

  expect(capturedSignals).toHaveLength(2);
  expect(capturedSignals[0]?.aborted).toBe(false);
  expect(capturedSignals[1]?.aborted).toBe(false);

  const abortedCount = notifyPiHttpSystemResume();
  expect(abortedCount).toBe(2);
  expect(capturedSignals[0]?.aborted).toBe(true);
  expect(capturedSignals[1]?.aborted).toBe(true);
  expect(listener).toHaveBeenCalledTimes(1);
  await expect(pendingReq).rejects.toThrow('Connection interrupted by system resume');

  unsubscribe();
  expect(notifyPiHttpSystemResume()).toBe(0);
  expect(listener).toHaveBeenCalledTimes(1);
});
