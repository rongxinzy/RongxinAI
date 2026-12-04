/**
 * aimock-backed provider endpoint for the long-task scenario.
 *
 * Replaces PiProviderTapeServer with @copilotkit/aimock fixtures: semantic
 * request matching (userMessage/turnIndex/tool predicates) instead of strict
 * seq+hash, so prompt drift does not invalidate a whole recording. Record
 * mode proxies the live gateway and saves fixtures under `fixturesDir`;
 * replay mode serves them with no network.
 */

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import { LLMock } from '@copilotkit/aimock';

/** Suffix appended to `model` in record mode for tool-less requests (e.g. Pi auto-compaction). */
const TOOLLESS_MODEL_SUFFIX = '#notools';

export interface AimockProviderHandle {
  /** OpenAI-compatible base URL, including the /v1 suffix. */
  baseUrl: string;
  port: number;
  stop: () => Promise<void>;
}

export interface AimockProviderOptions {
  fixturesDir: string;
  /** Record mode: proxy fixture misses to this OpenAI-compatible upstream. */
  recordUpstream?: string;
  /** Record mode: bearer injected on upstream passthrough (never recorded). */
  recordApiKey?: string;
  logLevel?: 'silent' | 'warn' | 'info' | 'debug';
}

interface RawFixtureEntry {
  match?: Record<string, unknown>;
  recordedTimings?: unknown;
}

function hasRequestTools(body: Record<string, unknown>): boolean {
  return Array.isArray(body.tools) && body.tools.length > 0;
}

export async function startAimockProvider(
  options: AimockProviderOptions,
): Promise<AimockProviderHandle> {
  fs.mkdirSync(options.fixturesDir, { recursive: true });
  let upstream = options.recordUpstream;
  let outboundShim: http.Server | null = null;
  let inboundShim: http.Server | null = null;

  if (upstream) {
    // Strip any slash-qualified catalog prefix (e.g. "fixture/glm-5.3") and the
    // internal `#notools` tag before forwarding to the real upstream gateway.
    outboundShim = await startJsonRewriteProxy(
      upstream,
      parsed => {
        if (typeof parsed.model !== 'string') return false;
        const stripped = parsed.model.endsWith(TOOLLESS_MODEL_SUFFIX)
          ? parsed.model.slice(0, -TOOLLESS_MODEL_SUFFIX.length)
          : parsed.model;
        const bare = stripped.includes('/') ? stripped.split('/').pop()! : stripped;
        if (bare === parsed.model) return false;
        parsed.model = bare;
        return true;
      },
      options.recordApiKey,
    );
    upstream = `http://127.0.0.1:${(outboundShim.address() as AddressInfo).port}`;
  }

  const mock = new LLMock({
    port: 0,
    logLevel: options.logLevel ?? 'warn',
    record: upstream
      ? {
          providers: { openai: upstream },
          providerKeys: options.recordApiKey ? { openai: options.recordApiKey } : undefined,
          fixturePath: options.fixturesDir,
          upstreamTimeoutMs: 120_000,
        }
      : undefined,
  });

  if (!options.recordUpstream) {
    const allEntries: RawFixtureEntry[] = [];
    for (const file of fs.readdirSync(options.fixturesDir).sort()) {
      if (!file.endsWith('.json')) continue;
      const raw = JSON.parse(fs.readFileSync(path.join(options.fixturesDir, file), 'utf8')) as {
        fixtures?: RawFixtureEntry[];
      };
      allEntries.push(...(raw.fixtures ?? []));
    }
    const hasToollessFixture = allEntries.some(
      entry =>
        typeof entry.match?.model === 'string' && entry.match.model.endsWith(TOOLLESS_MODEL_SUFFIX),
    );
    for (const entry of allEntries) {
      const isToolless =
        typeof entry.match?.model === 'string' && entry.match.model.endsWith(TOOLLESS_MODEL_SUFFIX);
      // Recorded fixtures gate on the record-time model id; the scenario's model
      // is env-dependent, so drop the model predicate at load (single-model
      // scenario — turnIndex still discriminates requests).
      delete entry.match?.model;
      delete entry.recordedTimings;
      if (isToolless) {
        entry.match = {
          ...entry.match,
          predicate: (req: { tools?: unknown[] }) =>
            !Array.isArray(req.tools) || req.tools.length === 0,
        };
      } else if (hasToollessFixture) {
        entry.match = {
          ...entry.match,
          predicate: (req: { tools?: unknown[] }) =>
            Array.isArray(req.tools) && req.tools.length > 0,
        };
      }
    }
    mock.addFixtures(allEntries as never);
  }

  await mock.start();

  // In record mode, tag tool-less requests (such as Pi auto-compaction turn
  // prefix summarization) with `#notools` before they hit aimock so they cannot
  // collide with turn-0 tool-bearing fixtures that share the same userMessage.
  let exposedUrl = mock.url;
  if (options.recordUpstream) {
    inboundShim = await startJsonRewriteProxy(mock.url, parsed => {
      if (typeof parsed.model !== 'string' || hasRequestTools(parsed)) return false;
      if (parsed.model.endsWith(TOOLLESS_MODEL_SUFFIX)) return false;
      parsed.model = `${parsed.model}${TOOLLESS_MODEL_SUFFIX}`;
      return true;
    });
    exposedUrl = `http://127.0.0.1:${(inboundShim.address() as AddressInfo).port}`;
  }

  return {
    baseUrl: `${exposedUrl}/v1`,
    port: Number(new URL(exposedUrl).port),
    stop: async () => {
      await closeServer(inboundShim);
      await mock.stop();
      await closeServer(outboundShim);
    },
  };
}

function closeServer(server: http.Server | null): Promise<void> {
  if (!server) return Promise.resolve();
  return new Promise(resolve => server.close(() => resolve()));
}

/** HTTP proxy that optionally mutates JSON request bodies and injects a bearer token. */
function startJsonRewriteProxy(
  target: string,
  rewriteBody: (parsed: Record<string, unknown>) => boolean,
  apiKey?: string,
): Promise<http.Server> {
  const targetUrl = new URL(target);
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      let body = Buffer.concat(chunks);
      if ((req.headers['content-type'] ?? '').includes('application/json') && body.length > 0) {
        try {
          const parsed = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
          if (rewriteBody(parsed)) {
            body = Buffer.from(JSON.stringify(parsed), 'utf8');
          }
        } catch {
          // Non-JSON or unexpected body: forward untouched.
        }
      }
      const { 'transfer-encoding': _te, ...forwardHeaders } = req.headers;
      if (apiKey) {
        forwardHeaders.authorization = `Bearer ${apiKey}`;
      }
      const requester = targetUrl.protocol === 'https:' ? https : http;
      const upstreamReq = requester.request(
        {
          hostname: targetUrl.hostname,
          port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
          path: req.url,
          method: req.method,
          headers: { ...forwardHeaders, host: targetUrl.host, 'content-length': body.length },
        },
        upstreamRes => {
          res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
          upstreamRes.pipe(res);
        },
      );
      upstreamReq.on('error', error => {
        if (!res.headersSent) res.writeHead(502);
        res.end(String(error));
      });
      upstreamReq.end(body);
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
