import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';

import {
  isLikelyCudaDriverMismatchError,
  LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID,
  type LlamaCppBackendListResult,
  type LlamaCppBackendManifest,
  type LlamaCppBackendRef,
  type LlamaCppInstallModelInput,
  type LlamaCppInstallProgress,
  type LlamaCppModel,
  type LlamaCppRuntimeCapabilities,
  type LlamaCppRuntimeImportResult,
  type LlamaCppRuntimeInstallResult,
  type LlamaCppRuntimeListDevicesResult,
  type LlamaCppRuntimeUninstallResult,
  type LlamaCppServiceConfig,
  type LlamaCppStatusSnapshot,
} from '../../../shared/llamacpp';
import { scanLocalModelsAsync } from '../../workbenchTask/artifactWorkerPool';
import { assertSufficientDiskSpace, DiskSpaceTargetKind } from '../diskSpaceCheck';
import {
  collectModelDeleteFilePaths,
  MMPROJ_FILE_PATTERN,
  SPLIT_GGUF_SHARD_PATTERN,
} from '../llamacppModelCatalog';
import {
  isLocalInferenceFeatureEnabled,
  usesBundledLlamaCppRuntime,
} from '../inferenceEditionPolicy';
import {
  fetchLlamaCppBackendManifest,
  getLlamaCppBackendCompatibilityError,
  getLlamaCppBackendExecutablePath,
  importLlamaCppBackendPath,
  installLlamaCppBackend,
  listLlamaCppBackends,
  recommendLlamaCppBackend,
  toBackendRef,
  uninstallLlamaCppBackend,
} from '../llamacppBackendManager';
import {
  backendRequiresDeviceValidation,
  validateBackendDevices,
} from '../llamacppBackendValidation';
import { readBundledLlamaCppRuntimeManifest } from '../llamacppBundledRuntime';
import {
  resolveBundledEditionRuntime,
  type ResolvedBundledRuntime,
} from '../llamacppBundledRuntimeSelection';
import {
  primaryGpuSupportsCudaEdition,
  resolveCudaEditionGpuMessage,
  shouldEnforceCudaEditionGpuPolicy,
} from '../llamacppCudaEditionPolicy';
import {
  installModelOnce,
  isModelDownloadNotFoundError,
  isSameInstallRequest,
  prefillInstallInputFromMarketplace,
  refreshInstallInputFromMarketplace,
  resolveManagedModelInstallDir,
} from '../llamacppModelInstallation';
import { resolveLlamaCppModelsDir } from '../llamacppModelLibraryPath';
import { getLlamaCppNvidiaSnapshot, hasAvailableNvidiaGpu } from '../llamacppNvidiaEnvironment';
import { LlamaCppRuntimeTargetId } from '../llamacppRuntimeConstants';
import { listLlamaCppRuntimeDevices } from '../llamacppRuntimeDeviceProbe';
import {
  findExternalLlamaCppExecutable,
  findLlamaCppExecutable,
  getUserLlamaCppRuntimeRoot,
  resolveLlamaCppRuntimeMetadata,
} from '../llamacppRuntimePaths';
import {
  buildLlamaCppServiceConfigFieldSupport,
  isGpuLikeRuntimeDevice,
  listLlamaCppRuntimeHelpFlags,
} from '../llamacppServe';
import type { MarketplaceService } from '../marketplaceService';
import { renameSyncWithRetry, rmSyncWithRetry, rmWithRetry } from '../win32FsRetry';
import { assertSafeWin32PathLength, sanitizeWin32PathSegment } from '../win32PathSafety';
import { isPathInside } from '../../pathContainment';
import { isGgufPath, removeEmptyParentDirs } from './fileUtils';

const LLAMACPP_RUNTIME_PROGRESS_KEY = LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID;
const LLAMACPP_BACKEND_LIST_CACHE_TTL_MS = 60_000;

function resolveCuda12FallbackRef(
  manifest: LlamaCppBackendManifest,
  ref: LlamaCppBackendRef,
): LlamaCppBackendRef | undefined {
  const fallbackBackend =
    ref.backend === LlamaCppRuntimeTargetId.WinX64Cuda13
      ? LlamaCppRuntimeTargetId.WinX64Cuda12
      : ref.backend === LlamaCppRuntimeTargetId.LinuxX64Cuda13
        ? LlamaCppRuntimeTargetId.LinuxX64Cuda12
        : undefined;
  if (!fallbackBackend) return undefined;
  const entry = manifest.backends.find(
    item => item.version === ref.version && item.backend === fallbackBackend,
  );
  return entry ? toBackendRef(entry.version, entry.backend) : undefined;
}

type RequestOptions = { signal?: AbortSignal };
type LlamaCppRuntimeInstallOptions = RequestOptions & {
  activate: (ref: LlamaCppBackendRef) => Promise<void>;
};

type LlamaCppBackendListCacheEntry = {
  key: string;
  expiresAt: number;
  result: LlamaCppBackendListResult;
};

export class LlamaCppManager extends EventEmitter {
  private backendListCache: LlamaCppBackendListCacheEntry | null = null;

  constructor(
    private readonly getServiceConfig: () => LlamaCppServiceConfig,
    private readonly marketplaceService: Pick<MarketplaceService, 'resolveModel'>,
  ) {
    super();
  }

  getModelsDir(): string {
    return resolveLlamaCppModelsDir(this.getServiceConfig());
  }

  initializeModelsDir(): string {
    const modelsDir = this.getModelsDir();
    fs.mkdirSync(modelsDir, { recursive: true });
    return modelsDir;
  }

  private getBackendListCacheKey(): string {
    const config = this.getServiceConfig();
    return [
      process.platform,
      process.arch,
      config.runtimeVersion?.trim() ?? '',
      config.runtimeBackend ?? '',
      config.runtimeCudaMajor ?? '',
    ].join(':');
  }

  private clearBackendListCache(): void {
    this.backendListCache = null;
  }

  async installRuntime(
    options: LlamaCppRuntimeInstallOptions,
  ): Promise<LlamaCppRuntimeInstallResult> {
    if (!isLocalInferenceFeatureEnabled()) {
      const error = 'Local inference is not included in this edition.';
      return { success: false, plan: { kind: 'needs-manual', message: error }, error };
    }
    this.clearBackendListCache();
    this.emit('install-progress', {
      phase: 'starting',
      modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
      modelName: 'llama.cpp runtime',
    } satisfies LlamaCppInstallProgress);
    const config = this.getServiceConfig();
    if (usesBundledLlamaCppRuntime()) {
      return await this.installBundledRuntime(options);
    }
    const externalExecutablePath = await findExternalLlamaCppExecutable(config);
    if (externalExecutablePath) {
      this.emit('install-progress', {
        phase: 'done',
        modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
        modelName: 'llama.cpp runtime',
        percent: 100,
      } satisfies LlamaCppInstallProgress);
      return {
        success: true,
        executablePath: externalExecutablePath,
        plan: { kind: 'ready', executablePath: externalExecutablePath },
      };
    }

    const runtimeRoot = getUserLlamaCppRuntimeRoot();
    const nvidiaSnapshot = await getLlamaCppNvidiaSnapshot();
    const hasNvidiaGpu = hasAvailableNvidiaGpu(nvidiaSnapshot);
    const manifest = await fetchLlamaCppBackendManifest();
    const initialRef = recommendLlamaCppBackend({
      manifest,
      platform: process.platform,
      arch: process.arch,
      hasNvidiaGpu,
      config,
      driverVersion: nvidiaSnapshot?.driverVersion,
    });
    if (!initialRef) {
      const error = `Unsupported platform for llama.cpp runtime: ${process.platform}/${process.arch}.`;
      return {
        success: false,
        plan: { kind: 'needs-manual', message: error },
        error,
      };
    }

    let currentRef = initialRef;
    let attemptedCudaFallback = false;
    while (true) {
      const activeRef = currentRef;
      this.emit('install-progress', {
        phase: 'downloading',
        modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
        modelName: activeRef.versionBackend,
      } satisfies LlamaCppInstallProgress);

      const result = await installLlamaCppBackend({
        runtimeRoot,
        ref: activeRef,
        platform: process.platform,
        arch: process.arch,
        hasNvidiaGpu,
        manifest,
        switchCurrent: false,
        signal: options.signal,
        onProgress: progress => {
          if (progress.phase === 'failed' || progress.phase === 'cancelled') return;
          this.emit('install-progress', {
            ...progress,
            modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
            modelName: activeRef.versionBackend,
          } satisfies LlamaCppInstallProgress);
        },
      });

      let validationError: string | undefined;
      if (result.success && result.executablePath && backendRequiresDeviceValidation(activeRef)) {
        const deviceResult = await this.listRuntimeDevices(activeRef);
        validationError = deviceResult.success
          ? validateBackendDevices(activeRef, deviceResult.devices)
          : deviceResult.error || 'Backend device validation failed.';
      }

      const failureError = !result.success
        ? result.cancelled
          ? undefined
          : 'error' in result
            ? result.error
            : undefined
        : validationError;

      if (failureError && !result.cancelled && !options.signal?.aborted && !attemptedCudaFallback) {
        const fallbackRef = resolveCuda12FallbackRef(manifest, activeRef);
        if (fallbackRef && isLikelyCudaDriverMismatchError(failureError)) {
          console.warn(
            `[LlamaCppManager] ${activeRef.versionBackend} failed CUDA validation, falling back to ${fallbackRef.versionBackend}:`,
            failureError,
          );
          attemptedCudaFallback = true;
          currentRef = fallbackRef;
          continue;
        }
      }

      if (result.success && result.executablePath && !validationError) {
        try {
          await this.activateInstalledBackend(activeRef, options);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.emit('install-progress', {
            phase: options.signal?.aborted ? 'cancelled' : 'failed',
            modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
            modelName: activeRef.versionBackend,
            error: options.signal?.aborted ? undefined : message,
          } satisfies LlamaCppInstallProgress);
          return {
            success: false,
            cancelled: options.signal?.aborted || undefined,
            plan: { kind: 'needs-manual', message },
            error: message,
          };
        }
        this.emit('install-progress', {
          phase: 'done',
          modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
          modelName: activeRef.versionBackend,
          percent: 100,
        } satisfies LlamaCppInstallProgress);
        return result;
      }

      this.emit('install-progress', {
        phase: result.cancelled ? 'cancelled' : 'failed',
        modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
        modelName: activeRef.versionBackend,
        error: result.cancelled ? undefined : failureError,
      } satisfies LlamaCppInstallProgress);
      return validationError ? { ...result, success: false, error: validationError } : result;
    }
  }

  private async activateInstalledBackend(
    ref: LlamaCppBackendRef,
    options: LlamaCppRuntimeInstallOptions,
  ): Promise<void> {
    options.signal?.throwIfAborted();
    await options.activate(ref);
  }

  private async installBundledRuntime(
    options: LlamaCppRuntimeInstallOptions,
  ): Promise<LlamaCppRuntimeInstallResult> {
    const nvidiaSnapshot = await getLlamaCppNvidiaSnapshot();
    const manifest = readBundledLlamaCppRuntimeManifest();
    if (!manifest) {
      const error = 'Bundled llama.cpp runtime manifest is missing from this installation.';
      return { success: false, plan: { kind: 'needs-manual', message: error }, error };
    }

    if (shouldEnforceCudaEditionGpuPolicy() && !primaryGpuSupportsCudaEdition(nvidiaSnapshot)) {
      const error = resolveCudaEditionGpuMessage(nvidiaSnapshot);
      return {
        success: false,
        plan: { kind: 'needs-manual', message: error },
        error,
      };
    }

    let resolved: ResolvedBundledRuntime;
    try {
      resolved = await resolveBundledEditionRuntime({ manifest, preferCpuFallback: false });
      options.signal?.throwIfAborted();
      await options.activate(resolved.backend);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { success: false, plan: { kind: 'needs-manual', message }, error: message };
    }

    this.emit('install-progress', {
      phase: 'done',
      modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
      modelName: resolved.backend.versionBackend,
      percent: 100,
    } satisfies LlamaCppInstallProgress);
    return {
      success: true,
      plan: { kind: 'ready', executablePath: resolved.executablePath },
      executablePath: resolved.executablePath,
    };
  }

  async listRuntimeDevices(ref?: LlamaCppBackendRef): Promise<LlamaCppRuntimeListDevicesResult> {
    const executablePath = ref
      ? getLlamaCppBackendExecutablePath(getUserLlamaCppRuntimeRoot(), ref, process.platform)
      : await findLlamaCppExecutable(this.getServiceConfig());
    const result = await this.probeRuntimeDevices(executablePath);
    return ref ? { ...result, backend: ref } : result;
  }

  private async probeRuntimeDevices(
    executablePath: string | null,
    signal?: AbortSignal,
  ): Promise<LlamaCppRuntimeListDevicesResult> {
    if (!executablePath) {
      return {
        success: false,
        devices: [],
        error: 'llama.cpp runtime is not installed.',
      };
    }
    if (!fs.existsSync(executablePath)) {
      return {
        success: false,
        executablePath,
        devices: [],
        error: `llama.cpp executable does not exist: ${executablePath}`,
      };
    }
    return listLlamaCppRuntimeDevices({
      executablePath,
      platform: process.platform,
      baseEnv: process.env,
      signal,
    });
  }

  async getRuntimeCapabilities(signal?: AbortSignal): Promise<LlamaCppRuntimeCapabilities> {
    const executablePath = await findLlamaCppExecutable(this.getServiceConfig());
    signal?.throwIfAborted();
    if (!executablePath) {
      return {
        success: false,
        flags: [],
        deviceProbeSucceeded: false,
        devices: [],
        backendKinds: [],
        gpuDeviceCount: 0,
        supports: {},
        error: 'llama.cpp runtime is not installed.',
      };
    }

    // Finish the cold CUDA launch before starting the optional flag probe.
    const devicesResult = await this.probeRuntimeDevices(executablePath, signal);
    signal?.throwIfAborted();
    if (!devicesResult.success) {
      return {
        success: false,
        executablePath,
        flags: [],
        deviceProbeSucceeded: false,
        deviceProbeTimedOut: devicesResult.timedOut,
        devices: [],
        backendKinds: [],
        gpuDeviceCount: 0,
        supports: {},
        error: devicesResult.error,
      };
    }
    const helpFlagsResult = await listLlamaCppRuntimeHelpFlags({
      executablePath,
      platform: process.platform,
      baseEnv: process.env,
      signal,
    });
    signal?.throwIfAborted();

    const metadata = resolveLlamaCppRuntimeMetadata(executablePath);
    const devices = devicesResult.devices;
    const backendKinds = Array.from(new Set(devices.map(device => device.backend).filter(Boolean)));
    const gpuDeviceCount = devices.filter(device => isGpuLikeRuntimeDevice(device)).length;
    return {
      success: true,
      executablePath,
      version: metadata.runtimeVersion,
      runtimeTargetId: devicesResult.runtimeTargetId,
      flags: helpFlagsResult.flags,
      deviceProbeSucceeded: true,
      devices,
      backendKinds,
      gpuDeviceCount,
      supports: buildLlamaCppServiceConfigFieldSupport({
        helpProbeSucceeded: helpFlagsResult.success,
        flags: helpFlagsResult.flags,
        devices,
        runtimeBackend: metadata.runtimeBackend,
      }),
      ...(helpFlagsResult.success
        ? {}
        : { error: helpFlagsResult.error ?? 'Failed to probe runtime flags.' }),
    };
  }

  private async readInstallationStatus(): Promise<LlamaCppStatusSnapshot> {
    const executablePath = (await findLlamaCppExecutable(this.getServiceConfig())) ?? undefined;
    return {
      status: executablePath ? 'installed' : 'not-installed',
      executablePath,
      ...resolveLlamaCppRuntimeMetadata(executablePath),
      checkedAt: new Date().toISOString(),
    };
  }

  async listBackends(): Promise<LlamaCppBackendListResult> {
    const cacheKey = this.getBackendListCacheKey();
    const cached = this.backendListCache;
    if (cached && cached.key === cacheKey && cached.expiresAt > Date.now()) {
      return cached.result;
    }

    try {
      const nvidiaSnapshot = await getLlamaCppNvidiaSnapshot();
      const result = await listLlamaCppBackends({
        runtimeRoot: getUserLlamaCppRuntimeRoot(),
        platform: process.platform,
        arch: process.arch,
        hasNvidiaGpu: hasAvailableNvidiaGpu(nvidiaSnapshot),
        config: this.getServiceConfig(),
        driverVersion: nvidiaSnapshot?.driverVersion,
      });
      const nextResult = { success: true as const, ...result };
      // Cache only a successful, short-lived snapshot; installed-state changes clear it.
      this.backendListCache = {
        key: cacheKey,
        expiresAt: Date.now() + LLAMACPP_BACKEND_LIST_CACHE_TTL_MS,
        result: nextResult,
      };
      return nextResult;
    } catch (error) {
      return {
        success: false,
        backends: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async importRuntime(
    sourcePath: string,
    beforeReplace: () => Promise<void>,
  ): Promise<LlamaCppRuntimeImportResult> {
    this.clearBackendListCache();
    try {
      const nvidiaSnapshot = await getLlamaCppNvidiaSnapshot();
      const result = await importLlamaCppBackendPath({
        runtimeRoot: getUserLlamaCppRuntimeRoot(),
        sourcePath,
        beforeReplace,
        platform: process.platform,
        arch: process.arch,
        hasNvidiaGpu: hasAvailableNvidiaGpu(nvidiaSnapshot),
      });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { success: false, error: message };
    }
  }

  async uninstallRuntime(ref?: LlamaCppBackendRef): Promise<LlamaCppRuntimeUninstallResult> {
    this.clearBackendListCache();
    const runtimeRoot = getUserLlamaCppRuntimeRoot();
    try {
      const result = await uninstallLlamaCppBackend({ runtimeRoot, ref });
      return { ...result, status: await this.readInstallationStatus() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        success: false,
        deleted: false,
        runtimeRoot,
        backend: ref,
        status: { status: 'error', error: message, checkedAt: new Date().toISOString() },
        error: message,
      };
    }
  }

  async setBackendSelection(
    ref: LlamaCppBackendRef,
    options: LlamaCppRuntimeInstallOptions,
  ): Promise<LlamaCppRuntimeInstallResult> {
    this.clearBackendListCache();
    const runtimeRoot = getUserLlamaCppRuntimeRoot();
    const installedExecutablePath = getLlamaCppBackendExecutablePath(
      runtimeRoot,
      ref,
      process.platform,
    );
    const nvidiaSnapshot = await getLlamaCppNvidiaSnapshot();
    const hasNvidiaGpu = hasAvailableNvidiaGpu(nvidiaSnapshot);
    const backendAlreadyInstalled = fs.existsSync(installedExecutablePath);
    if (!backendAlreadyInstalled) {
      this.emit('install-progress', {
        phase: 'starting',
        modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
        modelName: ref.versionBackend,
      } satisfies LlamaCppInstallProgress);
    }
    const compatibilityError = await getLlamaCppBackendCompatibilityError({
      runtimeRoot,
      ref,
      platform: process.platform,
      arch: process.arch,
      hasNvidiaGpu,
    });
    if (compatibilityError) {
      if (!backendAlreadyInstalled) {
        this.emit('install-progress', {
          phase: 'failed',
          modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
          modelName: ref.versionBackend,
          error: compatibilityError,
        } satisfies LlamaCppInstallProgress);
      }
      return {
        success: false,
        error: compatibilityError,
        plan: {
          kind: 'needs-manual',
          message: compatibilityError,
        },
      };
    }
    const result: LlamaCppRuntimeInstallResult = backendAlreadyInstalled
      ? (() => {
          return {
            success: true,
            backend: ref,
            executablePath: installedExecutablePath,
            plan: {
              kind: 'ready' as const,
              executablePath: installedExecutablePath,
            },
          };
        })()
      : await (async () => {
          this.emit('install-progress', {
            phase: 'downloading',
            modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
            modelName: ref.versionBackend,
          } satisfies LlamaCppInstallProgress);
          return await installLlamaCppBackend({
            runtimeRoot,
            ref,
            platform: process.platform,
            arch: process.arch,
            hasNvidiaGpu,
            switchCurrent: false,
            signal: options.signal,
            onProgress: progress => {
              this.emit('install-progress', {
                ...progress,
                modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
                modelName: ref.versionBackend,
              } satisfies LlamaCppInstallProgress);
            },
          });
        })();
    if (result.success && result.executablePath) {
      if (backendRequiresDeviceValidation(ref)) {
        const deviceResult = await this.listRuntimeDevices(ref);
        if (!deviceResult.success) {
          if (!backendAlreadyInstalled) {
            this.emit('install-progress', {
              phase: 'failed',
              modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
              modelName: ref.versionBackend,
              error: deviceResult.error || 'Backend device validation failed.',
            } satisfies LlamaCppInstallProgress);
          }
          return {
            ...result,
            success: false,
            error: deviceResult.error || 'Backend device validation failed.',
          };
        }
        const validationError = validateBackendDevices(ref, deviceResult.devices);
        if (validationError) {
          if (!backendAlreadyInstalled) {
            this.emit('install-progress', {
              phase: 'failed',
              modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
              modelName: ref.versionBackend,
              error: validationError,
            } satisfies LlamaCppInstallProgress);
          }
          return {
            ...result,
            success: false,
            error: validationError,
          };
        }
      }
      try {
        await this.activateInstalledBackend(ref, options);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!backendAlreadyInstalled) {
          this.emit('install-progress', {
            phase: options.signal?.aborted ? 'cancelled' : 'failed',
            modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
            modelName: ref.versionBackend,
            error: options.signal?.aborted ? undefined : message,
          } satisfies LlamaCppInstallProgress);
        }
        return {
          success: false,
          cancelled: options.signal?.aborted || undefined,
          error: message,
          plan: { kind: 'needs-manual', message },
        };
      }
      if (!backendAlreadyInstalled) {
        this.emit('install-progress', {
          phase: 'done',
          modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
          modelName: ref.versionBackend,
          percent: 100,
        } satisfies LlamaCppInstallProgress);
      }
    } else {
      if (!backendAlreadyInstalled) {
        this.emit('install-progress', {
          phase: result.cancelled ? 'cancelled' : 'failed',
          modelId: LLAMACPP_RUNTIME_PROGRESS_KEY,
          modelName: ref.versionBackend,
          error: result.cancelled ? undefined : 'error' in result ? result.error : undefined,
        } satisfies LlamaCppInstallProgress);
      }
    }
    return result;
  }

  async listLocalModels(signal?: AbortSignal): Promise<LlamaCppModel[]> {
    const models = await scanLocalModelsAsync(this.getModelsDir(), signal);
    return models.sort((first, second) => first.name.localeCompare(second.name));
  }

  async deleteModel(
    name: string,
    deleteFile: (modelName: string, modelPath: string) => Promise<void>,
  ): Promise<{
    success: boolean;
    deleted?: boolean;
    reason?: 'not-local-file' | 'not-app-managed';
    error?: string;
    removedModelName?: string;
  }> {
    const modelName = name.trim();
    if (!modelName) throw new Error('Model name is required');
    const root = path.resolve(this.getModelsDir());
    const models = await this.listLocalModels();
    const model = models.find(item => item.name === modelName || item.id === modelName);
    const modelPath = model?.path;
    if (!modelPath || !isGgufPath(modelPath)) {
      return {
        success: false,
        deleted: false,
        reason: 'not-local-file',
        error: 'Only local GGUF model files can be deleted.',
      };
    }
    const target = path.resolve(modelPath);
    const parent = path.dirname(target);
    if (
      !isPathInside(parent, root) ||
      !isPathInside(await fs.promises.realpath(parent), await fs.promises.realpath(root))
    ) {
      return {
        success: false,
        deleted: false,
        reason: 'not-app-managed',
        error: 'Only models in the app-managed models directory can be deleted.',
      };
    }
    const associatedFiles = collectModelDeleteFilePaths(target);
    await deleteFile(modelName, target);
    for (const filePath of associatedFiles) {
      if (path.resolve(filePath) === target) continue;
      await rmWithRetry(filePath, { force: true }).catch(() => {});
    }
    await removeEmptyParentDirs(parent, root);
    return { success: true, deleted: true, removedModelName: modelName };
  }

  async installModel(
    input: LlamaCppInstallModelInput,
    onProgress?: (progress: LlamaCppInstallProgress) => void,
    options: RequestOptions = {},
  ): Promise<LlamaCppModel> {
    const modelId = input.modelId.trim();
    if (!modelId) throw new Error('Model ID is required');
    const modelsDir = this.getModelsDir();
    const safeModelDir = resolveManagedModelInstallDir(modelsDir, modelId);
    let request = await prefillInstallInputFromMarketplace(input, this.marketplaceService);
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await installModelOnce({
          request,
          safeModelDir,
          modelsDir,
          onProgress,
          options,
        });
      } catch (error) {
        lastError = error;
        if (attempt > 0 || !isModelDownloadNotFoundError(error)) {
          throw error;
        }
        const refreshed = await refreshInstallInputFromMarketplace(
          request,
          this.marketplaceService,
        );
        if (!refreshed || isSameInstallRequest(request, refreshed)) {
          throw error;
        }
        request = refreshed;
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async importModelFiles(filePaths: string[]): Promise<LlamaCppModel[]> {
    const sources = filePaths.map(filePath => path.resolve(filePath)).filter(isGgufPath);
    if (sources.length === 0) return [];

    const modelsDir = path.resolve(this.getModelsDir());
    const importDir = path.join(modelsDir, 'imported');
    await fs.promises.mkdir(importDir, { recursive: true });

    let totalSourceBytes = 0;
    for (const source of sources) {
      const stat = await fs.promises.stat(source);
      await assertGgufMagicHeader(source);
      totalSourceBytes += stat.size;
    }
    await assertSufficientDiskSpace(modelsDir, totalSourceBytes, {
      targetKind: DiskSpaceTargetKind.MODELS,
    });

    const groups = groupImportedModelSources(sources);
    for (const [groupIndex, group] of groups.entries()) {
      const plannedTargetDir = resolveImportedModelDir(importDir, group.slug);
      // mkdtemp appends 6 random characters; pre-check both final and staged paths before copying.
      const plannedStageDir = path.join(importDir, '.gguf-import-XXXXXX', String(groupIndex));
      for (const file of group.files) {
        assertSafeWin32PathLength(path.join(plannedTargetDir, file.fileName));
        assertSafeWin32PathLength(path.join(plannedStageDir, file.fileName));
      }
    }
    const stagingDir = await fs.promises.mkdtemp(path.join(importDir, '.gguf-import-'));
    const publishedDirs: string[] = [];
    const importedPaths = new Set<string>();
    try {
      for (const [groupIndex, group] of groups.entries()) {
        const groupStageDir = path.join(stagingDir, String(groupIndex));
        await fs.promises.mkdir(groupStageDir, { recursive: true });
        for (const file of group.files) {
          await fs.promises.copyFile(file.source, path.join(groupStageDir, file.fileName));
        }
      }

      // Pick each model directory and publish atomically in one turn so concurrent imports
      // never collide and unrelated VLMs never share a directory or misbind mmproj files.
      for (const [groupIndex, group] of groups.entries()) {
        const targetGroupDir = resolveImportedModelDir(importDir, group.slug);
        for (const file of group.files) {
          assertSafeWin32PathLength(path.join(targetGroupDir, file.fileName));
        }
        renameSyncWithRetry(path.join(stagingDir, String(groupIndex)), targetGroupDir);
        publishedDirs.push(targetGroupDir);
        for (const file of group.files) {
          importedPaths.add(path.join(targetGroupDir, file.fileName));
        }
      }
    } catch (error) {
      for (const targetGroupDir of publishedDirs.reverse()) {
        try {
          rmSyncWithRetry(targetGroupDir, { recursive: true, force: true });
        } catch (rollbackError) {
          console.warn(
            '[LlamaCpp] failed to roll back a model import:',
            targetGroupDir,
            rollbackError,
          );
        }
      }
      throw error;
    } finally {
      await rmWithRetry(stagingDir, { recursive: true, force: true }).catch(error => {
        console.warn('[LlamaCpp] failed to remove staged model imports:', error);
      });
    }

    return (await scanLocalModelsAsync(modelsDir)).filter(model =>
      Boolean(model.path && importedPaths.has(model.path)),
    );
  }
}

type ImportedModelGroup = {
  slug: string;
  sourceDirs: Set<string>;
  files: Array<{ source: string; fileName: string }>;
};

async function assertGgufMagicHeader(filePath: string): Promise<void> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const header = Buffer.alloc(4);
    const { bytesRead } = await handle.read(header, 0, 4, 0);
    if (bytesRead < 4 || header.toString('ascii', 0, 4) !== 'GGUF') {
      throw new Error(
        `File "${path.basename(filePath)}" is not a valid GGUF model (missing GGUF magic header).`,
      );
    }
  } finally {
    await handle.close();
  }
}

function groupImportedModelSources(sources: readonly string[]): ImportedModelGroup[] {
  const mmprojSources: string[] = [];
  const modelSources: string[] = [];
  for (const source of sources) {
    if (MMPROJ_FILE_PATTERN.test(path.basename(source))) {
      mmprojSources.push(source);
    } else {
      modelSources.push(source);
    }
  }
  if (modelSources.length === 0) {
    throw new Error('Cannot import a multimodal projector (mmproj) without a model GGUF file.');
  }

  const groups: ImportedModelGroup[] = [];
  const splitGroups = new Map<string, ImportedModelGroup>();
  for (const source of modelSources) {
    const rawName = path.basename(source);
    const fileName = sanitizeWin32PathSegment(rawName, 'model.gguf');
    const splitMatch = rawName.match(SPLIT_GGUF_SHARD_PATTERN);
    if (splitMatch) {
      const key = `${splitMatch[1].toLowerCase()}::${splitMatch[3]}`;
      let group = splitGroups.get(key);
      if (!group) {
        group = {
          slug: sanitizeWin32PathSegment(splitMatch[1], 'model'),
          sourceDirs: new Set<string>(),
          files: [],
        };
        splitGroups.set(key, group);
        groups.push(group);
      }
      group.sourceDirs.add(path.dirname(source));
      group.files.push({ source, fileName });
    } else {
      const ext = path.extname(rawName);
      const stem = ext ? rawName.slice(0, -ext.length) : rawName;
      groups.push({
        slug: sanitizeWin32PathSegment(stem, 'model'),
        sourceDirs: new Set([path.dirname(source)]),
        files: [{ source, fileName }],
      });
    }
  }

  for (const mmprojSource of mmprojSources) {
    const fileName = sanitizeWin32PathSegment(path.basename(mmprojSource), 'mmproj.gguf');
    const mmprojDir = path.dirname(mmprojSource);
    const targetGroup =
      groups.length === 1
        ? groups[0]
        : (groups.find(group => group.sourceDirs.has(mmprojDir)) ?? groups[0]);
    targetGroup.files.push({ source: mmprojSource, fileName });
  }

  return groups;
}

function resolveImportedModelDir(importDir: string, slug: string): string {
  const safeSlug = sanitizeWin32PathSegment(slug, 'model');
  let attempt = 0;
  while (true) {
    const suffix = attempt === 0 ? '' : `-${attempt + 1}`;
    const candidate = path.join(importDir, `${safeSlug}${suffix}`);
    if (!fs.lstatSync(candidate, { throwIfNoEntry: false })) {
      return candidate;
    }
    attempt += 1;
  }
}
