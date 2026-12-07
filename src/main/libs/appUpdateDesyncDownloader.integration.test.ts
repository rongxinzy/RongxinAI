import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { AppUpdateInfo } from '../../shared/appUpdate/constants';
import { DesyncUpdateDownloader } from './appUpdateDesyncDownloader';

const electron = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { getPath: () => electron.userData },
  session: { defaultSession: { resolveProxy: vi.fn().mockResolvedValue('DIRECT') } },
}));

const desyncBin = process.env.ZHIYUAN_DESYNC_BIN;
const targetVersion = '2026.12.3-build.8';

describe.skipIf(!desyncBin)('DesyncUpdateDownloader with the pinned desync binary', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'zhiyuan-desync-update-'));
    electron.userData = join(root, 'user-data');
    await mkdir(electron.userData, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test('extracts a caidx archive through the production downloader', async () => {
    const sourceDir = join(root, 'source');
    const chunkStore = join(root, 'chunks');
    const text = 'hello from the updated application\n';
    const payload = Buffer.alloc(4096, 7);
    await mkdir(join(sourceDir, 'nested'), { recursive: true });
    await mkdir(chunkStore, { recursive: true });
    await writeFile(join(sourceDir, 'hello.txt'), text);
    await writeFile(join(sourceDir, 'nested', 'payload.bin'), payload);

    const sourceIndex = join(root, 'source.caidx');
    const tar = spawnSync(
      desyncBin!,
      ['tar', '--index', '--chunk-size', '128:512:2048', '-s', chunkStore, sourceIndex, sourceDir],
      { encoding: 'utf8' },
    );
    expect(tar.status, tar.stderr).toBe(0);

    const indexBytes = await readFile(sourceIndex);
    const cachedIndex = join(electron.userData, 'update-staging', targetVersion, 'app.caidx');
    await mkdir(dirname(cachedIndex), { recursive: true });
    await writeFile(cachedIndex, indexBytes);
    const info: AppUpdateInfo = {
      latestVersion: targetVersion,
      url: 'https://example.invalid/ZhiYuanAgent-Setup.exe',
      expectedSize: 1,
      expectedSha256: '0'.repeat(64),
      manualDownloadOnly: false,
      mandatory: false,
      minimumSupportedVersion: null,
      desync: {
        format: 'caidx',
        indexUrl: 'https://example.invalid/app.caidx',
        indexSize: indexBytes.length,
        indexSha256: createHash('sha256').update(indexBytes).digest('hex'),
        chunkStores: [chunkStore],
        unpackedSize: Buffer.byteLength(text) + payload.length,
      },
    };
    const downloader = new DesyncUpdateDownloader({
      concurrency: 1,
      binaryPathResolver: () => desyncBin!,
    });

    const result = await downloader.startDownload(info, () => undefined).promise;

    expect(result.indexSha256).toBe(info.desync.indexSha256);
    await expect(readFile(join(result.stagingDir, 'hello.txt'), 'utf8')).resolves.toBe(text);
    await expect(readFile(join(result.stagingDir, 'nested', 'payload.bin'))).resolves.toEqual(
      payload,
    );
  });
});
