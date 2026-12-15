import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { NvidiaSmiSnapshot } from '../../shared/hardware';
import { LlamaCppRuntimeBackend, LlamaCppRuntimeCudaMajor } from '../../shared/llamacpp';
import type { BundledRuntimeManifest } from './llamacppBundledRuntime';
import { resolveLlamaCppRuntimeTargetId } from './llamacppRuntimeConstants';
import {
  buildLlamaCppExecutableCandidates,
  findLlamaCppExecutable,
  prependEnvPathEntry,
  selectLlamaCppRuntimeTarget,
} from './llamacppRuntimePaths';

test.each([
  ['darwin', 'arm64', 'mac-arm64'],
  ['darwin', 'x64', 'mac-x64'],
  ['win32', 'x64', 'win-x64'],
  ['linux', 'arm64', 'linux-arm64'],
] as const)('maps %s %s to %s', (platform, arch, target) => {
  expect(resolveLlamaCppRuntimeTargetId(platform, arch)).toBe(target);
});

test('selectLlamaCppRuntimeTarget requires NVIDIA CUDA GPU and rejects CPU-only targets', () => {
  expect(
    selectLlamaCppRuntimeTarget({
      platform: 'win32',
      arch: 'x64',
      runtimeBackend: LlamaCppRuntimeBackend.Auto,
      runtimeCudaMajor: LlamaCppRuntimeCudaMajor.Cuda12,
      hasNvidiaGpu: true,
    }),
  ).toEqual({ ok: true, targetId: 'win-x64-cuda-12' });

  expect(
    selectLlamaCppRuntimeTarget({
      platform: 'win32',
      arch: 'x64',
      runtimeBackend: LlamaCppRuntimeBackend.Auto,
      runtimeCudaMajor: LlamaCppRuntimeCudaMajor.Cuda13,
      hasNvidiaGpu: true,
    }),
  ).toEqual({ ok: true, targetId: 'win-x64-cuda-13' });

  expect(
    selectLlamaCppRuntimeTarget({
      platform: 'win32',
      arch: 'x64',
      runtimeBackend: LlamaCppRuntimeBackend.Auto,
      runtimeCudaMajor: LlamaCppRuntimeCudaMajor.Cuda12,
      hasNvidiaGpu: false,
    }),
  ).toMatchObject({ ok: false });

  expect(
    selectLlamaCppRuntimeTarget({
      platform: 'win32',
      arch: 'x64',
      runtimeBackend: LlamaCppRuntimeBackend.Cpu,
      runtimeCudaMajor: LlamaCppRuntimeCudaMajor.Cuda12,
      hasNvidiaGpu: true,
    }),
  ).toMatchObject({ ok: false });
});

test('buildLlamaCppExecutableCandidates returns native separators on win32 and POSIX', () => {
  const winCandidates = buildLlamaCppExecutableCandidates({
    platform: 'win32',
    isPackaged: true,
    resourceRoot: 'C:/App/resources',
    appRoot: 'C:\\App\\resources\\app.asar',
    cwd: 'C:\\work\\ZhiYuanAgent',
    userRuntimeRoot: 'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime',
  });
  expect(winCandidates.slice(0, 4)).toEqual([
    'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\build\\bin\\llama-server.exe',
    'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin\\llama-server.exe',
    'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\llama-server.exe',
    'C:\\App\\resources\\llamacpp\\llama-server.exe',
  ]);
  expect(winCandidates.every(candidate => !candidate.includes('/'))).toBe(true);

  const posixCandidates = buildLlamaCppExecutableCandidates({
    platform: 'linux',
    isPackaged: true,
    resourceRoot: '/opt/app/resources',
    appRoot: '/opt/app/resources/app.asar',
    cwd: '/work/ZhiYuanAgent',
    userRuntimeRoot: '/home/tester/.config/ZhiYuanAgent/llamacpp-runtime',
  });
  expect(posixCandidates.slice(0, 4)).toEqual([
    '/home/tester/.config/ZhiYuanAgent/llamacpp-runtime/current/build/bin/llama-server',
    '/home/tester/.config/ZhiYuanAgent/llamacpp-runtime/current/bin/llama-server',
    '/home/tester/.config/ZhiYuanAgent/llamacpp-runtime/current/llama-server',
    '/opt/app/resources/llamacpp/llama-server',
  ]);
  expect(posixCandidates.every(candidate => !candidate.includes('\\'))).toBe(true);
});

test('prependEnvPathEntry deduplicates win32 PATH entries case-insensitively without mangling', () => {
  const env: NodeJS.ProcessEnv = {
    Path: 'C:\\Windows\\System32;c:\\app\\bin\\;C:/Windows/System32/;D:\\',
  };
  prependEnvPathEntry(env, 'PATH', 'C:\\App\\bin', 'win32');
  expect(env.Path).toBe('C:\\Windows\\System32;c:\\app\\bin\\;D:\\');

  const rootEnv: NodeJS.ProcessEnv = { PATH: 'd:\\;C:\\Windows\\System32' };
  prependEnvPathEntry(rootEnv, 'PATH', 'D:\\\\', 'win32');
  expect(rootEnv.PATH).toBe('d:\\;C:\\Windows\\System32');

  const linuxEnv: NodeJS.ProcessEnv = { LD_LIBRARY_PATH: '/opt/Bin:/usr/lib' };
  prependEnvPathEntry(linuxEnv, 'LD_LIBRARY_PATH', '/opt/bin', 'linux');
  expect(linuxEnv.LD_LIBRARY_PATH).toBe('/opt/bin:/opt/Bin:/usr/lib');
});

const mocks = vi.hoisted(() => ({
  root: vi.fn<() => string>(),
  manifest: vi.fn<() => BundledRuntimeManifest | undefined>(),
  bundled: vi.fn(() => true),
  nvidia: vi.fn<() => Promise<NvidiaSmiSnapshot | null>>(),
  hash: vi.fn<() => Promise<string>>(),
  execFile: vi.fn(),
}));

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => 'unused-user-data' } }));
vi.mock('node:child_process', () => ({ execFile: mocks.execFile }));
vi.mock('./inferenceEditionPolicy', () => ({
  usesBundledLlamaCppRuntime: mocks.bundled,
  resolveEffectiveInferenceEdition: () => 'cuda',
}));
vi.mock('./llamacppBundledRuntime', () => ({
  readBundledLlamaCppRuntimeManifest: mocks.manifest,
  resolveBundledLlamaCppRuntimeRoot: mocks.root,
}));
vi.mock('./llamacppNvidiaEnvironment', async importOriginal => ({
  ...(await importOriginal<typeof import('./llamacppNvidiaEnvironment')>()),
  getLlamaCppNvidiaSnapshot: mocks.nvidia,
}));
vi.mock('./fileHasher', () => ({ sha256FileStream: mocks.hash }));

const originalPlatform = process.platform;

let root: string;
let manifest: BundledRuntimeManifest;

function nvidiaSnapshot(capabilities: string[]): NvidiaSmiSnapshot {
  return {
    source: 'nvidia-smi',
    available: true,
    checkedAt: new Date().toISOString(),
    gpus: capabilities.map((computeCapability, index) => ({
      index,
      name: `NVIDIA GPU ${index}`,
      computeCapability,
      memoryTotalMiB: 16384,
      memoryFreeMiB: 16384,
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-executable-'));
  mocks.root.mockReturnValue(root);
  mocks.bundled.mockReturnValue(true);
  mocks.nvidia.mockResolvedValue(null);
  manifest = {
    schemaVersion: 1,
    backend: {
      version: 'b12977',
      backend: 'win-x64-cuda-rtx40-sm89',
      versionBackend: 'b12977/win-x64-cuda-12-sm89',
    },
    executable: 'bin/llama-server.exe',
  };
  mocks.manifest.mockImplementation(() => manifest);
  const file = path.join(root, manifest.executable);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'test-executable');
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform });
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

test('bundled CUDA executable fails cleanly without an NVIDIA driver (no CPU fallback)', async () => {
  await expect(findLlamaCppExecutable()).rejects.toThrow();
  expect(mocks.execFile).not.toHaveBeenCalled();
});

test('bundled CUDA executable runs on supported RTX 40 (8.9) and hybrid multi-GPU [8.6, 8.9]', async () => {
  mocks.nvidia.mockResolvedValue(nvidiaSnapshot(['8.9']));
  await expect(findLlamaCppExecutable()).resolves.toBe(path.join(root, manifest.executable));

  mocks.nvidia.mockResolvedValue(nvidiaSnapshot(['8.6', '8.9']));
  await expect(findLlamaCppExecutable()).resolves.toBe(path.join(root, manifest.executable));
});

test('bundled sm_89 CUDA edition rejects older NVIDIA GPUs instead of falling back to CPU', async () => {
  mocks.nvidia.mockResolvedValue(nvidiaSnapshot(['8.6']));
  await expect(findLlamaCppExecutable()).rejects.toThrow();
});

test('explicit CPU backend preference is rejected', async () => {
  mocks.nvidia.mockResolvedValue(nvidiaSnapshot(['8.9']));
  await expect(
    findLlamaCppExecutable({ runtimeBackend: LlamaCppRuntimeBackend.Cpu }),
  ).rejects.toThrow('CPU-only local inference is retired');
});

test('a missing bundled manifest does not select an unrelated executable', async () => {
  mocks.manifest.mockReturnValue(undefined);
  await expect(findLlamaCppExecutable()).resolves.toBeNull();
});

test('bundled hash verification awaits the worker and rejects a modified CUDA executable', async () => {
  mocks.nvidia.mockResolvedValue(nvidiaSnapshot(['8.9']));
  manifest.sha256 = 'a'.repeat(64);
  mocks.hash.mockResolvedValue('b'.repeat(64));
  const readSync = vi.spyOn(fs, 'readFileSync');
  await expect(findLlamaCppExecutable()).rejects.toThrow('SHA-256 verification');
  expect(mocks.hash).toHaveBeenCalledWith(path.join(root, manifest.executable));
  expect(readSync).not.toHaveBeenCalled();
});

test('bundled hash verification accepts the worker digest', async () => {
  mocks.nvidia.mockResolvedValue(nvidiaSnapshot(['8.9']));
  manifest.sha256 = 'a'.repeat(64);
  mocks.hash.mockResolvedValue(manifest.sha256);
  await expect(findLlamaCppExecutable()).resolves.toBe(path.join(root, manifest.executable));
});
