#!/usr/bin/env node
/**
 * Incrementally uploads `.cacnk` files from one or more local desync chunk stores
 * to the shared `chunks/` prefix in Cloudflare R2 over concurrent SigV4 HTTP,
 * skipping chunks that already exist and deduplicating shared chunks across bundles.
 *
 * Usage:
 *   R2_BUCKET=zhiyuan-releases node scripts/release/upload-desync-chunks.mjs \
 *     <local-chunk-store-dir> <index.caidx> [<dir2> <index2.caidx> ...]
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectDesyncChunks } from './desync-chunk-store.mjs';

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const DEFAULT_CONCURRENCY = 32;
const MAX_CONCURRENCY = 64;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function encodeRfc3986Segment(segment) {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeCanonicalPath(pathname) {
  return pathname
    .split('/')
    .map(segment => encodeRfc3986Segment(decodeURIComponent(segment)))
    .join('/');
}

export function signS3Request({
  method,
  url,
  region = 'auto',
  accessKeyId,
  secretAccessKey,
  sessionToken,
  headers = {},
  payloadHash = EMPTY_SHA256,
  now = new Date(),
}) {
  const parsed = new URL(url);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const canonicalUri = encodeCanonicalPath(parsed.pathname);

  const normalized = {
    host: parsed.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (sessionToken) {
    normalized['x-amz-security-token'] = sessionToken;
  }
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) {
      normalized[name.toLowerCase()] = String(value).trim();
    }
  }

  const sortedNames = Object.keys(normalized).sort();
  const canonicalHeaders = sortedNames.map(name => `${name}:${normalized[name]}\n`).join('');
  const signedHeaders = sortedNames.join(';');
  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return {
    ...headers,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...(sessionToken ? { 'x-amz-security-token': sessionToken } : {}),
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

function buildObjectUrl(endpoint, bucket, key) {
  const base = endpoint.replace(/\/+$/, '');
  const encodedKey = key.split('/').map(encodeRfc3986Segment).join('/');
  return `${base}/${encodeRfc3986Segment(bucket)}/${encodedKey}`;
}

function parseConcurrency(raw) {
  if (!raw) return DEFAULT_CONCURRENCY;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error(`Invalid DESYNC_UPLOAD_CONCURRENCY: ${raw}`);
  }
  return Math.min(parsed, MAX_CONCURRENCY);
}

export function parseBundleArgs(argv) {
  if (argv.length < 2 || argv.length % 2 !== 0) {
    throw new Error(
      'usage: upload-desync-chunks.mjs <local-chunk-store-dir> <index.caidx> [<dir2> <index2.caidx> ...]',
    );
  }
  const bundles = [];
  for (let i = 0; i < argv.length; i += 2) {
    bundles.push({ chunkStoreDir: argv[i], indexPath: argv[i + 1] });
  }
  return bundles;
}

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function s3RequestWithRetry({
  method,
  url,
  body,
  headers,
  payloadHash,
  config,
  fetchImpl,
  sleep,
  maxAttempts,
  timeoutMs,
}) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const signedHeaders = signS3Request({
      method,
      url,
      region: config.region,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      sessionToken: config.sessionToken,
      headers,
      payloadHash,
    });
    try {
      const response = await fetchImpl(url, {
        method,
        headers: signedHeaders,
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (RETRYABLE_STATUS.has(response.status) && attempt < maxAttempts) {
        await response.text().catch(() => '');
        await sleep(250 * 2 ** (attempt - 1));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (attempt < maxAttempts) {
        await sleep(250 * 2 ** (attempt - 1));
        continue;
      }
      throw lastError;
    }
  }
  throw lastError;
}

export async function uploadDesyncChunks({
  bundles,
  bucket,
  endpoint,
  accessKeyId,
  secretAccessKey,
  sessionToken,
  region = 'auto',
  concurrency = DEFAULT_CONCURRENCY,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  collectChunks = collectDesyncChunks,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
}) {
  if (!bucket) throw new Error('R2_BUCKET is required');
  if (!endpoint) throw new Error('AWS_ENDPOINT_URL_S3 is required');
  if (!accessKeyId || !secretAccessKey) {
    throw new Error('AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required');
  }

  let scanned = 0;
  const uniqueByKey = new Map();
  for (const { chunkStoreDir, indexPath } of bundles) {
    const chunks = await collectChunks(chunkStoreDir, indexPath);
    scanned += chunks.length;
    for (const chunk of chunks) {
      if (!uniqueByKey.has(chunk.key)) {
        uniqueByKey.set(chunk.key, chunk);
      }
    }
  }

  const queue = [...uniqueByKey.values()];
  const config = { region, accessKeyId, secretAccessKey, sessionToken };
  let cursor = 0;
  let uploaded = 0;
  let skipped = 0;
  let firstError = null;

  async function processChunk({ full, key }) {
    const url = buildObjectUrl(endpoint, bucket, key);
    const head = await s3RequestWithRetry({
      method: 'HEAD',
      url,
      payloadHash: EMPTY_SHA256,
      config,
      fetchImpl,
      sleep,
      maxAttempts,
      timeoutMs,
    });
    if (head.status === 200) {
      await head.body?.cancel?.().catch(() => {});
      skipped += 1;
      return;
    }
    if (head.status !== 404) {
      const detail = await head.text().catch(() => '');
      throw new Error(`Failed to inspect R2 chunk ${key}: HTTP ${head.status} ${detail.trim()}`);
    }
    await head.body?.cancel?.().catch(() => {});

    const body = await fsp.readFile(full);
    const payloadHash = sha256Hex(body);
    const put = await s3RequestWithRetry({
      method: 'PUT',
      url,
      body,
      headers: {
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Type': 'application/octet-stream',
        'If-None-Match': '*',
      },
      payloadHash,
      config,
      fetchImpl,
      sleep,
      maxAttempts,
      timeoutMs,
    });
    if (put.status === 412) {
      await put.text().catch(() => '');
      skipped += 1;
      return;
    }
    if (!put.ok) {
      const detail = await put.text().catch(() => '');
      throw new Error(`Failed to upload R2 chunk ${key}: HTTP ${put.status} ${detail.trim()}`);
    }
    await put.text().catch(() => '');
    uploaded += 1;
  }

  async function worker() {
    while (!firstError) {
      const index = cursor;
      cursor += 1;
      if (index >= queue.length) return;
      try {
        await processChunk(queue[index]);
      } catch (error) {
        if (!firstError) firstError = error;
        return;
      }
    }
  }

  const workerCount = Math.min(concurrency, Math.max(1, queue.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (firstError) throw firstError;

  return {
    scanned,
    unique: queue.length,
    uploaded,
    skipped,
  };
}

async function main() {
  const startedAt = Date.now();
  const bundles = parseBundleArgs(process.argv.slice(2));
  const result = await uploadDesyncChunks({
    bundles,
    bucket: process.env.R2_BUCKET,
    endpoint: process.env.AWS_ENDPOINT_URL_S3,
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    sessionToken: process.env.AWS_SESSION_TOKEN,
    region: process.env.AWS_DEFAULT_REGION || 'auto',
    concurrency: parseConcurrency(process.env.DESYNC_UPLOAD_CONCURRENCY),
    collectChunks: (chunkStoreDir, indexPath) => collectDesyncChunks(chunkStoreDir, indexPath),
  });
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `[DesyncUpload] scanned ${result.scanned} chunks (${result.unique} unique, ${result.uploaded} uploaded, ${result.skipped} deduplicated) in ${elapsedSec}s`,
  );
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  await main();
}
