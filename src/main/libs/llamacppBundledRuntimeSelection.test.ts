import fs from 'fs';
import path from 'path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { resolveBundledEditionRuntime } from './llamacppBundledRuntimeSelection';

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() },
}));

function writeExecutable(root: string, relativePath: string) {
  const fullPath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, '#!/bin/sh\necho ok');
  if (process.platform !== 'win32') fs.chmodSync(fullPath, 0o755);
}

describe('llamacppBundledRuntimeSelection', () => {
  const vendorRoot = path.join(process.cwd(), 'vendor', 'llamacpp', 'cuda');
  let previousVariant: string | undefined;

  beforeEach(() => {
    previousVariant = process.env.ZHIYUAN_UPDATE_VARIANT;
    process.env.ZHIYUAN_USE_BUNDLED_LLAMACPP = '1';
    process.env.ZHIYUAN_UPDATE_VARIANT = 'cuda';
    fs.rmSync(vendorRoot, { recursive: true, force: true });
    fs.mkdirSync(vendorRoot, { recursive: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (previousVariant === undefined) delete process.env.ZHIYUAN_UPDATE_VARIANT;
    else process.env.ZHIYUAN_UPDATE_VARIANT = previousVariant;
    delete process.env.ZHIYUAN_USE_BUNDLED_LLAMACPP;
  });

  test('resolves bundled CUDA executable directly', async () => {
    const cudaRel = 'bin/llama-server';
    writeExecutable(vendorRoot, cudaRel);
    const manifest = {
      schemaVersion: 1,
      backend: {
        version: 'b12977',
        backend: 'linux-x64-cuda-rtx40-sm89',
        versionBackend: 'b12977/linux-x64-cuda-12-sm89',
      },
      executable: cudaRel,
    };

    const resolved = await resolveBundledEditionRuntime({ manifest, platform: 'linux' });
    expect(resolved.accelerator).toBe('cuda');
    expect(resolved.executablePath).toBe(path.join(vendorRoot, cudaRel));
  });

  test('rejects retired CPU fallback requests', async () => {
    const cudaRel = 'bin/llama-server.exe';
    writeExecutable(vendorRoot, cudaRel);
    const manifest = {
      schemaVersion: 1,
      backend: {
        version: 'b12977',
        backend: 'win-x64-cuda-rtx40-sm89',
        versionBackend: 'b12977/win-x64-cuda-12-sm89',
      },
      executable: cudaRel,
    };

    await expect(
      resolveBundledEditionRuntime({ manifest, preferCpuFallback: true, platform: 'win32' }),
    ).rejects.toThrow('CPU-only local inference is retired');
    await expect(
      resolveBundledEditionRuntime({ manifest, forceCpuPath: true, platform: 'win32' }),
    ).rejects.toThrow('CPU-only local inference is retired');
  });

  test('rejects missing bundled executable', async () => {
    const manifest = {
      schemaVersion: 1,
      backend: {
        version: 'b12977',
        backend: 'win-x64-cuda-rtx40-sm89',
        versionBackend: 'b12977/win-x64-cuda-12-sm89',
      },
      executable: 'bin/llama-server.exe',
    };

    await expect(resolveBundledEditionRuntime({ manifest, platform: 'win32' })).rejects.toThrow(
      'runtime executable is missing',
    );
  });
});
