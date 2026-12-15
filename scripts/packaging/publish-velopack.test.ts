import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

import {
  cleanupVelopackStorage,
  prepareDeltaBaseFromHttp,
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
  options: {
    includeDelta?: boolean;
    installerExt?: '.exe' | '.pkg';
    extraHistoricalVersions?: string[];
  } = {},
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

  for (const oldVer of options.extraHistoricalVersions ?? []) {
    assets.push({
      PackageId: 'ZhiYuanAgent',
      Version: oldVer,
      Type: FeedAssetType.Full,
      FileName: `ZhiYuanAgent-${oldVer}-${channel}-full.nupkg`,
      SHA256: 'c'.repeat(64),
      Size: 42,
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
  test('verifies target release assets even when feed retains historical entries not on disk', () => {
    const dir = makeTempDir();
    writeFixtureFeedDir(dir, 'win-x64-lite-beta', '1.0.2', {
      includeDelta: true,
      extraHistoricalVersions: ['1.0.1', '1.0.0'],
    });

    const ok = verifyLocalFeedAssets(dir, 'win-x64-lite-beta', '1.0.2');
    expect(ok.nupkgFiles).toEqual([
      'ZhiYuanAgent-1.0.2-win-x64-lite-beta-delta.nupkg',
      'ZhiYuanAgent-1.0.2-win-x64-lite-beta-full.nupkg',
    ]);

    fs.writeFileSync(
      path.join(dir, 'ZhiYuanAgent-1.0.2-win-x64-lite-beta-full.nupkg'),
      'tampered-same-length-xxxxxxxxxxxxxxxxxx'.slice(
        0,
        'full-payload-win-x64-lite-beta-1.0.2'.length,
      ),
    );
    expect(() => verifyLocalFeedAssets(dir, 'win-x64-lite-beta', '1.0.2')).toThrow(
      /SHA256 mismatch/,
    );
  });

  test('publishes preserving feed history, prepares HTTPS delta base, and promotes archived versioned installers', async () => {
    const root = makeTempDir();
    const { storage, objects } = createMemoryS3();

    // Publish v1.0.0 and v1.0.1 to beta (simulating delayed promotion of v1.0.0!)
    for (const version of ['1.0.0', '1.0.1']) {
      const winBetaDir = path.join(root, `win-${version}`);
      const osxBetaDir = path.join(root, `osx-${version}`);
      writeFixtureFeedDir(winBetaDir, 'win-x64-lite-beta', version, {
        installerExt: '.exe',
        includeDelta: version === '1.0.1',
      });
      writeFixtureFeedDir(osxBetaDir, 'osx-arm64-lite-beta', version, {
        installerExt: '.pkg',
        includeDelta: version === '1.0.1',
      });
      publishChannelRelease(storage, {
        bucket: 'zhiyuan-releases',
        channel: 'win-x64-lite-beta',
        dir: winBetaDir,
        version,
      });
      publishChannelRelease(storage, {
        bucket: 'zhiyuan-releases',
        channel: 'osx-arm64-lite-beta',
        dir: osxBetaDir,
        version,
      });
    }

    // Live beta feed retained BOTH 1.0.1 and 1.0.0.
    const liveBeta = JSON.parse(
      objects
        .get(`${VELOPACK_R2_PREFIX}/win-x64-lite-beta/releases.win-x64-lite-beta.json`)!
        .bytes.toString('utf8'),
    ) as VelopackReleaseFeed;
    expect(liveBeta.Assets.map(a => `${a.Version}:${a.Type}`)).toEqual([
      '1.0.1:Full',
      '1.0.1:Delta',
      '1.0.0:Full',
    ]);
    expect(
      objects.get(
        `${VELOPACK_R2_PREFIX}/win-x64-lite-beta/ZhiYuanAgent-1.0.1-win-x64-lite-beta-full.nupkg`,
      )?.cacheControl,
    ).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(
      objects.get(`${VELOPACK_R2_PREFIX}/win-x64-lite-beta/releases.win-x64-lite-beta.json`)
        ?.cacheControl,
    ).toBe(MUTABLE_CACHE_CONTROL);

    // Prepare HTTPS delta base strictly < 1.0.2 -> picks 1.0.1 Full and verifies SHA-256.
    const deltaOut = path.join(root, 'delta-base');
    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      const rel = url.replace('https://updates.example/v2/velopack/', '');
      const hit = objects.get(`${VELOPACK_R2_PREFIX}/${rel}`);
      if (!hit) return new Response('not found', { status: 404 });
      return new Response(new Uint8Array(hit.bytes), { status: 200 });
    }) as typeof fetch;

    const prepared = await prepareDeltaBaseFromHttp({
      channel: 'win-x64-lite-beta',
      outputDir: deltaOut,
      targetVersion: '1.0.2',
      feedBaseUrl: 'https://updates.example/v2/velopack',
      fetchImpl: mockFetch,
    });
    expect(prepared.downloadedVersion).toBe('1.0.1');
    expect(
      fs.existsSync(path.join(deltaOut, 'ZhiYuanAgent-1.0.1-win-x64-lite-beta-full.nupkg')),
    ).toBe(true);

    // Delayed promote of v1.0.0 while beta is already on v1.0.1: MUST copy v1.0.0 installer, NOT v1.0.1!
    promoteReleaseToStable(storage, {
      bucket: 'zhiyuan-releases',
      version: '1.0.0',
      channelBases: ['win-x64-lite', 'osx-arm64-lite'],
    });
    const promotedExeBytes = objects
      .get(`${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-win-x64-lite-stable-Setup.exe`)!
      .bytes.toString('utf8');
    expect(promotedExeBytes).toBe('installer-win-x64-lite-beta-1.0.0');
  });

  test('enforces monotonic stable promotion, omits orphan deltas on skipped beta, and rolls back both feed and installer', () => {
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

    // Simulate failure on second channel feed write and assert BOTH feed and installer roll back on channel 1.
    const { storage, objects } = createMemoryS3({
      failOnPutKey: `${VELOPACK_R2_PREFIX}/osx-arm64-lite-stable/releases.osx-arm64-lite-stable.json`,
    });
    const winDir = path.join(root, 'win-beta');
    const osxDir = path.join(root, 'osx-beta');
    writeFixtureFeedDir(winDir, 'win-x64-lite-beta', '1.0.0');
    writeFixtureFeedDir(osxDir, 'osx-arm64-lite-beta', '1.0.0', { installerExt: '.pkg' });
    publishChannelRelease(storage, {
      bucket: 'b',
      channel: 'win-x64-lite-beta',
      dir: winDir,
      version: '1.0.0',
    });
    publishChannelRelease(storage, {
      bucket: 'b',
      channel: 'osx-arm64-lite-beta',
      dir: osxDir,
      version: '1.0.0',
    });

    expect(() =>
      promoteReleaseToStable(storage, {
        bucket: 'b',
        version: '1.0.0',
        channelBases: ['win-x64-lite', 'osx-arm64-lite'],
      }),
    ).toThrow(/Simulated putObject failure/);

    expect(
      objects.has(`${VELOPACK_R2_PREFIX}/win-x64-lite-stable/releases.win-x64-lite-stable.json`),
    ).toBe(false);
    expect(
      objects.has(
        `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-win-x64-lite-stable-Setup.exe`,
      ),
    ).toBe(false);
  });

  test('collects channel-neutral GitHub release assets with SHA256SUMS', () => {
    const root = makeTempDir();
    const candidates = path.join(root, 'candidates');
    const out = path.join(root, 'gh-assets');
    writeFixtureFeedDir(path.join(candidates, 'win-x64-lite-beta'), 'win-x64-lite-beta', '2.1.0');
    writeFixtureFeedDir(
      path.join(candidates, 'osx-arm64-lite-beta'),
      'osx-arm64-lite-beta',
      '2.1.0',
      {
        installerExt: '.pkg',
      },
    );

    const result = collectGitHubReleaseAssets({
      candidatesRoot: candidates,
      outputDir: out,
      version: '2.1.0',
      expectedChannels: ['win-x64-lite-beta', 'osx-arm64-lite-beta'],
    });
    expect(result.assets).toEqual([
      'ZhiYuanAgent-win-x64-lite-Setup-2.1.0.exe',
      'ZhiYuanAgent-osx-arm64-lite-2.1.0.pkg',
      'SHA256SUMS.txt',
    ]);
  });

  test('cleanup protects all live-feed assets and fails closed on missing LastModified', () => {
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
          Key: `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-1.2.0-full.nupkg`,
          LastModified: oldDate,
        },
        {
          Key: `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-1.1.0-full.nupkg`,
          LastModified: recentDate,
        },
        { Key: `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-no-date.nupkg` },
        {
          Key: `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-1.0.0-full.nupkg`,
          LastModified: oldDate,
        },
      ],
      { nowMs: now, graceDays: 7 },
    );

    expect(plan.deleteKeys).toEqual([
      `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-1.0.0-full.nupkg`,
    ]);
    expect(plan.keepKeys).toContain(
      `${VELOPACK_R2_PREFIX}/win-x64-lite-stable/ZhiYuanAgent-no-date.nupkg`,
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
    expect(VELOPACK_GENERATIONS_PREFIX).toBe('v2/generations');
  });
});
