import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, test, vi } from 'vitest';
import { COMMUNITY_FREE_MAGPIE_PROVIDER_ID } from '../../shared/magpie/constants';
import { ZhiyuanModelPool, ZhiyuanModelPoolHeader } from '../../shared/modelPool/constants';
import { hostProviderPayload } from './hostProviders';
import { startCommunityModelGateway } from './communityModelGateway';

test('publishes a valid loopback host provider without leaking upstream tokens', async () => {
  const tokenProvider = {
    getModelPoolAccessToken: vi.fn(async () => 'upstream-guest-secret'),
  };
  const gateway = await startCommunityModelGateway({ tokenProvider });
  try {
    const provider = gateway.hostProvider();
    expect(provider.id).toBe(COMMUNITY_FREE_MAGPIE_PROVIDER_ID);
    expect(provider.baseUrl).toBe(`${gateway.origin}/v1`);
    expect(provider.apiKey).not.toBe('upstream-guest-secret');
    expect(provider.models).toEqual([
      expect.objectContaining({ id: ZhiyuanModelPool.FreeModelId }),
    ]);

    const payload = hostProviderPayload(provider);
    expect(payload.id).toBe(COMMUNITY_FREE_MAGPIE_PROVIDER_ID);
    expect(payload.key).toBe(provider.apiKey);
    expect(payload.key).not.toBe('upstream-guest-secret');

    // Discovery is local and non-blocking even without contacting auth or upstream.
    const discovery = await fetch(`${provider.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${provider.apiKey}` },
    });
    expect(discovery.status).toBe(200);
    await expect(discovery.json()).resolves.toEqual({
      object: 'list',
      data: [{ id: ZhiyuanModelPool.FreeModelId, object: 'model' }],
    });
    expect(tokenProvider.getModelPoolAccessToken).not.toHaveBeenCalled();

    // Missing or invalid local bridge token is rejected.
    const rejected = await fetch(`${provider.baseUrl}/models`, {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(rejected.status).toBe(403);
  } finally {
    await gateway.close();
  }
});

test('forwards streamed completions, upgrades guest to account tokens, and refreshes on 401', async () => {
  const receivedAuth: string[] = [];
  const receivedWorkloads: Array<string | string[] | undefined> = [];
  let requestCount = 0;

  const upstream = createServer(async (request, response) => {
    requestCount++;
    receivedAuth.push(String(request.headers.authorization ?? ''));
    receivedWorkloads.push(request.headers[ZhiyuanModelPoolHeader.Workload]);
    let body = '';
    for await (const chunk of request) body += chunk.toString();

    if (requestCount === 2) {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'expired token' } }));
      return;
    }

    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(
      `data: ${JSON.stringify({ req: requestCount, echo: JSON.parse(body).model })}\n\n`,
    );
    response.end('data: [DONE]\n\n');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const { port } = upstream.address() as { port: number };

  let signedIn = false;
  let guestToken = 'guest-token-1';
  const getModelPoolAccessToken = vi.fn(async (opts?: { forceRefresh?: boolean }) => {
    if (signedIn) return 'account-token-1';
    if (opts?.forceRefresh) guestToken = 'guest-token-refreshed';
    return guestToken;
  });
  const onSuccess = vi.fn();

  const gateway = await startCommunityModelGateway({
    tokenProvider: {
      getModelPoolAccessToken,
      getUser: () => (signedIn ? { id: 'u1', email: 'user@example.com' } : null),
    },
    upstreamBaseUrl: `http://127.0.0.1:${port}`,
    onSuccess,
  });

  try {
    const provider = gateway.hostProvider();
    const payload = JSON.stringify({
      model: ZhiyuanModelPool.FreeModelId,
      messages: [{ role: 'user', content: 'Hi' }],
      stream: true,
    });

    // 1. Initial request uses guest token and streams reply.
    const first = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
        [ZhiyuanModelPoolHeader.Workload]: 'chat',
      },
      body: payload,
    });
    expect(first.status).toBe(200);
    expect(await first.text()).toContain('"echo":"zhiyuan-free"');
    expect(receivedAuth[0]).toBe('Bearer guest-token-1');
    expect(receivedWorkloads[0]).toBe('chat');

    // 2. HTTP 401 triggers forceRefresh: true and replays the request once.
    const second = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: payload,
    });
    expect(second.status).toBe(200);
    expect(getModelPoolAccessToken).toHaveBeenCalledWith({ forceRefresh: true });
    expect(receivedAuth[1]).toBe('Bearer guest-token-1');
    expect(receivedAuth[2]).toBe('Bearer guest-token-refreshed');

    // 3. Signing in upgrades subsequent requests to the account token without restart.
    signedIn = true;
    const third = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: payload,
    });
    expect(third.status).toBe(200);
    expect(receivedAuth[3]).toBe('Bearer account-token-1');
    expect(onSuccess).toHaveBeenCalledTimes(3);
  } finally {
    await gateway.close();
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});

test('surfaces structured HTTP 429 quota errors and HTTP 503 outage errors', async () => {
  const upstream = createServer((_request, response) => {
    response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '60' });
    response.end(JSON.stringify({ error: { message: 'daily quota exceeded' } }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const { port } = upstream.address() as { port: number };

  const onError = vi.fn();
  let failAuth = false;
  const gateway = await startCommunityModelGateway({
    tokenProvider: {
      getModelPoolAccessToken: async () => {
        if (failAuth) throw new Error('account.rongxzyai.com unreachable');
        return 'guest-token';
      },
      getUser: () => null,
    },
    upstreamBaseUrl: `http://127.0.0.1:${port}`,
    onError,
  });

  try {
    const provider = gateway.hostProvider();
    const quotaResponse = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: ZhiyuanModelPool.FreeModelId, messages: [] }),
    });
    expect(quotaResponse.status).toBe(429);
    expect(quotaResponse.headers.get('retry-after')).toBe('60');
    await expect(quotaResponse.json()).resolves.toMatchObject({
      error: {
        code: 'zhiyuan_free_quota',
        signedIn: false,
      },
    });
    expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('zhiyuan_free_quota'));

    failAuth = true;
    const outageResponse = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: ZhiyuanModelPool.FreeModelId, messages: [] }),
    });
    expect(outageResponse.status).toBe(503);
    await expect(outageResponse.json()).resolves.toMatchObject({
      error: {
        code: 'zhiyuan_free_unavailable',
      },
    });
    expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('zhiyuan_free_unavailable'));
  } finally {
    await gateway.close();
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});
