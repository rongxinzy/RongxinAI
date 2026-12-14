import fs from 'fs';
import path from 'path';

import type { LlamaCppBackendRef } from '../../shared/llamacpp';
import { sha256FileStream } from './fileHasher';

import {
  type BundledRuntimeManifest,
  resolveBundledLlamaCppRuntimeRoot,
} from './llamacppBundledRuntime';

export type ResolvedBundledRuntime = {
  executablePath: string;
  backend: LlamaCppBackendRef;
  accelerator: 'cuda';
};

async function verifyBundledSha256(
  manifest: BundledRuntimeManifest,
  relativePath: string,
): Promise<string> {
  const root = resolveBundledLlamaCppRuntimeRoot();
  const absolute = path.join(root, relativePath);
  if (!(await fs.promises.stat(absolute).catch((): null => null))?.isFile()) {
    throw new Error(`Bundled llama.cpp runtime executable is missing: ${relativePath}`);
  }
  if (manifest.sha256) {
    const digest = await sha256FileStream(absolute);
    if (digest !== manifest.sha256.trim().toLowerCase()) {
      throw new Error('The bundled llama.cpp runtime failed SHA-256 verification.');
    }
  }
  return absolute;
}

export async function resolveBundledEditionRuntime(input: {
  manifest: BundledRuntimeManifest;
  preferCpuFallback?: boolean;
  forceCpuPath?: boolean;
  platform?: NodeJS.Platform;
}): Promise<ResolvedBundledRuntime> {
  const { manifest } = input;
  if (input.preferCpuFallback || input.forceCpuPath) {
    throw new Error('CPU-only local inference is retired; a CUDA GPU is required.');
  }
  const executablePath = await verifyBundledSha256(manifest, manifest.executable);
  return {
    executablePath,
    backend: normalizeBackendRef(manifest.backend),
    accelerator: 'cuda',
  };
}

function normalizeBackendRef(
  backend: LlamaCppBackendRef | { version: string; backend: string; versionBackend?: string },
): LlamaCppBackendRef {
  const versionBackend =
    'versionBackend' in backend && backend.versionBackend
      ? backend.versionBackend
      : `${backend.version}/${backend.backend}`;
  return {
    version: backend.version,
    backend: backend.backend,
    versionBackend,
  };
}
