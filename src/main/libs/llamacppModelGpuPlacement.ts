import type { NvidiaSmiSnapshot, SystemMemorySnapshot } from '../../shared/hardware';
import {
  estimateRequiredLlamaCppModelVramMiB,
  LLAMACPP_MEMORY_ESTIMATE_MIB,
  LlamaCppMemoryPolicy,
  type LlamaCppModelLaunchInput,
  LlamaCppRuntimeBackend,
  type LlamaCppRuntimeCapabilities,
} from '../../shared/llamacpp';
import type { GgufPlacementMetadata } from './ggufMetadata';
import {
  LlamaCppModelLoadFailureReason,
  type LlamaCppModelLoadFailureReason as LlamaCppModelLoadFailureReasonType,
} from './llamacppModelLoadErrors';
import { readGgufPlacementAsync } from '../workbenchTask/artifactWorkerPool';
import { resolveLlamaCppDeviceSelection } from './llamacppServe';

export const LlamaCppModelGpuPlacementMode = {
  Cpu: 'cpu',
  Auto: 'auto',
  Explicit: 'explicit',
} as const;

export type LlamaCppModelGpuPlacementMode =
  (typeof LlamaCppModelGpuPlacementMode)[keyof typeof LlamaCppModelGpuPlacementMode];

export type LlamaCppModelGpuPlacementInput = {
  launchInput: LlamaCppModelLaunchInput;
  cacheTypeK?: string;
  cacheTypeV?: string;
  runtimeBackend?: LlamaCppRuntimeBackend;
  runtimeCapabilities?:
    | (Pick<
        LlamaCppRuntimeCapabilities,
        | 'success'
        | 'deviceProbeSucceeded'
        | 'devices'
        | 'gpuDeviceCount'
        | 'backendKinds'
        | 'deviceProbeTimedOut'
        | 'error'
        | 'executablePath'
      > & {
        supports?: LlamaCppRuntimeCapabilities['supports'];
      })
    | null;
  nvidiaSnapshot?: NvidiaSmiSnapshot | null;
  systemMemorySnapshot?: SystemMemorySnapshot | null;
  memoryPolicy?: LlamaCppMemoryPolicy;
  memoryBudgetPercent?: number;
  modelSizeBytes?: number;
  mmprojSizeBytes?: number;
  parallel?: number;
  globalMoeCacheMib?: number;
  signal?: AbortSignal;
};

export type LlamaCppModelGpuPlacementResult =
  | {
      success: true;
      mode: LlamaCppModelGpuPlacementMode;
      input: LlamaCppModelLaunchInput;
    }
  | {
      success: false;
      reason: LlamaCppModelLoadFailureReasonType;
      detail?: string;
      requiredMemoryMiB?: number;
      availableMemoryMiB?: number;
    };

const LlamaCppModelGpuLayerSelection = {
  Auto: 'auto',
} as const;

const MIN_HYBRID_MOE_HOST_RAM_MIB = 48 * 1024;
const OS_RAM_HEADROOM_MIB = 12 * 1024;
const FIT_DEFAULT_MARGIN_PER_GPU_MIB = 1024;
const AUTO_MOE_CACHE_MIN_MIB = 1024;
const AUTO_MOE_CACHE_MAX_MIB = 12 * 1024;
const AUTO_MOE_CACHE_STEP_MIB = 256;

/**
 * Lets llama.cpp select the GPU layer split. Manual memory policy is only a
 * load-admission check and does not try to infer architecture-specific layers.
 */
export async function planLlamaCppModelGpuPlacement(
  input: LlamaCppModelGpuPlacementInput,
): Promise<LlamaCppModelGpuPlacementResult> {
  const { modelPath, options } = input.launchInput;
  let metadata: ReturnType<typeof readGgufPlacementAsync> | undefined;
  const getMetadata = (): ReturnType<typeof readGgufPlacementAsync> =>
    (metadata ??= modelPath
      ? readGgufPlacementAsync(modelPath, input.cacheTypeK, input.cacheTypeV, input.signal)
      : Promise.resolve({}));
  if (input.memoryPolicy === LlamaCppMemoryPolicy.Manual) {
    const kvBytesPerToken = input.systemMemorySnapshot?.available
      ? (await getMetadata()).kvBytesPerToken
      : undefined;
    const memoryBudgetFailure = validateManualMemoryBudget(input, kvBytesPerToken);
    if (memoryBudgetFailure) return memoryBudgetFailure;
  }

  if (options?.nCpuMoe !== undefined && modelPath) {
    const nCpuMoeFailure = validateNCpuMoeAgainstBlockCount(
      options.nCpuMoe,
      (await getMetadata()).blockCount,
    );
    if (nCpuMoeFailure) return nCpuMoeFailure;
  }

  if (input.runtimeBackend === LlamaCppRuntimeBackend.Cpu) {
    return {
      success: false,
      reason: LlamaCppModelLoadFailureReason.GpuNotFound,
      detail: 'CPU-only inference is not supported; a CUDA-capable NVIDIA GPU is required.',
    };
  }

  const explicit = hasExplicitGpuPlacement(input.launchInput);
  const probeFailure = getGpuProbeFailure(input);
  if (probeFailure && (!explicit || input.runtimeCapabilities?.deviceProbeSucceeded === false))
    return probeFailure;
  if (explicit) {
    const denseMoeCacheOverride =
      needsDenseMoeCacheGuard(input) && isConfirmedDenseModel(await getMetadata()) ? 0 : undefined;
    return {
      success: true,
      mode: LlamaCppModelGpuPlacementMode.Explicit,
      input:
        denseMoeCacheOverride === undefined
          ? input.launchInput
          : {
              ...input.launchInput,
              options: { ...input.launchInput.options, moeCacheMib: denseMoeCacheOverride },
            },
    };
  }

  const placementMetadata = await getMetadata();
  const selectedGpuIndexes = selectGpuIndexes(input, placementMetadata.kvBytesPerToken);
  const autoMoeCacheMib =
    needsDenseMoeCacheGuard(input) && isConfirmedDenseModel(placementMetadata)
      ? 0
      : resolveAutoMoeCacheMiB(input, placementMetadata, selectedGpuIndexes);
  return {
    success: true,
    mode: LlamaCppModelGpuPlacementMode.Auto,
    input: withLlamaCppAutoGpuLayers(
      input.launchInput,
      selectedGpuIndexes,
      input.runtimeCapabilities?.devices ?? [],
      autoMoeCacheMib,
    ),
  };
}

export { estimateRequiredLlamaCppModelVramMiB } from '../../shared/llamacpp/modelMemoryEstimate';

function validateManualMemoryBudget(
  input: LlamaCppModelGpuPlacementInput,
  kvBytesPerToken?: number,
): Extract<LlamaCppModelGpuPlacementResult, { success: false }> | null {
  const systemMemory = input.systemMemorySnapshot;
  if (!systemMemory?.available) {
    return {
      success: false,
      reason: LlamaCppModelLoadFailureReason.SystemMemoryInsufficient,
      detail: 'System memory information is unavailable for the manual memory budget.',
    };
  }

  const budgetPercent = input.memoryBudgetPercent ?? 50;
  const budgetMiB = Math.floor(systemMemory.totalMemoryMiB * (budgetPercent / 100));
  const availableSystemMemoryMiB = Math.min(budgetMiB, systemMemory.freeMemoryMiB);
  const availableMemoryMiB = availableSystemMemoryMiB + sumAvailableVramMiB(input.nvidiaSnapshot);
  const requiredMemoryMiB = estimateRequiredLlamaCppModelVramMiB(
    buildMemoryEstimateInput(input, kvBytesPerToken),
  );
  if (requiredMemoryMiB <= availableMemoryMiB) return null;

  return {
    success: false,
    reason: LlamaCppModelLoadFailureReason.SystemMemoryInsufficient,
    detail:
      'The model startup estimate exceeds the configured system-memory budget plus free VRAM.',
    requiredMemoryMiB,
    availableMemoryMiB,
  };
}

function buildMemoryEstimateInput(input: LlamaCppModelGpuPlacementInput, kvBytesPerToken?: number) {
  return {
    modelSizeBytes: input.modelSizeBytes,
    mmprojBytes: input.mmprojSizeBytes,
    contextSize: input.launchInput.options?.ctxSize,
    parallel: input.parallel,
    cacheTypeK: input.cacheTypeK,
    cacheTypeV: input.cacheTypeV,
    ...(kvBytesPerToken ? { kvBytesPerToken } : {}),
  };
}

function hasExplicitGpuPlacement(input: LlamaCppModelLaunchInput): boolean {
  const options = input.options;
  if (!options) return false;
  return (
    hasNonEmptyString(options.device) ||
    options.mainGpu !== undefined ||
    options.splitMode !== undefined ||
    hasNonEmptyString(options.tensorSplit)
  );
}

function isCudaRuntimeDevice(device: LlamaCppRuntimeCapabilities['devices'][number]): boolean {
  return device.backend === 'cuda' || /^cuda\d+$/i.test(device.id);
}

function getGpuProbeFailure(
  input: LlamaCppModelGpuPlacementInput,
): Extract<LlamaCppModelGpuPlacementResult, { success: false }> | null {
  const capabilities = input.runtimeCapabilities;
  if (capabilities?.deviceProbeSucceeded === false) {
    return {
      success: false,
      reason: capabilities.deviceProbeTimedOut
        ? LlamaCppModelLoadFailureReason.GpuProbeTimeout
        : !capabilities.executablePath
          ? LlamaCppModelLoadFailureReason.RuntimeUnavailable
          : LlamaCppModelLoadFailureReason.GpuProbeFailed,
      detail: capabilities.error ?? 'The local inference engine failed to probe GPU devices.',
    };
  }

  if (
    input.runtimeCapabilities?.deviceProbeSucceeded === true &&
    (input.runtimeCapabilities.gpuDeviceCount === 0 ||
      !input.runtimeCapabilities.devices.some(isCudaRuntimeDevice))
  ) {
    return {
      success: false,
      reason: LlamaCppModelLoadFailureReason.GpuNotFound,
      detail: 'No CUDA-capable GPU devices were reported by the llama.cpp runtime.',
    };
  }

  if (!input.nvidiaSnapshot?.available) {
    return {
      success: false,
      reason: LlamaCppModelLoadFailureReason.DriverQueryFailed,
      detail: input.nvidiaSnapshot?.error ?? 'GPU memory snapshot is unavailable.',
    };
  }

  if (input.nvidiaSnapshot.gpus.length === 0) {
    return {
      success: false,
      reason: LlamaCppModelLoadFailureReason.GpuNotFound,
      detail: 'No GPU devices were detected for the selected GPU runtime.',
    };
  }

  return null;
}

function selectGpuIndexes(
  input: LlamaCppModelGpuPlacementInput,
  kvBytesPerToken?: number,
): number[] {
  const candidates = (input.nvidiaSnapshot?.gpus ?? [])
    .filter(gpu => Number.isFinite(gpu.memoryFreeMiB) && (gpu.memoryFreeMiB ?? -1) >= 0)
    .sort((left, right) => (right.memoryFreeMiB ?? 0) - (left.memoryFreeMiB ?? 0));
  const requiredMemoryMiB = estimateRequiredLlamaCppModelVramMiB(
    buildMemoryEstimateInput(input, kvBytesPerToken),
  );
  const selected: number[] = [];
  let availableMemoryMiB = 0;

  for (const candidate of candidates) {
    selected.push(candidate.index);
    availableMemoryMiB += candidate.memoryFreeMiB ?? 0;
    if (availableMemoryMiB >= requiredMemoryMiB) return selected;
  }

  // Keep every available GPU visible when VRAM alone cannot hold the model.
  // llama.cpp can then choose a partial layer offload and use system memory.
  return selected;
}

/**
 * Rejects nCpuMoe values exceeding the model's layer count. Unreadable
 * block_count (non-GGUF or malformed metadata) passes through: llama.cpp
 * itself rejects impossible overrides at load time.
 */
function validateNCpuMoeAgainstBlockCount(
  nCpuMoe: number,
  blockCount?: number,
): Extract<LlamaCppModelGpuPlacementResult, { success: false }> | null {
  if (blockCount === undefined || nCpuMoe <= blockCount) return null;

  return {
    success: false,
    reason: LlamaCppModelLoadFailureReason.ModelFileInvalid,
    detail: `The configured MoE CPU layer count (${nCpuMoe}) exceeds the model's layer count (${blockCount}).`,
  };
}

/**
 * Automatic GPU placement must keep llama.cpp's `--fit` enabled: fit (ON by
 * default, common/fit.cpp in llama-server b9244) keeps dense/attention
 * weights on GPU and moves overflow layers' expert tensors to CPU across
 * devices — which is exactly the behavior the auto path wants, for free.
 * fit ABORTS (common/fit.cpp:352-375) when the user set a numeric/all
 * n_gpu_layers (anything other than `auto`), tensor_split, split-mode `row`,
 * or any tensor_buft_override (which `--n-cpu-moe`, `--cpu-moe` and
 * `--override-tensor` produce). So this path must emit gpuLayers === 'auto'
 * and none of those keys; nCpuMoe is deliberately NOT an explicit GPU
 * placement trigger (device selection stays automatic, gpuLayers stays
 * 'auto') — when set, modelLaunchOptionsToPreset writes `n-cpu-moe` and
 * disables fit for that model, which is expected for a manual override.
 * The planner has no explicit per-device VRAM margin, so --fit-target is
 * deliberately not passed and fit's own default margin applies.
 */
/**
 * Computes a safe GPU LRU expert cache budget (`--moe-cache-mib`, b12977) for
 * sparse MoE models whose weights overflow free GPU VRAM into ample host RAM.
 * `--moe-cache-mib` is a context parameter (not a tensor override), so it works
 * alongside `--fit` while keeping Dense models (`expertCount <= 0`) untouched.
 */
function resolveAutoMoeCacheMiB(
  input: LlamaCppModelGpuPlacementInput,
  metadata: GgufPlacementMetadata,
  selectedGpuIndexes: number[],
): number | undefined {
  if (input.launchInput.options?.moeCacheMib !== undefined) return undefined;
  if (typeof input.globalMoeCacheMib === 'number' && input.globalMoeCacheMib > 0) return undefined;
  if (input.runtimeCapabilities?.supports?.moeCacheMib === false) return undefined;
  if (typeof metadata.expertCount !== 'number' || metadata.expertCount <= 0) return undefined;
  if (selectedGpuIndexes.length === 0) return undefined;

  const systemMemory = input.systemMemorySnapshot;
  if (!systemMemory?.available || systemMemory.totalMemoryMiB < MIN_HYBRID_MOE_HOST_RAM_MIB) {
    return undefined;
  }
  if (systemMemory.freeMemoryMiB < OS_RAM_HEADROOM_MIB) return undefined;

  const totalFreeVramMiB = sumAvailableVramMiB(input.nvidiaSnapshot);
  if (totalFreeVramMiB <= 0) return undefined;

  const requiredMemoryMiB = estimateRequiredLlamaCppModelVramMiB(
    buildMemoryEstimateInput(input, metadata.kvBytesPerToken),
  );
  const overflowMiB = requiredMemoryMiB - totalFreeVramMiB;
  if (overflowMiB <= 0) return undefined;

  const safeHostRamMiB = Math.max(
    0,
    Math.min(
      Math.floor(systemMemory.totalMemoryMiB * 0.75),
      systemMemory.totalMemoryMiB - OS_RAM_HEADROOM_MIB,
    ),
  );
  if (overflowMiB > safeHostRamMiB) return undefined;

  const totalWeightMiB =
    ((input.modelSizeBytes ?? 0) + (input.mmprojSizeBytes ?? 0)) / LLAMACPP_MEMORY_ESTIMATE_MIB;
  const nonWeightVramMiB = Math.max(0, requiredMemoryMiB - totalWeightMiB);
  const estimatedDenseWeightMiB = Math.ceil(totalWeightMiB * 0.25);
  const fitMarginsMiB = selectedGpuIndexes.length * FIT_DEFAULT_MARGIN_PER_GPU_MIB;
  const vramSurplusMiB =
    totalFreeVramMiB - nonWeightVramMiB - estimatedDenseWeightMiB - fitMarginsMiB;
  const rawBudgetMiB = Math.min(
    AUTO_MOE_CACHE_MAX_MIB,
    Math.floor(vramSurplusMiB * 0.5),
    Math.floor(overflowMiB * 0.5),
  );
  const quantizedMiB = Math.floor(rawBudgetMiB / AUTO_MOE_CACHE_STEP_MIB) * AUTO_MOE_CACHE_STEP_MIB;
  return quantizedMiB >= AUTO_MOE_CACHE_MIN_MIB ? quantizedMiB : undefined;
}

function withLlamaCppAutoGpuLayers(
  input: LlamaCppModelLaunchInput,
  selectedGpuIndexes: number[],
  runtimeDevices: LlamaCppRuntimeCapabilities['devices'],
  autoMoeCacheMib?: number,
): LlamaCppModelLaunchInput {
  // Filter to CUDA devices before indexing by nvidia-smi index so hybrid iGPUs
  // (e.g. Vulkan0) or CPU entries in `--list-devices` never shift CUDA indexes.
  const cudaDevices = runtimeDevices.filter(isCudaRuntimeDevice);
  const resolvedIds = selectedGpuIndexes
    .map(index => {
      const byExplicitId = cudaDevices.find(device => device.id.toUpperCase() === `CUDA${index}`);
      return byExplicitId?.id ?? cudaDevices[index]?.id;
    })
    .filter((id): id is string => Boolean(id));
  const device =
    resolvedIds.length === selectedGpuIndexes.length && resolvedIds.length > 0
      ? resolvedIds.join(',')
      : resolveLlamaCppDeviceSelection(selectedGpuIndexes.join(','), cudaDevices);
  return {
    ...input,
    options: {
      ...input.options,
      ...(device ? { device } : {}),
      ...(autoMoeCacheMib !== undefined ? { moeCacheMib: autoMoeCacheMib } : {}),
      gpuLayers: input.options?.gpuLayers ?? LlamaCppModelGpuLayerSelection.Auto,
    },
  };
}

function needsDenseMoeCacheGuard(input: LlamaCppModelGpuPlacementInput): boolean {
  return (
    typeof input.globalMoeCacheMib === 'number' &&
    input.globalMoeCacheMib > 0 &&
    input.launchInput.options?.moeCacheMib === undefined &&
    input.runtimeCapabilities?.supports?.moeCacheMib !== false
  );
}

/**
 * Valid GGUF metadata confirms a dense model when `expert_count` is 0 or omitted
 * alongside a positive `block_count`; unreadable files (`{}`) stay untouched.
 */
function isConfirmedDenseModel(metadata: GgufPlacementMetadata): boolean {
  return (
    metadata.expertCount === 0 ||
    (metadata.expertCount === undefined &&
      typeof metadata.blockCount === 'number' &&
      metadata.blockCount > 0)
  );
}

function sumAvailableVramMiB(snapshot: NvidiaSmiSnapshot | null | undefined): number {
  if (!snapshot?.available) return 0;
  return snapshot.gpus.reduce((total, gpu) => total + (gpu.memoryFreeMiB ?? 0), 0);
}

function hasNonEmptyString(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}
