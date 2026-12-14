import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import '../../../../tests/helpers/mockLlamaCppCatalogWorker';
import { InsufficientDiskSpaceError } from '../diskSpaceCheck';
import { scanLocalGgufModels } from '../llamacppModelCatalog';
import { LlamaCppManager } from './core';

let root: string;
let modelsDir: string;
let importDir: string;
let manager: LlamaCppManager;

const GGUF_HEADER = Buffer.from([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0]);

function ggufPayload(tag: string): Buffer {
  return Buffer.concat([GGUF_HEADER, Buffer.from(tag, 'utf8')]);
}

beforeEach(async () => {
  root = await fs.promises.mkdtemp(path.join(tmpdir(), 'gguf-import-'));
  modelsDir = path.join(root, 'models');
  importDir = path.join(modelsDir, 'imported');
  manager = new LlamaCppManager(() => ({ modelsDir }), { resolveModel: vi.fn() });
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected HTTP request'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.promises.rm(root, { recursive: true, force: true });
});

async function createSource(
  directory: string,
  name: string,
  content: Buffer | string,
): Promise<string> {
  const source = path.join(root, directory, name);
  await fs.promises.mkdir(path.dirname(source), { recursive: true });
  await fs.promises.writeFile(source, content);
  return source;
}

test('imports same-name models concurrently into isolated subdirectories without exposing incomplete files', async () => {
  const firstPayload = ggufPayload('first');
  const secondPayload = ggufPayload('second');
  const firstSource = await createSource('first', 'model.gguf', firstPayload);
  const secondSource = await createSource('second', 'model.gguf', secondPayload);
  const started = Promise.withResolvers<void>();
  const unblock = Promise.withResolvers<void>();
  const copyFile = fs.promises.copyFile.bind(fs.promises);
  const copy = vi.spyOn(fs.promises, 'copyFile').mockImplementationOnce(async (source, target) => {
    await fs.promises.writeFile(target, 'partial');
    started.resolve();
    await unblock.promise;
    await copyFile(source, target);
  });
  const first = manager.importModelFiles([firstSource]);
  try {
    await Promise.race([started.promise, first]);
    expect(copy).toHaveBeenCalledOnce();
    expect(scanLocalGgufModels(modelsDir)).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();

    const [second] = await manager.importModelFiles([secondSource]);
    expect(second.path).toBe(path.join(importDir, 'model', 'model.gguf'));
    expect(await fs.promises.readFile(second.path!)).toEqual(secondPayload);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  } finally {
    unblock.resolve();
    await first;
  }

  const [firstModel] = await first;
  expect(firstModel.path).toBe(path.join(importDir, 'model-2', 'model.gguf'));
  expect(await fs.promises.readFile(firstModel.path!)).toEqual(firstPayload);
  expect((await fs.promises.readdir(importDir)).sort()).toEqual(['model', 'model-2']);
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

test('a failed copy leaves no models or staging files from that batch', async () => {
  const source = await createSource('first', 'model.gguf', ggufPayload('first'));

  await expect(
    manager.importModelFiles([source, path.join(root, 'missing.gguf')]),
  ).rejects.toMatchObject({ code: 'ENOENT' });

  expect(await fs.promises.readdir(importDir)).toEqual([]);
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

test('a failed publication leaves existing files and rolls back the new batch', async () => {
  const first = await createSource('first', 'model.gguf', ggufPayload('first'));
  const second = await createSource('second', 'other.gguf', ggufPayload('second'));
  const existingDir = path.join(importDir, 'model');
  await fs.promises.mkdir(existingDir, { recursive: true });
  const existing = path.join(existingDir, 'model.gguf');
  await fs.promises.writeFile(existing, ggufPayload('existing'));
  const rename = fs.renameSync;
  const failure = new Error('publication failed');
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === path.join(importDir, 'other')) throw failure;
    rename(from, to);
  });

  await expect(manager.importModelFiles([first, second])).rejects.toBe(failure);

  expect(await fs.promises.readdir(importDir)).toEqual(['model']);
  expect(await fs.promises.readFile(existing)).toEqual(ggufPayload('existing'));
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

test.skipIf(process.platform === 'win32')(
  'a dangling symlink still occupies an import directory name',
  async () => {
    const payload = ggufPayload('first');
    const source = await createSource('first', 'model.gguf', payload);
    await fs.promises.mkdir(importDir, { recursive: true });
    const occupied = path.join(importDir, 'model');
    const missing = path.join(root, 'not-yet-present');
    await fs.promises.symlink(missing, occupied);

    const [model] = await manager.importModelFiles([source]);

    expect(model.path).toBe(path.join(importDir, 'model-2', 'model.gguf'));
    expect(await fs.promises.readlink(occupied)).toBe(missing);
    expect(await fs.promises.readFile(model.path!)).toEqual(payload);
  },
);

test('rejects non-GGUF files missing the 4-byte GGUF magic header before copying', async () => {
  const badFile = await createSource('bad', 'fake.gguf', 'NOT_A_GGUF_FILE');
  const copySpy = vi.spyOn(fs.promises, 'copyFile');

  await expect(manager.importModelFiles([badFile])).rejects.toThrow(/missing GGUF magic header/i);
  expect(copySpy).not.toHaveBeenCalled();
  expect(await fs.promises.readdir(importDir)).toEqual([]);
});

test('isolates separate BYO VLM imports so unrelated models never cross-bind mmproj files', async () => {
  const vlmA = await createSource('vlm-a', 'Qwen2-VL-Q4_K_M.gguf', ggufPayload('vlm-a'));
  const mmprojA = await createSource('vlm-a', 'mmproj-Qwen2-VL-F16.gguf', ggufPayload('mm-a'));
  const vlmB = await createSource('vlm-b', 'Gemma4-Q4_K_M.gguf', ggufPayload('vlm-b'));
  const mmprojB = await createSource('vlm-b', 'mmproj-Gemma4-BF16.gguf', ggufPayload('mm-b'));

  const [importedA] = await manager.importModelFiles([vlmA, mmprojA]);
  const [importedB] = await manager.importModelFiles([vlmB, mmprojB]);

  expect(importedA.path).toBe(path.join(importDir, 'Qwen2-VL-Q4_K_M', 'Qwen2-VL-Q4_K_M.gguf'));
  expect(importedA.mmprojPath).toBe(
    path.join(importDir, 'Qwen2-VL-Q4_K_M', 'mmproj-Qwen2-VL-F16.gguf'),
  );
  expect(importedB.path).toBe(path.join(importDir, 'Gemma4-Q4_K_M', 'Gemma4-Q4_K_M.gguf'));
  expect(importedB.mmprojPath).toBe(
    path.join(importDir, 'Gemma4-Q4_K_M', 'mmproj-Gemma4-BF16.gguf'),
  );

  const scanned = scanLocalGgufModels(modelsDir);
  expect(scanned).toHaveLength(2);
  expect(scanned.find(m => m.name === 'Qwen2-VL-Q4_K_M')?.mmprojPath).toBe(importedA.mmprojPath);
  expect(scanned.find(m => m.name === 'Gemma4-Q4_K_M')?.mmprojPath).toBe(importedB.mmprojPath);
});

test('preserves exact split-GGUF shard filenames and co-located mmproj across duplicate imports', async () => {
  const shard1 = await createSource(
    'split',
    'Qwen3-30B-Q4_K_M-00001-of-00003.gguf',
    ggufPayload('s1'),
  );
  const shard2 = await createSource(
    'split',
    'Qwen3-30B-Q4_K_M-00002-of-00003.gguf',
    ggufPayload('s2'),
  );
  const shard3 = await createSource(
    'split',
    'Qwen3-30B-Q4_K_M-00003-of-00003.gguf',
    ggufPayload('s3'),
  );
  const mmproj = await createSource('split', 'mmproj-F16.gguf', ggufPayload('mm'));

  const [first] = await manager.importModelFiles([shard1, shard2, shard3, mmproj]);
  const [second] = await manager.importModelFiles([shard1, shard2, shard3, mmproj]);

  expect(first.path).toBe(
    path.join(importDir, 'Qwen3-30B-Q4_K_M', 'Qwen3-30B-Q4_K_M-00001-of-00003.gguf'),
  );
  expect(first.shardPaths).toHaveLength(3);
  expect(first.mmprojPath).toBe(path.join(importDir, 'Qwen3-30B-Q4_K_M', 'mmproj-F16.gguf'));

  expect(second.path).toBe(
    path.join(importDir, 'Qwen3-30B-Q4_K_M-2', 'Qwen3-30B-Q4_K_M-00001-of-00003.gguf'),
  );
  expect(second.shardPaths).toHaveLength(3);
  expect(second.mmprojPath).toBe(path.join(importDir, 'Qwen3-30B-Q4_K_M-2', 'mmproj-F16.gguf'));
});

test('rejects BYO import with InsufficientDiskSpaceError when free space is below required margin', async () => {
  const source = await createSource('big', 'model.gguf', ggufPayload('content'));
  vi.spyOn(fs.promises, 'statfs').mockResolvedValue({
    bavail: 10,
    bsize: 4096,
  } as fs.StatsFs);
  const copySpy = vi.spyOn(fs.promises, 'copyFile');

  await expect(manager.importModelFiles([source])).rejects.toThrow(InsufficientDiskSpaceError);
  await expect(manager.importModelFiles([source])).rejects.toThrow(/models folder in settings/);
  expect(copySpy).not.toHaveBeenCalled();
});

test('sanitizes Windows reserved device filenames during BYO import', async () => {
  const reserved = await createSource('win32-reserved', 'CON.gguf', ggufPayload('reserved'));
  const [imported] = await manager.importModelFiles([reserved]);

  expect(imported.path).toBe(path.join(importDir, '_CON', '_CON.gguf'));
});

test('rejects Win32 target paths exceeding safe length before creating staging dir or copying bytes', async () => {
  const longName = `${'m'.repeat(115)}.gguf`;
  const source = await createSource('long-target', longName, ggufPayload('long-target'));
  const copySpy = vi.spyOn(fs.promises, 'copyFile');
  const mkdtempSpy = vi.spyOn(fs.promises, 'mkdtemp');
  const originalPlatform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    await expect(manager.importModelFiles([source])).rejects.toThrow(
      /Windows safe path length limit/i,
    );
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  }

  expect(copySpy).not.toHaveBeenCalled();
  expect(mkdtempSpy).not.toHaveBeenCalled();
  expect(await fs.promises.readdir(importDir)).toEqual([]);
});

test('rejects Win32 staging paths exceeding safe length before copying even when target path fits', async () => {
  const source = await createSource('deep-stage', 'a.gguf', ggufPayload('deep-stage'));
  // Pad modelsDir so <deepImportDir>/a/a.gguf stays <= 240 chars while
  // <deepImportDir>/.gguf-import-XXXXXX/0/a.gguf exceeds 240 chars.
  const baseImportDir = path.join(root, 'models', 'imported');
  const padNeeded = Math.max(0, 220 - baseImportDir.length);
  const padSegments: string[] = [];
  let remaining = padNeeded;
  while (remaining > 0) {
    const chunk = Math.min(40, remaining - 1);
    if (chunk <= 0) break;
    padSegments.push('d'.repeat(chunk));
    remaining -= chunk + 1;
  }
  const deepModelsDir = path.join(root, ...padSegments, 'models');
  const deepImportDir = path.join(deepModelsDir, 'imported');
  const deepManager = new LlamaCppManager(() => ({ modelsDir: deepModelsDir }), {
    resolveModel: vi.fn(),
  });
  expect(path.join(deepImportDir, 'a', 'a.gguf').length).toBeLessThanOrEqual(240);
  expect(path.join(deepImportDir, '.gguf-import-XXXXXX', '0', 'a.gguf').length).toBeGreaterThan(
    240,
  );

  const copySpy = vi.spyOn(fs.promises, 'copyFile');
  const mkdtempSpy = vi.spyOn(fs.promises, 'mkdtemp');
  const originalPlatform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    await expect(deepManager.importModelFiles([source])).rejects.toThrow(
      /Windows safe path length limit/i,
    );
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  }

  expect(copySpy).not.toHaveBeenCalled();
  expect(mkdtempSpy).not.toHaveBeenCalled();
  expect(await fs.promises.readdir(deepImportDir)).toEqual([]);
});
