import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ZipFile } from 'yazl';

vi.mock('../src/main/libs/fileHasher', () => ({
  sha256FileStream: async (filename: string) =>
    createHash('sha256').update(fs.readFileSync(filename)).digest('hex'),
}));

let mockUserDataDir = '';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => (name === 'userData' ? mockUserDataDir : ''),
  },
}));

vi.mock('../src/main/libs/llamacppRuntimeDeviceProbe', () => ({
  listLlamaCppRuntimeDevices: vi.fn(),
}));

vi.mock('../src/main/libs/llamacppNvidiaEnvironment', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../src/main/libs/llamacppNvidiaEnvironment')>();
  return {
    ...actual,
    getLlamaCppNvidiaSnapshot: vi.fn(),
  };
});

vi.mock('../src/main/libs/llamacppBackendManager/catalog', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../src/main/libs/llamacppBackendManager/catalog')>();
  return {
    ...actual,
    fetchLlamaCppBackendManifest: vi.fn(),
  };
});

import type { LlamaCppBackendManifest } from '../src/shared/llamacpp';
import {
  fetchLlamaCppBackendManifest,
  readCurrentBackendRef,
} from '../src/main/libs/llamacppBackendManager/catalog';
import {
  importLlamaCppBackendArchive,
  installLlamaCppBackend,
} from '../src/main/libs/llamacppBackendManager/install';
import {
  getLlamaCppBackendDir,
  getLlamaCppBackendExecutablePath,
  toBackendRef,
} from '../src/main/libs/llamacppBackendManager/paths';
import { LlamaCppManager } from '../src/main/libs/llamacppManager/core';
import { getLlamaCppNvidiaSnapshot } from '../src/main/libs/llamacppNvidiaEnvironment';
import { listLlamaCppRuntimeDevices } from '../src/main/libs/llamacppRuntimeDeviceProbe';
import { getUserLlamaCppRuntimeRoot } from '../src/main/libs/llamacppRuntimePaths';
import { sha256Hex } from './helpers/ggufFixture';

const tempDirs: string[] = [];
const activeServers: http.Server[] = [];

afterEach(async () => {
  vi.clearAllMocks();
  for (const srv of activeServers.splice(0)) {
    await new Promise<void>(resolve => srv.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-cuda-layout-'));
  tempDirs.push(dir);
  return dir;
}

async function buildZipBuffer(entries: Array<{ name: string; content: string }>): Promise<Buffer> {
  return await new Promise<Buffer>((resolve, reject) => {
    const zip = new ZipFile();
    for (const entry of entries) {
      zip.addBuffer(Buffer.from(entry.content, 'utf8'), entry.name);
    }
    zip.end();
    const chunks: Buffer[] = [];
    zip.outputStream
      .on('data', (chunk: Buffer) => chunks.push(chunk))
      .on('end', () => resolve(Buffer.concat(chunks)))
      .on('error', reject);
  });
}

async function startArchiveServer(assets: Map<string, Buffer>): Promise<string> {
  const server = http.createServer((req, res) => {
    const assetName = decodeURIComponent((req.url ?? '/').replace(/^\//, ''));
    const data = assets.get(assetName);
    if (!data) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    res.setHeader('content-length', String(data.length));
    res.setHeader('accept-ranges', 'bytes');
    if (req.method === 'HEAD') {
      res.statusCode = 200;
      res.end();
      return;
    }
    res.statusCode = 200;
    res.end(data);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  activeServers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind archive server');
  return `http://127.0.0.1:${addr.port}`;
}

describe('llama.cpp CUDA zip install layout, real staged probing & fallback', () => {
  test('installs real CUDA 12.4 zip + cudart companion over loopback HTTP, co-locates DLLs in build/bin/, and probes real staged executable on disk', async () => {
    const runtimeRoot = createTempDir();
    const mainZip = await buildZipBuffer([
      { name: 'llama-server.exe', content: 'PE-b12977-cuda12' },
      { name: 'ggml-cuda.dll', content: 'ggml-cuda-12.4' },
    ]);
    const cudartZip = await buildZipBuffer([
      { name: 'cudart64_12.dll', content: 'cudart-12.4' },
      { name: 'cublas64_12.dll', content: 'cublas-12.4' },
    ]);

    const mainAsset = 'llama-b12977-bin-win-cuda-12.4-x64.zip';
    const cudartAsset = 'cudart-llama-bin-win-cuda-12.4-x64.zip';
    const baseUrl = await startArchiveServer(
      new Map([
        [mainAsset, mainZip],
        [cudartAsset, cudartZip],
      ]),
    );

    const manifest: LlamaCppBackendManifest = {
      schemaVersion: 1,
      defaultVersion: 'b12977',
      releaseBaseUrl: baseUrl,
      backends: [
        {
          version: 'b12977',
          backend: 'win-x64-cuda-12',
          platform: 'win32',
          arch: 'x64',
          accelerator: 'cuda',
          cudaMajor: '12',
          archive: {
            assetName: mainAsset,
            url: `${baseUrl}/${mainAsset}`,
            sha256: sha256Hex(mainZip),
            size: mainZip.length,
          },
          companions: [
            {
              assetName: cudartAsset,
              url: `${baseUrl}/${cudartAsset}`,
              sha256: sha256Hex(cudartZip),
              size: cudartZip.length,
            },
          ],
        },
      ],
    };

    const probedPaths: string[] = [];
    vi.mocked(listLlamaCppRuntimeDevices).mockImplementation(async input => {
      // Strictly require the probed executable and co-located DLLs to exist on disk.
      expect(fs.existsSync(input.executablePath)).toBe(true);
      const binDir = path.dirname(input.executablePath);
      expect(fs.existsSync(path.join(binDir, 'ggml-cuda.dll'))).toBe(true);
      expect(fs.existsSync(path.join(binDir, 'cudart64_12.dll'))).toBe(true);
      expect(fs.existsSync(path.join(binDir, 'cublas64_12.dll'))).toBe(true);
      probedPaths.push(input.executablePath);
      return {
        success: true,
        executablePath: input.executablePath,
        devices: [
          { id: 'CUDA0', name: 'RTX 4090M', backend: 'cuda' },
          { id: 'CUDA1', name: 'RTX 4090M', backend: 'cuda' },
        ],
      };
    });

    const ref = toBackendRef('b12977', 'win-x64-cuda-12');
    const result = await installLlamaCppBackend({
      runtimeRoot,
      ref,
      platform: 'win32',
      arch: 'x64',
      hasNvidiaGpu: true,
      manifest,
    });

    expect(result.success).toBe(true);
    expect(probedPaths).toHaveLength(1);
    expect(probedPaths[0]).toContain('.installing-');

    const installedExe = getLlamaCppBackendExecutablePath(runtimeRoot, ref, 'win32');
    const installedBin = path.dirname(installedExe);
    expect(installedBin).toMatch(/build[/\\]bin$/);
    expect(fs.existsSync(installedExe)).toBe(true);
    expect(fs.existsSync(path.join(installedBin, 'ggml-cuda.dll'))).toBe(true);
    expect(fs.existsSync(path.join(installedBin, 'cudart64_12.dll'))).toBe(true);
    expect(fs.existsSync(path.join(installedBin, 'cublas64_12.dll'))).toBe(true);
    expect(readCurrentBackendRef(runtimeRoot)?.versionBackend).toBe('b12977/win-x64-cuda-12');
  });

  test('failed probe & corrupt zip keep existing installed backend intact via backup/restore', async () => {
    const runtimeRoot = createTempDir();
    const ref = toBackendRef('b12977', 'win-x64-cuda-12');
    const backendDir = getLlamaCppBackendDir(runtimeRoot, ref);
    const existingBin = path.join(backendDir, 'build', 'bin');
    fs.mkdirSync(existingBin, { recursive: true });
    // Put a marker file (without llama-server.exe so installer does not short-circuit as ready)
    // to prove existing directory contents are preserved when probe or zip fails.
    const markerPath = path.join(backendDir, 'existing-backend-marker.txt');
    fs.writeFileSync(markerPath, 'preserved-v1');

    const cuda13Zip = await buildZipBuffer([
      { name: 'llama-server.exe', content: 'PE-b12977-cuda13' },
      { name: 'ggml-cuda.dll', content: 'ggml-cuda-13.5' },
      { name: 'cudart64_13.dll', content: 'cudart-13.5' },
      { name: 'cublas64_13.dll', content: 'cublas-13.5' },
    ]);
    const corruptZip = Buffer.from('NOT_A_VALID_ZIP_ARCHIVE_BYTES_0000');
    const baseUrl = await startArchiveServer(
      new Map([
        ['llama-b12977-bin-win-cuda-12.4-x64.zip', cuda13Zip],
        ['corrupt.zip', corruptZip],
      ]),
    );

    vi.mocked(listLlamaCppRuntimeDevices).mockImplementationOnce(async input => {
      expect(fs.existsSync(input.executablePath)).toBe(true);
      return {
        success: false,
        executablePath: input.executablePath,
        devices: [],
        error: 'CUDA driver version is insufficient for CUDA runtime',
      };
    });

    const probeFail = await installLlamaCppBackend({
      runtimeRoot,
      ref,
      platform: 'win32',
      arch: 'x64',
      hasNvidiaGpu: true,
      manifest: {
        schemaVersion: 1,
        defaultVersion: 'b12977',
        backends: [
          {
            version: 'b12977',
            backend: 'win-x64-cuda-12',
            platform: 'win32',
            arch: 'x64',
            accelerator: 'cuda',
            cudaMajor: '12',
            archive: {
              assetName: 'llama-b12977-bin-win-cuda-12.4-x64.zip',
              url: `${baseUrl}/llama-b12977-bin-win-cuda-12.4-x64.zip`,
            },
          },
        ],
      },
    });
    expect(probeFail.success).toBe(false);
    expect(fs.readFileSync(markerPath, 'utf8')).toBe('preserved-v1');

    // Corrupt zip fails cleanly without poisoning existing backend dir.
    const corruptFail = await installLlamaCppBackend({
      runtimeRoot,
      ref,
      platform: 'win32',
      arch: 'x64',
      hasNvidiaGpu: true,
      manifest: {
        schemaVersion: 1,
        defaultVersion: 'b12977',
        backends: [
          {
            version: 'b12977',
            backend: 'win-x64-cuda-12',
            platform: 'win32',
            arch: 'x64',
            accelerator: 'cuda',
            cudaMajor: '12',
            archive: {
              assetName: 'corrupt.zip',
              url: `${baseUrl}/corrupt.zip`,
            },
          },
        ],
      },
    });
    expect(corruptFail.success).toBe(false);
    expect(fs.readFileSync(markerPath, 'utf8')).toBe('preserved-v1');
  });

  test('CUDA 13 probe failure automatically falls back to CUDA 12 via LlamaCppManager.installRuntime', async () => {
    const originalPlatform = process.platform;
    const originalArch = process.arch;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    Object.defineProperty(process, 'arch', { value: 'x64', configurable: true });

    try {
      mockUserDataDir = createTempDir();
      const cuda13Main = await buildZipBuffer([
        { name: 'llama-server.exe', content: 'cuda13-exe' },
        { name: 'ggml-cuda.dll', content: 'cuda13-ggml' },
      ]);
      const cuda13Rt = await buildZipBuffer([
        { name: 'cudart64_13.dll', content: 'cudart13' },
        { name: 'cublas64_13.dll', content: 'cublas13' },
      ]);
      const cuda12Main = await buildZipBuffer([
        { name: 'llama-server.exe', content: 'cuda12-exe' },
        { name: 'ggml-cuda.dll', content: 'cuda12-ggml' },
      ]);
      const cuda12Rt = await buildZipBuffer([
        { name: 'cudart64_12.dll', content: 'cudart12' },
        { name: 'cublas64_12.dll', content: 'cublas12' },
      ]);

      const baseUrl = await startArchiveServer(
        new Map([
          ['llama-b12977-bin-win-cuda-13.5-x64.zip', cuda13Main],
          ['cudart-llama-bin-win-cuda-13.5-x64.zip', cuda13Rt],
          ['llama-b12977-bin-win-cuda-12.4-x64.zip', cuda12Main],
          ['cudart-llama-bin-win-cuda-12.4-x64.zip', cuda12Rt],
        ]),
      );

      vi.mocked(getLlamaCppNvidiaSnapshot).mockResolvedValue({
        available: true,
        driverVersion: '600.10.00',
        gpus: [{ index: 0, name: 'RTX 4090M', memoryTotalMiB: 16_384, memoryFreeMiB: 15_000 }],
      });
      vi.mocked(fetchLlamaCppBackendManifest).mockResolvedValue({
        schemaVersion: 1,
        defaultVersion: 'b12977',
        releaseBaseUrl: baseUrl,
        backends: [
          {
            version: 'b12977',
            backend: 'win-x64-cuda-13',
            platform: 'win32',
            arch: 'x64',
            accelerator: 'cuda',
            cudaMajor: '13',
            archive: { assetName: 'llama-b12977-bin-win-cuda-13.5-x64.zip' },
            companions: [{ assetName: 'cudart-llama-bin-win-cuda-13.5-x64.zip' }],
          },
          {
            version: 'b12977',
            backend: 'win-x64-cuda-12',
            platform: 'win32',
            arch: 'x64',
            accelerator: 'cuda',
            cudaMajor: '12',
            archive: { assetName: 'llama-b12977-bin-win-cuda-12.4-x64.zip' },
            companions: [{ assetName: 'cudart-llama-bin-win-cuda-12.4-x64.zip' }],
          },
        ],
      });

      const probedBackends: string[] = [];
      vi.mocked(listLlamaCppRuntimeDevices).mockImplementation(async input => {
        expect(fs.existsSync(input.executablePath)).toBe(true);
        const dir = path.dirname(input.executablePath);
        if (fs.existsSync(path.join(dir, 'cudart64_13.dll'))) {
          probedBackends.push('cuda-13');
          return {
            success: false,
            executablePath: input.executablePath,
            devices: [],
            error: 'CUDA driver version is insufficient for CUDA runtime',
          };
        }
        probedBackends.push('cuda-12');
        return {
          success: true,
          executablePath: input.executablePath,
          devices: [{ id: 'CUDA0', name: 'RTX 4090M', backend: 'cuda' }],
        };
      });

      const manager = new LlamaCppManager(() => ({}), { resolveModel: vi.fn() });
      const activated: string[] = [];
      const res = await manager.installRuntime({
        activate: async ref => {
          activated.push(ref.versionBackend);
        },
      });

      expect(res.success).toBe(true);
      expect(res.backend?.versionBackend).toBe('b12977/win-x64-cuda-12');
      expect(activated).toEqual(['b12977/win-x64-cuda-12']);
      expect(probedBackends[0]).toBe('cuda-13');
      expect(probedBackends).toContain('cuda-12');

      const runtimeRoot = getUserLlamaCppRuntimeRoot();
      const cuda12Exe = getLlamaCppBackendExecutablePath(
        runtimeRoot,
        toBackendRef('b12977', 'win-x64-cuda-12'),
        'win32',
      );
      expect(fs.existsSync(cuda12Exe)).toBe(true);
      expect(fs.existsSync(path.join(path.dirname(cuda12Exe), 'cudart64_12.dll'))).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
      Object.defineProperty(process, 'arch', { value: originalArch, configurable: true });
    }
  });

  test('importLlamaCppBackendArchive validates real stagedExecutable on disk without ENOENT', async () => {
    const runtimeRoot = createTempDir();
    const archivePath = path.join(runtimeRoot, 'llama-b12977-bin-win-cuda-12.4-x64.zip');
    const zipBytes = await buildZipBuffer([
      { name: 'llama-server.exe', content: 'imported-cuda12-exe' },
      { name: 'ggml-cuda.dll', content: 'imported-ggml-cuda' },
      { name: 'cudart64_12.dll', content: 'imported-cudart12' },
      { name: 'cublas64_12.dll', content: 'imported-cublas12' },
    ]);
    fs.writeFileSync(archivePath, zipBytes);

    let probedStagedPath = '';
    vi.mocked(listLlamaCppRuntimeDevices).mockImplementationOnce(async input => {
      probedStagedPath = input.executablePath;
      expect(fs.existsSync(input.executablePath)).toBe(true);
      expect(fs.existsSync(path.join(path.dirname(input.executablePath), 'cublas64_12.dll'))).toBe(
        true,
      );
      return {
        success: true,
        executablePath: input.executablePath,
        devices: [{ id: 'CUDA0', name: 'RTX 4090M', backend: 'cuda' }],
      };
    });

    const imported = await importLlamaCppBackendArchive({
      runtimeRoot,
      archivePath,
      platform: 'win32',
      arch: 'x64',
      hasNvidiaGpu: true,
    });

    expect(imported.success).toBe(true);
    expect(probedStagedPath).toContain('.backend-import-');
    expect(imported.backend?.versionBackend).toBe('b12977/win-x64-cuda-12');
    expect(readCurrentBackendRef(runtimeRoot)?.versionBackend).toBe('b12977/win-x64-cuda-12');
  });
});
