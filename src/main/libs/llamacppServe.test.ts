import { expect, test } from 'vitest';

import {
  buildLlamaCppServeEnv,
  buildLlamaCppServiceConfigFieldSupport,
  buildLlamaServerArgs,
  buildLlamaServerModelArgs,
} from './llamacppServe';

const ROUTER_FORBIDDEN_MODEL_FLAGS = [
  '--device',
  '--main-gpu',
  '--tensor-split',
  '--gpu-layers',
  '--n-gpu-layers',
  '--split-mode',
  '--parallel',
  '--batch-size',
  '--ubatch-size',
  '--threads',
  '--threads-batch',
  '--flash-attn',
  '--cache-type-k',
  '--cache-type-v',
  '--jinja',
  '--no-jinja',
  '--reasoning',
  '--reasoning-format',
  '--reasoning-budget',
  '--reasoning-budget-message',
  '--chat-template',
  '--chat-template-file',
  '--skip-chat-parsing',
  '--no-skip-chat-parsing',
  '--prefill-assistant',
  '--no-prefill-assistant',
  '--load-mode',
  '--no-mmap',
  '--mlock',
  '--checkpoint-every-n-tokens',
] as const;

test('disables router model autoload by default', () => {
  expect(buildLlamaServerArgs({}, '/models', '/models-preset.ini')).toEqual(
    expect.arrayContaining(['--no-models-autoload']),
  );
});

test('never places GPU placement or model-inheritable flags on the router command line', () => {
  const args = buildLlamaServerArgs(
    {
      gpuLayers: 'all',
      device: 'CUDA0,CUDA1',
      mainGpu: '1',
      splitMode: 'layer',
      tensorSplit: '3,1',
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
      reasoningBudgetMessage: 'stop',
      chatTemplate: 'chatml',
      chatTemplateFile: '/tmp/chat.jinja',
      skipChatParsing: false,
      prefillAssistant: true,
      noMmap: true,
      mlock: true,
      checkpointEveryNt: '2048',
    },
    '/models',
    '/models-preset.ini',
  );

  for (const flag of ROUTER_FORBIDDEN_MODEL_FLAGS) {
    expect(args).not.toContain(flag);
  }
  expect(args).toEqual(expect.arrayContaining(['--checkpoint-min-step', '2048']));
});

test('enables unified KV on the router CLI without clobbering per-model parallel', () => {
  const args = buildLlamaServerArgs(
    { parallel: '2', kvUnified: true },
    '/models',
    '/models-preset.ini',
  );
  expect(args).toEqual(expect.arrayContaining(['--kv-unified']));
  expect(args).not.toContain('--parallel');
});

test('allows opting out of unified KV for statically partitioned slots', () => {
  expect(buildLlamaServerArgs({ kvUnified: false }, '/models', '/models-preset.ini')).toEqual(
    expect.arrayContaining(['--no-kv-unified']),
  );
});

test('maps single-model noMmap, mlock, and options.mmap to b12977 --load-mode', () => {
  const withBoth = buildLlamaServerModelArgs({
    config: { noMmap: true, mlock: true },
    modelPath: '/models/a.gguf',
    port: 18081,
  });
  expect(withBoth).toEqual(expect.arrayContaining(['--load-mode', 'mlock']));
  expect(withBoth).not.toContain('--no-mmap');
  expect(withBoth).not.toContain('--mlock');

  const withMmapFalse = buildLlamaServerModelArgs({
    config: {},
    modelPath: '/models/a.gguf',
    port: 18081,
    options: { mmap: false },
  });
  expect(withMmapFalse).toEqual(expect.arrayContaining(['--load-mode', 'none']));

  const withMmapTrue = buildLlamaServerModelArgs({
    config: {},
    modelPath: '/models/a.gguf',
    port: 18081,
    options: { mmap: true },
  });
  expect(withMmapTrue).toEqual(expect.arrayContaining(['--load-mode', 'mmap']));
});

test('buildLlamaCppServeEnv defaults CUDA_DEVICE_ORDER to PCI_BUS_ID without overwriting caller overrides', () => {
  expect(buildLlamaCppServeEnv({}, '', 'linux')).toEqual({
    CUDA_DEVICE_ORDER: 'PCI_BUS_ID',
  });
  expect(
    buildLlamaCppServeEnv(
      { CUDA_DEVICE_ORDER: 'FASTEST_FIRST' },
      '/opt/llama/llama-server',
      'linux',
    ),
  ).toEqual({
    CUDA_DEVICE_ORDER: 'FASTEST_FIRST',
    LD_LIBRARY_PATH: '/opt/llama',
  });
});

test('buildLlamaCppServiceConfigFieldSupport accepts b12977 --load-mode for mlock capability', () => {
  const support = buildLlamaCppServiceConfigFieldSupport({
    helpProbeSucceeded: true,
    flags: ['--load-mode'],
    devices: [],
  });
  expect(support.mlock).toBe(true);
});
