import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, test, vi } from 'vitest';
import '../../../../tests/helpers/mockLlamaCppCatalogWorker';

import { LlamaCppRuntimeCudaMajor, type LlamaCppInstallProgress } from '../../../shared/llamacpp';
import * as editionPolicy from '../inferenceEditionPolicy';
import * as backendManager from '../llamacppBackendManager';
import { buildFallbackManifest } from '../llamacppFallbackManifest';
import * as nvidiaEnv from '../llamacppNvidiaEnvironment';
import * as runtimePaths from '../llamacppRuntimePaths';
import { LlamaCppManager } from './core';

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

test('listBackends passes driverVersion to listLlamaCppBackends so recommendation aligns with installRuntime', async () => {
  const runtimeRoot = createTempDir('llamacpp-core-list-');
  const manifest = buildFallbackManifest('b12977');
  vi.spyOn(runtimePaths, 'getUserLlamaCppRuntimeRoot').mockReturnValue(runtimeRoot);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => manifest,
  } as Response);
  vi.spyOn(nvidiaEnv, 'getLlamaCppNvidiaSnapshot').mockResolvedValue({
    available: true,
    driverVersion: '600.12.00',
    gpus: [{ index: 0, name: 'RTX 4090M', totalVramMiB: 16384, freeVramMiB: 15800 }],
  });

  const listSpy = vi.spyOn(backendManager, 'listLlamaCppBackends');
  const originalPlatform = process.platform;
  const originalArch = process.arch;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  Object.defineProperty(process, 'arch', { value: 'x64' });

  try {
    const manager = new LlamaCppManager(() => ({}), { resolveModel: vi.fn() });
    const listed = await manager.listBackends();

    expect(listed.success).toBe(true);
    expect(listSpy).toHaveBeenCalledWith(
      expect.objectContaining({ driverVersion: '600.12.00', hasNvidiaGpu: true }),
    );
    expect(listed.recommended?.versionBackend).toBe('b12977/win-x64-cuda-13');
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    Object.defineProperty(process, 'arch', { value: originalArch });
  }
});

test.each([
  { platform: 'win32' as const, cuda13: 'win-x64-cuda-13', cuda12: 'win-x64-cuda-12' },
  { platform: 'linux' as const, cuda13: 'linux-x64-cuda-13', cuda12: 'linux-x64-cuda-12' },
])(
  'installRuntime automatically falls back from $cuda13 to $cuda12 on CUDA driver mismatch',
  async ({ platform, cuda13, cuda12 }) => {
    const runtimeRoot = createTempDir('llamacpp-core-fallback-');
    const manifest = buildFallbackManifest('b12977');
    vi.spyOn(editionPolicy, 'isLocalInferenceFeatureEnabled').mockReturnValue(true);
    vi.spyOn(editionPolicy, 'usesBundledLlamaCppRuntime').mockReturnValue(false);
    vi.spyOn(runtimePaths, 'findExternalLlamaCppExecutable').mockResolvedValue(null);
    vi.spyOn(runtimePaths, 'getUserLlamaCppRuntimeRoot').mockReturnValue(runtimeRoot);
    vi.spyOn(backendManager, 'fetchLlamaCppBackendManifest').mockResolvedValue(manifest);
    vi.spyOn(nvidiaEnv, 'getLlamaCppNvidiaSnapshot').mockResolvedValue({
      available: true,
      driverVersion: '600.00.00',
      gpus: [{ index: 0, name: 'RTX 4090M', totalVramMiB: 16384, freeVramMiB: 15800 }],
    });

    const installSpy = vi
      .spyOn(backendManager, 'installLlamaCppBackend')
      .mockImplementationOnce(async input => {
        expect(input.ref.backend).toBe(cuda13);
        input.onProgress?.({
          phase: 'failed',
          error: 'Failed to detect devices: CUDA driver version is insufficient for CUDA runtime',
        });
        return {
          success: false,
          error: 'Failed to detect devices: CUDA driver version is insufficient for CUDA runtime',
          plan: { kind: 'needs-manual', message: 'driver mismatch' },
        };
      })
      .mockImplementationOnce(async input => {
        expect(input.ref.backend).toBe(cuda12);
        return {
          success: true,
          backend: input.ref,
          executablePath: path.join(runtimeRoot, 'current', 'build', 'bin', 'llama-server'),
          plan: {
            kind: 'ready',
            executablePath: path.join(runtimeRoot, 'current', 'build', 'bin', 'llama-server'),
          },
        };
      });

    const originalPlatform = process.platform;
    const originalArch = process.arch;
    Object.defineProperty(process, 'platform', { value: platform });
    Object.defineProperty(process, 'arch', { value: 'x64' });

    try {
      const manager = new LlamaCppManager(
        () => ({ runtimeCudaMajor: LlamaCppRuntimeCudaMajor.Cuda13 }),
        { resolveModel: vi.fn() },
      );
      vi.spyOn(manager, 'listRuntimeDevices').mockResolvedValue({
        success: true,
        devices: [{ id: 'CUDA0', name: 'RTX 4090M', backend: 'cuda' }],
      });
      const activate = vi.fn(async () => {});
      const progressEvents: LlamaCppInstallProgress[] = [];
      manager.on('install-progress', progress => progressEvents.push(progress));

      const result = await manager.installRuntime({ activate });

      expect(result.success).toBe(true);
      expect(installSpy).toHaveBeenCalledTimes(2);
      expect(activate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ versionBackend: `b12977/${cuda12}` }),
      );
      expect(progressEvents.some(event => event.phase === 'failed')).toBe(false);
      expect(progressEvents.at(-1)).toMatchObject({
        phase: 'done',
        modelName: `b12977/${cuda12}`,
      });
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
      Object.defineProperty(process, 'arch', { value: originalArch });
    }
  },
);

test('installRuntime does not fall back to CUDA 12 on companion archive download errors', async () => {
  const runtimeRoot = createTempDir('llamacpp-core-no-fallback-');
  const manifest = buildFallbackManifest('b12977');
  vi.spyOn(editionPolicy, 'isLocalInferenceFeatureEnabled').mockReturnValue(true);
  vi.spyOn(editionPolicy, 'usesBundledLlamaCppRuntime').mockReturnValue(false);
  vi.spyOn(runtimePaths, 'findExternalLlamaCppExecutable').mockResolvedValue(null);
  vi.spyOn(runtimePaths, 'getUserLlamaCppRuntimeRoot').mockReturnValue(runtimeRoot);
  vi.spyOn(backendManager, 'fetchLlamaCppBackendManifest').mockResolvedValue(manifest);
  vi.spyOn(nvidiaEnv, 'getLlamaCppNvidiaSnapshot').mockResolvedValue({
    available: true,
    driverVersion: '600.00.00',
    gpus: [{ index: 0, name: 'RTX 4090M', totalVramMiB: 16384, freeVramMiB: 15800 }],
  });

  const downloadError =
    'Download failed: HTTP 500 (https://rongxinai.krli.org/llamacpp/b12977/cudart-llama-bin-win-cuda-13.5-x64.zip)';
  const installSpy = vi.spyOn(backendManager, 'installLlamaCppBackend').mockResolvedValue({
    success: false,
    error: downloadError,
    plan: { kind: 'needs-manual', message: downloadError },
  });

  const originalPlatform = process.platform;
  const originalArch = process.arch;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  Object.defineProperty(process, 'arch', { value: 'x64' });

  try {
    const manager = new LlamaCppManager(
      () => ({ runtimeCudaMajor: LlamaCppRuntimeCudaMajor.Cuda13 }),
      { resolveModel: vi.fn() },
    );
    const activate = vi.fn(async () => {});
    const result = await manager.installRuntime({ activate });

    expect(result.success).toBe(false);
    expect(installSpy).toHaveBeenCalledTimes(1);
    expect(activate).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    Object.defineProperty(process, 'arch', { value: originalArch });
  }
});

test('importModelFiles retries transient win32 EBUSY during renameSync publication', async () => {
  const root = createTempDir('llamacpp-core-import-retry-');
  const modelsDir = path.join(root, 'models');
  const source = path.join(root, 'model.gguf');
  const payload = Buffer.from([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0, 1, 2]);
  fs.writeFileSync(source, payload);

  const originalPlatform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const realRenameSync = fs.renameSync;
  let locks = 2;
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (locks > 0) {
      locks -= 1;
      throw Object.assign(new Error('AV scanning'), { code: 'EBUSY' });
    }
    return realRenameSync(from, to);
  });

  try {
    const manager = new LlamaCppManager(() => ({ modelsDir }), { resolveModel: vi.fn() });
    const [imported] = await manager.importModelFiles([source]);
    expect(locks).toBe(0);
    expect(imported?.path).toBe(path.join(modelsDir, 'imported', 'model', 'model.gguf'));
    expect(fs.readFileSync(imported!.path!)).toEqual(payload);
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  }
});
