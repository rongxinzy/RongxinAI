#!/usr/bin/env node
/**
 * Incrementally uploads `.cacnk` files from a local desync chunk store to the
 * shared `chunks/` prefix in Cloudflare R2, skipping chunks that already exist.
 *
 * Usage:
 *   R2_BUCKET=zhiyuan-releases node scripts/release/upload-desync-chunks.mjs <local-chunk-store-dir> <index.caidx>
 */
import { spawnSync } from 'node:child_process';
import { collectDesyncChunks } from './desync-chunk-store.mjs';

const [chunkStoreDir, indexPath] = process.argv.slice(2);
if (!chunkStoreDir || !indexPath) {
  throw new Error('usage: upload-desync-chunks.mjs <local-chunk-store-dir> <index.caidx>');
}

const bucket = process.env.R2_BUCKET;
if (!bucket) throw new Error('R2_BUCKET is required');

function runAws(args) {
  const res = spawnSync('aws', args, { encoding: 'utf8', stdio: 'pipe' });
  if (res.error) throw res.error;
  return res;
}

const chunks = await collectDesyncChunks(chunkStoreDir, indexPath);
let uploaded = 0;
let skipped = 0;

for (const { full, key } of chunks) {
  const head = runAws(['s3api', 'head-object', '--bucket', bucket, '--key', key]);
  if (head.status === 0) {
    skipped += 1;
    continue;
  }
  if (!/404|Not Found|NoSuchKey/i.test(head.stderr)) {
    throw new Error(`Failed to inspect R2 chunk ${key}: ${head.stderr.trim()}`);
  }
  const put = runAws([
    's3api',
    'put-object',
    '--bucket',
    bucket,
    '--key',
    key,
    '--body',
    full,
    '--cache-control',
    'public, max-age=31536000, immutable',
    '--content-type',
    'application/octet-stream',
    '--if-none-match',
    '*',
  ]);
  if (put.status !== 0 && !/412|PreconditionFailed/i.test(put.stderr)) {
    throw new Error(`Failed to upload R2 chunk ${key}: ${put.stderr.trim()}`);
  }
  uploaded += 1;
}

console.log(`[DesyncUpload] scanned ${chunks.length} chunks (${uploaded} uploaded, ${skipped} deduplicated)`);
