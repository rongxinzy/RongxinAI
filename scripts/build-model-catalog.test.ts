import { describe, expect, test } from 'vitest';
import catalogBuilder from './build-model-catalog.cjs';

const VALID_REV = 'a'.repeat(40);
const VALID_SHA = 'b'.repeat(64);

function makeFile(
  filePath: string,
  sizeBytes = 4_000_000_000,
  overrides: Record<string, unknown> = {},
) {
  return {
    path: filePath,
    sizeBytes,
    revision: VALID_REV,
    sha256: VALID_SHA,
    ...overrides,
  };
}

function makeModel(
  repoId: string,
  files: Record<string, unknown>[],
  overrides: Record<string, unknown> = {},
) {
  return {
    source: 'modelscope-gguf',
    id: repoId,
    repoId,
    name: repoId.split('/').at(-1) ?? repoId,
    description: '',
    tags: ['chat'],
    sizes: ['workstation'],
    recommendedTag: 'GGUF',
    capability: 'chat',
    installed: false,
    metadataStatus: 'verified',
    files,
    ...overrides,
  };
}

describe('build-model-catalog ingestion helpers', () => {
  test('filters out speculative draft heads (eagle3, dspark, mtp, dflash) and re-picks real recommended file', () => {
    expect(catalogBuilder.isSpeculativeDraftFile('eagle3-gpt-oss-20b-Q8_0.gguf')).toBe(true);
    expect(catalogBuilder.isSpeculativeDraftFile('MiniCPM-V-DSpark-Q8_0.gguf')).toBe(true);
    expect(catalogBuilder.isSpeculativeDraftFile('model-mtp-head-F16.gguf')).toBe(true);
    expect(catalogBuilder.isSpeculativeDraftFile('model-dflash2-Q8_0.gguf')).toBe(true);
    expect(catalogBuilder.isSpeculativeDraftFile('gpt-oss-20b-MXFP4.gguf')).toBe(false);

    // Draft-only repo is dropped entirely
    const dsparkRepo = makeModel('openbmb/MiniCPM-V-4.7-35B-A3B-DSpark-gguf', [
      makeFile('MiniCPM-V-DSpark-Q8_0.gguf', 500_000_000, { isRecommended: true }),
    ]);
    expect(catalogBuilder.sanitizeCatalogModel(dsparkRepo)).toBeNull();

    // Mixed repo strips eagle3 draft head and recommends real MXFP4 weights
    const gptOss = makeModel('ggml-org/gpt-oss-20b-GGUF', [
      makeFile('eagle3-gpt-oss-20b-Q8_0.gguf', 860_000_000, { isRecommended: true }),
      makeFile('gpt-oss-20b-MXFP4.gguf', 11_280_000_000),
    ]);
    const cleaned = catalogBuilder.sanitizeCatalogModel(gptOss);
    expect(cleaned).not.toBeNull();
    expect(cleaned.files).toHaveLength(1);
    expect(cleaned.filePath).toBe('gpt-oss-20b-MXFP4.gguf');
    expect(cleaned.files[0].isRecommended).toBe(true);
    expect(cleaned.recommendedTag).toBe('MXFP4');
  });

  test('filters obsolete TheBloke and legacy 2023 repos', () => {
    expect(catalogBuilder.isObsoleteCatalogRepo('TheBloke/Llama-2-7B-Chat-GGUF')).toBe(true);
    expect(catalogBuilder.isObsoleteCatalogRepo('someone/Mistral-7B-v0.1-GGUF')).toBe(true);
    expect(catalogBuilder.isObsoleteCatalogRepo('someone/phi-2-GGUF')).toBe(true);
    expect(catalogBuilder.isObsoleteCatalogRepo('unsloth/Qwen4-35B-A3B-GGUF')).toBe(false);

    const legacy = makeModel('TheBloke/Llama-2-7B-GGUF', [
      makeFile('llama-2-7b.Q4_K_M.gguf', 4_000_000_000, { isRecommended: true }),
    ]);
    expect(catalogBuilder.sanitizeCatalogModel(legacy)).toBeNull();

    // Third-party strata-engine repos are excluded (Strata retirement #1477)
    expect(catalogBuilder.isObsoleteCatalogRepo('strata-engine/Qwen4-35B-A3B-Strata')).toBe(true);
    const strataRepo = makeModel('strata-engine/Qwen4-35B-A3B-Strata', [
      makeFile('Qwen4-35B-A3B-PLE-Q8_0.gguf', 21_800_000_000, { isRecommended: true }),
    ]);
    expect(catalogBuilder.sanitizeCatalogModel(strataRepo)).toBeNull();
  });

  test('repairs anomalously tiny upstream parameterCount (< 0.5) when repo name specifies >= 10B', () => {
    const gemma = makeModel(
      'unsloth/gemma-4-26B-A4B-it-GGUF',
      [makeFile('gemma-4-26B-A4B-it-UD-Q4_K_XL.gguf', 16_500_000_000)],
      { parameterCount: 0.4197, sizes: ['small'] },
    );
    const cleanedGemma = catalogBuilder.sanitizeCatalogModel(gemma);
    expect(cleanedGemma?.parameterCount).toBe(26);
    expect(cleanedGemma?.sizes).toEqual(['workstation']);

    const qwen4 = makeModel(
      'lmstudio-community/Qwen4-35B-A3B-GGUF',
      [makeFile('Qwen4-35B-A3B-Q4_K_M.gguf', 20_000_000_000)],
      { parameterCount: 0.4465, sizes: ['small'] },
    );
    const cleanedQwen4 = catalogBuilder.sanitizeCatalogModel(qwen4);
    expect(cleanedQwen4?.parameterCount).toBe(35);
    expect(cleanedQwen4?.sizes).toEqual(['large']);

    const gptOss = makeModel(
      'ggml-org/gpt-oss-20b-GGUF',
      [makeFile('gpt-oss-20b-MXFP4.gguf', 12_100_000_000)],
      { parameterCount: 1.6e-8, sizes: ['small'] },
    );
    const cleanedGptOss = catalogBuilder.sanitizeCatalogModel(gptOss);
    expect(cleanedGptOss?.parameterCount).toBe(20);
    expect(cleanedGptOss?.sizes).toEqual(['workstation']);

    // Genuine small models (< 10B) keep their real tiny parameterCount
    const tiny = makeModel(
      'Qwen/Qwen2-0.5B-Instruct-GGUF',
      [makeFile('qwen2-0.5b-Q4_K_M.gguf', 400_000_000)],
      { parameterCount: 0.494, sizes: ['small'] },
    );
    const cleanedTiny = catalogBuilder.sanitizeCatalogModel(tiny);
    expect(cleanedTiny?.parameterCount).toBe(0.494);
    expect(cleanedTiny?.sizes).toEqual(['small']);
  });

  test('preserves split-GGUF shards and computes total size across all parts', () => {
    const sharded = makeModel('unsloth/Qwen4-35B-A3B-GGUF', [
      makeFile('Q4_K_M/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf', 7_000_000_000),
      makeFile('Q4_K_M/Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf', 7_000_000_000),
      makeFile('Q4_K_M/Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf', 6_500_000_000),
    ]);
    const cleaned = catalogBuilder.sanitizeCatalogModel(sharded);
    expect(cleaned).not.toBeNull();
    expect(cleaned.files).toHaveLength(3);
    expect(cleaned.filePath).toBe('Q4_K_M/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf');
    expect(catalogBuilder.computeVariantTotalSizeBytes(cleaned.files, cleaned.filePath)).toBe(
      20_500_000_000,
    );
    expect(cleaned.minLlamaCppBuild).toBe(12969);
    expect(cleaned.isFeatured).toBe(true);
  });

  test('indexes companion mmproj files and tags vision capability', () => {
    const vision = makeModel('openbmb/MiniCPM-V-4-GGUF', [
      makeFile('MiniCPM-V-4-Q4_K_M.gguf', 5_000_000_000),
      makeFile('mmproj-model-f16.gguf', 900_000_000),
    ]);
    const cleaned = catalogBuilder.sanitizeCatalogModel(vision);
    expect(cleaned).not.toBeNull();
    expect(cleaned.mmprojFilePath).toBe('mmproj-model-f16.gguf');
    expect(cleaned.tags).toContain('vision');
    expect(cleaned.capabilities).toContain('vision');
    const mmproj = cleaned.files.find((f: { path: string }) => f.path === 'mmproj-model-f16.gguf');
    expect(mmproj.kind).toBe('mmproj');
    expect(mmproj.isRecommended).toBe(false);
  });

  test('extracts modern GGUF quantization strings accurately', () => {
    expect(catalogBuilder.extractQuantization('model-BF16.gguf')).toBe('BF16');
    expect(catalogBuilder.extractQuantization('model-FP16.gguf')).toBe('FP16');
    expect(catalogBuilder.extractQuantization('gpt-oss-20b-MXFP4.gguf')).toBe('MXFP4');
    expect(catalogBuilder.extractQuantization('Qwen3-UD-Q4_K_XL.gguf')).toBe('UD-Q4_K_XL');
    expect(catalogBuilder.extractQuantization('GLM-4.7-UD-TQ1_0.gguf')).toBe('UD-TQ1_0');
    expect(catalogBuilder.extractQuantization('DeepSeek-TQ2_0.gguf')).toBe('TQ2_0');
    expect(catalogBuilder.extractQuantization('model-IQ1_S.gguf')).toBe('IQ1_S');
  });

  test('assigns hardware-tiered featured picks and orders flagships ahead of 0.5B toys', () => {
    const models = [
      makeModel('Qwen/Qwen3-0.6B-GGUF', [makeFile('qwen3-0.6b-Q4_K_M.gguf', 450_000_000)], {
        parameterCount: 0.6,
      }),
      makeModel(
        'openbmb/MiniCPM5-15B-A2.5B-GGUF',
        [makeFile('minicpm5-Q4_K_M.gguf', 9_200_000_000)],
        {
          parameterCount: 15,
        },
      ),
      makeModel('unsloth/Qwen4-35B-A3B-GGUF', [makeFile('qwen4-35b-Q4_K_M.gguf', 20_000_000_000)], {
        parameterCount: 35,
      }),
      makeModel('unsloth/GLM-4.7-Flash-GGUF', [
        makeFile('glm-4.7-flash-Q4_K_M.gguf', 17_000_000_000),
      ]),
      makeModel(
        'unsloth/Gemma-4-26B-A4B-GGUF',
        [makeFile('gemma-4-26b-Q4_K_M.gguf', 16_000_000_000)],
        {
          parameterCount: 26,
        },
      ),
    ];

    const ordered = catalogBuilder.sanitizeCatalogModels(models);
    expect(ordered[0].repoId).toBe('unsloth/Qwen4-35B-A3B-GGUF');
    expect(ordered[0].minLlamaCppBuild).toBe(12969);
    expect(ordered[1].repoId).toBe('openbmb/MiniCPM5-15B-A2.5B-GGUF');
    expect(ordered[1].minLlamaCppBuild).toBe(12951);
    expect(ordered[2].repoId).toBe('unsloth/Gemma-4-26B-A4B-GGUF');
    expect(ordered[3].repoId).toBe('unsloth/GLM-4.7-Flash-GGUF');
    expect(ordered.at(-1).repoId).toBe('Qwen/Qwen3-0.6B-GGUF');
  });
});
