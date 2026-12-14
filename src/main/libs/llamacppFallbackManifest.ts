import fs from 'fs';
import path from 'path';

import type { LlamaCppBackendManifest, LlamaCppBackendManifestEntry } from '../../shared/llamacpp';
import { LlamaCppRuntimeTargetId } from './llamacppRuntimeConstants';

const PINNED_RUNTIME_FALLBACK = 'b12977';

function readPinnedRuntimeReleaseTag(): string {
  const candidates = [
    path.join(process.cwd(), 'package.json'),
    path.resolve(__dirname, '..', '..', '..', 'package.json'),
  ];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
        llamacpp?: { runtimeReleaseTag?: unknown };
      };
      if (typeof parsed.llamacpp?.runtimeReleaseTag === 'string') {
        const tag = parsed.llamacpp.runtimeReleaseTag.trim();
        if (tag) return tag;
      }
    } catch {
      // Try next candidate.
    }
  }
  return PINNED_RUNTIME_FALLBACK;
}

export const DEFAULT_RUNTIME_VERSION = readPinnedRuntimeReleaseTag();
export const DEFAULT_RELEASE_BASE_URL = 'https://rongxinai.krli.org/llamacpp';

function createCudaFallbackEntry(input: {
  version: string;
  backend: string;
  platform: NodeJS.Platform;
  arch: string;
  cudaMajor: '12' | '13';
  assetName: string;
  companionAssetName: string;
}): LlamaCppBackendManifestEntry {
  const baseUrl = `${DEFAULT_RELEASE_BASE_URL}/${input.version}`;
  return {
    version: input.version,
    backend: input.backend,
    platform: input.platform,
    arch: input.arch,
    accelerator: 'cuda',
    cudaMajor: input.cudaMajor,
    archive: {
      assetName: input.assetName,
      url: `${baseUrl}/${input.assetName}`,
    },
    companions: [
      {
        assetName: input.companionAssetName,
        url: `${baseUrl}/${input.companionAssetName}`,
      },
    ],
  };
}

export function buildFallbackManifest(version = DEFAULT_RUNTIME_VERSION): LlamaCppBackendManifest {
  return {
    schemaVersion: 1,
    defaultVersion: version,
    releaseBaseUrl: `${DEFAULT_RELEASE_BASE_URL}/${version}`,
    backends: [
      createCudaFallbackEntry({
        version,
        backend: LlamaCppRuntimeTargetId.WinX64Cuda12,
        platform: 'win32',
        arch: 'x64',
        cudaMajor: '12',
        assetName: `llama-${version}-bin-win-cuda-12.4-x64.zip`,
        companionAssetName: 'cudart-llama-bin-win-cuda-12.4-x64.zip',
      }),
      createCudaFallbackEntry({
        version,
        backend: LlamaCppRuntimeTargetId.WinX64Cuda13,
        platform: 'win32',
        arch: 'x64',
        cudaMajor: '13',
        assetName: `llama-${version}-bin-win-cuda-13.5-x64.zip`,
        companionAssetName: 'cudart-llama-bin-win-cuda-13.5-x64.zip',
      }),
      createCudaFallbackEntry({
        version,
        backend: LlamaCppRuntimeTargetId.LinuxX64Cuda12,
        platform: 'linux',
        arch: 'x64',
        cudaMajor: '12',
        assetName: `llama-${version}-bin-ubuntu-cuda-12.8-x64.tar.gz`,
        companionAssetName: `cudart-llama-${version}-bin-ubuntu-cuda-12.8-x64.tar.gz`,
      }),
      createCudaFallbackEntry({
        version,
        backend: LlamaCppRuntimeTargetId.LinuxX64Cuda13,
        platform: 'linux',
        arch: 'x64',
        cudaMajor: '13',
        assetName: `llama-${version}-bin-ubuntu-cuda-13.5-x64.tar.gz`,
        companionAssetName: `cudart-llama-${version}-bin-ubuntu-cuda-13.5-x64.tar.gz`,
      }),
    ],
  };
}
