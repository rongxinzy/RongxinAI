import fs from 'fs';
import path from 'path';

import type { LlamaCppBackendRef } from '../../shared/llamacpp';

import {
  type BundledRuntimeManifest,
  resolveBundledLlamaCppRuntimeRoot,
} from './llamacppBundledRuntime';

export type ResolvedBundledRuntime = {
  executablePath: string;
  backend: LlamaCppBackendRef;
  accelerator: 'cuda';
};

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
  const relativePath = manifest.executable;
  const absolute = path.join(resolveBundledLlamaCppRuntimeRoot(), relativePath);
  if (!(await fs.promises.stat(absolute).catch((): null => null))?.isFile()) {
    throw new Error(`Bundled llama.cpp runtime executable is missing: ${relativePath}`);
  }
  return {
    executablePath: absolute,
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
