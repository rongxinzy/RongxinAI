import { describe, expect, it } from 'vitest';

import type { NvidiaSmiSnapshot, SystemMemorySnapshot } from '../hardware';
import { LLAMACPP_AGENT_MIN_CONTEXT_WINDOW } from '../llamacpp/agentEligibility';
import {
  createMarketplaceHardwareProfile,
  formatMarketplaceHardwareSummaryParts,
  isSparseMoeOrPleModel,
  parseLlamaCppBuildNumber,
  rankMarketplaceModelForCatalog,
  scoreMarketplaceModel,
} from './scoring';
import type { MarketplaceModel } from './types';

const model: MarketplaceModel = {
  source: 'modelscope-gguf',
  id: 'demo/Qwen-7B-GGUF',
  repoId: 'demo/Qwen-7B-GGUF',
  name: 'Qwen 7B',
  description: '',
  tags: ['chat'],
  sizes: ['desktop'],
  recommendedTag: 'Q4_K_M',
  capability: 'chat',
  parameterCount: 7,
  filePath: 'qwen-7b-q4_k_m.gguf',
  installed: false,
  files: [
    { path: 'qwen-7b-q4_k_m.gguf', sizeBytes: 4 * 1024 ** 3, sha256: 'abc', isRecommended: true },
  ],
  evidence: [{ source: 'ModelScope', kind: 'modelscope', label: 'files', confidence: 'A' }],
};

const gpuSnapshot: NvidiaSmiSnapshot = {
  source: 'nvidia-smi',
  available: true,
  checkedAt: new Date().toISOString(),
  gpus: [
    { index: 0, name: 'RTX 4060', memoryTotalMiB: 8192, memoryFreeMiB: 7000 },
    { index: 1, name: 'RTX 4060', memoryTotalMiB: 8192, memoryFreeMiB: 7000 },
  ],
};

const dual4090MSnapshot: NvidiaSmiSnapshot = {
  source: 'nvidia-smi',
  available: true,
  checkedAt: new Date().toISOString(),
  gpus: [
    {
      index: 0,
      name: 'NVIDIA GeForce RTX 4090 Laptop GPU',
      memoryTotalMiB: 16384,
      memoryFreeMiB: 15200,
    },
    {
      index: 1,
      name: 'NVIDIA GeForce RTX 4090 Laptop GPU',
      memoryTotalMiB: 16384,
      memoryFreeMiB: 15800,
    },
  ],
};

const memorySnapshot: SystemMemorySnapshot = {
  source: 'system',
  available: true,
  checkedAt: new Date().toISOString(),
  totalMemoryMiB: 65536,
  freeMemoryMiB: 48000,
};

describe('marketplace device scoring', () => {
  it('recognizes a dual 4060 / 64GB profile', () => {
    const profile = createMarketplaceHardwareProfile(gpuSnapshot, memorySnapshot);
    expect(profile?.isDualGpu).toBe(true);
    expect(profile?.totalVramMiB).toBe(16384);
    expect(profile?.systemMemoryMiB).toBe(65536);
    expect(profile?.gpus).toHaveLength(2);
  });

  it('recognizes a dual RTX 4090M (2x16GB = 32GB VRAM) profile with per-GPU details', () => {
    const profile = createMarketplaceHardwareProfile(dual4090MSnapshot, memorySnapshot);
    expect(profile?.isDualGpu).toBe(true);
    expect(profile?.gpuCount).toBe(2);
    expect(profile?.totalVramMiB).toBe(32768);
    expect(profile?.gpus).toEqual([
      {
        index: 0,
        name: 'NVIDIA GeForce RTX 4090 Laptop GPU',
        totalVramMiB: 16384,
        freeVramMiB: 15200,
      },
      {
        index: 1,
        name: 'NVIDIA GeForce RTX 4090 Laptop GPU',
        totalVramMiB: 16384,
        freeVramMiB: 15800,
      },
    ]);

    const parts = formatMarketplaceHardwareSummaryParts(profile);
    expect(parts.gpuCount).toBe(2);
    expect(parts.totalVramGiB).toBe(32);
    expect(parts.gpuNames).toEqual(['GeForce RTX 4090 Laptop GPU']);
    expect(parts.gpus).toHaveLength(2);
  });

  it('formats hardware capacity separately from current free memory', () => {
    const profile = createMarketplaceHardwareProfile(gpuSnapshot, memorySnapshot);
    expect(formatMarketplaceHardwareSummaryParts(profile)).toEqual({
      gpuCount: 2,
      totalVramGiB: 16,
      gpuNames: ['RTX 4060'],
      gpus: [
        { index: 0, name: 'RTX 4060', totalVramMiB: 8192, freeVramMiB: 7000 },
        { index: 1, name: 'RTX 4060', totalVramMiB: 8192, freeVramMiB: 7000 },
      ],
      systemMemoryGiB: 64,
    });
  });

  it('does not render an unavailable GPU probe as zero capacity', () => {
    const profile = createMarketplaceHardwareProfile(
      { source: 'nvidia-smi', available: false, checkedAt: new Date().toISOString(), gpus: [] },
      memorySnapshot,
    );
    expect(formatMarketplaceHardwareSummaryParts(profile)).toEqual({
      gpuCount: 0,
      totalVramGiB: 0,
      gpuNames: [],
      gpus: [],
      systemMemoryGiB: 64,
    });
  });

  it('marks hosts without an NVIDIA CUDA GPU as unsupported (CUDA-only policy)', () => {
    const profile = createMarketplaceHardwareProfile(
      { source: 'nvidia-smi', available: false, checkedAt: new Date().toISOString(), gpus: [] },
      memorySnapshot,
    );
    const result = scoreMarketplaceModel(model, { hardware: profile, task: 'chat' });
    expect(result.fit.status).toBe('unsupported');
    expect(result.fit.gpuRequired).toBe(true);
    expect(result.fit.reason).toContain('NVIDIA CUDA');
  });

  it('evaluates dual RTX 4090M (2x16GB) single-GPU vs dual-GPU split boundaries at 32K context', () => {
    const profile = createMarketplaceHardwareProfile(dual4090MSnapshot, memorySnapshot);

    // 8GB model fits on a single 16GB GPU with 32K agent context
    const singleGpuModel: MarketplaceModel = {
      ...model,
      repoId: 'openbmb/MiniCPM5-15B-A2.5B-GGUF',
      name: 'MiniCPM5-15B-A2.5B',
      parameterCount: 15,
      files: [
        {
          path: 'minicpm5-q4_k_m.gguf',
          sizeBytes: 9 * 1024 ** 3,
          sha256: 'abc',
          isRecommended: true,
        },
      ],
    };
    const singleResult = scoreMarketplaceModel(singleGpuModel, {
      hardware: profile,
      installedLlamaCppBuild: 12977,
    });
    expect(singleResult.fit.status).toBe('excellent');
    expect(singleResult.fit.requiresDualGpuSplit).toBeUndefined();
    expect(singleResult.fit.recommendedContext).toBe(LLAMACPP_AGENT_MIN_CONTEXT_WINDOW);

    // 20GB model exceeds a single 16GB GPU -> triggers dual-GPU split across both 4090Ms
    const dualGpuModel: MarketplaceModel = {
      ...model,
      repoId: 'unsloth/Qwen4-35B-A3B-GGUF',
      name: 'Qwen4-35B-A3B',
      parameterCount: 35,
      minLlamaCppBuild: 12969,
      files: [
        {
          path: 'qwen4-35b-a3b-Q4_K_M.gguf',
          sizeBytes: 20 * 1024 ** 3,
          sha256: 'abc',
          isRecommended: true,
        },
      ],
    };
    const dualResult = scoreMarketplaceModel(dualGpuModel, {
      hardware: profile,
      installedLlamaCppBuild: 12977,
    });
    expect(['excellent', 'good']).toContain(dualResult.fit.status);
    expect(dualResult.fit.requiresDualGpuSplit).toBe(true);
    expect(dualResult.fit.requiresRuntimeUpgrade).toBeUndefined();
    expect(dualResult.fit.recommendedContext).toBe(LLAMACPP_AGENT_MIN_CONTEXT_WINDOW);

    // 45GB model exceeds total 32GB VRAM -> unsupported
    const oversizedModel: MarketplaceModel = {
      ...model,
      repoId: 'org/Huge-70B-GGUF',
      parameterCount: 70,
      files: [
        {
          path: 'huge-70b-Q4_K_M.gguf',
          sizeBytes: 45 * 1024 ** 3,
          sha256: 'abc',
          isRecommended: true,
        },
      ],
    };
    const oversizedResult = scoreMarketplaceModel(oversizedModel, { hardware: profile });
    expect(oversizedResult.fit.status).toBe('unsupported');
  });

  it('flags models requiring a newer runtime build via minLlamaCppBuild', () => {
    const profile = createMarketplaceHardwareProfile(dual4090MSnapshot, memorySnapshot);
    expect(parseLlamaCppBuildNumber('b12977-cuda-12.4')).toBe(12977);
    expect(parseLlamaCppBuildNumber('b9244')).toBe(9244);

    const qwen4: MarketplaceModel = {
      ...model,
      repoId: 'unsloth/Qwen4-35B-A3B-GGUF',
      name: 'Qwen4-35B-A3B',
      minLlamaCppBuild: 12969,
      files: [
        {
          path: 'qwen4-35b-a3b-Q4_K_M.gguf',
          sizeBytes: 20 * 1024 ** 3,
          sha256: 'abc',
          isRecommended: true,
        },
      ],
    };
    const oldRuntime = scoreMarketplaceModel(qwen4, {
      hardware: profile,
      installedLlamaCppBuild: 9244,
    });
    expect(oldRuntime.fit.requiresRuntimeUpgrade).toBe(true);
    expect(oldRuntime.fit.requiredLlamaCppBuild).toBe(12969);
    expect(oldRuntime.score.runtimeCompatibility).toBeLessThanOrEqual(25);

    const newRuntime = scoreMarketplaceModel(qwen4, {
      hardware: profile,
      installedLlamaCppBuild: 12977,
    });
    expect(newRuntime.fit.requiresRuntimeUpgrade).toBeUndefined();
    expect(newRuntime.fit.requiredLlamaCppBuild).toBe(12969);
  });

  it('recalculates fit dynamically when scoring an alternate quantization variant', () => {
    const profile = createMarketplaceHardwareProfile(dual4090MSnapshot, memorySnapshot);
    const q4File = {
      path: 'model-Q4_K_M.gguf',
      sizeBytes: 18 * 1024 ** 3,
      sha256: 'a'.repeat(64),
      isRecommended: true,
    };
    const fp16File = {
      path: 'model-BF16.gguf',
      sizeBytes: 50 * 1024 ** 3,
      sha256: 'b'.repeat(64),
    };
    const multiQuantModel: MarketplaceModel = { ...model, files: [q4File, fp16File] };

    const q4Fit = scoreMarketplaceModel(multiQuantModel, {
      hardware: profile,
      variantFiles: [q4File],
    }).fit;
    const fp16Fit = scoreMarketplaceModel(multiQuantModel, {
      hardware: profile,
      variantFiles: [fp16File],
    }).fit;

    expect(['excellent', 'good']).toContain(q4Fit.status);
    expect(fp16Fit.status).toBe('unsupported');
  });

  it('ranks flagship 15B-35B and NULL-param models above 0.5B toys on dual RTX 4090M', () => {
    const profile = createMarketplaceHardwareProfile(dual4090MSnapshot, memorySnapshot);
    const tiny05B: MarketplaceModel = {
      ...model,
      id: 'Qwen/Qwen3-0.6B-GGUF',
      repoId: 'Qwen/Qwen3-0.6B-GGUF',
      name: 'Qwen3-0.6B',
      parameterCount: 0.6,
      files: [{ path: 'qwen3-0.6b-Q4_K_M.gguf', sizeBytes: 0.45 * 1024 ** 3, isRecommended: true }],
    };
    const flagship35B: MarketplaceModel = {
      ...model,
      id: 'unsloth/Qwen4-35B-A3B-GGUF',
      repoId: 'unsloth/Qwen4-35B-A3B-GGUF',
      name: 'Qwen4-35B-A3B',
      parameterCount: 35,
      isFeatured: true,
      featuredRank: 1,
      files: [{ path: 'qwen4-35b-Q4_K_M.gguf', sizeBytes: 20 * 1024 ** 3, isRecommended: true }],
    };
    const nullParamGlm: MarketplaceModel = {
      ...model,
      id: 'unsloth/GLM-4.7-Flash-GGUF',
      repoId: 'unsloth/GLM-4.7-Flash-GGUF',
      name: 'GLM-4.7-Flash',
      parameterCount: undefined,
      files: [
        { path: 'glm-4.7-flash-Q4_K_M.gguf', sizeBytes: 17 * 1024 ** 3, isRecommended: true },
      ],
    };

    const rankTiny = rankMarketplaceModelForCatalog(tiny05B, { hardware: profile });
    const rankFlagship = rankMarketplaceModelForCatalog(flagship35B, { hardware: profile });
    const rankNullParam = rankMarketplaceModelForCatalog(nullParamGlm, { hardware: profile });

    expect(rankFlagship).toBeGreaterThan(rankTiny);
    expect(rankNullParam).toBeGreaterThan(rankTiny);
  });

  it('sums split GGUF shards before deciding fit', () => {
    const profile = createMarketplaceHardwareProfile(dual4090MSnapshot, memorySnapshot);
    const splitModel: MarketplaceModel = {
      ...model,
      files: Array.from({ length: 5 }, (_, index) => ({
        path: `glm-0000${index + 1}-of-00005.gguf`,
        sizeBytes: Math.round((169.2 * 1024 ** 3) / 5),
        isRecommended: index === 0,
      })),
    };
    const result = scoreMarketplaceModel(splitModel, { hardware: profile });
    expect(result.fit.status).toBe('unsupported');
  });

  it('provides evidence-backed stars and fit status', () => {
    const profile = createMarketplaceHardwareProfile(gpuSnapshot, memorySnapshot);
    const result = scoreMarketplaceModel(model, { hardware: profile, task: 'chat' });
    expect(result.score.stars).toBeGreaterThanOrEqual(3.5);
    expect(result.score.confidence).toBe('B');
    expect(['excellent', 'good', 'limited']).toContain(result.fit.status);
  });

  it('uses maximum GPU and system-memory capacity instead of current free memory', () => {
    const constrainedSnapshot: NvidiaSmiSnapshot = {
      ...gpuSnapshot,
      gpus: gpuSnapshot.gpus.map(gpu => ({ ...gpu, memoryFreeMiB: 1_024 })),
    };
    const constrainedMemory: SystemMemorySnapshot = {
      ...memorySnapshot,
      freeMemoryMiB: 2_048,
    };
    const profile = createMarketplaceHardwareProfile(constrainedSnapshot, constrainedMemory);
    const result = scoreMarketplaceModel(model, { hardware: profile, task: 'chat' });

    expect(result.fit.status).toBe('excellent');
  });

  it('does not guess fit when catalog file size is unknown', () => {
    const profile = createMarketplaceHardwareProfile(gpuSnapshot, memorySnapshot);
    const result = scoreMarketplaceModel(
      { ...model, files: [], filePath: undefined, parameterCount: undefined },
      { hardware: profile },
    );
    expect(result.fit.status).toBe('unknown');
  });

  it('detects sparse MoE / PLE models while keeping dense and distilled models strictly VRAM-gated', () => {
    expect(
      isSparseMoeOrPleModel({
        ...model,
        repoId: 'org/Custom-80B-GGUF',
        name: 'Custom-80B',
        parameterCount: 80,
        activeParams: 4,
      }),
    ).toBe(true);
    expect(
      isSparseMoeOrPleModel({
        ...model,
        repoId: 'org/Dense-70B-GGUF',
        name: 'Dense-70B',
        parameterCount: 70,
        activeParams: 70,
      }),
    ).toBe(false);
    expect(
      isSparseMoeOrPleModel({
        ...model,
        repoId: 'unsloth/Qwen4-35B-A3B-GGUF',
        name: 'Qwen4-35B-A3B',
      }),
    ).toBe(true);
    expect(
      isSparseMoeOrPleModel({
        ...model,
        repoId: 'unsloth/gemma-4-26B-A4B-it-GGUF',
        name: 'gemma-4-26B-A4B-it',
      }),
    ).toBe(true);
    expect(
      isSparseMoeOrPleModel({
        ...model,
        repoId: 'unsloth/GLM-4.7-Flash-GGUF',
        name: 'GLM-4.7-Flash',
      }),
    ).toBe(true);
    expect(
      isSparseMoeOrPleModel({
        ...model,
        repoId: 'unsloth/DeepSeek-R1-Distill-Llama-70B-GGUF',
        name: 'DeepSeek-R1-Distill-Llama-70B',
      }),
    ).toBe(false);
    expect(
      isSparseMoeOrPleModel({
        ...model,
        repoId: 'deepseek-ai/DeepSeek-R1-GGUF',
        name: 'DeepSeek-R1',
      }),
    ).toBe(true);
  });

  it('scores AGC2F dual RTX 4090M (32GB VRAM + 64GB RAM) hybrid VRAM+RAM MoE vs dense VRAM gating', () => {
    const agc2fProfile = createMarketplaceHardwareProfile(dual4090MSnapshot, memorySnapshot);
    const lowRamProfile = createMarketplaceHardwareProfile(dual4090MSnapshot, {
      ...memorySnapshot,
      totalMemoryMiB: 16384,
      freeMemoryMiB: 12000,
    });

    // 70B Dense (42 GiB) on 32 GB VRAM + 64 GB RAM -> MUST stay unsupported (no 2-4 tok/s trap)
    const dense70B: MarketplaceModel = {
      ...model,
      id: 'meta-llama/Llama-3.3-70B-Instruct-GGUF',
      repoId: 'meta-llama/Llama-3.3-70B-Instruct-GGUF',
      name: 'Llama-3.3-70B-Instruct',
      parameterCount: 70,
      files: [
        {
          path: 'llama-3.3-70b-Q4_K_M.gguf',
          sizeBytes: 42 * 1024 ** 3,
          sha256: 'abc',
          isRecommended: true,
        },
      ],
    };
    const denseFit = scoreMarketplaceModel(dense70B, { hardware: agc2fProfile }).fit;
    expect(denseFit.status).toBe('unsupported');
    expect(denseFit.hybridRamOffload).toBeFalsy();

    // 80B-120B Sparse MoE (48 GiB, A3B/A4B) on 32 GB VRAM + 64 GB RAM -> runnable hybrid offload
    const sparseMoe80B: MarketplaceModel = {
      ...model,
      id: 'unsloth/Qwen3-Next-80B-A3B-Instruct-GGUF',
      repoId: 'unsloth/Qwen3-Next-80B-A3B-Instruct-GGUF',
      name: 'Qwen3-Next-80B-A3B-Instruct',
      parameterCount: 80,
      activeParams: 3,
      tags: ['chat', 'moe'],
      files: [
        {
          path: 'qwen3-next-80b-a3b-Q4_K_M.gguf',
          sizeBytes: 48 * 1024 ** 3,
          sha256: 'abc',
          isRecommended: true,
        },
      ],
    };
    const hybridFit = scoreMarketplaceModel(sparseMoe80B, { hardware: agc2fProfile }).fit;
    expect(['good', 'limited']).toContain(hybridFit.status);
    expect(hybridFit.hybridRamOffload).toBe(true);
    expect(hybridFit.estimatedVramMiB).toBeGreaterThan(0);
    expect(hybridFit.estimatedVramMiB).toBeLessThanOrEqual(32768);
    expect(hybridFit.estimatedRamMiB).toBeGreaterThan(0);

    // Same 48 GiB Sparse MoE on 32 GB VRAM + 16 GB RAM -> unsupported (insufficient host RAM)
    const lowRamFit = scoreMarketplaceModel(sparseMoe80B, { hardware: lowRamProfile }).fit;
    expect(lowRamFit.status).toBe('unsupported');
    expect(lowRamFit.hybridRamOffload).toBeFalsy();

    // Qwen4-35B-A3B (24.7 GB Q4) on 32 GB VRAM + 64 GB RAM -> fits cleanly in VRAM without hybrid offload
    const qwen4InVram: MarketplaceModel = {
      ...model,
      id: 'unsloth/Qwen4-35B-A3B-GGUF',
      repoId: 'unsloth/Qwen4-35B-A3B-GGUF',
      name: 'Qwen4-35B-A3B',
      parameterCount: 35,
      activeParams: 3,
      minLlamaCppBuild: 12969,
      files: [
        {
          path: 'Qwen4-35B-A3B-Q4_K_M.gguf',
          sizeBytes: Math.round(24.7 * 1e9),
          sha256: 'abc',
          isRecommended: true,
        },
      ],
    };
    const qwen4Fit = scoreMarketplaceModel(qwen4InVram, {
      hardware: agc2fProfile,
      installedLlamaCppBuild: 12977,
    }).fit;
    expect(['excellent', 'good']).toContain(qwen4Fit.status);
    expect(qwen4Fit.hybridRamOffload).toBeFalsy();

    // Catalog ranking: 100%-in-VRAM > hybrid-runnable MoE > unsupported Dense
    const rankInVram = rankMarketplaceModelForCatalog(qwen4InVram, {
      hardware: agc2fProfile,
      installedLlamaCppBuild: 12977,
    });
    const rankHybrid = rankMarketplaceModelForCatalog(sparseMoe80B, {
      hardware: agc2fProfile,
      installedLlamaCppBuild: 12977,
    });
    const rankUnsupported = rankMarketplaceModelForCatalog(dense70B, {
      hardware: agc2fProfile,
      installedLlamaCppBuild: 12977,
    });
    expect(rankInVram).toBeGreaterThan(rankHybrid);
    expect(rankHybrid).toBeGreaterThan(rankUnsupported);
  });
});
