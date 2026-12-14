import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, expect, test, vi } from 'vitest';
import { ZipFile } from 'yazl';

vi.mock('../llamacppRuntimeDeviceProbe', () => ({
  listLlamaCppRuntimeDevices: vi.fn(async (input: { executablePath: string }) => {
    if (!fs.existsSync(input.executablePath)) {
      return {
        success: false,
        executablePath: input.executablePath,
        devices: [],
        error: `ENOENT: ${input.executablePath}`,
      };
    }
    return {
      success: true,
      executablePath: input.executablePath,
      devices: [{ id: 'CPU', name: 'CPU', backend: 'cpu' }],
    };
  }),
}));

vi.mock('electron', () => ({
  app: { isPackaged: false },
}));

import { buildFallbackManifest } from '../llamacppFallbackManifest';
import { listLlamaCppRuntimeDevices } from '../llamacppRuntimeDeviceProbe';
import { listLlamaCppBackends, readCurrentBackendRef } from './catalog';
import { importLlamaCppBackendPath, installLlamaCppBackend } from './install';
import {
  getLlamaCppBackendDir,
  getLlamaCppBackendDownloadDir,
  getLlamaCppCurrentBackendDir,
  removeCurrentBackendLink,
  toBackendRef,
} from './paths';
import {
  BUILD_INFO_FILE,
  hasCuda12RuntimeMarkers,
  hasCuda13RuntimeMarkers,
  hasMarker,
  hasVulkanRuntimeMarkers,
  inferDirectoryBackendId,
  validateBackendForMachine,
} from './support';

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-backend-install-'));
  tempDirs.push(dir);
  return dir;
}

async function createZip(
  zipPath: string,
  entries: Array<{ name: string; content: string }>,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const zip = new ZipFile();
    for (const entry of entries) {
      zip.addBuffer(Buffer.from(entry.content, 'utf8'), entry.name);
    }
    zip.end();
    zip.outputStream.pipe(fs.createWriteStream(zipPath)).on('close', resolve).on('error', reject);
  });
}

test('listLlamaCppBackends uses driverVersion to align recommendation with installer', async () => {
  const runtimeRoot = createTempRoot();
  const manifest = buildFallbackManifest('b12977');

  const driver580 = await listLlamaCppBackends({
    runtimeRoot,
    manifest,
    platform: 'win32',
    arch: 'x64',
    hasNvidiaGpu: true,
    driverVersion: '580.42.01',
  });
  expect(driver580.recommended?.versionBackend).toBe('b12977/win-x64-cuda-12');
  expect(
    driver580.backends.find(b => b.versionBackend === 'b12977/win-x64-cuda-12')?.recommended,
  ).toBe(true);
  expect(
    driver580.backends.find(b => b.versionBackend === 'b12977/win-x64-cuda-13')?.recommended,
  ).toBe(false);

  const driver600 = await listLlamaCppBackends({
    runtimeRoot,
    manifest,
    platform: 'win32',
    arch: 'x64',
    hasNvidiaGpu: true,
    driverVersion: '600.12.00',
  });
  expect(driver600.recommended?.versionBackend).toBe('b12977/win-x64-cuda-13');
  expect(
    driver600.backends.find(b => b.versionBackend === 'b12977/win-x64-cuda-13')?.recommended,
  ).toBe(true);
  expect(
    driver600.backends.find(b => b.versionBackend === 'b12977/win-x64-cuda-12')?.recommended,
  ).toBe(false);
});

test('pre-publish probe failure leaves backendDir clean and does not poison published dir', async () => {
  const runtimeRoot = createTempRoot();
  const ref = toBackendRef('b12977', 'win-x64-cuda-13');
  const mainZip = path.join(runtimeRoot, 'llama-b12977-bin-win-cuda-13.5-x64.zip');
  const companionZip = path.join(runtimeRoot, 'cudart-llama-bin-win-cuda-13.5-x64.zip');
  await createZip(mainZip, [
    { name: 'llama-server.exe', content: 'cuda13-binary' },
    { name: 'ggml-cuda.dll', content: 'ggml-cuda' },
  ]);
  await createZip(companionZip, [
    { name: 'cudart64_13.dll', content: 'cudart13' },
    { name: 'cublas64_13.dll', content: 'cublas13' },
  ]);
  const manifest = {
    schemaVersion: 1 as const,
    defaultVersion: 'b12977',
    backends: [
      {
        version: 'b12977',
        backend: 'win-x64-cuda-13',
        platform: 'win32' as const,
        arch: 'x64',
        accelerator: 'cuda' as const,
        cudaMajor: '13' as const,
        archive: { assetName: path.basename(mainZip), url: pathToFileURL(mainZip).href },
        companions: [
          { assetName: path.basename(companionZip), url: pathToFileURL(companionZip).href },
        ],
      },
    ],
  };

  const probedPaths: string[] = [];
  vi.mocked(listLlamaCppRuntimeDevices).mockImplementationOnce(async input => {
    probedPaths.push(input.executablePath);
    expect(fs.existsSync(input.executablePath)).toBe(true);
    expect(fs.existsSync(path.join(path.dirname(input.executablePath), 'cudart64_13.dll'))).toBe(
      true,
    );
    expect(fs.existsSync(getLlamaCppBackendDir(runtimeRoot, ref))).toBe(false);
    return {
      success: false,
      executablePath: input.executablePath,
      devices: [],
      error: 'CUDA driver version is insufficient for CUDA runtime',
    };
  });

  const result = await installLlamaCppBackend({
    runtimeRoot,
    ref,
    platform: 'win32',
    arch: 'x64',
    hasNvidiaGpu: true,
    manifest,
  });

  expect(result.success).toBe(false);
  expect(result.error).toContain('CUDA driver version is insufficient');
  expect(probedPaths).toHaveLength(1);
  expect(probedPaths[0]).toContain('.installing-');
  expect(fs.existsSync(getLlamaCppBackendDir(runtimeRoot, ref))).toBe(false);
  expect(fs.existsSync(getLlamaCppCurrentBackendDir(runtimeRoot))).toBe(false);
});

test('installImportedBackend probes the real staged executable path and distinguishes CUDA 12 with nvml.dll', async () => {
  const runtimeRoot = createTempRoot();
  const sourceDir = path.join(runtimeRoot, 'llama-b12977-extracted');
  fs.mkdirSync(path.join(sourceDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(sourceDir, 'bin', 'llama-server.exe'), 'cuda12-binary');
  fs.writeFileSync(path.join(sourceDir, 'bin', 'ggml-cuda.dll'), 'ggml-cuda');
  fs.writeFileSync(path.join(sourceDir, 'bin', 'cudart64_12.dll'), 'cudart12');
  fs.writeFileSync(path.join(sourceDir, 'bin', 'nvml.dll'), 'nvml');

  const probedPaths: string[] = [];
  vi.mocked(listLlamaCppRuntimeDevices).mockImplementationOnce(async input => {
    probedPaths.push(input.executablePath);
    expect(fs.existsSync(input.executablePath)).toBe(true);
    expect(input.executablePath).not.toContain(`${path.sep}current${path.sep}`);
    return {
      success: true,
      executablePath: input.executablePath,
      devices: [{ id: 'CUDA0', name: 'RTX 4090M', backend: 'cuda' }],
    };
  });

  const result = await importLlamaCppBackendPath({
    runtimeRoot,
    sourcePath: sourceDir,
    platform: 'win32',
    arch: 'x64',
    hasNvidiaGpu: true,
  });

  expect(result.success).toBe(true);
  expect(result.backend?.versionBackend).toBe('b12977/win-x64-cuda-12');
  expect(probedPaths).toHaveLength(1);
  expect(probedPaths[0]).toContain('.backend-import-');
  expect(readCurrentBackendRef(runtimeRoot)?.versionBackend).toBe('b12977/win-x64-cuda-12');
});

test('hasMarker distinguishes CUDA 12 vs CUDA 13 and Vulkan even when nvml.dll is present', () => {
  const cuda12Dir = createTempRoot();
  fs.writeFileSync(path.join(cuda12Dir, 'cudart64_12.dll'), '');
  fs.writeFileSync(path.join(cuda12Dir, 'nvml.dll'), '');

  expect(hasMarker(cuda12Dir, /cudart64_13/i)).toBe(false);
  expect(hasCuda13RuntimeMarkers(cuda12Dir)).toBe(false);
  expect(hasCuda12RuntimeMarkers(cuda12Dir)).toBe(true);
  expect(hasVulkanRuntimeMarkers(cuda12Dir)).toBe(false);
  expect(inferDirectoryBackendId(cuda12Dir, cuda12Dir, 'win32', 'x64')).toBe('win-x64-cuda-12');

  const cuda13Dir = createTempRoot();
  fs.writeFileSync(path.join(cuda13Dir, 'cudart64_13.dll'), '');
  fs.writeFileSync(path.join(cuda13Dir, 'nvml.dll'), '');

  expect(hasCuda13RuntimeMarkers(cuda13Dir)).toBe(true);
  expect(inferDirectoryBackendId(cuda13Dir, cuda13Dir, 'win32', 'x64')).toBe('win-x64-cuda-13');
});

test('validateBackendForMachine does not reject Vulkan or HIP with informational strings', () => {
  expect(
    validateBackendForMachine(
      {
        version: 'b12977',
        backend: 'win-x64-vulkan',
        platform: 'win32',
        arch: 'x64',
        accelerator: 'vulkan',
        archive: { assetName: 'llama-b12977-bin-win-vulkan-x64.zip' },
      },
      'win32',
      'x64',
      false,
    ),
  ).toBeUndefined();
  expect(
    validateBackendForMachine(
      {
        version: 'b12977',
        backend: 'win-x64-hip',
        platform: 'win32',
        arch: 'x64',
        accelerator: 'hip',
        archive: { assetName: 'llama-b12977-bin-win-hip-x64.zip' },
      },
      'win32',
      'x64',
      false,
    ),
  ).toBeUndefined();
});

test('installLlamaCppBackend retries win32 EPERM on rename and restores backup on persistent failure', async () => {
  const originalPlatform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const runtimeRoot = createTempRoot();
  const ref = toBackendRef('b9518', 'win-x64');
  const archivePath = path.join(runtimeRoot, 'llama-b9518-bin-win-cpu-x64.zip');
  await createZip(archivePath, [{ name: 'build/bin/llama-server.exe', content: 'new-binary' }]);
  const manifest = {
    schemaVersion: 1 as const,
    defaultVersion: 'b9518',
    backends: [
      {
        version: 'b9518',
        backend: 'win-x64',
        platform: 'win32' as const,
        arch: 'x64',
        accelerator: 'cpu' as const,
        archive: { assetName: path.basename(archivePath), url: pathToFileURL(archivePath).href },
      },
    ],
  };

  const eperm = () => Object.assign(new Error('AV scan lock'), { code: 'EPERM' });
  const realRename = fs.promises.rename.bind(fs.promises);
  const backendDir = getLlamaCppBackendDir(runtimeRoot, ref);
  fs.mkdirSync(backendDir, { recursive: true });
  fs.writeFileSync(path.join(backendDir, 'previous-marker.txt'), 'keep-me');

  try {
    const spy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(from).endsWith(`${path.sep}backend`) && String(to) === backendDir) {
        throw eperm();
      }
      return realRename(from, to);
    });
    const failed = await installLlamaCppBackend({
      runtimeRoot,
      ref,
      platform: 'win32',
      arch: 'x64',
      hasNvidiaGpu: false,
      manifest,
    });
    spy.mockRestore();
    expect(failed.success).toBe(false);
    expect(fs.readFileSync(path.join(backendDir, 'previous-marker.txt'), 'utf8')).toBe('keep-me');

    let transientLocks = 2;
    const retrySpy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (
        String(from).endsWith(`${path.sep}backend`) &&
        String(to) === backendDir &&
        transientLocks > 0
      ) {
        transientLocks -= 1;
        throw eperm();
      }
      return realRename(from, to);
    });
    const recovered = await installLlamaCppBackend({
      runtimeRoot,
      ref,
      platform: 'win32',
      arch: 'x64',
      hasNvidiaGpu: false,
      manifest,
    });
    retrySpy.mockRestore();
    expect(recovered.success).toBe(true);
    expect(transientLocks).toBe(0);
    expect(fs.readFileSync(path.join(backendDir, 'build', 'bin', 'llama-server.exe'), 'utf8')).toBe(
      'new-binary',
    );
  } finally {
    vi.restoreAllMocks();
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  }
});

test('removeCurrentBackendLink retries win32 EPERM and does not swallow persistent EPERM', () => {
  const originalPlatform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const runtimeRoot = createTempRoot();
  const ref = toBackendRef('b9518', 'win-x64');
  const backendDir = getLlamaCppBackendDir(runtimeRoot, ref);
  fs.mkdirSync(path.join(backendDir, 'bin'), { recursive: true });
  const currentDir = getLlamaCppCurrentBackendDir(runtimeRoot);
  fs.symlinkSync(backendDir, currentDir, 'dir');

  const eperm = () => Object.assign(new Error('junction locked'), { code: 'EPERM' });
  const realUnlinkSync = fs.unlinkSync;
  try {
    const persistent = vi.spyOn(fs, 'unlinkSync').mockImplementation(() => {
      throw eperm();
    });
    expect(() => removeCurrentBackendLink(runtimeRoot)).toThrow('junction locked');
    persistent.mockRestore();

    let transientLocks = 2;
    const transient = vi.spyOn(fs, 'unlinkSync').mockImplementation(target => {
      if (transientLocks > 0) {
        transientLocks -= 1;
        throw eperm();
      }
      return realUnlinkSync(target);
    });
    removeCurrentBackendLink(runtimeRoot);
    transient.mockRestore();
    expect(transientLocks).toBe(0);
    expect(fs.existsSync(currentDir)).toBe(false);
  } finally {
    vi.restoreAllMocks();
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  }
});

test('post-publish downloadDir cleanup failure does not delete published backend or fail install', async () => {
  const runtimeRoot = createTempRoot();
  const ref = toBackendRef('b9518', 'win-x64');
  const archivePath = path.join(runtimeRoot, 'llama-b9518-bin-win-cpu-x64.zip');
  await createZip(archivePath, [{ name: 'build/bin/llama-server.exe', content: 'published-bin' }]);
  const manifest = {
    schemaVersion: 1 as const,
    defaultVersion: 'b9518',
    backends: [
      {
        version: 'b9518',
        backend: 'win-x64',
        platform: 'win32' as const,
        arch: 'x64',
        accelerator: 'cpu' as const,
        archive: { assetName: path.basename(archivePath), url: pathToFileURL(archivePath).href },
      },
    ],
  };

  const downloadDir = getLlamaCppBackendDownloadDir(runtimeRoot, ref);
  const realRm = fs.promises.rm.bind(fs.promises);
  vi.spyOn(fs.promises, 'rm').mockImplementation(async (target, opts) => {
    if (String(target) === downloadDir) {
      throw Object.assign(new Error('AV lock on download cache'), { code: 'EPERM' });
    }
    return realRm(target, opts);
  });

  const result = await installLlamaCppBackend({
    runtimeRoot,
    ref,
    platform: 'win32',
    arch: 'x64',
    hasNvidiaGpu: false,
    manifest,
  });

  const backendDir = getLlamaCppBackendDir(runtimeRoot, ref);
  expect(result.success).toBe(true);
  expect(fs.readFileSync(path.join(backendDir, 'build', 'bin', 'llama-server.exe'), 'utf8')).toBe(
    'published-bin',
  );
  expect(readCurrentBackendRef(runtimeRoot)?.versionBackend).toBe('b9518/win-x64');
});

test('syncCurrentBackend failure during publish rolls back backendDir and restores previous current link', async () => {
  const runtimeRoot = createTempRoot();
  const previousRef = toBackendRef('b9518', 'win-x64');
  const nextRef = toBackendRef('b12977', 'win-x64');
  const previousDir = getLlamaCppBackendDir(runtimeRoot, previousRef);
  fs.mkdirSync(path.join(previousDir, 'build', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(previousDir, 'build', 'bin', 'llama-server.exe'), 'previous-bin');
  fs.writeFileSync(
    path.join(previousDir, BUILD_INFO_FILE),
    JSON.stringify({ version: 'b9518', backend: 'win-x64' }),
  );
  fs.symlinkSync(previousDir, getLlamaCppCurrentBackendDir(runtimeRoot), 'dir');

  const archivePath = path.join(runtimeRoot, 'llama-b12977-bin-win-cpu-x64.zip');
  await createZip(archivePath, [{ name: 'build/bin/llama-server.exe', content: 'next-bin' }]);
  const manifest = {
    schemaVersion: 1 as const,
    defaultVersion: 'b12977',
    backends: [
      {
        version: 'b12977',
        backend: 'win-x64',
        platform: 'win32' as const,
        arch: 'x64',
        accelerator: 'cpu' as const,
        archive: { assetName: path.basename(archivePath), url: pathToFileURL(archivePath).href },
      },
    ],
  };

  const realSymlinkSync = fs.symlinkSync;
  const nextDir = getLlamaCppBackendDir(runtimeRoot, nextRef);
  vi.spyOn(fs, 'symlinkSync').mockImplementation((target, linkPath, type) => {
    if (String(target) === nextDir) {
      throw Object.assign(new Error('junction creation denied'), { code: 'EPERM' });
    }
    return realSymlinkSync(target, linkPath, type);
  });

  const result = await installLlamaCppBackend({
    runtimeRoot,
    ref: nextRef,
    platform: 'win32',
    arch: 'x64',
    hasNvidiaGpu: false,
    manifest,
  });

  expect(result.success).toBe(false);
  expect(fs.existsSync(nextDir)).toBe(false);
  expect(readCurrentBackendRef(runtimeRoot)?.versionBackend).toBe('b9518/win-x64');
});

test('installLlamaCppBackend fails fast on insufficient disk space before download and before extraction', async () => {
  const runtimeRoot = createTempRoot();
  const ref = toBackendRef('b12977', 'win-x64');
  const archivePath = path.join(runtimeRoot, 'llama-b12977-bin-win-cpu-x64.zip');
  await createZip(archivePath, [{ name: 'build/bin/llama-server.exe', content: 'binary' }]);

  const manifestWithKnownSize = {
    schemaVersion: 1 as const,
    defaultVersion: 'b12977',
    backends: [
      {
        version: 'b12977',
        backend: 'win-x64',
        platform: 'win32' as const,
        arch: 'x64',
        accelerator: 'cpu' as const,
        archive: {
          assetName: path.basename(archivePath),
          url: pathToFileURL(archivePath).href,
          size: 500 * 1024 ** 2,
        },
      },
    ],
  };

  vi.spyOn(fs.promises, 'statfs').mockResolvedValue({
    bavail: 100,
    bsize: 4096,
  } as fs.StatsFs);

  const preDownloadResult = await installLlamaCppBackend({
    runtimeRoot,
    ref,
    platform: 'win32',
    arch: 'x64',
    hasNvidiaGpu: false,
    manifest: manifestWithKnownSize,
  });

  expect(preDownloadResult.success).toBe(false);
  expect(preDownloadResult.error).toContain('Insufficient disk space');
  expect(preDownloadResult.error).toContain('local inference runtime');
  expect(preDownloadResult.error).not.toContain('models folder');
  expect(preDownloadResult.error?.toLowerCase()).not.toContain('llama.cpp');
  // Download cache remains empty because pre-flight rejected before copying/downloading.
  expect(fs.readdirSync(getLlamaCppBackendDownloadDir(runtimeRoot, ref))).toEqual([]);

  // Even without manifest size, pre-extract check rejects using actual archive size on disk.
  const manifestWithoutSize = {
    ...manifestWithKnownSize,
    backends: [
      {
        ...manifestWithKnownSize.backends[0],
        archive: {
          assetName: path.basename(archivePath),
          url: pathToFileURL(archivePath).href,
        },
      },
    ],
  };
  const preExtractResult = await installLlamaCppBackend({
    runtimeRoot,
    ref,
    platform: 'win32',
    arch: 'x64',
    hasNvidiaGpu: false,
    manifest: manifestWithoutSize,
  });
  expect(preExtractResult.success).toBe(false);
  expect(preExtractResult.error).toContain('Insufficient disk space');
  expect(preExtractResult.error).toContain('local inference runtime');
  expect(preExtractResult.error).not.toContain('models folder');
});

test('getLlamaCppBackendDir rejects Windows reserved names and trailing dots', () => {
  const runtimeRoot = createTempRoot();
  expect(() => getLlamaCppBackendDir(runtimeRoot, toBackendRef('CON', 'win-x64'))).toThrow(
    /Unsafe runtime backend path segment/,
  );
  expect(() => getLlamaCppBackendDir(runtimeRoot, toBackendRef('b12977.', 'win-x64'))).toThrow(
    /Unsafe runtime backend path segment/,
  );
  expect(() => getLlamaCppBackendDir(runtimeRoot, toBackendRef('b12977', 'NUL'))).toThrow(
    /Unsafe runtime backend path segment/,
  );
});
