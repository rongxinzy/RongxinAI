import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline } from 'node:stream/promises';
import { COMMUNITY_FREE_MAGPIE_PROVIDER_ID } from '../../shared/magpie/constants';
import { ZhiyuanModelPool, ZhiyuanModelPoolHeader } from '../../shared/modelPool/constants';
import type { MagpieHostProvider } from './hostProviders';

const MAX_BODY_BYTES = 32 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 600_000;
const FORWARDED_HEADERS = [
  'x-session-affinity',
  'x-session-id',
  'x-client-request-id',
  'session_id',
  ZhiyuanModelPoolHeader.ConversationId,
  ZhiyuanModelPoolHeader.Workload,
];

const RESPONSE_HEADERS = [
  'content-type',
  'content-encoding',
  'retry-after',
  'request-id',
  'x-request-id',
];

interface CommunityModelTokenProvider {
  getModelPoolAccessToken(options?: { forceRefresh?: boolean }): Promise<string>;
  getUser?(): { id: string; email: string } | null;
}

interface CommunityModelGatewayOptions {
  tokenProvider: CommunityModelTokenProvider;
  upstreamBaseUrl?: string;
  onError?: (message: string) => void;
  onSuccess?: () => void;
}

export interface CommunityModelGateway {
  origin: string;
  hostProvider: () => MagpieHostProvider;
  close: () => Promise<void>;
}

function matchesLocalKey(value: string, expected: string): boolean {
  return /^[0-9a-f]{64}$/.test(value) && timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}

async function readBoundedBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BODY_BYTES) throw new Error('Community request body exceeds its limit.');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

async function readStreamText(stream: IncomingMessage, maxBytes = 64 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (size < maxBytes) {
      chunks.push(bytes.subarray(0, maxBytes - size));
    }
    size += bytes.length;
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sendUpstreamRequest(
  url: URL,
  headers: Record<string, string>,
  body: Buffer,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const outgoing = send(url, { method: 'POST', headers, signal });
  const reply = once(outgoing, 'response', { signal });
  outgoing.end(body);
  return reply.then(([upstream]) => upstream as IncomingMessage);
}

export async function startCommunityModelGateway(
  options: CommunityModelGatewayOptions,
): Promise<CommunityModelGateway> {
  const localKey = randomBytes(32).toString('hex');
  const upstreamBaseUrl = (options.upstreamBaseUrl ?? ZhiyuanModelPool.ProductionBaseUrl).replace(
    /\/+$/,
    '',
  );
  const upstreamUrl = new URL(`${upstreamBaseUrl}/v1/chat/completions`);

  const server = createServer(async (request, response) => {
    const abort = new AbortController();
    response.once('close', () => abort.abort());
    try {
      const route = (request.url ?? '').split('?', 1)[0];
      const credential =
        request.headers.authorization?.replace(/^Bearer /i, '') ?? request.headers['x-api-key'];
      if (typeof credential !== 'string' || !matchesLocalKey(credential, localKey)) {
        response.writeHead(403).end();
        return;
      }

      if (request.method === 'GET' && (route === '/models' || route === '/v1/models')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            object: 'list',
            data: [{ id: ZhiyuanModelPool.FreeModelId, object: 'model' }],
          }),
        );
        return;
      }

      if (
        request.method !== 'POST' ||
        (route !== '/v1/chat/completions' && route !== '/chat/completions')
      ) {
        response.writeHead(404).end();
        return;
      }

      if (Number(request.headers['content-length']) > MAX_BODY_BYTES) {
        response.writeHead(413).end();
        return;
      }

      const body = await readBoundedBody(request);
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
      signal.throwIfAborted();

      const buildHeaders = (token: string): Record<string, string> => {
        const headers: Record<string, string> = {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
        };
        for (const name of FORWARDED_HEADERS) {
          const value = request.headers[name];
          if (typeof value === 'string') headers[name] = value;
        }
        return headers;
      };

      let token: string;
      try {
        token = await options.tokenProvider.getModelPoolAccessToken();
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        options.onError?.(`zhiyuan_free_unavailable: ${detail}`);
        response.writeHead(503, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            error: {
              code: 'zhiyuan_free_unavailable',
              type: 'service_unavailable',
              message: 'ZhiYuan free model authentication service is temporarily unavailable.',
            },
          }),
        );
        return;
      }

      let upstream = await sendUpstreamRequest(upstreamUrl, buildHeaders(token), body, signal);
      if (upstream.statusCode === 401) {
        // Drain the rejected response before replaying once with a refreshed token.
        upstream.resume();
        try {
          const refreshed = await options.tokenProvider.getModelPoolAccessToken({
            forceRefresh: true,
          });
          upstream = await sendUpstreamRequest(upstreamUrl, buildHeaders(refreshed), body, signal);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          options.onError?.(`zhiyuan_free_unavailable: ${detail}`);
          response.writeHead(503, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify({
              error: {
                code: 'zhiyuan_free_unavailable',
                type: 'service_unavailable',
                message: 'ZhiYuan free model session refresh failed.',
              },
            }),
          );
          return;
        }
      }

      const status = upstream.statusCode ?? 502;
      if (status === 429) {
        const rawBody = await readStreamText(upstream);
        const signedIn = Boolean(options.tokenProvider.getUser?.());
        options.onError?.(
          signedIn
            ? 'zhiyuan_free_quota: HTTP 429 account free model quota limit reached.'
            : 'zhiyuan_free_quota: HTTP 429 guest free model quota limit reached.',
        );
        const retryAfter = upstream.headers['retry-after'];
        if (retryAfter) response.setHeader('retry-after', retryAfter);
        response.writeHead(429, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            error: {
              code: 'zhiyuan_free_quota',
              type: 'rate_limit_error',
              signedIn,
              message: signedIn
                ? 'ZhiYuan free model quota reached. Configure another provider or use a local model.'
                : 'Guest free model quota reached. Sign in to a ZhiYuan account, configure another provider, or use a local model.',
              ...(rawBody ? { detail: rawBody } : {}),
            },
          }),
        );
        return;
      }

      if (status >= 500) {
        options.onError?.(`zhiyuan_free_unavailable: HTTP ${status}`);
      } else if (status >= 200 && status < 300) {
        options.onSuccess?.();
      }

      for (const name of RESPONSE_HEADERS) {
        const value = upstream.headers[name];
        if (value) response.setHeader(name, value);
      }
      response.writeHead(status);
      await pipeline(upstream, response, { signal });
    } catch (error) {
      if (!abort.signal.aborted) {
        const detail = error instanceof Error ? error.message : String(error);
        options.onError?.(`zhiyuan_free_unavailable: ${detail}`);
      }
      if (response.headersSent) {
        response.destroy();
      } else if (!response.destroyed) {
        response.writeHead(503, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            error: {
              code: 'zhiyuan_free_unavailable',
              type: 'service_unavailable',
              message: 'ZhiYuan free model service is temporarily unavailable.',
            },
          }),
        );
      }
    }
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  server.unref();
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Community model gateway did not bind.');
  }

  const origin = `http://127.0.0.1:${address.port}`;
  const provider: MagpieHostProvider = {
    id: COMMUNITY_FREE_MAGPIE_PROVIDER_ID,
    name: 'ZhiYuan',
    api: 'openai-completions',
    baseUrl: `${origin}/v1`,
    apiKey: localKey,
    models: [
      {
        id: ZhiyuanModelPool.FreeModelId,
        name: 'ZhiYuan Free',
        contextWindow: 131_072,
        maxTokens: 32_768,
        input: ['text'],
      },
    ],
  };

  return {
    origin,
    hostProvider: () => provider,
    close: () =>
      new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
