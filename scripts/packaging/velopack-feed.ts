import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import semver from 'semver';

import { VELOPACK_FEED_BASE_URL } from './product-identity';

export const VELOPACK_R2_PREFIX = 'v2/velopack';
export const VELOPACK_GENERATIONS_PREFIX = 'v2/generations';
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const MUTABLE_CACHE_CONTROL = 'no-store';
export const DEFAULT_KEEP_RELEASES = 5;
export const DEFAULT_CLEANUP_GRACE_DAYS = 7;

export const DEFAULT_COMMUNITY_CHANNEL_BASES = [
  'win-x64-lite',
  'win-x64-cuda',
  'osx-arm64-cpu',
  'osx-x64-cpu',
] as const;

export const FeedAssetType = {
  Full: 'Full',
  Delta: 'Delta',
} as const;

export type FeedAssetType = (typeof FeedAssetType)[keyof typeof FeedAssetType];

export interface VelopackFeedAsset {
  PackageId: string;
  Version: string;
  Type: FeedAssetType;
  FileName: string;
  SHA1?: string;
  SHA256: string;
  Size: number;
  NotesMarkdown?: string;
  NotesHTML?: string;
}

export interface VelopackReleaseFeed {
  Assets: VelopackFeedAsset[];
}

export interface VerifiedFeedSummary {
  channel: string;
  feedFileName: string;
  feed: VelopackReleaseFeed;
  nupkgFiles: string[];
  installerFiles: string[];
}

export interface S3ObjectEntry {
  Key: string;
  LastModified?: string;
}

const SAFE_FILENAME_RE = /^[A-Za-z0-9._-]+$/;
export const INSTALLER_FILE_RE = /\.(?:exe|msi|pkg|dmg)$/i;

export function assertSafeFileName(fileName: string): void {
  if (!SAFE_FILENAME_RE.test(fileName) || fileName === '.' || fileName === '..') {
    throw new Error(`Unsafe Velopack asset filename: "${fileName}"`);
  }
}

export function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

export function resolveContentType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.txt')) return 'text/plain; charset=utf-8';
  if (lower.endsWith('.exe')) return 'application/vnd.microsoft.portable-executable';
  if (lower.endsWith('.msi')) return 'application/x-msi';
  if (lower.endsWith('.dmg')) return 'application/x-apple-diskimage';
  return 'application/octet-stream';
}

export function feedFileNameForChannel(channel: string): string {
  return `releases.${channel}.json`;
}

export function parseVelopackFeed(rawJson: string): VelopackReleaseFeed {
  const parsed = JSON.parse(rawJson) as { Assets?: unknown };
  if (!parsed || !Array.isArray(parsed.Assets)) {
    throw new Error('Invalid Velopack feed: missing Assets array.');
  }
  const assets: VelopackFeedAsset[] = parsed.Assets.map(entry => {
    const asset = entry as Partial<VelopackFeedAsset>;
    if (
      typeof asset.PackageId !== 'string' ||
      !asset.PackageId ||
      typeof asset.Version !== 'string' ||
      !semver.valid(asset.Version) ||
      (asset.Type !== FeedAssetType.Full && asset.Type !== FeedAssetType.Delta) ||
      typeof asset.FileName !== 'string' ||
      typeof asset.SHA256 !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(asset.SHA256) ||
      typeof asset.Size !== 'number' ||
      !Number.isInteger(asset.Size) ||
      asset.Size <= 0
    ) {
      throw new Error(`Malformed Velopack feed asset entry: ${JSON.stringify(entry)}`);
    }
    assertSafeFileName(asset.FileName);
    return {
      PackageId: asset.PackageId,
      Version: asset.Version,
      Type: asset.Type,
      FileName: asset.FileName,
      ...(typeof asset.SHA1 === 'string' ? { SHA1: asset.SHA1 } : {}),
      SHA256: asset.SHA256,
      Size: asset.Size,
      ...(typeof asset.NotesMarkdown === 'string' ? { NotesMarkdown: asset.NotesMarkdown } : {}),
      ...(typeof asset.NotesHTML === 'string' ? { NotesHTML: asset.NotesHTML } : {}),
    };
  });
  return { Assets: assets };
}

export function verifyLocalFeedAssets(
  feedDir: string,
  channel: string,
  expectedVersion?: string,
): VerifiedFeedSummary {
  const feedFileName = feedFileNameForChannel(channel);
  const feedPath = path.join(feedDir, feedFileName);
  if (!fs.existsSync(feedPath)) {
    throw new Error(`Missing Velopack feed file: ${feedPath}`);
  }
  const feed = parseVelopackFeed(fs.readFileSync(feedPath, 'utf8'));
  if (feed.Assets.length === 0) {
    throw new Error(`Velopack feed ${feedFileName} contains no assets.`);
  }
  if (
    expectedVersion &&
    !feed.Assets.some(
      asset => asset.Version === expectedVersion && asset.Type === FeedAssetType.Full,
    )
  ) {
    throw new Error(
      `Velopack feed ${feedFileName} does not contain a Full asset for version ${expectedVersion}.`,
    );
  }

  const nupkgSet = new Set<string>();
  for (const asset of feed.Assets) {
    const assetPath = path.join(feedDir, asset.FileName);
    if (!fs.existsSync(assetPath)) {
      throw new Error(`Feed asset missing on disk: ${assetPath}`);
    }
    const stat = fs.statSync(assetPath);
    if (stat.size !== asset.Size) {
      throw new Error(
        `Size mismatch for ${asset.FileName}: expected ${asset.Size}, got ${stat.size}`,
      );
    }
    const actualSha = sha256File(assetPath);
    if (actualSha.toLowerCase() !== asset.SHA256.toLowerCase()) {
      throw new Error(
        `SHA256 mismatch for ${asset.FileName}: expected ${asset.SHA256}, got ${actualSha}`,
      );
    }
    nupkgSet.add(asset.FileName);
  }

  const installerFiles = fs
    .readdirSync(feedDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && INSTALLER_FILE_RE.test(entry.name))
    .map(entry => entry.name)
    .sort();

  return {
    channel,
    feedFileName,
    feed,
    nupkgFiles: [...nupkgSet].sort(),
    installerFiles,
  };
}

export function resolveStandaloneInstallerRename(
  fileName: string,
  fromChannel: string,
  toChannel: string,
): string {
  assertSafeFileName(fileName);
  const token = `-${fromChannel}`;
  const index = fileName.indexOf(token);
  if (index === -1) return fileName;
  return `${fileName.slice(0, index)}-${toChannel}${fileName.slice(index + token.length)}`;
}

export function latestFullVersion(feed: VelopackReleaseFeed | null): string | null {
  if (!feed) return null;
  const versions = feed.Assets.filter(asset => asset.Type === FeedAssetType.Full).map(
    asset => asset.Version,
  );
  if (versions.length === 0) return null;
  versions.sort((left, right) => semver.rcompare(left, right));
  return versions[0] ?? null;
}

export function mergeVelopackFeeds(
  existing: VelopackReleaseFeed | null,
  incoming: VelopackReleaseFeed,
  options: { targetVersion: string; keepReleases?: number; allowRollback?: boolean },
): VelopackReleaseFeed {
  const keepReleases = options.keepReleases ?? DEFAULT_KEEP_RELEASES;
  const currentLatest = latestFullVersion(existing);
  if (currentLatest && !options.allowRollback && semver.lt(options.targetVersion, currentLatest)) {
    throw new Error(
      `Refusing non-monotonic promotion from ${currentLatest} to ${options.targetVersion} without --allow-rollback.`,
    );
  }

  const targetAssets = incoming.Assets.filter(asset => asset.Version === options.targetVersion);
  if (!targetAssets.some(asset => asset.Type === FeedAssetType.Full)) {
    throw new Error(`Incoming feed is missing a Full package for ${options.targetVersion}.`);
  }

  const retainedExisting = (existing?.Assets ?? []).filter(asset => {
    if (options.allowRollback && semver.gt(asset.Version, options.targetVersion)) {
      return false;
    }
    return asset.Version !== options.targetVersion;
  });

  const byFileName = new Map<string, VelopackFeedAsset>();
  for (const asset of [...targetAssets, ...retainedExisting]) {
    byFileName.set(asset.FileName, asset);
  }

  const distinctVersions = [...new Set([...byFileName.values()].map(asset => asset.Version))].sort(
    (left, right) => semver.rcompare(left, right),
  );
  const keptVersions = new Set(distinctVersions.slice(0, Math.max(1, keepReleases)));

  const merged = [...byFileName.values()]
    .filter(asset => keptVersions.has(asset.Version))
    .sort((left, right) => {
      const cmp = semver.rcompare(left.Version, right.Version);
      if (cmp !== 0) return cmp;
      if (left.Type !== right.Type) return left.Type === FeedAssetType.Full ? -1 : 1;
      return left.FileName.localeCompare(right.FileName);
    });

  return { Assets: merged };
}

export function planVelopackCleanup(
  activeFeeds: Record<string, VelopackReleaseFeed>,
  r2Objects: S3ObjectEntry[],
  options: { nowMs?: number; graceDays?: number; keepReleases?: number } = {},
): { keepKeys: string[]; deleteKeys: string[] } {
  const nowMs = options.nowMs ?? Date.now();
  const graceMs = (options.graceDays ?? DEFAULT_CLEANUP_GRACE_DAYS) * 24 * 60 * 60 * 1000;
  const keepReleases = options.keepReleases ?? DEFAULT_KEEP_RELEASES;

  const activeReferencedKeys = new Set<string>();
  for (const [channel, feed] of Object.entries(activeFeeds)) {
    const versions = [...new Set(feed.Assets.map(asset => asset.Version))].sort((left, right) =>
      semver.rcompare(left, right),
    );
    const kept = new Set(versions.slice(0, Math.max(1, keepReleases)));
    for (const asset of feed.Assets) {
      if (kept.has(asset.Version)) {
        activeReferencedKeys.add(`${VELOPACK_R2_PREFIX}/${channel}/${asset.FileName}`);
      }
    }
  }

  const keepKeys: string[] = [];
  const deleteKeys: string[] = [];

  for (const entry of r2Objects) {
    if (!entry.Key.startsWith(`${VELOPACK_R2_PREFIX}/`)) continue;
    if (!entry.Key.toLowerCase().endsWith('.nupkg')) {
      keepKeys.push(entry.Key);
      continue;
    }
    const lastModifiedMs = entry.LastModified ? Date.parse(entry.LastModified) : Number.NaN;
    const withinGrace = Number.isFinite(lastModifiedMs) && nowMs - lastModifiedMs < graceMs;
    if (activeReferencedKeys.has(entry.Key) || withinGrace) {
      keepKeys.push(entry.Key);
    } else {
      deleteKeys.push(entry.Key);
    }
  }

  return { keepKeys: keepKeys.sort(), deleteKeys: deleteKeys.sort() };
}

export function buildLegacyCutoffNotice(options: {
  downloadUrl: string;
  cutoffVersion?: string;
  message?: string;
}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    retired: true,
    feedBaseUrl: VELOPACK_FEED_BASE_URL,
    downloadUrl: options.downloadUrl,
    cutoffVersion: options.cutoffVersion ?? null,
    message:
      options.message ??
      'This update endpoint has been retired. Please download the latest installer from the official download page.',
  };
}

export function collectGitHubReleaseAssets(options: {
  candidatesRoot: string;
  outputDir: string;
  version: string;
  expectedChannels: readonly string[];
}): { assets: string[] } {
  fs.mkdirSync(options.outputDir, { recursive: true });
  if (fs.readdirSync(options.outputDir).length > 0) {
    throw new Error(`GitHub release asset output directory must be empty: ${options.outputDir}`);
  }

  const collected: string[] = [];
  const checksumLines: string[] = [];

  for (const channel of options.expectedChannels) {
    const channelDir = path.join(options.candidatesRoot, channel);
    const verified = verifyLocalFeedAssets(channelDir, channel, options.version);
    if (verified.installerFiles.length === 0) {
      throw new Error(`No standalone installer found in ${channelDir}`);
    }
    for (const fileName of verified.installerFiles) {
      const destName = fileName.includes(options.version)
        ? fileName
        : `${path.parse(fileName).name}-${options.version}${path.parse(fileName).ext}`;
      const srcPath = path.join(channelDir, fileName);
      const destPath = path.join(options.outputDir, destName);
      fs.copyFileSync(srcPath, destPath, fs.constants.COPYFILE_EXCL);
      checksumLines.push(`${sha256File(destPath)}  ${destName}`);
      collected.push(destName);
    }
  }

  fs.writeFileSync(
    path.join(options.outputDir, 'SHA256SUMS.txt'),
    `${checksumLines.sort().join('\n')}\n`,
    'utf8',
  );
  collected.push('SHA256SUMS.txt');
  return { assets: collected };
}
