import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('../src/main/libs/fileHasher', () => ({
  sha256FileStream: async (filename: string) =>
    createHash('sha256').update(fs.readFileSync(filename)).digest('hex'),
}));

import './helpers/mockLlamaCppCatalogWorker';
import { InsufficientDiskSpaceError } from '../src/main/libs/diskSpaceCheck';
import {
  collectSplitGgufShardPaths,
  scanLocalGgufModels,
} from '../src/main/libs/llamacppModelCatalog';
import {
  installModelOnce,
  resolveManagedModelInstallDir,
} from '../src/main/libs/llamacppModelInstallation';
import { LlamaCppManager } from '../src/main/libs/llamacppManager/core';
import { downloadLocalModelFile } from '../src/main/libs/localModelDownload';
import {
  assertSafeWin32PathLength,
  isSafePathSegment,
  isWin32ReservedDeviceName,
  sanitizeWin32PathSegment,
} from '../src/main/libs/win32PathSafety';
import { buildGgufV3Buffer, GGUF_VALUE_TYPE, sha256Hex } from './helpers/ggufFixture';

const tempDirs: string[] = [];
const activeServers: http.Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const srv of activeServers.splice(0)) {
    await new Promise<void>(resolve => srv.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-dl-resilience-'));
  tempDirs.push(dir);
  return dir;
}

type RangeFixture = {
  fileName: string;
  buffer: Buffer;
  sha256: string;
};

async function startRangeServer(fixtures: Map<string, RangeFixture>) {
  const getCounts = new Map<string, number>();
  const rangeHeaders: Array<{ fileName: string; range?: string }> = [];
  let failOnceFile: string | null = null;
  let pauseGate: {
    fileName: string;
    started: PromiseWithResolvers<void>;
    release: PromiseWithResolvers<void>;
  } | null = null;

  const server = http.createServer(async (req, res) => {
    const fileName = decodeURIComponent((req.url ?? '/').replace(/^\//, ''));
    const entry = fixtures.get(fileName);
    if (!entry) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    const total = entry.buffer.length;
    if (req.method === 'HEAD') {
      res.statusCode = 200;
      res.setHeader('content-length', String(total));
      res.setHeader('accept-ranges', 'bytes');
      res.end();
      return;
    }

    getCounts.set(fileName, (getCounts.get(fileName) ?? 0) + 1);
    const rangeHeader = req.headers.range;
    rangeHeaders.push({ fileName, range: rangeHeader });

    let start = 0;
    if (rangeHeader) {
      const match = /^bytes=(\d+)-$/i.exec(rangeHeader);
      if (match) {
        start = Number.parseInt(match[1], 10);
      }
    }
    const slice = entry.buffer.subarray(start);
    if (start > 0) {
      res.statusCode = 206;
      res.setHeader('content-range', `bytes ${start}-${total - 1}/${total}`);
      res.setHeader('content-length', String(slice.length));
    } else {
      res.statusCode = 200;
      res.setHeader('content-length', String(total));
    }

    if (failOnceFile === fileName) {
      failOnceFile = null;
      const half = Math.max(16, Math.floor(slice.length / 2));
      res.write(slice.subarray(0, half));
      await new Promise(resolve => setTimeout(resolve, 15));
      res.socket?.destroy();
      return;
    }

    if (pauseGate && pauseGate.fileName === fileName) {
      const activeGate = pauseGate;
      pauseGate = null;
      const chunk = slice.subarray(0, Math.min(64, slice.length));
      res.write(chunk);
      activeGate.started.resolve();
      req.once('close', () => activeGate.release.resolve());
      await activeGate.release.promise;
      if (!res.destroyed && !res.writableEnded) {
        res.end(slice.subarray(chunk.length));
      }
      return;
    }

    res.end(slice);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  activeServers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind Range server');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    getCounts,
    rangeHeaders,
    setFailOnce(fileName: string) {
      failOnceFile = fileName;
    },
    armPauseOn(fileName: string) {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      pauseGate = { fileName, started, release };
      return { started: started.promise, release: () => release.resolve() };
    },
  };
}

function buildFiveShardSplitFixtures(): {
  shards: RangeFixture[];
  mmproj: RangeFixture;
  map: Map<string, RangeFixture>;
} {
  const shards: RangeFixture[] = [];
  for (let i = 1; i <= 5; i += 1) {
    const fileName = `Qwen3-30B-Q4_K_M-0000${i}-of-00005.gguf`;
    const buffer = buildGgufV3Buffer(
      { 'general.name': { type: GGUF_VALUE_TYPE.String, value: `shard-${i}` } },
      4096 + i * 256,
    );
    shards.push({ fileName, buffer, sha256: sha256Hex(buffer) });
  }
  const mmprojBuf = buildGgufV3Buffer(
    { 'general.name': { type: GGUF_VALUE_TYPE.String, value: 'mmproj-f16' } },
    2048,
  );
  const mmproj: RangeFixture = {
    fileName: 'mmproj-F16.gguf',
    buffer: mmprojBuf,
    sha256: sha256Hex(mmprojBuf),
  };
  const map = new Map<string, RangeFixture>([...shards, mmproj].map(item => [item.fileName, item]));
  return { shards, mmproj, map };
}

function listAllFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...listAllFilesRecursive(full));
    else results.push(full);
  }
  return results;
}

describe('local model download & storage resilience', () => {
  test('5-shard split GGUF + mmproj preserves staging on shard-4 drop, resumes via Range, publishes atomically with combined size & monotonic progress', async () => {
    const { shards, mmproj, map } = buildFiveShardSplitFixtures();
    const server = await startRangeServer(map);
    const modelsDir = createTempDir();
    const modelId = 'Qwen/Qwen3-30B-A3B-GGUF';
    const safeModelDir = resolveManagedModelInstallDir(modelsDir, modelId);

    const request = {
      modelId,
      displayName: 'Qwen3-30B-A3B',
      filePath: shards[0].fileName,
      downloadUrl: `${server.baseUrl}/${shards[0].fileName}`,
      sha256: shards[0].sha256,
      fileSizeBytes: shards[0].buffer.length,
      extraFiles: shards.slice(1).map(shard => ({
        path: shard.fileName,
        downloadUrl: `${server.baseUrl}/${shard.fileName}`,
        sha256: shard.sha256,
        sizeBytes: shard.buffer.length,
      })),
      mmprojFilePath: mmproj.fileName,
      mmprojDownloadUrl: `${server.baseUrl}/${mmproj.fileName}`,
      mmprojSha256: mmproj.sha256,
      mmprojSizeBytes: mmproj.buffer.length,
    };

    // Attempt 1: interrupt mid-stream on shard 4.
    server.setFailOnce(shards[3].fileName);
    await expect(installModelOnce({ request, safeModelDir, modelsDir })).rejects.toThrow();

    // Verify shards 1-3 + partial shard 4 .download are preserved in .staging/<hash>/, nothing published yet.
    const stagingFiles = listAllFilesRecursive(path.join(modelsDir, '.staging'));
    for (const completedShard of shards.slice(0, 3)) {
      expect(stagingFiles.some(f => f.endsWith(completedShard.fileName))).toBe(true);
    }
    const partialShard4 = stagingFiles.find(f => f.endsWith(`${shards[3].fileName}.download`));
    expect(partialShard4).toBeDefined();
    const partialSize = fs.statSync(partialShard4!).size;
    expect(partialSize).toBeGreaterThan(0);
    expect(partialSize).toBeLessThan(shards[3].buffer.length);
    expect(scanLocalGgufModels(modelsDir)).toEqual([]);

    // Attempt 2: retry resumes shard 4 via HTTP Range without re-downloading shards 1-3.
    const percents: number[] = [];
    const installed = await installModelOnce({
      request,
      safeModelDir,
      modelsDir,
      onProgress: p => {
        if (typeof p.percent === 'number') percents.push(p.percent);
      },
    });

    // Shards 1-3 were fetched only once across both attempts; shard 4 resumed with Range header.
    expect(server.getCounts.get(shards[0].fileName)).toBe(1);
    expect(server.getCounts.get(shards[1].fileName)).toBe(1);
    expect(server.getCounts.get(shards[2].fileName)).toBe(1);
    expect(
      server.rangeHeaders.some(
        r => r.fileName === shards[3].fileName && r.range === `bytes=${partialSize}-`,
      ),
    ).toBe(true);

    // Atomic publish: 5/5 shards + mmproj present, total combined size, .staging removed.
    const expectedTotalBytes = shards.reduce((sum, s) => sum + s.buffer.length, 0);
    expect(installed.shardPaths).toHaveLength(5);
    expect(installed.size).toBe(expectedTotalBytes);
    expect(installed.mmprojPath).toBe(path.join(safeModelDir, mmproj.fileName));
    expect(installed.mmprojSizeBytes).toBe(mmproj.buffer.length);
    expect(fs.existsSync(path.join(modelsDir, '.staging'))).toBe(false);

    // Monotonic progress (never jumps backwards when mmproj starts).
    expect(percents.length).toBeGreaterThan(0);
    for (let i = 1; i < percents.length; i += 1) {
      expect(percents[i]).toBeGreaterThanOrEqual(percents[i - 1]);
    }
    expect(percents.at(-1)).toBe(100);
  });

  test('explicit user cancellation mid-download removes .staging/<hash>/ with 0 orphan .download bytes', async () => {
    const { shards, mmproj, map } = buildFiveShardSplitFixtures();
    const server = await startRangeServer(map);
    const modelsDir = createTempDir();
    const modelId = 'Qwen/Cancel-Test';
    const safeModelDir = resolveManagedModelInstallDir(modelsDir, modelId);

    const gate = server.armPauseOn(shards[1].fileName);
    const abortCtrl = new AbortController();

    const installPromise = installModelOnce({
      request: {
        modelId,
        filePath: shards[0].fileName,
        downloadUrl: `${server.baseUrl}/${shards[0].fileName}`,
        sha256: shards[0].sha256,
        fileSizeBytes: shards[0].buffer.length,
        extraFiles: shards.slice(1).map(s => ({
          path: s.fileName,
          downloadUrl: `${server.baseUrl}/${s.fileName}`,
          sha256: s.sha256,
          sizeBytes: s.buffer.length,
        })),
        mmprojFilePath: mmproj.fileName,
        mmprojDownloadUrl: `${server.baseUrl}/${mmproj.fileName}`,
        mmprojSha256: mmproj.sha256,
        mmprojSizeBytes: mmproj.buffer.length,
      },
      safeModelDir,
      modelsDir,
      options: { signal: abortCtrl.signal },
    });

    await gate.started;
    abortCtrl.abort();
    gate.release();

    await expect(installPromise).rejects.toThrow(/Install cancelled/i);
    const remainingFiles = listAllFilesRecursive(modelsDir);
    expect(remainingFiles.filter(f => f.endsWith('.download'))).toEqual([]);
    expect(fs.existsSync(path.join(modelsDir, '.staging'))).toBe(false);
    expect(remainingFiles).toEqual([]);
  });

  test('incomplete 3-of-5 split GGUF on disk is rejected by collectSplitGgufShardPaths and scanLocalGgufModels', () => {
    const { shards } = buildFiveShardSplitFixtures();
    const modelsDir = createTempDir();
    const partialDir = path.join(modelsDir, 'incomplete-split');
    fs.mkdirSync(partialDir, { recursive: true });
    for (const shard of shards.slice(0, 3)) {
      fs.writeFileSync(path.join(partialDir, shard.fileName), shard.buffer);
    }

    const shard1Path = path.join(partialDir, shards[0].fileName);
    expect(collectSplitGgufShardPaths(shard1Path)).toEqual([]);
    expect(scanLocalGgufModels(modelsDir)).toEqual([]);
  });

  test('statfs low-space pre-check throws InsufficientDiskSpaceError before download, and mid-write ENOSPC cleans up .download', async () => {
    const { shards, map } = buildFiveShardSplitFixtures();
    const server = await startRangeServer(map);
    const modelsDir = createTempDir();
    const safeModelDir = resolveManagedModelInstallDir(modelsDir, 'Qwen/LowSpace');

    const statfsSpy = vi.spyOn(fs.promises, 'statfs').mockResolvedValue({
      bavail: 4,
      bsize: 4096,
    } as fs.StatsFs);

    await expect(
      installModelOnce({
        request: {
          modelId: 'Qwen/LowSpace',
          filePath: shards[0].fileName,
          downloadUrl: `${server.baseUrl}/${shards[0].fileName}`,
          sha256: shards[0].sha256,
          fileSizeBytes: shards[0].buffer.length,
        },
        safeModelDir,
        modelsDir,
      }),
    ).rejects.toThrow(InsufficientDiskSpaceError);
    expect(server.getCounts.size).toBe(0);
    statfsSpy.mockRestore();

    // Simulate mid-write ENOSPC during downloadLocalModelFile -> cleans up .download file.
    const targetPath = path.join(modelsDir, 'enospc-target.gguf');
    const realOpen = fs.promises.open.bind(fs.promises);
    vi.spyOn(fs.promises, 'open').mockImplementation(async (filePath, flags, mode) => {
      const handle = await realOpen(filePath, flags, mode);
      if (String(filePath).endsWith('.download')) {
        vi.spyOn(handle, 'writeFile').mockRejectedValueOnce(
          Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }),
        );
      }
      return handle;
    });

    await expect(
      downloadLocalModelFile(
        `${server.baseUrl}/${shards[0].fileName}`,
        targetPath,
        () => {},
        undefined,
        shards[0].sha256,
        shards[0].buffer.length,
      ),
    ).rejects.toThrow(InsufficientDiskSpaceError);
    expect(fs.existsSync(`${targetPath}.download`)).toBe(false);
    expect(fs.existsSync(targetPath)).toBe(false);
  });

  test('BYO multi-VLM import isolation, non-GGUF magic rejection, and Win32 path safety', async () => {
    const root = createTempDir();
    const modelsDir = path.join(root, 'models');
    const manager = new LlamaCppManager(() => ({ modelsDir }), { resolveModel: vi.fn() });

    const writeSrc = (sub: string, name: string, buf: Buffer) => {
      const p = path.join(root, sub, name);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, buf);
      return p;
    };

    const gguf = (tag: string) =>
      buildGgufV3Buffer({ 'general.name': { type: GGUF_VALUE_TYPE.String, value: tag } }, 64);

    // Multi-VLM import isolation: two VLMs with distinct mmproj files never cross-bind.
    const vlm1 = writeSrc('src1', 'Gemma4-26B-Q4_K_M.gguf', gguf('gemma4'));
    const mm1 = writeSrc('src1', 'mmproj-gemma4-BF16.gguf', gguf('mm-gemma4'));
    const vlm2 = writeSrc('src2', 'MiniCPM5-15B-Q4_K_M.gguf', gguf('minicpm5'));
    const mm2 = writeSrc('src2', 'mmproj-minicpm5-F16.gguf', gguf('mm-minicpm5'));

    const [imported1] = await manager.importModelFiles([vlm1, mm1]);
    const [imported2] = await manager.importModelFiles([vlm2, mm2]);

    expect(path.dirname(imported1.path!)).not.toBe(path.dirname(imported2.path!));
    expect(imported1.mmprojPath).toBe(
      path.join(path.dirname(imported1.path!), 'mmproj-gemma4-BF16.gguf'),
    );
    expect(imported2.mmprojPath).toBe(
      path.join(path.dirname(imported2.path!), 'mmproj-minicpm5-F16.gguf'),
    );

    // Non-GGUF magic header rejected.
    const badFile = writeSrc('bad', 'not-gguf.gguf', Buffer.from('PK\x03\x04ZIPDATA'));
    await expect(manager.importModelFiles([badFile])).rejects.toThrow(/missing GGUF magic header/i);

    // Win32 reserved device names (CON, NUL, COM1) and trailing dots rejected & sanitized.
    for (const unsafe of ['CON', 'NUL', 'COM1', 'con.gguf', 'model.', 'trailing ']) {
      expect(isSafePathSegment(unsafe)).toBe(false);
    }
    expect(isWin32ReservedDeviceName('CON')).toBe(true);
    expect(isWin32ReservedDeviceName('NUL')).toBe(true);
    expect(isWin32ReservedDeviceName('COM1')).toBe(true);
    expect(sanitizeWin32PathSegment('CON')).toBe('_CON');
    expect(sanitizeWin32PathSegment('COM1')).toBe('_COM1');
    expect(sanitizeWin32PathSegment('model.')).toBe('model');
    expect(() =>
      assertSafeWin32PathLength(`C:\\Users\\demo\\${'a'.repeat(240)}\\model.gguf`, {
        platform: 'win32',
      }),
    ).toThrow(/safe path length limit/i);
  });
});
