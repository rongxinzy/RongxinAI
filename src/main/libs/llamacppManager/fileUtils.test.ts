import { describe, expect, test } from 'vitest';

import {
  buildLlamaCppPresetGlobalGpuSection,
  LLAMACPP_PRESET_GLOBAL_GPU_KEYS,
  modelLaunchOptionsToPreset,
  replaceIniSectionKeys,
  resolveLlamaCppLoadMode,
  upsertIniSection,
} from './fileUtils';

describe('resolveLlamaCppLoadMode', () => {
  test('maps legacy noMmap, mlock, and mmap options to b12977 load-mode values', () => {
    expect(resolveLlamaCppLoadMode({})).toBeUndefined();
    expect(resolveLlamaCppLoadMode({ noMmap: true, mlock: true })).toBe('mlock');
    expect(resolveLlamaCppLoadMode({ noMmap: true })).toBe('none');
    expect(resolveLlamaCppLoadMode({ mlock: true })).toBe('mmap+mlock');
    expect(resolveLlamaCppLoadMode({ mmap: false })).toBe('none');
    expect(resolveLlamaCppLoadMode({ mmap: true })).toBe('mmap');
    expect(resolveLlamaCppLoadMode({ mmap: false, mlock: true })).toBe('mlock');
    expect(resolveLlamaCppLoadMode({ mmap: true, mlock: true })).toBe('mmap+mlock');
  });
});

describe('buildLlamaCppPresetGlobalGpuSection', () => {
  test('renders model-inheritable defaults into [*] so per-model sections can override them', () => {
    expect(
      buildLlamaCppPresetGlobalGpuSection({
        ctxSize: '32768',
        gpuLayers: 'all',
        parallel: '2',
        batchSize: '512',
        ubatchSize: '128',
        threads: '8',
        threadsBatch: '4',
        flashAttn: 'on',
        cacheTypeK: 'q8_0',
        cacheTypeV: 'q8_0',
        jinja: 'on',
        reasoning: 'auto',
        reasoningFormat: 'deepseek',
        reasoningBudget: '4096',
        reasoningBudgetMessage: 'end thinking',
        chatTemplate: 'chatml',
        chatTemplateFile: 'C:\\Users\\tester\\templates\\chat.jinja',
        skipChatParsing: false,
        prefillAssistant: true,
        noMmap: true,
        mlock: true,
      }),
    ).toEqual({
      'ctx-size': '32768',
      'n-gpu-layers': 'all',
      parallel: '2',
      'batch-size': '512',
      'ubatch-size': '128',
      threads: '8',
      'threads-batch': '4',
      'flash-attn': 'on',
      'cache-type-k': 'q8_0',
      'cache-type-v': 'q8_0',
      jinja: 'true',
      reasoning: 'auto',
      'reasoning-format': 'deepseek',
      'reasoning-budget': '4096',
      'reasoning-budget-message': 'end thinking',
      'chat-template': 'chatml',
      'chat-template-file': 'C:\\Users\\tester\\templates\\chat.jinja',
      'skip-chat-parsing': 'false',
      'prefill-assistant': 'true',
      'load-mode': 'mlock',
    });
  });

  test('maps jinja off to false and omits auto reasoning-format', () => {
    expect(
      buildLlamaCppPresetGlobalGpuSection({
        jinja: 'off',
        reasoningFormat: 'auto',
        mlock: true,
      }),
    ).toEqual({
      jinja: 'false',
      'load-mode': 'mmap+mlock',
    });
  });

  test('replaceIniSectionKeys clears stale model-inheritable keys when unset', () => {
    const source = [
      'version = 1',
      '',
      '[*]',
      'ctx-size = 4096',
      'parallel = 4',
      'flash-attn = on',
      'load-mode = mlock',
      '',
      '[qwen]',
      'model = C:\\Models\\qwen.gguf',
      'flash-attn = off',
      '',
    ].join('\n');

    const updated = replaceIniSectionKeys(
      source,
      '*',
      LLAMACPP_PRESET_GLOBAL_GPU_KEYS,
      buildLlamaCppPresetGlobalGpuSection({ threads: '6' }),
    );

    expect(updated).toContain('[*]\nctx-size = 4096\nthreads = 6');
    expect(updated).not.toContain('parallel = 4');
    expect(updated).not.toContain('load-mode = mlock');
    expect(updated).toContain('[qwen]\nmodel = C:\\Models\\qwen.gguf\nflash-attn = off');
  });
});

describe('modelLaunchOptionsToPreset', () => {
  test('maps mmap boolean to load-mode instead of removed mmap key', () => {
    expect(modelLaunchOptionsToPreset({ mmap: false })).toEqual({ 'load-mode': 'none' });
    expect(modelLaunchOptionsToPreset({ mmap: true })).toEqual({ 'load-mode': 'mmap' });
  });
});

describe('INI serialization validation', () => {
  test('allows Windows paths with drive letters, spaces, and Unicode characters', () => {
    const ini = upsertIniSection('version = 1\n', 'Qwen3.5-0.8B-GGUF', {
      model: 'C:\\Users\\张三\\My Models\\Qwen3.5-0.8B.gguf',
      mmproj: 'C:\\Users\\张三\\My Models\\mmproj-BF16.gguf',
    });

    expect(ini).toContain('[Qwen3.5-0.8B-GGUF]');
    expect(ini).toContain('model = C:\\Users\\张三\\My Models\\Qwen3.5-0.8B.gguf');
  });

  test.each(['bad;value', 'bad#value', 'line1\nline2', 'line1\rline2'])(
    'rejects disallowed INI value character in %j',
    badValue => {
      expect(() =>
        upsertIniSection('version = 1\n', 'smol', {
          model: badValue,
        }),
      ).toThrow(/Invalid local inference preset INI value/);
    },
  );

  test.each(['', '   ', 'qwen:8b', 'bad]section', 'line1\nline2', 'line1\rline2'])(
    'rejects disallowed INI section name %j',
    badSection => {
      expect(() =>
        upsertIniSection('version = 1\n', badSection, {
          model: '/models/smol.gguf',
        }),
      ).toThrow(/Invalid local inference preset INI section/);
    },
  );
});
