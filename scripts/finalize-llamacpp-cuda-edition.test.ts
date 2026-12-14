import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  assertNoNvidiaDriverLibraries,
  readPinnedCudaRuntimeArchive,
} from './finalize-llamacpp-cuda-edition.cjs';

const temporaryDirectories: string[] = [];

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiyuan-cuda-finalize-'));
  temporaryDirectories.push(root);
  return root;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('finalizeLlamaCppCudaEdition', () => {
  test('assertNoNvidiaDriverLibraries rejects libcuda.so in tree', () => {
    const root = tempRoot();
    fs.mkdirSync(path.join(root, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(root, 'nested', 'libcuda.so.1'), 'stub');
    expect(() => assertNoNvidiaDriverLibraries(root)).toThrow('driver library');
  });

  test('assertNoNvidiaDriverLibraries allows other CUDA runtime libs', () => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, 'libcudart.so.12'), 'runtime');
    expect(() => assertNoNvidiaDriverLibraries(root)).not.toThrow();
  });

  test('readPinnedCudaRuntimeArchive reads unified companions schema from manifest.json', () => {
    const runtime = readPinnedCudaRuntimeArchive('win-x64-cuda-12');
    expect(runtime.assetName).toBe('cudart-llama-bin-win-cuda-12.4-x64.zip');
    expect(runtime.sha256).toMatch(/^[a-f0-9]{64}$/);
  });
});
