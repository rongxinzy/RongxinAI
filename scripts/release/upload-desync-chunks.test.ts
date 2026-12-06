import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  parseBundleArgs,
  signS3Request,
  uploadDesyncChunks,
} from './upload-desync-chunks.mjs';

const tempDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (server) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  }
});

async function createTempChunk(content: string): Promise<{ full: string; key: string; id: string }> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'zhiyuan-desync-test-'));
  tempDirs.push(dir);
  const id = crypto.createHash('sha256').update(content).digest('hex');
  const full = path.join(dir, `${id}.cacnk`);
  await fsp.writeFile(full, content);
  return { full, key: `chunks/${id.slice(0, 4)}/${id}.cacnk`, id };
}

async function startMockR2(
  handler: (req: http.IncomingMessage, body: Buffer, res: http.ServerResponse) => void,
): Promise<string> {
  const server = http.createServer((req, res) => {
    const buffers: Buffer[] = [];
    req.on('data', chunk => buffers.push(Buffer.from(chunk)));
    req.on('end', () => handler(req, Buffer.concat(buffers), res));
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Unexpected server address');
  return `http://127.0.0.1:${address.port}`;
}

describe('upload-desync-chunks', () => {
  test('signS3Request produces the exact AWS SigV4 signature for the official S3 PUT vector', () => {
    // Official AWS S3 Signature Version 4 PUT Object test vector
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-examples-using-sdks.html
    const body = Buffer.from('Welcome to Amazon S3.');
    const payloadHash = crypto.createHash('sha256').update(body).digest('hex');
    const signed = signS3Request({
      method: 'PUT',
      url: 'https://examplebucket.s3.amazonaws.com/test%24file.text',
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      headers: {
        'Date': 'Fri, 24 May 2013 00:00:00 GMT',
        'x-amz-storage-class': 'REDUCED_REDUNDANCY',
      },
      payloadHash,
      now: new Date('2013-05-24T00:00:00.000Z'),
    });

    expect(signed['x-amz-date']).toBe('20130524T000000Z');
    expect(signed['x-amz-content-sha256']).toBe(
      '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072',
    );
    expect(signed.Authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
        'SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class, ' +
        'Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
    );
  });

  test('parseBundleArgs accepts single or multiple store/index pairs and rejects odd counts', () => {
    expect(parseBundleArgs(['dir1', 'idx1'])).toEqual([
      { chunkStoreDir: 'dir1', indexPath: 'idx1' },
    ]);
    expect(parseBundleArgs(['dir1', 'idx1', 'dir2', 'idx2'])).toEqual([
      { chunkStoreDir: 'dir1', indexPath: 'idx1' },
      { chunkStoreDir: 'dir2', indexPath: 'idx2' },
    ]);
    expect(() => parseBundleArgs([])).toThrow('usage:');
    expect(() => parseBundleArgs(['only-one'])).toThrow('usage:');
  });

  test('deduplicates across bundles, skips existing chunks, handles 412 race, and retries 503', async () => {
    const existing = await createTempChunk('already-in-r2');
    const fresh = await createTempChunk('brand-new-chunk');
    const raced = await createTempChunk('raced-by-peer');

    const stored = new Map<string, Buffer>([
      [`/zhiyuan-releases/${existing.key}`, Buffer.from('already-in-r2')],
    ]);
    const headCounts = new Map<string, number>();
    let transientFailuresLeft = 1;
    let putHeadersForFresh: http.IncomingHttpHeaders | undefined;

    const endpoint = await startMockR2((req, body, res) => {
      const reqPath = req.url ?? '';
      expect(req.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=test-key\//);
      expect(req.headers['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/);

      if (req.method === 'HEAD') {
        headCounts.set(reqPath, (headCounts.get(reqPath) ?? 0) + 1);
        res.statusCode = stored.has(reqPath) ? 200 : 404;
        res.end();
        return;
      }

      if (req.method === 'PUT') {
        if (reqPath.endsWith(`${fresh.id}.cacnk`) && transientFailuresLeft > 0) {
          transientFailuresLeft -= 1;
          res.statusCode = 503;
          res.end('SlowDown');
          return;
        }
        if (reqPath.endsWith(`${raced.id}.cacnk`)) {
          res.statusCode = 412;
          res.end('PreconditionFailed');
          return;
        }
        putHeadersForFresh = req.headers;
        stored.set(reqPath, body);
        res.statusCode = 200;
        res.end();
        return;
      }

      res.statusCode = 405;
      res.end();
    });

    const result = await uploadDesyncChunks({
      bundles: [
        { chunkStoreDir: 'bundle-a', indexPath: 'bundle-a.caidx' },
        { chunkStoreDir: 'bundle-b', indexPath: 'bundle-b.caidx' },
      ],
      bucket: 'zhiyuan-releases',
      endpoint,
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
      concurrency: 4,
      sleep: async () => {},
      collectChunks: async dir =>
        dir === 'bundle-a' ? [existing, fresh] : [existing, raced],
    });

    expect(result).toEqual({
      scanned: 4,
      unique: 3,
      uploaded: 1,
      skipped: 2,
    });
    // Shared chunk across bundle-a and bundle-b was HEADed only once
    expect(headCounts.get(`/zhiyuan-releases/${existing.key}`)).toBe(1);
    expect(stored.get(`/zhiyuan-releases/${fresh.key}`)?.toString('utf8')).toBe('brand-new-chunk');
    expect(putHeadersForFresh?.['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(putHeadersForFresh?.['content-type']).toBe('application/octet-stream');
    expect(putHeadersForFresh?.['if-none-match']).toBe('*');
  });

  test('fails fast on non-retryable 403 error', async () => {
    const chunk = await createTempChunk('forbidden-chunk');
    const endpoint = await startMockR2((_req, _body, res) => {
      res.statusCode = 403;
      res.end('AccessDenied');
    });

    await expect(
      uploadDesyncChunks({
        bundles: [{ chunkStoreDir: 'bundle', indexPath: 'bundle.caidx' }],
        bucket: 'zhiyuan-releases',
        endpoint,
        accessKeyId: 'bad-key',
        secretAccessKey: 'bad-secret',
        sleep: async () => {},
        collectChunks: async () => [chunk],
      }),
    ).rejects.toThrow('HTTP 403');
  });
});
