import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

import {
  cleanupVelopackStorage,
  prepareDeltaBase,
  promoteReleaseToStable,
  publishChannelRelease,
  type S3StoragePort,
} from './publish-velopack';
import {
  FeedAssetType,
  IMMUTABLE_CACHE_CONTROL,
  MUTABLE_CACHE_CONTROL,
  VELOPACK_GENERATIONS_PREFIX,
  VELOPACK_R2_PREFIX,
  buildLegacyCutoffNotice,
  collectGitHubReleaseAssets,
  feedFileNameForChannel,
  mergeVelopackFeeds,
  planVelopackCleanup,
  resolveStandaloneInstallerRename,
  verifyLocalFeedAssets,
  type VelopackFeedAsset,
  type VelopackReleaseFeed,
} from './velopack-feed';

interface StoredObject {
  bytes: Buffer;
  contentType: string;
  cacheControl: string;
  lastModified: string;
}

function createMemoryS3(options: { failOnPutKey?: string } = {}): {
  storage: S3StoragePort;
  objects: Map<string, StoredObject>;
} {
  const objects = new Map<string, StoredObject>();
  const storage: S3StoragePort = {
    getObject(_bucket, key) {
      return objects.get(key)?.bytes ?? null;
    },
    putObject(_bucket, key, bodyPath, opts) {
      if (options.failOnPutKey && key === options.failOnPutKey) {
        throw new Error(`Simulated putObject failure on ${key}`);
      }
      objects.set(key, {
        bytes: fs.readFileSync(bodyPath),
        contentType: opts.contentType,
        cacheControl: opts.cacheControl,
        lastModified: new Date().toISOString(),
      });
    },
    copyObject(_bucket, sourceKey, destKey, opts) {
      const src = objects.get(sourceKey);
      if (!src) throw new Error(`Missing copy source ${sourceKey}`);
      objects.set(destKey, {
        bytes: Buffer.from(src.bytes),
        contentType: opts.contentType,
        cacheControl: opts.cacheControl,
        lastModified: new Date().toISOString(),
      });
    },
    listObjects(_bucket, prefix) {
      return [...objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([Key, item]) => ({ Key, LastModified: item.lastModified }));
    },
    deleteObjects(_bucket, keys) {
      for (const key of keys) objects.delete(key);
    },
  };
  return { storage, objects };
}

function writeFixtureFeedDir(
  dir: string,
  channel: string,
  version: string,
  options: { includeDelta?: boolean; installerExt?: '.exe' | '.pkg' } = {},
): void {
  fs.mkdirSync(dir, { recursive: true });
  const fullName = `ZhiYuanAgent-${version}-${channel}-full.nupkg`;
  const fullBytes = Buffer.from(`full-payload-${channel}-${version}`);
  fs.writeFileSync(path.join(dir, fullName), fullBytes);

  const assets: VelopackFeedAsset[] = [
    {
      PackageId: 'ZhiYuanAgent',
      Version: version,
      Type: FeedAssetType.Full,
      FileName: fullName,
      SHA256: crypto.createHash('sha256').update(fullBytes).digest('hex'),
      Size: fullBytes.length,
    },
  ];

  if (options.includeDelta) {
    const deltaName = `ZhiYuanAgent-${version}-${channel}-delta.nupkg`;
    const deltaBytes = Buffer.from(`delta-payload-${channel}-${version}`);
    fs.writeFileSync(path.join(dir, deltaName), deltaBytes);
    assets.push({
      PackageId: 'ZhiYuanAgent',
      Version: version,
      Type: FeedAssetType.Delta,
      FileName: deltaName,
      SHA256: crypto.createHash('sha256').update(deltaBytes).digest('hex'),
      Size: deltaBytes.length,
    });
  }

  const feed: VelopackReleaseFeed = { Assets: assets };
  fs.writeFileSync(
    path.join(dir, feedFileNameForChannel(channel)),
    JSON.stringify(feed, null, 2),
    'utf8',
  );

  const installerExt = options.installerExt ?? '.exe';
  const installerName =
    installerExt === '.exe' ? `ZhiYuanAgent-${channel}-Setup.exe` : `ZhiYuanAgent-${channel}.pkg`;
  fs.writeFileSync(path.join(dir, installerName), Buffer.from(`installer-${channel}-${version}`));
}

const tempRoots: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velopack-publish-test-'));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    fs.rmSync(tempRoots.pop()!, { recursive: true, force: true });
  }
});

describe('publish-velopack', () => {
  test('verifies local feed hashes and rejects tampered nupkg bytes', () => {
    const dir = makeTempDir();
    writeFixtureFeedDir(dir, 'win-x64-lite-beta', '1.0.0');

    const ok = verifyLocalFeedAssets(dir, 'win-x64-lite-beta', '1.0.0');
    expect(ok.nupkgFiles).toEqual(['ZhiYuanAgent-1.0.0-win-x64-lite-beta-full.nupkg']);
    expect(ok.installerFiles).toEqual(['ZhiYuanAgent-win-x64-lite-beta-Setup.exe']);

    fs.writeFileSync(
      path.join(dir, 'ZhiYuanAgent-1.0.0-win-x64-lite-beta-full.nupkg'),
      'tampered-same-length-xxxxxxxxxxxxxxxxxx'.slice(
        0,
        'full-payload-win-x64-lite-beta-1.0.0'.length,
      ),
    );
    expect(() => verifyLocalFeedAssets(dir, 'win-x64-lite-beta', '1.0.0')).toThrow(
      /SHA256 mismatch/,
    );
  });

  test('publishes immutable assets first, prepares delta base, and promotes beta to stable', () => {
    const root = makeTempDir();
    const { storage, objects } = createMemoryS3();

    const winBetaDir = path.join(root, 'win-x64-lite-beta');
    const osxBetaDir = path.join(root, 'osx-arm64-cpu-beta');
    writeFixtureFeedDir(winBetaDir, 'win-x64-lite-beta', '1.0.0', { installerExt: '.exe' });
    writeFixtureFeedDir(osxBetaDir, 'osx-arm64-cpu-beta', '1.0.0', { installerExt: '.pkg' });

    publishChannelRelease(storage, {
      bucket: 'zhiyuan-releases',
      channel: 'win-x64-lite-beta',
      dir: winBetaDir,
      version: '1.0.0',
    });
    publishChannelRelease(storage, {
      bucket: 'zhiyuan-releases',
      channel: 'osx-arm64-cpu-beta',
      dir: osxBetaDir,
      version: '1.0.0',
    });

    expect(
      objects.get(
        `${VELOPACK_R2_PREFIX}/win-x64-lite-beta/ZhiYuanAgent-1.0.0-win-x64-lite-beta-full.nupkg`,
      )?.cacheControl,
    ).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(
      objects.get(`${VELOPACK_R2_PREFIX}/win-x64-lite-beta/releases.win-x64-lite-beta.json`)
        ?.cacheControl,
    ).toBe(MUTABLE_CACHE_CONTROL);
    expect(
      objects.has(
        `${VELOPACK_GENERATIONS_PREFIX}/1.0.0/win-x64-lite-beta/releases.win-x64-lite-beta.json`,
      ),
    ).toBe(true);

    // Prepare delta base for v1.0.1
    const deltaOut = path.join(root, 'delta-base');
    const prepared = prepareDeltaBase(storage, {
      bucket: 'zhiyuan-releases',
      channel: 'win-x64-lite-beta',
      outputDir: deltaOut,
    });
    expect(prepared.downloadedVersion).toBe('1.0.0');
    expect(fs.existsSync(path.join(deltaOut, 'releases.win-x64-lite-beta.json'))).toBe(true);
    expect(
      fs.existsSync(path.join(deltaOut, 'ZhiYuanAgent-1.0.0-win-x64-lite-beta-full.nupkg')),
    ).toBe(true);

    // Promote v1.0.0 to stable
    promoteReleaseToStable(storage, {
      bucket: 'zhiyuan-releases',
      version: '1.0.0',
      channelBases: ['win-x64-lite', 'osx-arm64-cpu'],
    });

    expect(
      objects.has(
        `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-win-x64-lite-stable-Setup.exe`,
      ),
    ).toBe(true);
    expect(
      objects.has(
        `${VELOPACK_R2_PREFIX}/osx-arm64-cpu-stable/ZhiYuanAgent-osx-arm64-cpu-stable.pkg`,
      ),
    ).toBe(true);
    const stableFeed = JSON.parse(
      objects
        .get(`${VELOPACK_R2_PREFIX}/win-x64-lite-stable/releases.win-x64-lite-stable.json`)!
        .bytes.toString('utf8'),
    ) as VelopackReleaseFeed;
    expect(stableFeed.Assets).toHaveLength(1);
    expect(stableFeed.Assets[0].Version).toBe('1.0.0');
  });

  test('enforces monotonic stable promotion and rolls back cleanly on partial failure', () => {
    const root = makeTempDir();
    const baseFeed = (v: string): VelopackReleaseFeed => ({
      Assets: [
        {
          PackageId: 'ZhiYuanAgent',
          Version: v,
          Type: FeedAssetType.Full,
          FileName: `ZhiYuanAgent-${v}-win-x64-lite-beta-full.nupkg`,
          SHA256: 'a'.repeat(64),
          Size: 100,
        },
      ],
    });

    expect(() =>
      mergeVelopackFeeds(baseFeed('2.0.0'), baseFeed('1.9.0'), { targetVersion: '1.9.0' }),
    ).toThrow(/non-monotonic/);

    const rolledBack = mergeVelopackFeeds(baseFeed('2.0.0'), baseFeed('1.9.0'), {
      targetVersion: '1.9.0',
      allowRollback: true,
    });
    expect(rolledBack.Assets.map(a => a.Version)).toEqual(['1.9.0']);

    // Simulate failure on second channel feed write and assert first channel rolls back.
    const { storage, objects } = createMemoryS3({
      failOnPutKey: `${VELOPACK_R2_PREFIX}/osx-arm64-cpu-stable/releases.osx-arm64-cpu-stable.json`,
    });
    const winDir = path.join(root, 'win-beta');
    const osxDir = path.join(root, 'osx-beta');
    writeFixtureFeedDir(winDir, 'win-x64-lite-beta', '1.0.0');
    writeFixtureFeedDir(osxDir, 'osx-arm64-cpu-beta', '1.0.0', { installerExt: '.pkg' });
    publishChannelRelease(storage, {
      bucket: 'b',
      channel: 'win-x64-lite-beta',
      dir: winDir,
      version: '1.0.0',
    });
    publishChannelRelease(storage, {
      bucket: 'b',
      channel: 'osx-arm64-cpu-beta',
      dir: osxDir,
      version: '1.0.0',
    });

    expect(() =>
      promoteReleaseToStable(storage, {
        bucket: 'b',
        version: '1.0.0',
        channelBases: ['win-x64-lite', 'osx-arm64-cpu'],
      }),
    ).toThrow(/Simulated putObject failure/);

    expect(
      objects.has(`${VELOPACK_R2_PREFIX}/win-x64-lite-stable/releases.win-x64-lite-stable.json`),
    ).toBe(false);
  });

  test('collects verified GitHub release assets with versioned installer names and SHA256SUMS', () => {
    const root = makeTempDir();
    const candidates = path.join(root, 'candidates');
    const out = path.join(root, 'gh-assets');
    writeFixtureFeedDir(path.join(candidates, 'win-x64-lite-beta'), 'win-x64-lite-beta', '2.1.0');
    writeFixtureFeedDir(
      path.join(candidates, 'osx-arm64-cpu-beta'),
      'osx-arm64-cpu-beta',
      '2.1.0',
      {
        installerExt: '.pkg',
      },
    );

    const result = collectGitHubReleaseAssets({
      candidatesRoot: candidates,
      outputDir: out,
      version: '2.1.0',
      expectedChannels: ['win-x64-lite-beta', 'osx-arm64-cpu-beta'],
    });
    expect(result.assets).toEqual([
      'ZhiYuanAgent-win-x64-lite-beta-Setup-2.1.0.exe',
      'ZhiYuanAgent-osx-arm64-cpu-beta-2.1.0.pkg',
      'SHA256SUMS.txt',
    ]);
    const sums = fs.readFileSync(path.join(out, 'SHA256SUMS.txt'), 'utf8');
    expect(sums).toContain('ZhiYuanAgent-win-x64-lite-beta-Setup-2.1.0.exe');
    expect(sums).toContain('ZhiYuanAgent-osx-arm64-cpu-beta-2.1.0.pkg');
  });

  test('plans and executes R2 cleanup while preserving active feeds, installers, and grace period', () => {
    const now = Date.parse('2026-12-20T00:00:00Z');
    const oldDate = '2026-12-01T00:00:00Z';
    const recentDate = '2026-12-18T00:00:00Z';

    const plan = planVelopackCleanup(
      {
        'win-x64-lite-stable': {
          Assets: [
            {
              PackageId: 'ZhiYuanAgent',
              Version: '1.2.0',
              Type: FeedAssetType.Full,
              FileName: 'ZhiYuanAgent-1.2.0-full.nupkg',
              SHA256: 'b'.repeat(64),
              Size: 100,
            },
          ],
        },
      },
      [
        {
          Key: `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/releases.win-x64-lite-stable.json`,
          LastModified: oldDate,
        },
        {
          Key: `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-win-x64-lite-stable-Setup.exe`,
          LastModified: oldDate,
        },
        {
          Key: `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-1.2.0-full.nupkg`,
          LastModified: oldDate,
        },
        {
          Key: `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-1.1.0-full.nupkg`,
          LastModified: recentDate,
        },
        {
          Key: `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-1.0.0-full.nupkg`,
          LastModified: oldDate,
        },
      ],
      { nowMs: now, graceDays: 7, keepReleases: 5 },
    );

    expect(plan.deleteKeys).toEqual([
      `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-1.0.0-full.nupkg`,
    ]);
    expect(plan.keepKeys).toContain(
      `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-1.1.0-full.nupkg`,
    );
    expect(plan.keepKeys).toContain(
      `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-1.2.0-full.nupkg`,
    );

    const { storage, objects } = createMemoryS3();
    const dir = makeTempDir();
    writeFixtureFeedDir(dir, 'win-x64-lite-stable', '1.2.0');
    publishChannelRelease(storage, {
      bucket: 'b',
      channel: 'win-x64-lite-stable',
      dir,
      version: '1.2.0',
    });
    objects.set(`${VELOPACK_R2_PREFIX}/win-x64-lite-stable/orphan.nupkg`, {
      bytes: Buffer.from('old'),
      contentType: 'application/octet-stream',
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      lastModified: '2020-01-01T00:00:00Z',
    });
    const res = cleanupVelopackStorage(storage, { bucket: 'b' });
    expect(res.deleted).toBe(1);
    expect(objects.has(`${VELOPACK_R2_PREFIX}/win-x64-lite-stable/orphan.nupkg`)).toBe(false);
  });

  test('renames standalone installers across channels and emits legacy cutoff notice', () => {
    expect(
      resolveStandaloneInstallerRename(
        'ZhiYuanAgent-win-x64-lite-beta-Setup.exe',
        'win-x64-lite-beta',
        'win-x64-lite-stable',
      ),
    ).toBe('ZhiYuanAgent-win-x64-lite-stable-Setup.exe');

    const notice = buildLegacyCutoffNotice({
      downloadUrl: 'https://rongxzyai.com/download',
      cutoffVersion: '2026.12.0',
    });
    expect(notice.retired).toBe(true);
    expect(notice.downloadUrl).toBe('https://rongxzyai.com/download');
  });
});
