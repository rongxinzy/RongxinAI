import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { S3ObjectEntry } from './velopack-feed';

export interface S3StoragePort {
  getObject(bucket: string, key: string): Buffer | null;
  putObject(
    bucket: string,
    key: string,
    bodyPath: string,
    options: { contentType: string; cacheControl: string },
  ): void;
  copyObject(
    bucket: string,
    sourceKey: string,
    destKey: string,
    options: { contentType: string; cacheControl: string },
  ): void;
  listObjects(bucket: string, prefix: string): S3ObjectEntry[];
  deleteObjects(bucket: string, keys: string[]): void;
}

function runAws(args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync('aws', args, { encoding: 'utf8' });
  if (result.error) throw new Error(`Failed to invoke aws CLI: ${result.error.message}`);
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

export function createAwsCliS3Storage(): S3StoragePort {
  return {
    getObject(bucket, key) {
      const tmp = path.join(os.tmpdir(), `vpk-s3-get-${crypto.randomUUID()}`);
      try {
        const res = runAws(['s3api', 'get-object', '--bucket', bucket, '--key', key, tmp]);
        if (res.status !== 0) {
          if (/NoSuchKey|Not Found|404/i.test(res.stderr)) return null;
          throw new Error(`aws s3api get-object failed for ${key}: ${res.stderr}`);
        }
        return fs.readFileSync(tmp);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    },
    putObject(bucket, key, bodyPath, options) {
      const res = runAws([
        's3api',
        'put-object',
        '--bucket',
        bucket,
        '--key',
        key,
        '--body',
        bodyPath,
        '--content-type',
        options.contentType,
        '--cache-control',
        options.cacheControl,
      ]);
      if (res.status !== 0) {
        throw new Error(`aws s3api put-object failed for ${key}: ${res.stderr}`);
      }
    },
    copyObject(bucket, sourceKey, destKey, options) {
      const copySource = `${bucket}/${sourceKey.split('/').map(encodeURIComponent).join('/')}`;
      const res = runAws([
        's3api',
        'copy-object',
        '--bucket',
        bucket,
        '--copy-source',
        copySource,
        '--key',
        destKey,
        '--metadata-directive',
        'REPLACE',
        '--content-type',
        options.contentType,
        '--cache-control',
        options.cacheControl,
      ]);
      if (res.status !== 0) {
        throw new Error(`aws s3api copy-object failed (${sourceKey} -> ${destKey}): ${res.stderr}`);
      }
    },
    listObjects(bucket, prefix) {
      const objects: S3ObjectEntry[] = [];
      let token = '';
      for (;;) {
        const args = ['s3api', 'list-objects-v2', '--bucket', bucket, '--prefix', prefix];
        if (token) args.push('--continuation-token', token);
        const res = runAws(args);
        if (res.status !== 0) throw new Error(`aws s3api list-objects-v2 failed: ${res.stderr}`);
        const page = JSON.parse(res.stdout || '{}') as {
          Contents?: S3ObjectEntry[];
          IsTruncated?: boolean;
          NextContinuationToken?: string;
        };
        for (const item of page.Contents ?? []) {
          objects.push({ Key: item.Key, LastModified: item.LastModified });
        }
        if (!page.IsTruncated || !page.NextContinuationToken) break;
        token = page.NextContinuationToken;
      }
      return objects;
    },
    deleteObjects(bucket, keys) {
      for (let i = 0; i < keys.length; i += 500) {
        const batch = keys.slice(i, i + 500).map(Key => ({ Key }));
        const payload = JSON.stringify({ Objects: batch, Quiet: true });
        const res = runAws(['s3api', 'delete-objects', '--bucket', bucket, '--delete', payload]);
        if (res.status !== 0) throw new Error(`aws s3api delete-objects failed: ${res.stderr}`);
        const parsed = res.stdout.trim()
          ? (JSON.parse(res.stdout) as { Errors?: Array<{ Key?: string; Message?: string }> })
          : {};
        if ((parsed.Errors ?? []).length > 0) {
          throw new Error(
            `aws s3api delete-objects reported errors: ${JSON.stringify(parsed.Errors)}`,
          );
        }
      }
    },
  };
}
