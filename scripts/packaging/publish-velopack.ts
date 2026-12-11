import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

import { VELOPACK_FEED_BASE_URL } from './product-identity';
import { createAwsCliS3Storage, type S3StoragePort } from './r2-storage';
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
  sha256File,
  verifyLocalFeedAssets,
  type VelopackReleaseFeed,
  type VerifiedFeedSummary,
} from './velopack-feed';

export type { S3StoragePort } from './r2-storage';

export async function prepareDeltaBaseFromHttp(options: {
  channel: string;
  outputDir: string;
  targetVersion?: string;
  feedBaseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ downloadedVersion: string | null; downloadedFile: string | null }> {
  const fetchFn = options.fetchImpl ?? fetch;
  const baseUrl = (options.feedBaseUrl ?? VELOPACK_FEED_BASE_URL).replace(/\/+$/, '');
  const feedFileName = feedFileNameForChannel(options.channel);
  const feedUrl = `${baseUrl}/${encodeURIComponent(options.channel)}/${encodeURIComponent(feedFileName)}`;

  const feedRes = await fetchFn(feedUrl);
  if (feedRes.status === 404) {
    console.log(`[VelopackPublish] no existing feed at ${feedUrl}; building initial full release.`);
    return { downloadedVersion: null, downloadedFile: null };
  }
  if (!feedRes.ok) {
    throw new Error(`Failed to fetch Velopack feed ${feedUrl}: HTTP ${feedRes.status}`);
  }
  const feed = parseVelopackFeed(await feedRes.text());
  const baseVersion = latestFullVersion(feed, options.targetVersion);
  const fullAsset = baseVersion
    ? feed.Assets.find(asset => asset.Version === baseVersion && asset.Type === FeedAssetType.Full)
    : undefined;
  if (!fullAsset) {
    return { downloadedVersion: null, downloadedFile: null };
  }

  const assetUrl = `${baseUrl}/${encodeURIComponent(options.channel)}/${encodeURIComponent(fullAsset.FileName)}`;
  const assetRes = await fetchFn(assetUrl);
  if (!assetRes.ok || !assetRes.body) {
    console.warn(
      `[VelopackPublish] previous full asset unavailable at ${assetUrl}; skipping delta base.`,
    );
    return { downloadedVersion: null, downloadedFile: null };
  }

  fs.mkdirSync(options.outputDir, { recursive: true });
  const destAsset = path.join(options.outputDir, fullAsset.FileName);
  const tmpAsset = `${destAsset}.part`;
  try {
    await pipeline(
      Readable.fromWeb(assetRes.body as unknown as Parameters<typeof Readable.fromWeb>[0]),
      fs.createWriteStream(tmpAsset),
    );
    const stat = fs.statSync(tmpAsset);
    const actualSha = sha256File(tmpAsset);
    if (
      stat.size !== fullAsset.Size ||
      actualSha.toLowerCase() !== fullAsset.SHA256.toLowerCase()
    ) {
      throw new Error(`Delta base integrity mismatch for ${fullAsset.FileName}`);
    }
    fs.renameSync(tmpAsset, destAsset);
  } catch (error) {
    fs.rmSync(tmpAsset, { force: true });
    throw error;
  }

  // Write a single-entry base feed containing ONLY the downloaded base so vpk generates the delta cleanly.
  fs.writeFileSync(
    path.join(options.outputDir, feedFileName),
    `${JSON.stringify({ Assets: [fullAsset] }, null, 2)}\n`,
    'utf8',
  );
  console.log(
    `[VelopackPublish] prepared HTTPS delta base ${fullAsset.FileName} (v${fullAsset.Version})`,
  );
  return { downloadedVersion: fullAsset.Version, downloadedFile: fullAsset.FileName };
}

export function publishChannelRelease(
  storage: S3StoragePort,
  options: { bucket: string; channel: string; dir: string; version: string; keepReleases?: number },
): VerifiedFeedSummary {
  const verified = verifyLocalFeedAssets(options.dir, options.channel, options.version);
  const feedKey = `${VELOPACK_R2_PREFIX}/${options.channel}/${verified.feedFileName}`;
  const rawExisting = storage.getObject(options.bucket, feedKey);
  const existingFeed = rawExisting ? parseVelopackFeed(rawExisting.toString('utf8')) : null;
  const mergedFeed = mergeVelopackFeeds(existingFeed, verified.feed, {
    targetVersion: options.version,
    keepReleases: options.keepReleases ?? DEFAULT_KEEP_RELEASES,
    allowRollback: true,
  });

  // 1. Upload immutable .nupkg payloads for target version only.
  for (const fileName of verified.nupkgFiles) {
    storage.putObject(
      options.bucket,
      `${VELOPACK_R2_PREFIX}/${options.channel}/${fileName}`,
      path.join(options.dir, fileName),
      { contentType: 'application/octet-stream', cacheControl: IMMUTABLE_CACHE_CONTROL },
    );
  }

  // 2. Archive immutable versioned installers + update live channel installers.
  for (const fileName of verified.installerFiles) {
    const filePath = path.join(options.dir, fileName);
    const contentType = resolveContentType(fileName);
    storage.putObject(
      options.bucket,
      `${VELOPACK_GENERATIONS_PREFIX}/${options.version}/${options.channel}/${fileName}`,
      filePath,
      { contentType, cacheControl: IMMUTABLE_CACHE_CONTROL },
    );
    storage.putObject(
      options.bucket,
      `${VELOPACK_R2_PREFIX}/${options.channel}/${fileName}`,
      filePath,
      { contentType, cacheControl: MUTABLE_CACHE_CONTROL },
    );
  }

  const shaPath = path.join(options.dir, 'SHA256SUMS.txt');
  if (fs.existsSync(shaPath)) {
    storage.putObject(
      options.bucket,
      `${VELOPACK_R2_PREFIX}/${options.channel}/SHA256SUMS.txt`,
      shaPath,
      { contentType: 'text/plain; charset=utf-8', cacheControl: MUTABLE_CACHE_CONTROL },
    );
  }

  // 3. Archive immutable merged generation snapshot, then publish live channel feed LAST.
  const tmpFeed = path.join(os.tmpdir(), `vpk-feed-${crypto.randomUUID()}.json`);
  try {
    fs.writeFileSync(tmpFeed, `${JSON.stringify(mergedFeed, null, 2)}\n`, 'utf8');
    storage.putObject(
      options.bucket,
      `${VELOPACK_GENERATIONS_PREFIX}/${options.version}/${options.channel}/${verified.feedFileName}`,
      tmpFeed,
      { contentType: 'application/json', cacheControl: IMMUTABLE_CACHE_CONTROL },
    );
    storage.putObject(options.bucket, feedKey, tmpFeed, {
      contentType: 'application/json',
      cacheControl: MUTABLE_CACHE_CONTROL,
    });
  } finally {
    fs.rmSync(tmpFeed, { force: true });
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
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velopack-promote-'));

  interface PlannedPromotion {
    betaChannel: string;
    stableChannel: string;
    stableFeedKey: string;
    stableFeedFile: string;
    previousFeedBytes: Buffer | null;
    mergedStable: VelopackReleaseFeed;
    nupkgsToCopy: string[];
    installers: Array<{
      archiveKey: string;
      liveKey: string;
      contentType: string;
      previousKey: string | null;
    }>;
  }

  // Phase 1: Validate ALL channels and build complete promotion plan before mutating any live key.
  const plans: PlannedPromotion[] = [];
  try {
    for (const base of channelBases) {
      const betaChannel = `${base}-beta`;
      const stableChannel = `${base}-stable`;
      const betaFeedFile = feedFileNameForChannel(betaChannel);
      const stableFeedFile = feedFileNameForChannel(stableChannel);
      const genBetaPrefix = `${VELOPACK_GENERATIONS_PREFIX}/${options.version}/${betaChannel}/`;
      const genBetaKey = `${genBetaPrefix}${betaFeedFile}`;
      const rawBetaFeed = storage.getObject(options.bucket, genBetaKey);
      if (!rawBetaFeed) {
        throw new Error(`Beta generation snapshot not found in R2: ${genBetaKey}`);
      }
      const betaFeed = parseVelopackFeed(rawBetaFeed.toString('utf8'));
      const stableFeedKey = `${VELOPACK_R2_PREFIX}/${stableChannel}/${stableFeedFile}`;
      const previousFeedBytes = storage.getObject(options.bucket, stableFeedKey);
      const existingStable = previousFeedBytes
        ? parseVelopackFeed(previousFeedBytes.toString('utf8'))
        : null;

      // Only carry target Deltas into stable when stable already has the exact base version beta diffed from.
      const betaBaseVersion = latestFullVersion(betaFeed, options.version);
      const stableHasExactBase = Boolean(
        betaBaseVersion &&
        existingStable?.Assets.some(
          asset => asset.Version === betaBaseVersion && asset.Type === FeedAssetType.Full,
        ),
      );
      const includeTargetDeltas = !options.allowRollback && stableHasExactBase;

      const mergedStable = mergeVelopackFeeds(existingStable, betaFeed, {
        targetVersion: options.version,
        keepReleases: options.keepReleases ?? DEFAULT_KEEP_RELEASES,
        allowRollback: options.allowRollback,
        includeTargetDeltas,
      });

      const stableKeys = new Set(
        storage
          .listObjects(options.bucket, `${VELOPACK_R2_PREFIX}/${stableChannel}/`)
          .map(o => o.Key),
      );
      const targetAssets = mergedStable.Assets.filter(asset => asset.Version === options.version);
      const nupkgsToCopy: string[] = [];
      for (const asset of targetAssets) {
        const destKey = `${VELOPACK_R2_PREFIX}/${stableChannel}/${asset.FileName}`;
        if (!stableKeys.has(destKey)) {
          nupkgsToCopy.push(asset.FileName);
        }
      }

      const genObjects = storage.listObjects(options.bucket, genBetaPrefix);
      const installers = genObjects
        .filter(obj => INSTALLER_FILE_RE.test(path.posix.basename(obj.Key)))
        .map(obj => {
          const origName = path.posix.basename(obj.Key);
          const renamed = resolveStandaloneInstallerRename(origName, betaChannel, stableChannel);
          const liveKey = `${VELOPACK_R2_PREFIX}/${stableChannel}/${renamed}`;
          return {
            archiveKey: obj.Key,
            liveKey,
            contentType: resolveContentType(renamed),
            previousKey: stableKeys.has(liveKey) ? liveKey : null,
          };
        });
      if (installers.length === 0) {
        throw new Error(`Archived installers missing under ${genBetaPrefix}`);
      }

      plans.push({
        betaChannel,
        stableChannel,
        stableFeedKey,
        stableFeedFile,
        previousFeedBytes,
        mergedStable,
        nupkgsToCopy,
        installers,
      });
    }

    // Phase 2a: Copy immutable .nupkg assets (safe, non-destructive).
    for (const plan of plans) {
      for (const fileName of plan.nupkgsToCopy) {
        storage.copyObject(
          options.bucket,
          `${VELOPACK_R2_PREFIX}/${plan.betaChannel}/${fileName}`,
          `${VELOPACK_R2_PREFIX}/${plan.stableChannel}/${fileName}`,
          { contentType: 'application/octet-stream', cacheControl: IMMUTABLE_CACHE_CONTROL },
        );
      }
    }

    // Phase 2b: Switch live installers & feeds with per-channel rollback snapshots.
    const switched: Array<{
      feedKey: string;
      previousFeedBytes: Buffer | null;
      installerBackups: Array<{ liveKey: string; backupKey: string | null; contentType: string }>;
    }> = [];

    try {
      for (const plan of plans) {
        const installerBackups: Array<{
          liveKey: string;
          backupKey: string | null;
          contentType: string;
        }> = [];
        for (const inst of plan.installers) {
          let backupKey: string | null = null;
          if (inst.previousKey) {
            backupKey = `${VELOPACK_GENERATIONS_PREFIX}/_rollback/${path.posix.basename(inst.liveKey)}`;
            storage.copyObject(options.bucket, inst.liveKey, backupKey, {
              contentType: inst.contentType,
              cacheControl: MUTABLE_CACHE_CONTROL,
            });
          }
          installerBackups.push({
            liveKey: inst.liveKey,
            backupKey,
            contentType: inst.contentType,
          });
          storage.copyObject(options.bucket, inst.archiveKey, inst.liveKey, {
            contentType: inst.contentType,
            cacheControl: MUTABLE_CACHE_CONTROL,
          });
        }

        const mergedFeedPath = path.join(tempDir, plan.stableFeedFile);
        fs.writeFileSync(mergedFeedPath, `${JSON.stringify(plan.mergedStable, null, 2)}\n`, 'utf8');
        storage.putObject(
          options.bucket,
          `${VELOPACK_GENERATIONS_PREFIX}/${options.version}/${plan.stableChannel}/${plan.stableFeedFile}`,
          mergedFeedPath,
          { contentType: 'application/json', cacheControl: IMMUTABLE_CACHE_CONTROL },
        );

        switched.push({
          feedKey: plan.stableFeedKey,
          previousFeedBytes: plan.previousFeedBytes,
          installerBackups,
        });
        storage.putObject(options.bucket, plan.stableFeedKey, mergedFeedPath, {
          contentType: 'application/json',
          cacheControl: MUTABLE_CACHE_CONTROL,
        });
      }
    } catch (error) {
      for (const item of switched) {
        try {
          if (item.previousFeedBytes) {
            const p = path.join(tempDir, `rb-${path.posix.basename(item.feedKey)}`);
            fs.writeFileSync(p, item.previousFeedBytes);
            storage.putObject(options.bucket, item.feedKey, p, {
              contentType: 'application/json',
              cacheControl: MUTABLE_CACHE_CONTROL,
            });
          } else {
            storage.deleteObjects(options.bucket, [item.feedKey]);
          }
        } catch (rbErr) {
          console.error(`[VelopackPublish] rollback feed failed for ${item.feedKey}:`, rbErr);
        }
        for (const inst of item.installerBackups) {
          try {
            if (inst.backupKey) {
              storage.copyObject(options.bucket, inst.backupKey, inst.liveKey, {
                contentType: inst.contentType,
                cacheControl: MUTABLE_CACHE_CONTROL,
              });
            } else {
              storage.deleteObjects(options.bucket, [inst.liveKey]);
            }
          } catch (rbErr) {
            console.error(
              `[VelopackPublish] rollback installer failed for ${inst.liveKey}:`,
              rbErr,
            );
          }
        }
      }
      throw error;
    }

    const promotedChannels = plans.map(p => p.stableChannel);
    console.log(
      `[VelopackPublish] promoted v${options.version} to stable (${promotedChannels.join(', ')})`,
    );
    return { promotedChannels };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export function cleanupVelopackStorage(
  storage: S3StoragePort,
  options: { bucket: string; graceDays?: number; dryRun?: boolean },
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

  const plan = planVelopackCleanup(activeFeeds, objects, { graceDays: options.graceDays });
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

function readFlag(argv: string[], flag: string): string {
  const index = argv.indexOf(flag);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : '';
}

function parseNonNegInt(raw: string, fallback: number, name: string, min = 0): number {
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`Invalid integer for ${name}: "${raw}"`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`${name} must be an integer >= ${min}, got "${raw}"`);
  }
  return value;
}

async function runCli(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  const bucket = readFlag(rest, '--bucket') || process.env.R2_BUCKET || 'zhiyuan-releases';
  const storage = createAwsCliS3Storage();

  if (command === 'verify-local') {
    const channel = readFlag(rest, '--channel');
    const rawDir = readFlag(rest, '--dir');
    const version = readFlag(rest, '--version') || undefined;
    if (!channel || !rawDir)
      throw new Error('Usage: verify-local --channel <ch> --dir <dir> [--version <ver>]');
    const summary = verifyLocalFeedAssets(path.resolve(rawDir), channel, version);
    console.log(
      `[VelopackPublish] verified ${summary.channel}: ${summary.nupkgFiles.length} nupkg, ${summary.installerFiles.length} installer`,
    );
    return;
  }
  if (command === 'prepare-delta') {
    const channel = readFlag(rest, '--channel');
    const rawOut = readFlag(rest, '--out');
    const targetVersion = readFlag(rest, '--version') || undefined;
    const feedBaseUrl = readFlag(rest, '--feed-base-url') || undefined;
    if (!channel || !rawOut)
      throw new Error('Usage: prepare-delta --channel <ch> --out <dir> [--version <ver>]');
    await prepareDeltaBaseFromHttp({
      channel,
      outputDir: path.resolve(rawOut),
      targetVersion,
      feedBaseUrl,
    });
    return;
  }
  if (command === 'publish') {
    const channel = readFlag(rest, '--channel');
    const rawDir = readFlag(rest, '--dir');
    const version = readFlag(rest, '--version');
    const keepReleases = parseNonNegInt(
      readFlag(rest, '--keep-releases'),
      DEFAULT_KEEP_RELEASES,
      '--keep-releases',
      1,
    );
    if (!channel || !rawDir || !version) {
      throw new Error('Usage: publish --bucket <bkt> --channel <ch> --dir <dir> --version <ver>');
    }
    publishChannelRelease(storage, {
      bucket,
      channel,
      dir: path.resolve(rawDir),
      version,
      keepReleases,
    });
    return;
  }
  if (command === 'promote') {
    const version = readFlag(rest, '--version');
    const channelsRaw = readFlag(rest, '--channels');
    const allowRollback = rest.includes('--allow-rollback');
    const keepReleases = parseNonNegInt(
      readFlag(rest, '--keep-releases'),
      DEFAULT_KEEP_RELEASES,
      '--keep-releases',
      1,
    );
    if (!version)
      throw new Error(
        'Usage: promote --bucket <bkt> --version <ver> [--channels csv] [--allow-rollback]',
      );
    const channelBases = channelsRaw
      ? channelsRaw
          .split(',')
          .map(item => item.trim())
          .filter(Boolean)
      : DEFAULT_COMMUNITY_CHANNEL_BASES;
    promoteReleaseToStable(storage, { bucket, version, channelBases, allowRollback, keepReleases });
    return;
  }
  if (command === 'collect-github-assets') {
    const rawDir = readFlag(rest, '--dir');
    const rawOut = readFlag(rest, '--out');
    const version = readFlag(rest, '--version');
    const channelsRaw = readFlag(rest, '--channels');
    if (!rawDir || !rawOut || !version) {
      throw new Error('Usage: collect-github-assets --dir <root> --out <dir> --version <ver>');
    }
    const expectedChannels = channelsRaw
      ? channelsRaw
          .split(',')
          .map(item => item.trim())
          .filter(Boolean)
      : DEFAULT_COMMUNITY_CHANNEL_BASES.map(base => `${base}-beta`);
    collectGitHubReleaseAssets({
      candidatesRoot: path.resolve(rawDir),
      outputDir: path.resolve(rawOut),
      version,
      expectedChannels,
    });
    return;
  }
  if (command === 'cleanup') {
    const graceDays = parseNonNegInt(
      readFlag(rest, '--grace-days'),
      DEFAULT_CLEANUP_GRACE_DAYS,
      '--grace-days',
      0,
    );
    const dryRun = rest.includes('--dry-run');
    cleanupVelopackStorage(storage, { bucket, graceDays, dryRun });
    return;
  }
  if (command === 'legacy-cutoff') {
    const rawOut = readFlag(rest, '--out');
    const downloadUrl = readFlag(rest, '--download-url') || 'https://rongxzyai.com/download';
    const cutoffVersion = readFlag(rest, '--cutoff-version') || undefined;
    if (!rawOut) throw new Error('Usage: legacy-cutoff --out <file> [--download-url <url>]');
    const out = path.resolve(rawOut);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(
      out,
      `${JSON.stringify(buildLegacyCutoffNotice({ downloadUrl, cutoffVersion }), null, 2)}\n`,
      'utf8',
    );
    return;
  }
  throw new Error(`Unknown command "${command ?? ''}"`);
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  await runCli(process.argv.slice(2));
}
