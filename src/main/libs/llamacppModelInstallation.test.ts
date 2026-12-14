import { createHash } from 'node:crypto';
import fs, {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';

import type { LlamaCppInstallModelInput } from '../../shared/llamacpp';
import { InsufficientDiskSpaceError } from './diskSpaceCheck';
import {
  collectSplitVariantFiles,
  installModelOnce,
  isSameInstallRequest,
  shardGroupKey,
} from './llamacppModelInstallation';
import type { MarketplaceModelFile } from '../../shared/marketplace';

vi.mock('./fileHasher', () => ({
  sha256FileStream: async (filename: string) =>
    createHash('sha256').update(readFileSync(filename)).digest('hex'),
}));

test('an aborted response does not produce an unhandled stream cancellation', async () => {
  const modelsDir = mkdtempSync(path.join(tmpdir(), 'model-install-abort-'));
  const abort = new AbortController();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      abort.signal.addEventListener('abort', () => controller.error(abort.signal.reason));
    },
  });
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body));
  try {
    await expect(
      installModelOnce({
        request: {
          modelId: 'org/model',
          filePath: 'model.gguf',
          downloadUrl: 'https://www.modelscope.cn/model.gguf',
          sha256: 'a'.repeat(64),
        },
        modelsDir,
        safeModelDir: modelsDir,
        onProgress: progress => {
          if (progress.phase === 'downloading-progress') abort.abort();
        },
        options: { signal: abort.signal },
      }),
    ).rejects.toThrow('Install cancelled');
  } finally {
    fetch.mockRestore();
    rmSync(modelsDir, { recursive: true, force: true });
  }
});

test('a reinstall verifies the primary, shards and projector before reusing them', async () => {
  const modelsDir = mkdtempSync(path.join(tmpdir(), 'model-install-reuse-'));
  const primary = 'model-00001-of-00002.gguf';
  const shard = 'model-00002-of-00002.gguf';
  const projector = 'mmproj.gguf';
  const valid = Buffer.from([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0, 1]);
  const corrupt = Buffer.from(valid);
  corrupt[8] = 2;
  const sha256 = createHash('sha256').update(valid).digest('hex');
  const url = (file: string) => 'https://example.com/' + file;
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => new Response(Uint8Array.from(valid)));
  try {
    writeFileSync(path.join(modelsDir, primary), valid);
    writeFileSync(path.join(modelsDir, shard), corrupt);
    const install = () =>
      installModelOnce({
        request: {
          modelId: 'org/model',
          filePath: primary,
          downloadUrl: url(primary),
          sha256,
          fileSizeBytes: valid.length,
          extraFiles: [{ path: shard, downloadUrl: url(shard), sha256, sizeBytes: valid.length }],
          mmprojFilePath: projector,
          mmprojDownloadUrl: url(projector),
          mmprojSha256: sha256,
          mmprojSizeBytes: valid.length,
        },
        modelsDir,
        safeModelDir: modelsDir,
      });

    await install();
    expect(fetch.mock.calls.map(([request]) => request)).toEqual([url(shard), url(projector)]);
    expect(readFileSync(path.join(modelsDir, shard))).toEqual(valid);
    expect(readFileSync(path.join(modelsDir, projector))).toEqual(valid);
    fetch.mockClear();
    await install();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
    rmSync(modelsDir, { recursive: true, force: true });
  }
});

const file = (
  path: string,
  overrides: Partial<MarketplaceModelFile> = {},
): MarketplaceModelFile => ({
  path,
  sizeBytes: 1_000,
  sha256: 'a'.repeat(64),
  downloadUrl: `https://example.com/${path}`,
  ...overrides,
});

describe('split-GGUF install metadata', () => {
  test('shardGroupKey strips the part suffix and keeps subdirectories', () => {
    expect(shardGroupKey('qwq-32b-fp16-00001-of-00017.gguf')).toBe('qwq-32b-fp16');
    expect(shardGroupKey('Q4_K_M/Model-Q4_K_M-00001-of-00004.gguf')).toBe('Q4_K_M/Model-Q4_K_M');
    expect(shardGroupKey('Model-Q4_K_M.gguf')).toBeNull();
    expect(shardGroupKey('model00001-of-00002.gguf')).toBeNull();
  });

  test('collectSplitVariantFiles returns the sibling parts of a split variant', () => {
    const files = [
      file('qwq-32b-fp16-00001-of-00017.gguf'),
      file('qwq-32b-fp16-00002-of-00017.gguf'),
      file('qwq-32b-fp16-00003-of-00017.gguf'),
      file('mmproj-model-f16.gguf'),
    ];
    const extras = collectSplitVariantFiles(files, 'qwq-32b-fp16-00001-of-00017.gguf');
    expect(extras.map(extra => extra.path)).toEqual([
      'qwq-32b-fp16-00002-of-00017.gguf',
      'qwq-32b-fp16-00003-of-00017.gguf',
    ]);
    expect(extras[0]).toEqual(expect.objectContaining({ sha256: 'a'.repeat(64) }));
  });

  test('collectSplitVariantFiles is empty for standalone files and other groups', () => {
    const files = [
      file('Model-Q4_K_M.gguf'),
      file('Model-Q5_K_M.gguf'),
      file('BF16/Model-BF16-00001-of-00002.gguf'),
      file('BF16/Model-BF16-00002-of-00002.gguf'),
    ];
    expect(collectSplitVariantFiles(files, 'Model-Q4_K_M.gguf')).toEqual([]);
    expect(collectSplitVariantFiles(files, 'BF16/Model-BF16-00001-of-00002.gguf')).toEqual([
      expect.objectContaining({ path: 'BF16/Model-BF16-00002-of-00002.gguf' }),
    ]);
  });

  test('isSameInstallRequest distinguishes different split part sets', () => {
    const base: LlamaCppInstallModelInput = {
      modelId: 'org/model',
      filePath: 'model-00001-of-00002.gguf',
      downloadUrl: 'https://example.com/p1.gguf',
      sha256: 'a'.repeat(64),
    };
    const same = { ...base, extraFiles: [{ path: 'model-00002-of-00002.gguf' }] };
    const different = { ...base, extraFiles: [{ path: 'model-00002-of-00003.gguf' }] };
    expect(isSameInstallRequest(base, base)).toBe(true);
    expect(isSameInstallRequest(base, same)).toBe(false);
    expect(isSameInstallRequest(same, { ...same })).toBe(true);
    expect(isSameInstallRequest(same, different)).toBe(false);
  });

  test('emits verifying (detecting) phase and aggregates progress bytes across shards and mmproj', async () => {
    const modelsDir = mkdtempSync(path.join(tmpdir(), 'model-install-aggregate-'));
    const primary = 'model-00001-of-00002.gguf';
    const shard = 'model-00002-of-00002.gguf';
    const projector = 'mmproj-f16.gguf';
    const payloadA = Buffer.from([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0, 1, 2, 3, 4]);
    const payloadB = Buffer.from([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0, 5, 6, 7, 8]);
    const payloadMm = Buffer.from([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0, 9, 10]);
    const shaA = createHash('sha256').update(payloadA).digest('hex');
    const shaB = createHash('sha256').update(payloadB).digest('hex');
    const shaMm = createHash('sha256').update(payloadMm).digest('hex');
    const byUrl: Record<string, Buffer> = {
      [`https://example.com/${primary}`]: payloadA,
      [`https://example.com/${shard}`]: payloadB,
      [`https://example.com/${projector}`]: payloadMm,
    };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const buf = byUrl[String(input)];
      return new Response(Uint8Array.from(buf), {
        headers: { 'content-length': String(buf.length) },
      });
    });
    const events: Array<{ phase: string; completed?: number; total?: number; percent?: number }> =
      [];
    try {
      const installed = await installModelOnce({
        request: {
          modelId: 'org/vision-model',
          filePath: primary,
          downloadUrl: `https://example.com/${primary}`,
          sha256: shaA,
          fileSizeBytes: payloadA.length,
          extraFiles: [
            {
              path: shard,
              downloadUrl: `https://example.com/${shard}`,
              sha256: shaB,
              sizeBytes: payloadB.length,
            },
          ],
          mmprojFilePath: projector,
          mmprojDownloadUrl: `https://example.com/${projector}`,
          mmprojSha256: shaMm,
        },
        modelsDir,
        safeModelDir: modelsDir,
        onProgress: progress => {
          events.push({
            phase: progress.phase,
            completed: progress.completed,
            total: progress.total,
            percent: progress.percent,
          });
        },
      });

      expect(events.some(event => event.phase === 'detecting')).toBe(true);
      const progressEvents = events.filter(event => event.phase === 'downloading-progress');
      const completedSeries = progressEvents.map(event => event.completed ?? 0);
      const percentSeries = progressEvents
        .map(event => event.percent)
        .filter((value): value is number => value !== undefined);
      // Aggregated completed bytes and percent should be monotonically non-decreasing across shards + mmproj.
      for (let i = 1; i < completedSeries.length; i += 1) {
        expect(completedSeries[i]).toBeGreaterThanOrEqual(completedSeries[i - 1]);
      }
      for (let i = 1; i < percentSeries.length; i += 1) {
        expect(percentSeries[i]).toBeGreaterThanOrEqual(percentSeries[i - 1]);
      }
      expect(completedSeries.at(-1)).toBe(payloadA.length + payloadB.length + payloadMm.length);
      expect(progressEvents.at(-1)?.total).toBe(
        payloadA.length + payloadB.length + payloadMm.length,
      );
      // Installed record sums all split shards and attaches companion mmproj metadata.
      expect(installed.size).toBe(payloadA.length + payloadB.length);
      expect(installed.shardPaths).toHaveLength(2);
      expect(installed.mmprojSizeBytes).toBe(payloadMm.length);
      expect(existsSync(path.join(modelsDir, '.staging'))).toBe(false);
    } finally {
      fetch.mockRestore();
      rmSync(modelsDir, { recursive: true, force: true });
    }
  });

  test('preserves verified staged shards across transient failures and resumes cleanly on retry', async () => {
    const modelsDir = mkdtempSync(path.join(tmpdir(), 'model-install-stage-resume-'));
    const safeModelDir = path.join(modelsDir, 'modelscope', 'org', 'split-model');
    const primary = 'model-00001-of-00002.gguf';
    const shard = 'model-00002-of-00002.gguf';
    const payloadA = Buffer.from([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0, 1, 2]);
    const payloadB = Buffer.from([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0, 3, 4]);
    const shaA = createHash('sha256').update(payloadA).digest('hex');
    const shaB = createHash('sha256').update(payloadB).digest('hex');
    const urlA = `https://example.com/${primary}`;
    const urlB = `https://example.com/${shard}`;

    let failShard2 = true;
    const requestedUrls: string[] = [];
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === urlA) {
        return new Response(Uint8Array.from(payloadA), {
          headers: { 'content-length': String(payloadA.length) },
        });
      }
      if (failShard2) {
        return new Response(null, { status: 503 });
      }
      return new Response(Uint8Array.from(payloadB), {
        headers: { 'content-length': String(payloadB.length) },
      });
    });

    const request: LlamaCppInstallModelInput = {
      modelId: 'org/split-model',
      filePath: primary,
      downloadUrl: urlA,
      sha256: shaA,
      fileSizeBytes: payloadA.length,
      extraFiles: [{ path: shard, downloadUrl: urlB, sha256: shaB, sizeBytes: payloadB.length }],
    };

    try {
      await expect(installModelOnce({ request, modelsDir, safeModelDir })).rejects.toThrow(
        'HTTP 503',
      );
      // Partial model must not be published, while verified shard 1 stays in .staging/.
      expect(existsSync(safeModelDir)).toBe(false);
      expect(existsSync(path.join(modelsDir, '.staging'))).toBe(true);

      failShard2 = false;
      requestedUrls.length = 0;
      const installed = await installModelOnce({ request, modelsDir, safeModelDir });

      // Shard 1 was reused from staging without re-fetching.
      expect(requestedUrls).toEqual([urlB]);
      expect(installed.size).toBe(payloadA.length + payloadB.length);
      expect(existsSync(path.join(safeModelDir, primary))).toBe(true);
      expect(existsSync(path.join(safeModelDir, shard))).toBe(true);
      expect(existsSync(path.join(modelsDir, '.staging'))).toBe(false);
    } finally {
      fetch.mockRestore();
      rmSync(modelsDir, { recursive: true, force: true });
    }
  });

  test('explicit user cancellation removes the entire staging directory and leaves zero orphan bytes', async () => {
    const modelsDir = mkdtempSync(path.join(tmpdir(), 'model-install-cancel-clean-'));
    const safeModelDir = path.join(modelsDir, 'modelscope', 'org', 'cancel-model');
    const primary = 'model-00001-of-00002.gguf';
    const shard = 'model-00002-of-00002.gguf';
    const payloadA = Buffer.from([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0, 1, 2]);
    const payloadB = Buffer.from([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0, 3, 4]);
    const shaA = createHash('sha256').update(payloadA).digest('hex');
    const shaB = createHash('sha256').update(payloadB).digest('hex');
    const abort = new AbortController();

    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith(primary)) {
        return new Response(Uint8Array.from(payloadA), {
          headers: { 'content-length': String(payloadA.length) },
        });
      }
      return new Response(Uint8Array.from(payloadB.subarray(0, 4)), {
        headers: { 'content-length': String(payloadB.length) },
      });
    });

    try {
      await expect(
        installModelOnce({
          request: {
            modelId: 'org/cancel-model',
            filePath: primary,
            downloadUrl: `https://example.com/${primary}`,
            sha256: shaA,
            fileSizeBytes: payloadA.length,
            extraFiles: [
              {
                path: shard,
                downloadUrl: `https://example.com/${shard}`,
                sha256: shaB,
                sizeBytes: payloadB.length,
              },
            ],
          },
          modelsDir,
          safeModelDir,
          onProgress: progress => {
            if (progress.phase === 'downloading-progress' && progress.targetPath?.endsWith(shard)) {
              abort.abort();
            }
          },
          options: { signal: abort.signal },
        }),
      ).rejects.toThrow('Install cancelled');

      expect(readdirSync(modelsDir)).toEqual([]);
    } finally {
      fetch.mockRestore();
      rmSync(modelsDir, { recursive: true, force: true });
    }
  });

  test('fails fast with InsufficientDiskSpaceError before downloading when free disk space is too low', async () => {
    const modelsDir = mkdtempSync(path.join(tmpdir(), 'model-install-low-disk-'));
    const safeModelDir = path.join(modelsDir, 'modelscope', 'org', 'big-model');
    vi.spyOn(fs.promises, 'statfs').mockResolvedValue({
      bavail: 100,
      bsize: 4096,
    } as fs.StatsFs);
    const fetch = vi.spyOn(globalThis, 'fetch');

    try {
      let thrown: unknown;
      try {
        await installModelOnce({
          request: {
            modelId: 'org/big-model',
            filePath: 'big.gguf',
            downloadUrl: 'https://example.com/big.gguf',
            sha256: 'a'.repeat(64),
            fileSizeBytes: 5 * 1024 ** 3,
          },
          modelsDir,
          safeModelDir,
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(InsufficientDiskSpaceError);
      expect((thrown as Error).message).toContain('models folder in settings');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      rmSync(modelsDir, { recursive: true, force: true });
    }
  });
});
