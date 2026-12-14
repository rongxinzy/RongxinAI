import { addAbortListener } from 'node:events';
import http from 'node:http';

import {
  getLocalHttpIdleFetch,
  PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS,
} from './agentEngine/piHttpIdleTimeout';

const GATEWAY_HOST = '127.0.0.1';
const DEFAULT_GATEWAY_PORT = 8080;
const GATEWAY_PATH_PREFIX = '/v1/';
const MAX_REQUEST_BODY_BYTES = 50 * 1024 * 1024;
const LLAMA_CPP_EXCEEDED_PATTERN = /context size has been exceeded/i;
const PI_LLAMA_CPP_OVERFLOW_PATTERN = /exceeds the available context size/i;
const PI_LLAMA_CPP_OVERFLOW_HINT = 'exceeds the available context size';

export type LlamaCppGatewayModelLease = {
  baseUrl: string;
  release: () => void;
};

export type LlamaCppModelGatewayOptions = {
  acquireModel: (modelName: string, signal?: AbortSignal) => Promise<LlamaCppGatewayModelLease>;
  listModels: () => Array<{ id: string; owned_by?: string }>;
  shutdownSignal: AbortSignal;
};

export type LlamaCppModelGateway = {
  baseUrl: () => string | null;
  isChanging: () => boolean;
  start: (port: number) => Promise<void>;
  stop: () => Promise<void>;
};

export function resolveLlamaCppGatewayPort(port?: string): number {
  return Number.parseInt(port ?? '', 10) || DEFAULT_GATEWAY_PORT;
}

/**
 * Loopback-only model gateway in front of the llama-server router: on-demand
 * model loading, in-flight leases and the loaded-only /v1/models listing.
 * LAN access is served by the bundled model gateway instead; this listener
 * always binds 127.0.0.1 and never authenticates.
 */
export function createLlamaCppModelGateway(
  options: LlamaCppModelGatewayOptions,
): LlamaCppModelGateway {
  let server: http.Server | null = null;
  let boundPort: number | null = null;
  let configuredPort: number | null = null;
  let pending: Promise<void> | undefined;
  const { shutdownSignal } = options;

  const changeListener = (change: () => Promise<void>): Promise<void> => {
    const operation = Promise.resolve(pending)
      .catch(() => {})
      .then(change)
      .finally(() => {
        if (pending === operation) pending = undefined;
      });
    pending = operation;
    return operation;
  };

  const closeListener = async (): Promise<void> => {
    const current = server;
    if (!current) return;
    server = null;
    boundPort = null;
    configuredPort = null;
    const closed = new Promise<void>((resolve, reject) => {
      current.close(error => (error ? reject(error) : resolve()));
    });
    using _shutdown = addAbortListener(shutdownSignal, () => current.closeAllConnections());
    await closed;
  };

  return {
    baseUrl: () => (boundPort ? `http://${GATEWAY_HOST}:${boundPort}/v1` : null),
    isChanging: () => pending !== undefined,
    start: port =>
      changeListener(async () => {
        shutdownSignal.throwIfAborted();
        if (configuredPort === port) return;
        await closeListener();
        shutdownSignal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          const nextServer = http.createServer((request, response) => {
            void handleGatewayRequest(request, response, options).catch(error => {
              if (response.destroyed || response.writableEnded) return;
              if (response.headersSent) {
                // A truncated stream must fail at the client so it can detect the missing output.
                response.destroy();
                return;
              }
              const message =
                error instanceof Error ? error.message : 'Local model gateway failed.';
              writeJsonError(response, 502, message);
            });
          });
          nextServer.requestTimeout = PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS;
          nextServer.headersTimeout = PI_EMBEDDED_HTTP_IDLE_TIMEOUT_MS;
          nextServer.timeout = 0;
          nextServer.once('error', reject);
          nextServer.listen(port, GATEWAY_HOST, () => {
            const address = nextServer.address();
            if (!address || typeof address === 'string') {
              nextServer.close();
              reject(new Error('Local model gateway did not expose a TCP port.'));
              return;
            }
            nextServer.on('error', error => {
              console.warn('[LlamaCppGateway] local model gateway server error:', error);
            });
            server = nextServer;
            boundPort = address.port;
            configuredPort = port;
            console.log(
              `[LlamaCppGateway] local model gateway started on ${GATEWAY_HOST}:${boundPort}`,
            );
            resolve();
          });
        });
        if (shutdownSignal.aborted) {
          await closeListener();
          shutdownSignal.throwIfAborted();
        }
      }),
    stop: () => changeListener(closeListener),
  };
}

async function handleGatewayRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  options: LlamaCppModelGatewayOptions,
): Promise<void> {
  if (!request.url?.startsWith(GATEWAY_PATH_PREFIX)) {
    writeJsonError(response, 404, 'Route not found.');
    return;
  }
  if (request.method === 'GET' && request.url === '/v1/models') {
    writeJson(response, 200, { object: 'list', data: options.listModels().map(toOpenAiModel) });
    return;
  }
  if (request.method !== 'POST' || !request.url.startsWith('/v1/chat/completions')) {
    writeJsonError(response, 404, 'Only model-aware OpenAI chat completion routes are available.');
    return;
  }

  const controller = new AbortController();
  const abort = () => {
    if (!controller.signal.aborted) controller.abort();
  };
  const onResponseClose = () => {
    if (!response.writableFinished) abort();
  };
  request.once('aborted', abort);
  response.once('close', onResponseClose);
  const isClientGone = () =>
    controller.signal.aborted ||
    (!request.complete && request.destroyed) ||
    response.destroyed ||
    response.closed ||
    Boolean(request.socket?.destroyed);

  try {
    const body = await readRequestBody(request);
    if (isClientGone()) return;
    const modelName = getModelName(body);
    if (!modelName) {
      writeJsonError(response, 400, 'A local model name is required.');
      return;
    }

    const lease = await options.acquireModel(modelName, controller.signal);
    try {
      if (isClientGone()) return;
      await forwardRequest(request, response, lease.baseUrl, body, controller.signal);
    } finally {
      lease.release();
    }
  } finally {
    request.removeListener('aborted', abort);
    response.removeListener('close', onResponseClose);
  }
}

function toOpenAiModel(model: { id: string; owned_by?: string }): Record<string, string> {
  return { id: model.id, object: 'model', owned_by: model.owned_by ?? 'zhiyuan-agent' };
}

function writeWithBackpressure(
  response: http.ServerResponse,
  chunk: string | Buffer,
  signal: AbortSignal,
): Promise<boolean> {
  if (response.writableEnded || response.destroyed || signal.aborted) {
    return Promise.resolve(false);
  }
  if (response.write(chunk)) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>(resolve => {
    const cleanup = () => {
      response.removeListener('drain', onDrain);
      response.removeListener('close', onStop);
      response.removeListener('error', onStop);
      signal.removeEventListener('abort', onStop);
    };
    const onDrain = () => {
      cleanup();
      resolve(!response.writableEnded && !response.destroyed && !signal.aborted);
    };
    const onStop = () => {
      cleanup();
      resolve(false);
    };
    response.once('drain', onDrain);
    response.once('close', onStop);
    response.once('error', onStop);
    signal.addEventListener('abort', onStop, { once: true });
  });
}

async function forwardRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  upstreamBaseUrl: string,
  body: Buffer,
  signal: AbortSignal,
): Promise<void> {
  const localFetch = getLocalHttpIdleFetch();
  const upstreamResponse = await localFetch(`${upstreamBaseUrl}${request.url ?? ''}`, {
    method: request.method,
    headers: copyRequestHeaders(request.headers),
    body: body.length > 0 ? new Uint8Array(body) : undefined,
    signal,
  });
  if (!upstreamResponse.ok) {
    const errorText = await upstreamResponse.text();
    if (response.destroyed || response.writableEnded || signal.aborted) return;
    const normalized = normalizeLlamaCppOverflowBody(errorText);
    const isLlamaOverflow = normalized !== errorText;
    response.statusCode =
      isLlamaOverflow && upstreamResponse.status >= 500 ? 400 : upstreamResponse.status;
    upstreamResponse.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (
        lower === 'transfer-encoding' ||
        (isLlamaOverflow && (lower === 'content-length' || lower === 'content-encoding'))
      ) {
        return;
      }
      response.setHeader(key, value);
    });
    response.end(normalized);
    return;
  }
  if (response.destroyed || response.writableEnded || signal.aborted) {
    await upstreamResponse.body?.cancel().catch((): undefined => undefined);
    return;
  }
  response.statusCode = upstreamResponse.status;
  const isSse =
    upstreamResponse.headers.get('content-type')?.includes('text/event-stream') ?? false;
  upstreamResponse.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === 'transfer-encoding' || (isSse && lower === 'content-length')) return;
    response.setHeader(key, value);
  });
  if (!upstreamResponse.body) {
    response.end();
    return;
  }
  const reader = upstreamResponse.body.getReader();
  const decoder = isSse ? new TextDecoder() : null;
  let sseBuffer = '';
  const canWrite = () => !response.writableEnded && !response.destroyed && !signal.aborted;
  const flushCompleteSseLines = async (chunkText: string): Promise<boolean> => {
    sseBuffer += chunkText;
    const lastNewline = sseBuffer.lastIndexOf('\n');
    if (lastNewline < 0) return canWrite();
    const complete = sseBuffer.slice(0, lastNewline + 1);
    sseBuffer = sseBuffer.slice(lastNewline + 1);
    const output = complete
      .split(/(?<=\n)/u)
      .map(normalizeLlamaCppSseLine)
      .join('');
    if (output && canWrite()) {
      return await writeWithBackpressure(response, output, signal);
    }
    return canWrite();
  };
  try {
    while (canWrite()) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!canWrite()) break;
      if (decoder) {
        const text = decoder.decode(value, { stream: true });
        if (text && !(await flushCompleteSseLines(text))) break;
      } else if (!(await writeWithBackpressure(response, Buffer.from(value), signal))) {
        break;
      }
    }
    if (decoder && canWrite()) {
      const trailing = decoder.decode();
      if (trailing) {
        await flushCompleteSseLines(trailing);
      }
      if (sseBuffer && canWrite()) {
        await writeWithBackpressure(response, normalizeLlamaCppSseLine(sseBuffer), signal);
      }
    }
    if (canWrite()) {
      response.end();
    }
  } finally {
    await reader.cancel().catch((): undefined => undefined);
  }
}

export function normalizeLlamaCppOverflowMessage(message: string): string {
  if (!LLAMA_CPP_EXCEEDED_PATTERN.test(message) || PI_LLAMA_CPP_OVERFLOW_PATTERN.test(message)) {
    return message;
  }
  return `${message} (${PI_LLAMA_CPP_OVERFLOW_HINT})`;
}

function tryNormalizeStructuredErrorJson(text: string): { parsed: boolean; text: string } {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as { error?: unknown; choices?: unknown; message?: unknown };
      if (record.error && typeof record.error === 'object' && !Array.isArray(record.error)) {
        const errObj = record.error as { message?: unknown };
        if (typeof errObj.message === 'string') {
          const next = normalizeLlamaCppOverflowMessage(errObj.message);
          if (next !== errObj.message) {
            errObj.message = next;
            return { parsed: true, text: JSON.stringify(record) };
          }
          return { parsed: true, text };
        }
      }
      if (typeof record.error === 'string') {
        const next = normalizeLlamaCppOverflowMessage(record.error);
        if (next !== record.error) {
          record.error = next;
          return { parsed: true, text: JSON.stringify(record) };
        }
        return { parsed: true, text };
      }
      if (record.choices === undefined && typeof record.message === 'string') {
        const next = normalizeLlamaCppOverflowMessage(record.message);
        if (next !== record.message) {
          record.message = next;
          return { parsed: true, text: JSON.stringify(record) };
        }
      }
    }
    return { parsed: true, text };
  } catch {
    return { parsed: false, text };
  }
}

export function normalizeLlamaCppOverflowBody(bodyText: string): string {
  if (!LLAMA_CPP_EXCEEDED_PATTERN.test(bodyText) || PI_LLAMA_CPP_OVERFLOW_PATTERN.test(bodyText)) {
    return bodyText;
  }
  const structured = tryNormalizeStructuredErrorJson(bodyText);
  if (structured.parsed) {
    return structured.text;
  }
  return normalizeLlamaCppOverflowMessage(bodyText);
}

function normalizeLlamaCppSseLine(line: string): string {
  if (!LLAMA_CPP_EXCEEDED_PATTERN.test(line) || PI_LLAMA_CPP_OVERFLOW_PATTERN.test(line)) {
    return line;
  }
  const suffix = line.endsWith('\r\n')
    ? '\r\n'
    : line.endsWith('\n')
      ? '\n'
      : line.endsWith('\r')
        ? '\r'
        : '';
  const body = suffix ? line.slice(0, -suffix.length) : line;
  if (!body.startsWith('data:')) {
    return line;
  }
  const afterColon = body.slice(5);
  const payload = afterColon.trimStart();
  if (!payload || payload === '[DONE]') {
    return line;
  }
  const structured = tryNormalizeStructuredErrorJson(payload);
  if (!structured.parsed || structured.text === payload) {
    return line;
  }
  const leadingSpace = afterColon.slice(0, afterColon.length - payload.length);
  return `data:${leadingSpace}${structured.text}${suffix}`;
}

function copyRequestHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).flatMap(([key, value]) => {
      if (key === 'host' || key === 'content-length' || value === undefined) return [];
      return [[key, Array.isArray(value) ? value.join(', ') : value]];
    }),
  );
}

async function readRequestBody(request: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_REQUEST_BODY_BYTES) {
      throw new Error('Local model request body exceeds the allowed size.');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function getModelName(body: Buffer): string {
  try {
    const parsed = JSON.parse(body.toString('utf8')) as { model?: unknown };
    return typeof parsed.model === 'string' ? parsed.model.trim() : '';
  } catch {
    return '';
  }
}

function writeJson(response: http.ServerResponse, status: number, body: unknown): void {
  if (response.writableEnded) return;
  response.statusCode = status;
  response.setHeader('content-type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(body));
}

function writeJsonError(response: http.ServerResponse, status: number, message: string): void {
  writeJson(response, status, { error: { message } });
}
