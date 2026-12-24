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
const SMALL_JSON_FALLBACK_MAX_BYTES = 64 * 1024;
const MAX_ESCAPED_MODEL_FIELD_BYTES = 8 * 1024;
const GATEWAY_REBIND_FORCE_CLOSE_TIMEOUT_MS = 2_000;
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

  const closeListener = async (closeOptions?: { forceAfterMs?: number }): Promise<void> => {
    const current = server;
    if (!current) return;
    server = null;
    boundPort = null;
    configuredPort = null;
    const closed = new Promise<void>((resolve, reject) => {
      current.close(error => (error ? reject(error) : resolve()));
    });
    // Drop idle keep-alive sockets immediately so port rebinds and stops do not hang on pooled connections.
    current.closeIdleConnections();
    if (shutdownSignal.aborted) {
      current.closeAllConnections();
    }
    const forceAfterMs = closeOptions?.forceAfterMs;
    const forceTimer =
      forceAfterMs && forceAfterMs > 0
        ? setTimeout(() => current.closeAllConnections(), forceAfterMs)
        : null;
    forceTimer?.unref();
    using _shutdown = addAbortListener(shutdownSignal, () => current.closeAllConnections());
    try {
      await closed;
    } finally {
      if (forceTimer) clearTimeout(forceTimer);
    }
  };

  return {
    baseUrl: () => (boundPort ? `http://${GATEWAY_HOST}:${boundPort}/v1` : null),
    isChanging: () => pending !== undefined,
    start: port =>
      changeListener(async () => {
        shutdownSignal.throwIfAborted();
        if (configuredPort === port) return;
        await closeListener({ forceAfterMs: GATEWAY_REBIND_FORCE_CLOSE_TIMEOUT_MS });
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
          await closeListener({ forceAfterMs: GATEWAY_REBIND_FORCE_CLOSE_TIMEOUT_MS });
          shutdownSignal.throwIfAborted();
        }
      }),
    stop: () =>
      changeListener(() => closeListener({ forceAfterMs: GATEWAY_REBIND_FORCE_CLOSE_TIMEOUT_MS })),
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
  chunk: string | Uint8Array,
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
    body:
      body.length > 0
        ? body.buffer instanceof ArrayBuffer
          ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
          : new Uint8Array(body)
        : undefined,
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
      } else if (!(await writeWithBackpressure(response, value, signal))) {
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
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size);
}

/**
 * Extracts the top-level `"model"` string from a JSON request body without
 * allocating a full UTF-8 string or running JSON.parse on multi-MB payloads.
 * Uses native `Buffer.indexOf` to skip huge string values (e.g. base64 images).
 */
export function extractTopLevelJsonModelName(body: Buffer): string {
  const scanned = scanTopLevelJsonModelName(body);
  if (scanned !== null) return scanned;
  if (body.length > SMALL_JSON_FALLBACK_MAX_BYTES) return '';
  try {
    const parsed = JSON.parse(body.toString('utf8')) as { model?: unknown };
    return typeof parsed?.model === 'string' ? parsed.model.trim() : '';
  } catch {
    return '';
  }
}

function getModelName(body: Buffer): string {
  return extractTopLevelJsonModelName(body);
}

function skipJsonWhitespace(buf: Buffer, index: number): number {
  let i = index;
  while (i < buf.length) {
    const b = buf[i];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
      i += 1;
    } else {
      break;
    }
  }
  return i;
}

function findJsonStringEnd(buf: Buffer, startQuote: number): number {
  let searchFrom = startQuote + 1;
  while (searchFrom < buf.length) {
    const quote = buf.indexOf(0x22, searchFrom);
    if (quote === -1) return -1;
    let backslashes = 0;
    let k = quote - 1;
    while (k > startQuote && buf[k] === 0x5c) {
      backslashes += 1;
      k -= 1;
    }
    if ((backslashes & 1) === 0) return quote;
    searchFrom = quote + 1;
  }
  return -1;
}

function decodeJsonString(buf: Buffer, startQuote: number, endQuote: number): string | null {
  const backslash = buf.indexOf(0x5c, startQuote + 1);
  if (backslash === -1 || backslash >= endQuote) {
    for (let i = startQuote + 1; i < endQuote; i += 1) {
      if (buf[i] < 0x20) return null;
    }
    return buf.toString('utf8', startQuote + 1, endQuote);
  }
  if (endQuote - startQuote > MAX_ESCAPED_MODEL_FIELD_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(buf.toString('utf8', startQuote, endQuote + 1));
    return typeof parsed === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

function isTopLevelModelKey(buf: Buffer, startQuote: number, endQuote: number): boolean {
  if (
    endQuote - startQuote === 6 &&
    buf[startQuote + 1] === 0x6d &&
    buf[startQuote + 2] === 0x6f &&
    buf[startQuote + 3] === 0x64 &&
    buf[startQuote + 4] === 0x65 &&
    buf[startQuote + 5] === 0x6c
  ) {
    return true;
  }
  if (endQuote - startQuote <= 64) {
    const backslash = buf.indexOf(0x5c, startQuote + 1);
    if (backslash !== -1 && backslash < endQuote) {
      return decodeJsonString(buf, startQuote, endQuote) === 'model';
    }
  }
  return false;
}

function skipJsonValue(buf: Buffer, index: number): number {
  let i = skipJsonWhitespace(buf, index);
  const len = buf.length;
  if (i >= len) return -1;
  const first = buf[i];
  if (first === 0x22) {
    const end = findJsonStringEnd(buf, i);
    return end === -1 ? -1 : end + 1;
  }
  if (first === 0x7b || first === 0x5b) {
    let depth = 1;
    i += 1;
    while (i < len && depth > 0) {
      const b = buf[i];
      if (b === 0x22) {
        const end = findJsonStringEnd(buf, i);
        if (end === -1) return -1;
        i = end + 1;
        continue;
      }
      if (b === 0x7b || b === 0x5b) {
        depth += 1;
      } else if (b === 0x7d || b === 0x5d) {
        depth -= 1;
      }
      i += 1;
    }
    return depth === 0 ? i : -1;
  }
  while (i < len) {
    const b = buf[i];
    if (
      b === 0x2c ||
      b === 0x7d ||
      b === 0x5d ||
      b === 0x20 ||
      b === 0x09 ||
      b === 0x0a ||
      b === 0x0d
    ) {
      break;
    }
    i += 1;
  }
  return i;
}

function scanTopLevelJsonModelName(buf: Buffer): string | null {
  let i = 0;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    i = 3;
  }
  i = skipJsonWhitespace(buf, i);
  if (i >= buf.length || buf[i] !== 0x7b) return null;
  i = skipJsonWhitespace(buf, i + 1);
  if (i >= buf.length) return null;
  if (buf[i] === 0x7d) return '';

  while (i < buf.length) {
    i = skipJsonWhitespace(buf, i);
    if (i >= buf.length || buf[i] !== 0x22) return null;
    const keyEnd = findJsonStringEnd(buf, i);
    if (keyEnd === -1) return null;
    const isModel = isTopLevelModelKey(buf, i, keyEnd);
    i = skipJsonWhitespace(buf, keyEnd + 1);
    if (i >= buf.length || buf[i] !== 0x3a) return null;
    i = skipJsonWhitespace(buf, i + 1);
    if (i >= buf.length) return null;

    if (isModel && buf[i] === 0x22) {
      const valueEnd = findJsonStringEnd(buf, i);
      if (valueEnd === -1) return null;
      const decoded = decodeJsonString(buf, i, valueEnd);
      if (decoded === null) return null;
      return decoded.trim();
    }

    i = skipJsonValue(buf, i);
    if (i === -1) return null;
    i = skipJsonWhitespace(buf, i);
    if (i >= buf.length) return null;
    if (buf[i] === 0x2c) {
      i += 1;
      continue;
    }
    if (buf[i] === 0x7d) return '';
    return null;
  }
  return null;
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
