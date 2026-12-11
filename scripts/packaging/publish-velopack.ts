import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_CLEANUP_GRACE_DAYS,
  DEFAULT_COMMUNITY_CHANNEL_BASES,
  DEFAULT_KEEP_RELEASES,
  FeedAssetType,
  IMMUTABLE_CACHE_CONTROL,
  INSTALLER_FILE_RE,
  MUTABLE_CACHE_CONTROL,
  VELOPACK_GENERATIONS_PREFIX,
  VELOPACK_R2_PREFIX,
  buildLegacyCutoffNotice,
  collectGitHubReleaseAssets,
  feedFileNameForChannel,
  latestFullVersion,
  mergeVelopackFeeds,
  parseVelopackFeed,
  planVelopackCleanup,
  resolveContentType,
  resolveStandaloneInstallerRename,
  verifyLocalFeedAssets,
  type S3ObjectEntry,
  type VelopackReleaseFeed,
  type VerifiedFeedSummary,
} from './velopack-feed';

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

export function prepareDeltaBase(
  storage: S3StoragePort,
  options: { bucket: string; channel: string; outputDir: string },
): { downloadedVersion: string | null; downloadedFile: string | null } {
  const feedFileName = feedFileNameForChannel(options.channel);
  const feedKey = `${VELOPACK_R2_PREFIX}/${options.channel}/${feedFileName}`;
  const rawFeed = storage.getObject(options.bucket, feedKey);
  if (!rawFeed) {
    console.log(`[VelopackPublish] no existing feed at ${feedKey}; building initial full release.`);
    return { downloadedVersion: null, downloadedFile: null };
  }
  const feed = parseVelopackFeed(rawFeed.toString('utf8'));
  const latest = latestFullVersion(feed);
  const fullAsset = latest
    ? feed.Assets.find(asset => asset.Version === latest && asset.Type === FeedAssetType.Full)
    : undefined;
  if (!fullAsset) {
    return { downloadedVersion: null, downloadedFile: null };
  }

  const nupkgKey = `${VELOPACK_R2_PREFIX}/${options.channel}/${fullAsset.FileName}`;
  const nupkgBytes = storage.getObject(options.bucket, nupkgKey);
  if (!nupkgBytes) {
    console.warn(
      `[VelopackPublish] previous full asset missing at ${nupkgKey}; skipping delta base.`,
    );
    return { downloadedVersion: null, downloadedFile: null };
  }

  fs.mkdirSync(options.outputDir, { recursive: true });
  fs.writeFileSync(path.join(options.outputDir, feedFileName), rawFeed);
  fs.writeFileSync(path.join(options.outputDir, fullAsset.FileName), nupkgBytes);
  console.log(
    `[VelopackPublish] prepared delta base ${fullAsset.FileName} (v${fullAsset.Version}) in ${options.outputDir}`,
  );
  return { downloadedVersion: fullAsset.Version, downloadedFile: fullAsset.FileName };
}

export function publishChannelRelease(
  storage: S3StoragePort,
  options: { bucket: string; channel: string; dir: string; version: string },
): VerifiedFeedSummary {
  const verified = verifyLocalFeedAssets(options.dir, options.channel, options.version);

  const payloadFiles = [
    ...verified.nupkgFiles,
    ...verified.installerFiles,
    ...(fs.existsSync(path.join(options.dir, 'SHA256SUMS.txt')) ? ['SHA256SUMS.txt'] : []),
  ];

  // Upload payloads before mutating any feed index.
  for (const fileName of payloadFiles) {
    const filePath = path.join(options.dir, fileName);
    const key = `${VELOPACK_R2_PREFIX}/${options.channel}/${fileName}`;
    const isMutable = INSTALLER_FILE_RE.test(fileName) || fileName === 'SHA256SUMS.txt';
    storage.putObject(options.bucket, key, filePath, {
      contentType: resolveContentType(fileName),
      cacheControl: isMutable ? MUTABLE_CACHE_CONTROL : IMMUTABLE_CACHE_CONTROL,
    });
  }

  // Archive immutable generation snapshot for promotion/rollback auditability.
  const feedPath = path.join(options.dir, verified.feedFileName);
  storage.putObject(
    options.bucket,
    `${VELOPACK_GENERATIONS_PREFIX}/${options.version}/${options.channel}/${verified.feedFileName}`,
    feedPath,
    { contentType: 'application/json', cacheControl: IMMUTABLE_CACHE_CONTROL },
  );

  // Publish live channel feed LAST with no-store.
  storage.putObject(
    options.bucket,
    `${VELOPACK_R2_PREFIX}/${options.channel}/${verified.feedFileName}`,
    feedPath,
    { contentType: 'application/json', cacheControl: MUTABLE_CACHE_CONTROL },
  );

  const assetsJsonPath = path.join(options.dir, `assets.${options.channel}.json`);
  if (fs.existsSync(assetsJsonPath)) {
    storage.putObject(
      options.bucket,
      `${VELOPACK_R2_PREFIX}/${options.channel}/assets.${options.channel}.json`,
      assetsJsonPath,
      { contentType: 'application/json', cacheControl: MUTABLE_CACHE_CONTROL },
    );
  }

  console.log(
    `[VelopackPublish] published ${options.channel} v${options.version} (${verified.nupkgFiles.length} nupkg, ${verified.installerFiles.length} installer)`,
  );
  return verified;
}

export function promoteReleaseToStable(
  storage: S3StoragePort,
  options: {
    bucket: string;
    version: string;
    channelBases?: readonly string[];
    allowRollback?: boolean;
    keepReleases?: number;
  },
): { promotedChannels: string[] } {
  const channelBases = options.channelBases ?? DEFAULT_COMMUNITY_CHANNEL_BASES;
  const previousSnapshots: Array<{ key: string; bytes: Buffer | null }> = [];
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velopack-promote-'));

  try {
    const promotedChannels: string[] = [];
    for (const base of channelBases) {
      const betaChannel = `${base}-beta`;
      const stableChannel = `${base}-stable`;
      const betaFeedFile = feedFileNameForChannel(betaChannel);
      const stableFeedFile = feedFileNameForChannel(stableChannel);

      const genBetaKey = `${VELOPACK_GENERATIONS_PREFIX}/${options.version}/${betaChannel}/${betaFeedFile}`;
      const rawBetaFeed = storage.getObject(options.bucket, genBetaKey);
      if (!rawBetaFeed) {
        throw new Error(`Beta generation snapshot not found in R2: ${genBetaKey}`);
      }
      const betaFeed = parseVelopackFeed(rawBetaFeed.toString('utf8'));

      const stableFeedKey = `${VELOPACK_R2_PREFIX}/${stableChannel}/${stableFeedFile}`;
      const rawExistingStable = storage.getObject(options.bucket, stableFeedKey);
      const existingStable = rawExistingStable
        ? parseVelopackFeed(rawExistingStable.toString('utf8'))
        : null;

      const mergedStable = mergeVelopackFeeds(existingStable, betaFeed, {
        targetVersion: options.version,
        keepReleases: options.keepReleases,
        allowRollback: options.allowRollback,
      });

      const targetAssets = betaFeed.Assets.filter(asset => asset.Version === options.version);
      for (const asset of targetAssets) {
        storage.copyObject(
          options.bucket,
          `${VELOPACK_R2_PREFIX}/${betaChannel}/${asset.FileName}`,
          `${VELOPACK_R2_PREFIX}/${stableChannel}/${asset.FileName}`,
          { contentType: 'application/octet-stream', cacheControl: IMMUTABLE_CACHE_CONTROL },
        );
      }

      const betaObjects = storage.listObjects(
        options.bucket,
        `${VELOPACK_R2_PREFIX}/${betaChannel}/`,
      );
      for (const obj of betaObjects) {
        const fileName = path.posix.basename(obj.Key);
        if (!INSTALLER_FILE_RE.test(fileName)) continue;
        const renamed = resolveStandaloneInstallerRename(fileName, betaChannel, stableChannel);
        storage.copyObject(
          options.bucket,
          obj.Key,
          `${VELOPACK_R2_PREFIX}/${stableChannel}/${renamed}`,
          { contentType: resolveContentType(renamed), cacheControl: MUTABLE_CACHE_CONTROL },
        );
      }

      const mergedFeedPath = path.join(tempDir, stableFeedFile);
      fs.writeFileSync(mergedFeedPath, `${JSON.stringify(mergedStable, null, 2)}\n`, 'utf8');

      storage.putObject(
        options.bucket,
        `${VELOPACK_GENERATIONS_PREFIX}/${options.version}/${stableChannel}/${stableFeedFile}`,
        mergedFeedPath,
        { contentType: 'application/json', cacheControl: IMMUTABLE_CACHE_CONTROL },
      );

      previousSnapshots.push({ key: stableFeedKey, bytes: rawExistingStable });
      storage.putObject(options.bucket, stableFeedKey, mergedFeedPath, {
        contentType: 'application/json',
        cacheControl: MUTABLE_CACHE_CONTROL,
      });
      promotedChannels.push(stableChannel);
    }

    console.log(
      `[VelopackPublish] promoted v${options.version} to stable (${promotedChannels.join(', ')})`,
    );
    return { promotedChannels };
  } catch (error) {
    for (const snapshot of previousSnapshots) {
      if (snapshot.bytes) {
        const rollbackPath = path.join(tempDir, `rollback-${path.posix.basename(snapshot.key)}`);
        fs.writeFileSync(rollbackPath, snapshot.bytes);
        storage.putObject(options.bucket, snapshot.key, rollbackPath, {
          contentType: 'application/json',
          cacheControl: MUTABLE_CACHE_CONTROL,
        });
      } else {
        storage.deleteObjects(options.bucket, [snapshot.key]);
      }
    }
    throw error;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export function cleanupVelopackStorage(
  storage: S3StoragePort,
  options: { bucket: string; keepReleases?: number; graceDays?: number; dryRun?: boolean },
): { kept: number; deleted: number; deleteKeys: string[] } {
  const objects = storage.listObjects(options.bucket, `${VELOPACK_R2_PREFIX}/`);
  const activeFeeds: Record<string, VelopackReleaseFeed> = {};

  for (const obj of objects) {
    const match = obj.Key.match(
      new RegExp(`^${VELOPACK_R2_PREFIX}/([^/]+)/releases\\.([^/]+)\\.json$`),
    );
    if (!match || match[1] !== match[2]) continue;
    const raw = storage.getObject(options.bucket, obj.Key);
    if (!raw) continue;
    activeFeeds[match[1]] = parseVelopackFeed(raw.toString('utf8'));
  }

  const plan = planVelopackCleanup(activeFeeds, objects, {
    keepReleases: options.keepReleases,
    graceDays: options.graceDays,
  });

  if (!options.dryRun && plan.deleteKeys.length > 0) {
    storage.deleteObjects(options.bucket, plan.deleteKeys);
  }
  console.log(
    `[VelopackPublish] cleanup${options.dryRun ? ' (dry-run)' : ''}: kept=${plan.keepKeys.length} deleted=${plan.deleteKeys.length}`,
  );
  return {
    kept: plan.keepKeys.length,
    deleted: options.dryRun ? 0 : plan.deleteKeys.length,
    deleteKeys: plan.deleteKeys,
  };
}

function runAws(args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync('aws', args, { encoding: 'utf8' });
  if (result.error) {
    throw new Error(`Failed to invoke aws CLI: ${result.error.message}`);
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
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
        if (res.status !== 0) {
          throw new Error(`aws s3api list-objects-v2 failed for ${prefix}: ${res.stderr}`);
        }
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
      const chunkSize = 500;
      for (let i = 0; i < keys.length; i += chunkSize) {
        const batch = keys.slice(i, i + chunkSize).map(Key => ({ Key }));
        const payload = JSON.stringify({ Objects: batch, Quiet: true });
        const res = runAws(['s3api', 'delete-objects', '--bucket', bucket, '--delete', payload]);
        if (res.status !== 0) {
          throw new Error(`aws s3api delete-objects failed: ${res.stderr}`);
        }
      }
    },
  };
}

function readFlag(argv: string[], flag: string): string {
  const index = argv.indexOf(flag);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : '';
}

function runCli(argv: string[]): void {
  const [command, ...rest] = argv;
  const bucket = readFlag(rest, '--bucket') || process.env.R2_BUCKET || 'zhiyuan-releases';
  const storage = createAwsCliS3Storage();

  if (command === 'verify-local') {
    const channel = readFlag(rest, '--channel');
    const dir = path.resolve(readFlag(rest, '--dir'));
    const version = readFlag(rest, '--version') || undefined;
    if (!channel || !dir)
      throw new Error('Usage: verify-local --channel <ch> --dir <dir> [--version <ver>]');
    const summary = verifyLocalFeedAssets(dir, channel, version);
    console.log(
      `[VelopackPublish] verified ${summary.channel}: ${summary.nupkgFiles.length} nupkg, ${summary.installerFiles.length} installer`,
    );
    return;
  }
  if (command === 'prepare-delta') {
    const channel = readFlag(rest, '--channel');
    const outputDir = path.resolve(readFlag(rest, '--out'));
    if (!channel || !outputDir) {
      throw new Error('Usage: prepare-delta --bucket <bkt> --channel <ch> --out <dir>');
    }
    prepareDeltaBase(storage, { bucket, channel, outputDir });
    return;
  }
  if (command === 'publish') {
    const channel = readFlag(rest, '--channel');
    const dir = path.resolve(readFlag(rest, '--dir'));
    const version = readFlag(rest, '--version');
    if (!channel || !dir || !version) {
      throw new Error('Usage: publish --bucket <bkt> --channel <ch> --dir <dir> --version <ver>');
    }
    publishChannelRelease(storage, { bucket, channel, dir, version });
    return;
  }
  if (command === 'promote') {
    const version = readFlag(rest, '--version');
    const channelsRaw = readFlag(rest, '--channels');
    const allowRollback = rest.includes('--allow-rollback');
    if (!version) {
      throw new Error(
        'Usage: promote --bucket <bkt> --version <ver> [--channels csv] [--allow-rollback]',
      );
    }
    const channelBases = channelsRaw
      ? channelsRaw
          .split(',')
          .map(item => item.trim())
          .filter(Boolean)
      : DEFAULT_COMMUNITY_CHANNEL_BASES;
    promoteReleaseToStable(storage, { bucket, version, channelBases, allowRollback });
    return;
  }
  if (command === 'collect-github-assets') {
    const candidatesRoot = path.resolve(readFlag(rest, '--dir'));
    const outputDir = path.resolve(readFlag(rest, '--out'));
    const version = readFlag(rest, '--version');
    const channelsRaw = readFlag(rest, '--channels');
    if (!candidatesRoot || !outputDir || !version) {
      throw new Error('Usage: collect-github-assets --dir <root> --out <dir> --version <ver>');
    }
    const expectedChannels = channelsRaw
      ? channelsRaw
          .split(',')
          .map(item => item.trim())
          .filter(Boolean)
      : DEFAULT_COMMUNITY_CHANNEL_BASES.map(base => `${base}-beta`);
    collectGitHubReleaseAssets({ candidatesRoot, outputDir, version, expectedChannels });
    return;
  }
  if (command === 'cleanup') {
    const keepReleases = Number(readFlag(rest, '--keep-releases') || DEFAULT_KEEP_RELEASES);
    const graceDays = Number(readFlag(rest, '--grace-days') || DEFAULT_CLEANUP_GRACE_DAYS);
    const dryRun = rest.includes('--dry-run');
    cleanupVelopackStorage(storage, { bucket, keepReleases, graceDays, dryRun });
    return;
  }
  if (command === 'legacy-cutoff') {
    const out = path.resolve(readFlag(rest, '--out'));
    const downloadUrl = readFlag(rest, '--download-url') || 'https://rongxzyai.com/download';
    const cutoffVersion = readFlag(rest, '--cutoff-version') || undefined;
    if (!out) throw new Error('Usage: legacy-cutoff --out <file> [--download-url <url>]');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(
      out,
      `${JSON.stringify(buildLegacyCutoffNotice({ downloadUrl, cutoffVersion }), null, 2)}\n`,
      'utf8',
    );
    return;
  }

  throw new Error(
    `Unknown command "${command ?? ''}". Expected: prepare-delta | publish | promote | collect-github-assets | cleanup | legacy-cutoff`,
  );
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  runCli(process.argv.slice(2));
}
