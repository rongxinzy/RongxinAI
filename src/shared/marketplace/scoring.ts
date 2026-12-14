import type {
  MarketplaceFit,
  MarketplaceModel,
  MarketplaceModelFile,
  MarketplaceScore,
  MarketplaceSearchHardware,
  MarketplaceSearchParams,
  MarketplaceTaskFilter,
} from './types';
import type { NvidiaSmiSnapshot, SystemMemorySnapshot } from '../hardware/types';
import { LLAMACPP_AGENT_MIN_CONTEXT_WINDOW } from '../llamacpp/agentEligibility';
import { LlamaCppKvCacheType } from '../llamacpp/kvCacheTypes';
import { estimateLlamaCppModelMemory } from '../llamacpp/modelMemoryEstimate';

const MARKETPLACE_SCORE_VERSION = '2026-12-14-v4';
const DRAFT_HEAD_FILE_PATTERN = /(?:^|[-_./])(eagle3?|dspark|mtp|dflash\d*)(?:[-_./]|$)/i;
const OBSOLETE_PUBLISHER_PATTERN = /^thebloke\//i;
const DUAL_GPU_SPLIT_OVERHEAD_FACTOR = 1.05;
const SINGLE_GPU_HEADROOM_FACTOR = 0.92;
const MIN_HYBRID_MOE_VRAM_MIB = 16 * 1024;
const HYBRID_RAM_RESERVED_OS_MIB = 12 * 1024;
const HYBRID_RAM_MAX_FRACTION = 0.75;
const HYBRID_RAM_COMFORTABLE_FRACTION = 0.85;
const SPARSE_MOE_ACTIVE_SUFFIX_PATTERN = /(?:^|[-_.\s])a(\d+(?:\.\d+)?)b(?=$|[-_.\s])/i;
const SPARSE_MOE_ARCH_PATTERN = /moe|mixtral|deepseek2|gpt[-_]?oss/i;
const SPARSE_MOE_TAG_PATTERN = /(?:^|[-_:/])moe(?:$|[-_:/])/i;
const SPARSE_MOE_NAME_PATTERN =
  /(?:^|[-_.\s/])(qwen[-_.]?4|minicpm[-_.]?5|gemma[-_.]?4[-_.]?26b[-_.]?a4b|glm[-_.]?4\.7[-_.]?flash|mixtral|qwen[-_.]?3[-_.]?coder[-_.]?30b[-_.]?a3b|gpt[-_.]?oss[-_.]?(?:20b|120b))(?=$|[-_.\s/])/i;
const SPARSE_MOE_DEEPSEEK_PATTERN = /(?:^|[-_.\s/])deepseek[-_.]?(?:r1|v3)(?=$|[-_.\s/])/i;
const DISTILL_PATTERN = /(?:^|[-_.\s/])distill(?:ed)?(?=$|[-_.\s/])/i;

export type MarketplaceHardwareGpu = {
  index: number;
  name: string;
  totalVramMiB: number;
  freeVramMiB: number;
};

export type MarketplaceHardwareProfile = {
  totalVramMiB: number;
  freeVramMiB: number;
  gpuCount: number;
  gpuNames: string[];
  gpus?: MarketplaceHardwareGpu[];
  systemMemoryMiB: number;
  freeSystemMemoryMiB: number;
  isDualGpu: boolean;
};

export type MarketplaceScoringContext = {
  hardware?: MarketplaceHardwareProfile;
  task?: MarketplaceTaskFilter;
  contextSize?: number;
  variantFiles?: MarketplaceModelFile[];
  installedLlamaCppBuild?: number;
};

const clamp = (value: number, min = 0, max = 100): number => Math.min(max, Math.max(min, value));

export function parseLlamaCppBuildNumber(version?: string | null): number | undefined {
  if (!version) return undefined;
  const match = version.match(/\bb(\d{3,6})\b/i);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function resolveModelMinLlamaCppBuild(
  model: Pick<MarketplaceModel, 'minLlamaCppBuild' | 'runtime' | 'repoId' | 'name'>,
): number | undefined {
  const explicit = model.minLlamaCppBuild ?? model.runtime?.minLlamaCppBuild;
  if (typeof explicit === 'number' && Number.isSafeInteger(explicit) && explicit > 0) {
    return explicit;
  }
  const haystack = `${model.repoId} ${model.name}`;
  if (/qwen[-_.\s]?4(?:[-_.\s]|$)/i.test(haystack)) return 12969;
  if (/minicpm[-_.\s]?5(?:[-_.\s]|$)/i.test(haystack)) return 12951;
  return undefined;
}

export function isSpeculativeDraftModelFile(filePath: string): boolean {
  return DRAFT_HEAD_FILE_PATTERN.test(filePath);
}

export function isSparseMoeOrPleModel(
  model: Pick<
    MarketplaceModel,
    'repoId' | 'name' | 'activeParams' | 'parameterCount' | 'tags' | 'runtime'
  >,
): boolean {
  if (
    typeof model.activeParams === 'number' &&
    model.activeParams > 0 &&
    typeof model.parameterCount === 'number' &&
    model.parameterCount > 0
  ) {
    return model.activeParams < model.parameterCount * 0.5;
  }
  if (model.runtime?.architecture && SPARSE_MOE_ARCH_PATTERN.test(model.runtime.architecture)) {
    return true;
  }
  if (model.tags?.some(tag => SPARSE_MOE_TAG_PATTERN.test(tag))) {
    return true;
  }
  const haystack = `${model.repoId} ${model.name}`;
  if (SPARSE_MOE_ACTIVE_SUFFIX_PATTERN.test(haystack) || SPARSE_MOE_NAME_PATTERN.test(haystack)) {
    return true;
  }
  return SPARSE_MOE_DEEPSEEK_PATTERN.test(haystack) && !DISTILL_PATTERN.test(haystack);
}

export function computeSafeHybridSystemRamMiB(totalSystemMemoryMiB: number): number {
  if (!Number.isFinite(totalSystemMemoryMiB) || totalSystemMemoryMiB <= 0) return 0;
  return Math.max(
    0,
    Math.min(
      Math.floor(totalSystemMemoryMiB * HYBRID_RAM_MAX_FRACTION),
      totalSystemMemoryMiB - HYBRID_RAM_RESERVED_OS_MIB,
    ),
  );
}

function estimateSparseMoeActiveRatio(
  model: Pick<MarketplaceModel, 'repoId' | 'name' | 'activeParams' | 'parameterCount'>,
): number {
  if (
    typeof model.activeParams === 'number' &&
    model.activeParams > 0 &&
    typeof model.parameterCount === 'number' &&
    model.parameterCount > 0
  ) {
    return Math.min(0.5, Math.max(0.12, model.activeParams / model.parameterCount));
  }
  const haystack = `${model.repoId} ${model.name}`;
  const activeMatch = haystack.match(SPARSE_MOE_ACTIVE_SUFFIX_PATTERN);
  const totalMatch = haystack.match(/(?:^|[-_.\s/])(\d+(?:\.\d+)?)b(?=$|[-_.\s/])/i);
  if (activeMatch && totalMatch) {
    const active = Number(activeMatch[1]);
    const total = Number(totalMatch[1]);
    if (Number.isFinite(active) && Number.isFinite(total) && active > 0 && total > active) {
      return Math.min(0.5, Math.max(0.12, active / total));
    }
  }
  return 0.18;
}

export function createMarketplaceHardwareProfile(
  gpuSnapshot?: NvidiaSmiSnapshot | null,
  memorySnapshot?: SystemMemorySnapshot | null,
): MarketplaceHardwareProfile | undefined {
  if (!gpuSnapshot?.available && !memorySnapshot?.available) return undefined;
  const gpus = (gpuSnapshot?.gpus ?? []).map(gpu => ({
    index: gpu.index,
    name: gpu.name,
    totalVramMiB: gpu.memoryTotalMiB,
    freeVramMiB: gpu.memoryFreeMiB ?? gpu.memoryTotalMiB,
  }));
  const totalVramMiB = gpus.reduce((total, gpu) => total + gpu.totalVramMiB, 0);
  const freeVramMiB = gpus.reduce((total, gpu) => total + gpu.freeVramMiB, 0);
  return {
    totalVramMiB,
    freeVramMiB,
    gpuCount: gpus.length,
    gpuNames: gpus.map(gpu => gpu.name),
    gpus,
    systemMemoryMiB: memorySnapshot?.totalMemoryMiB ?? 0,
    freeSystemMemoryMiB: memorySnapshot?.freeMemoryMiB ?? 0,
    isDualGpu: gpus.length >= 2,
  };
}

export function toMarketplaceHardwareProfile(
  hardware?: MarketplaceSearchHardware,
): MarketplaceHardwareProfile | undefined {
  if (!hardware) return undefined;
  return {
    totalVramMiB: hardware.totalVramMiB,
    freeVramMiB: hardware.totalVramMiB,
    gpuCount: hardware.gpuCount,
    gpuNames: [],
    systemMemoryMiB: hardware.systemMemoryMiB,
    freeSystemMemoryMiB: hardware.systemMemoryMiB,
    isDualGpu: hardware.isDualGpu ?? hardware.gpuCount >= 2,
  };
}

export function toMarketplaceSearchHardware(
  hardware?: MarketplaceHardwareProfile,
): MarketplaceSearchHardware | undefined {
  if (!hardware) return undefined;
  return {
    totalVramMiB: hardware.totalVramMiB,
    gpuCount: hardware.gpuCount,
    systemMemoryMiB: hardware.systemMemoryMiB,
    isDualGpu: hardware.isDualGpu,
  };
}

function mmprojSizeBytes(model: MarketplaceModel): number {
  if (!model.mmprojFilePath || !model.files?.length) return 0;
  const mmproj = model.files.find(candidate => candidate.path === model.mmprojFilePath);
  return mmproj?.sizeBytes && mmproj.sizeBytes > 0 ? mmproj.sizeBytes : 0;
}

function modelFileSizeMiB(
  model: MarketplaceModel,
  variantFiles?: MarketplaceModelFile[],
): number | undefined {
  const projectorBytes = mmprojSizeBytes(model);
  if (variantFiles?.length) {
    const totalBytes = variantFiles.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0);
    if (totalBytes > 0) return (totalBytes + projectorBytes) / 1024 / 1024;
  }
  const modelFiles = (model.files ?? []).filter(
    candidate => candidate.kind !== 'mmproj' && !isSpeculativeDraftModelFile(candidate.path),
  );
  const file =
    modelFiles.find(candidate => candidate.isRecommended) ??
    modelFiles[0] ??
    model.files?.find(candidate => candidate.isRecommended) ??
    model.files?.[0];
  if (file?.sizeBytes && file.sizeBytes > 0) {
    const shardGroup = file.path.match(/^(.*?)-?\d{5}-of-\d{5}\.gguf$/i)?.[1];
    if (shardGroup) {
      const totalSizeBytes = model.files
        ?.filter(
          candidate => candidate.path.match(/^(.*?)-?\d{5}-of-\d{5}\.gguf$/i)?.[1] === shardGroup,
        )
        .reduce((total, candidate) => total + (candidate.sizeBytes ?? 0), 0);
      if (totalSizeBytes && totalSizeBytes > 0) {
        return (totalSizeBytes + projectorBytes) / 1024 / 1024;
      }
    }
    return (file.sizeBytes + projectorBytes) / 1024 / 1024;
  }
  if (model.parameterCount && model.parameterCount > 0) return model.parameterCount * 512;
  return undefined;
}

function modelRequiredMemory(
  model: MarketplaceModel,
  contextSize: number,
  variantFiles?: MarketplaceModelFile[],
): { vramMiB?: number; systemMiB?: number; fileMiB?: number } {
  const fileMiB = modelFileSizeMiB(model, variantFiles);
  if (!fileMiB) return {};
  const estimate = estimateLlamaCppModelMemory({
    modelSizeBytes: fileMiB * 1024 * 1024,
    contextSize,
    cacheTypeK: LlamaCppKvCacheType.Q8_0,
    cacheTypeV: LlamaCppKvCacheType.Q8_0,
    gpuWeightFraction: 1,
  });
  return estimate
    ? {
        vramMiB: estimate.estimatedVramMiB,
        systemMiB: estimate.estimatedSystemMemoryMiB,
        fileMiB,
      }
    : {};
}

function getMaxSingleGpuVramMiB(hardware: MarketplaceHardwareProfile): number {
  if (hardware.gpus?.length) {
    return Math.max(...hardware.gpus.map(gpu => gpu.totalVramMiB));
  }
  return hardware.gpuCount > 0 ? Math.floor(hardware.totalVramMiB / hardware.gpuCount) : 0;
}

function fitModel(
  model: MarketplaceModel,
  hardware: MarketplaceHardwareProfile | undefined,
  contextSize: number,
  variantFiles?: MarketplaceModelFile[],
  installedLlamaCppBuild?: number,
): { fit: MarketplaceFit; score: number } {
  const required = modelRequiredMemory(model, contextSize, variantFiles);
  const requiredLlamaCppBuild = resolveModelMinLlamaCppBuild(model);
  const requiresRuntimeUpgrade = Boolean(
    requiredLlamaCppBuild &&
    installedLlamaCppBuild &&
    installedLlamaCppBuild < requiredLlamaCppBuild,
  );
  const runtimeMeta = {
    ...(requiredLlamaCppBuild ? { requiredLlamaCppBuild } : {}),
    ...(requiresRuntimeUpgrade ? { requiresRuntimeUpgrade } : {}),
  };

  if (!hardware) {
    return {
      fit: {
        status: 'unknown',
        ...runtimeMeta,
        reason: '检测设备后可给出更准确的适配建议。',
      },
      score: 55,
    };
  }
  // CUDA-only policy: CPU-only inference is retired. Hosts without an NVIDIA CUDA GPU cannot run local inference.
  if (hardware.gpuCount === 0 || hardware.totalVramMiB <= 0) {
    return {
      fit: {
        status: 'unsupported',
        gpuRequired: true,
        estimatedVramMiB: required.vramMiB,
        estimatedSystemMemoryMiB: required.systemMiB,
        ...runtimeMeta,
        reason: '需要 NVIDIA CUDA 显卡才可运行本地推理。',
      },
      score: 0,
    };
  }
  if (!required.vramMiB && !required.systemMiB) {
    return {
      fit: {
        status: 'unknown',
        ...runtimeMeta,
        reason: '目录尚未提供 GGUF 文件大小，暂不猜测是否适配。',
      },
      score: 48,
    };
  }

  // Fit is based on the machine's maximum GPU and system-memory capacity.
  // Current free memory fluctuates with unrelated applications and must not
  // change the catalogue recommendation for the same device.
  const availableVram = hardware.totalVramMiB;
  const availableSystem = hardware.systemMemoryMiB;
  const maxSingleGpuVram = getMaxSingleGpuVramMiB(hardware);

  // Sparse MoE / PLE models can keep attention, KV cache, and hot experts in VRAM
  // while offloading cold experts to system RAM. Dense models stay strictly VRAM-gated.
  if (
    required.vramMiB &&
    required.vramMiB > availableVram &&
    availableVram >= MIN_HYBRID_MOE_VRAM_MIB &&
    isSparseMoeOrPleModel(model)
  ) {
    const safeSystemRamMiB = computeSafeHybridSystemRamMiB(availableSystem);
    const usableVramMiB = Math.floor(availableVram * SINGLE_GPU_HEADROOM_FACTOR);
    const fileMiB = required.fileMiB ?? required.vramMiB;
    const kvAndOverheadMiB = Math.max(0, required.vramMiB - fileMiB);
    const minActiveVramMiB = Math.ceil(
      fileMiB * estimateSparseMoeActiveRatio(model) + kvAndOverheadMiB,
    );
    const requiredMiB = required.vramMiB;
    if (
      safeSystemRamMiB > 0 &&
      minActiveVramMiB <= usableVramMiB &&
      requiredMiB <= availableVram + safeSystemRamMiB
    ) {
      const estimatedVramMiB = Math.min(usableVramMiB, requiredMiB);
      const estimatedRamMiB = Math.max(1, Math.ceil(requiredMiB - estimatedVramMiB));
      const hybridStatus: MarketplaceFit['status'] =
        requiredMiB <= availableVram + safeSystemRamMiB * HYBRID_RAM_COMFORTABLE_FRACTION
          ? 'good'
          : 'limited';
      const hybridDualGpu = Boolean(
        hardware.isDualGpu &&
        maxSingleGpuVram > 0 &&
        estimatedVramMiB > maxSingleGpuVram * SINGLE_GPU_HEADROOM_FACTOR,
      );
      const baseHybridReason =
        hybridStatus === 'good'
          ? '稀疏 MoE 架构支持显存+内存混跑，活跃权重与上下文常驻显存。'
          : '稀疏 MoE 架构需显存+内存混跑且系统内存较紧，建议关闭其他高占用应用。';
      const hybridReason = requiresRuntimeUpgrade
        ? `需升级推理引擎至 b${requiredLlamaCppBuild}+；${baseHybridReason}`
        : baseHybridReason;
      const hybridRatio = (availableVram + safeSystemRamMiB) / requiredMiB;
      const hybridScore =
        hybridStatus === 'good' ? clamp(68 + Math.min(12, (hybridRatio - 1) * 20)) : 62;
      return {
        fit: {
          status: hybridStatus,
          hybridRamOffload: true,
          estimatedVramMiB,
          estimatedRamMiB,
          estimatedSystemMemoryMiB: Math.max(estimatedRamMiB, required.systemMiB ?? 0),
          recommendedContext: contextSize,
          ...(hybridDualGpu ? { requiresDualGpuSplit: true } : {}),
          ...runtimeMeta,
          reason: hybridReason,
        },
        score: hybridScore,
      };
    }
  }

  const requiresDualGpuSplit = Boolean(
    hardware.isDualGpu &&
    required.vramMiB &&
    maxSingleGpuVram > 0 &&
    required.vramMiB > maxSingleGpuVram * SINGLE_GPU_HEADROOM_FACTOR,
  );
  const effectiveVramMiB =
    requiresDualGpuSplit && required.vramMiB
      ? Math.ceil(required.vramMiB * DUAL_GPU_SPLIT_OVERHEAD_FACTOR)
      : required.vramMiB;
  const vramRatio = effectiveVramMiB ? availableVram / effectiveVramMiB : 1;
  const systemRatio =
    required.systemMiB && availableSystem > 0 ? availableSystem / required.systemMiB : 1;
  const ratio = Math.min(vramRatio, systemRatio);
  const status: MarketplaceFit['status'] =
    ratio >= 1.25 ? 'excellent' : ratio >= 1.02 ? 'good' : ratio >= 0.8 ? 'limited' : 'unsupported';
  const baseReason =
    status === 'excellent'
      ? requiresDualGpuSplit
        ? '双 GPU 按层拆分显存充裕，适合直接运行。'
        : '按当前显存与内存容量，适合直接运行。'
      : status === 'good'
        ? requiresDualGpuSplit
          ? '需双 GPU 按层拆分运行，建议使用推荐上下文长度。'
          : '可以运行，建议使用推荐上下文长度。'
        : status === 'limited'
          ? requiresDualGpuSplit
            ? '双 GPU 显存较紧，可能需要降低上下文或选择更小量化。'
            : '可以尝试，可能需要降低上下文或选择更小量化。'
          : '当前显存容量不足，建议选择更小量化。';
  const reason = requiresRuntimeUpgrade
    ? `需升级推理引擎至 b${requiredLlamaCppBuild}+；${baseReason}`
    : baseReason;
  const recommendedContext =
    ratio >= 1.02 ? contextSize : Math.max(4096, Math.floor((contextSize * ratio) / 1024) * 1024);

  return {
    fit: {
      status,
      estimatedVramMiB: effectiveVramMiB,
      estimatedSystemMemoryMiB: required.systemMiB,
      recommendedContext,
      ...(requiresDualGpuSplit ? { requiresDualGpuSplit: true } : {}),
      ...runtimeMeta,
      reason,
    },
    score: clamp(50 + ratio * 40),
  };
}

function taskScore(model: MarketplaceModel, task: MarketplaceTaskFilter): number {
  const capabilities = model.capabilities?.length ? model.capabilities : [model.capability];
  if (task === 'all') return capabilities.length ? 76 : 54;
  return capabilities.includes(task as MarketplaceModel['capability'])
    ? 96
    : model.tags.some(tag => tag.toLowerCase() === task)
      ? 72
      : 42;
}

function confidence(model: MarketplaceModel): MarketplaceScore['confidence'] {
  const evidenceCount = model.evidence?.length ?? 0;
  const hasFileHash = Boolean(model.files?.some(file => file.sha256));
  if (model.runtime?.status === 'verified' && evidenceCount >= 3 && hasFileHash) return 'A';
  if (evidenceCount >= 2 || hasFileHash) return 'B';
  if (evidenceCount >= 1) return 'C';
  return 'D';
}

function runtimeScore(model: MarketplaceModel, requiresRuntimeUpgrade?: boolean): number {
  let base = 35;
  if (model.runtime?.status === 'verified') base = 96;
  else if (model.runtime?.status === 'documented' && model.runtime.sha256Verified) base = 72;
  else if (model.runtime?.status === 'candidate' && model.runtime.ggufFilesVerified) base = 62;
  else if (model.runtime?.status === 'unsupported') base = 0;
  return requiresRuntimeUpgrade ? Math.min(base, 25) : base;
}

export function scoreMarketplaceModel(
  model: MarketplaceModel,
  context: MarketplaceScoringContext = {},
): { score: MarketplaceScore; fit: MarketplaceFit } {
  const taskQuality = taskScore(model, context.task ?? 'all');
  const fitResult = fitModel(
    model,
    context.hardware,
    context.contextSize ?? LLAMACPP_AGENT_MIN_CONTEXT_WINDOW,
    context.variantFiles,
    context.installedLlamaCppBuild,
  );
  const runtimeCompatibility = clamp(runtimeScore(model, fitResult.fit.requiresRuntimeUpgrade));
  const trust = clamp(
    model.trustScore ??
      (model.licenseStatus === 'permissive' ? 78 : model.licenseStatus === 'restricted' ? 58 : 45),
  );
  const community = clamp(
    model.communityScore ??
      (model.downloads ? 50 + Math.min(45, Math.log10(model.downloads + 1) * 12) : 44),
  );
  const value = clamp(
    taskQuality * 0.35 +
      fitResult.score * 0.3 +
      runtimeCompatibility * 0.15 +
      trust * 0.1 +
      community * 0.1,
  );
  const stars = Math.round((value / 20) * 2) / 2;
  const reasons = [
    context.task && context.task !== 'all'
      ? taskQuality >= 80
        ? `适合${context.task}任务`
        : '任务匹配度有限'
      : '综合任务表现',
    fitResult.fit.reason ?? '设备适配信息待补充',
    model.runtime?.status === 'verified'
      ? '端侧加载与最小推理探针已通过'
      : model.runtime?.status === 'documented'
        ? '文件已校验，模型卡声明支持本地运行，仍待端侧探针'
        : '文件已校验，运行兼容性仍待端侧探针',
  ];
  return {
    fit: fitResult.fit,
    score: {
      stars,
      value: Math.round(value * 10) / 10,
      confidence: confidence(model),
      taskQuality: Math.round(taskQuality),
      deviceFit: Math.round(fitResult.score),
      runtimeCompatibility: Math.round(runtimeCompatibility),
      trust: Math.round(trust),
      community: Math.round(community),
      reasons,
      scoreVersion: MARKETPLACE_SCORE_VERSION,
    },
  };
}

export function withMarketplaceScore(
  model: MarketplaceModel,
  context: MarketplaceScoringContext = {},
): MarketplaceModel {
  const result = scoreMarketplaceModel(model, context);
  return { ...model, score: result.score, fit: result.fit };
}

export function matchesMarketplaceFitFilter(
  status: MarketplaceFit['status'] | undefined,
  fit: MarketplaceSearchParams['fit'],
): boolean {
  const resolved = status ?? 'unknown';
  switch (fit) {
    case 'recommended':
      return resolved === 'excellent' || resolved === 'good' || resolved === 'limited';
    case 'excellent':
      return resolved === 'excellent';
    case 'compatible':
      return (
        resolved === 'excellent' ||
        resolved === 'good' ||
        resolved === 'limited' ||
        resolved === 'unknown'
      );
    case 'unsupported':
      return false;
    case 'all':
    default:
      return true;
  }
}

export function rankMarketplaceModelForCatalog(
  model: MarketplaceModel,
  context: MarketplaceScoringContext = {},
): number {
  const scored = scoreMarketplaceModel(model, context);
  const sizeMiB = modelFileSizeMiB(model);
  const sizeGiB = sizeMiB ? sizeMiB / 1024 : 0;
  // Infer approximate parameter scale when parameterCount is null so flagship repos are not demoted.
  const effectiveParams =
    model.parameterCount && model.parameterCount > 0
      ? model.parameterCount
      : sizeGiB > 0
        ? sizeGiB * 1.6
        : 0;

  let rank = scored.score.value;

  const vramGiB =
    context.hardware && context.hardware.gpuCount > 0 ? context.hardware.totalVramMiB / 1024 : 0;
  if (vramGiB > 0) {
    if (scored.fit.hybridRamOffload) {
      rank += scored.fit.status === 'good' ? 80 : 55;
    } else if (scored.fit.status === 'excellent') rank += 220;
    else if (scored.fit.status === 'good') rank += 185;
    else if (scored.fit.status === 'limited') rank += 90;
    else if (scored.fit.status === 'unknown') rank += 40;
    else rank -= 500;

    if (vramGiB >= 24) {
      if (effectiveParams >= 12 && effectiveParams <= 45) rank += 180;
      else if (effectiveParams >= 7 && effectiveParams < 12) rank += 100;
      else if (effectiveParams > 45 && scored.fit.status !== 'unsupported') rank += 150;
      else if (effectiveParams >= 4) rank += 45;
      else rank += 10;
    } else if (vramGiB >= 12) {
      if (effectiveParams >= 7 && effectiveParams <= 18) rank += 180;
      else if (effectiveParams >= 4 && effectiveParams < 7) rank += 110;
      else if (effectiveParams > 18 && scored.fit.status !== 'unsupported') rank += 120;
      else rank += 25;
    } else {
      if (effectiveParams >= 3 && effectiveParams <= 9) rank += 180;
      else if (effectiveParams > 0 && effectiveParams < 3) rank += 70;
    }
  } else {
    if (effectiveParams >= 7 && effectiveParams <= 36) rank += 150;
    else if (effectiveParams >= 4 && effectiveParams < 7) rank += 90;
    else if (effectiveParams > 36 && effectiveParams <= 72) rank += 80;
    else if (effectiveParams > 0) rank += 15;
  }

  if (model.isFeatured) {
    const featuredPriority = Math.max(0, 40 - (model.featuredRank ?? 20));
    rank += 120 + featuredPriority;
  }
  if (model.runtime?.status === 'verified') rank += 40;
  else if (model.runtime?.status === 'documented') rank += 20;
  if (model.runtime?.toolCalling === 'documented') rank += 25;
  if (model.metadataStatus === 'verified') rank += 20;
  if (model.mmprojFilePath || model.capabilities?.includes('vision')) rank += 10;

  if (OBSOLETE_PUBLISHER_PATTERN.test(model.repoId)) rank -= 300;
  if (model.parameterCount && model.parameterCount >= 12 && sizeGiB > 0 && sizeGiB < 2.5) {
    rank -= 400;
  }

  return rank;
}

export type MarketplaceHardwareSummaryParts = {
  gpuCount: number;
  totalVramGiB: number;
  gpuNames: string[];
  gpus: MarketplaceHardwareGpu[];
  systemMemoryGiB: number | null;
};

export function formatMarketplaceHardwareSummaryParts(
  hardware?: MarketplaceHardwareProfile,
): MarketplaceHardwareSummaryParts {
  if (!hardware) {
    return {
      gpuCount: 0,
      totalVramGiB: 0,
      gpuNames: [],
      gpus: [],
      systemMemoryGiB: null,
    };
  }
  const gpuNames = [
    ...new Set(
      hardware.gpuNames.map(name => name.replace(/^NVIDIA\s+/i, '').trim()).filter(Boolean),
    ),
  ];
  return {
    gpuCount: hardware.gpuCount,
    totalVramGiB: Math.round(hardware.totalVramMiB / 1024),
    gpuNames,
    gpus: (hardware.gpus ?? []).map(gpu => ({
      ...gpu,
      name: gpu.name.replace(/^NVIDIA\s+/i, '').trim() || gpu.name,
    })),
    systemMemoryGiB: hardware.systemMemoryMiB ? Math.round(hardware.systemMemoryMiB / 1024) : null,
  };
}
