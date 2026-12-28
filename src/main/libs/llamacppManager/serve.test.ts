import fs from 'fs';
import os from 'os';
import path from 'path';
import { expect, test, vi } from 'vitest';
import * as runtimePaths from '../llamacppRuntimePaths';
import * as runtimeDevices from '../llamacppRuntimeDeviceProbe';
import * as runtimeServe from '../llamacppServe';

import { LlamaCppRuntimeBackend, LlamaCppRuntimeCudaMajor } from '../../../shared/llamacpp';
import {
  buildLlamaCppExecutableCandidates,
  buildLlamaCppPresetGlobalGpuSection,
  buildLlamaCppServeEnv,
  buildLlamaServerArgs,
  filterLlamaCppServiceConfigByRuntimeCapabilities,
  isPathInside,
  LLAMACPP_PRESET_GLOBAL_GPU_KEYS,
  listLlamaCppRuntimeDevices,
  LlamaCppManager,
  modelLaunchOptionsToPreset,
  parseLlamaCppHelpFlags,
  parseLlamaCppListDevicesOutput,
  replaceIniSectionKeys,
  resolveLlamaCppDeviceSelection,
  resolveLlamaCppRuntimeTargetPreference,
  selectLlamaCppRuntimeTarget,
} from '../llamacppManager';

test('initializes the configured model library directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-model-library-'));
  const modelsDir = path.join(root, 'models');

  try {
    const manager = new LlamaCppManager(() => ({ modelsDir }), { resolveModel: vi.fn() });

    expect(manager.initializeModelsDir()).toBe(modelsDir);
    expect(fs.statSync(modelsDir).isDirectory()).toBe(true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('device enumeration completes before help starts and retains a failure without probing help', async () => {
  const manager = new LlamaCppManager(() => ({}), { resolveModel: vi.fn() });
  using resolved = vi
    .spyOn(runtimePaths, 'findLlamaCppExecutable')
    .mockResolvedValue(process.execPath);
  using flags = vi
    .spyOn(runtimeServe, 'listLlamaCppRuntimeHelpFlags')
    .mockResolvedValue({ success: true, flags: [] });
  const deferred =
    Promise.withResolvers<Awaited<ReturnType<typeof runtimeDevices.listLlamaCppRuntimeDevices>>>();
  using devices = vi
    .spyOn(runtimeDevices, 'listLlamaCppRuntimeDevices')
    .mockReturnValue(deferred.promise);
  const check = manager.getRuntimeCapabilities();
  await vi.waitFor(() => expect(devices).toHaveBeenCalledOnce());
  expect(flags).not.toHaveBeenCalled();
  deferred.resolve({
    success: false,
    devices: [],
    error: 'cold enumeration timeout',
    timedOut: true,
  });
  await expect(check).resolves.toMatchObject({
    success: false,
    deviceProbeTimedOut: true,
    error: 'cold enumeration timeout',
  });
  expect(flags).not.toHaveBeenCalled();
  expect(resolved).toHaveBeenCalledOnce();
});

test('probes the newly resolved executable for both flags and devices after a backend change', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-capability-probe-'));
  const first = path.join(root, 'first');
  const next = path.join(root, 'next');
  const manager = new LlamaCppManager(() => ({}), { resolveModel: vi.fn() });
  using resolve = vi
    .spyOn(runtimePaths, 'findLlamaCppExecutable')
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(next);
  using flags = vi
    .spyOn(runtimeServe, 'listLlamaCppRuntimeHelpFlags')
    .mockResolvedValue({ success: true, flags: [] });
  using devices = vi
    .spyOn(runtimeDevices, 'listLlamaCppRuntimeDevices')
    .mockResolvedValue({ success: true, devices: [] });
  try {
    fs.writeFileSync(first, '');
    fs.writeFileSync(next, '');
    await expect(manager.getRuntimeCapabilities()).resolves.toMatchObject({
      executablePath: first,
    });
    await expect(manager.getRuntimeCapabilities()).resolves.toMatchObject({ executablePath: next });
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(flags).toHaveBeenLastCalledWith(expect.objectContaining({ executablePath: next }));
    expect(devices).toHaveBeenLastCalledWith(expect.objectContaining({ executablePath: next }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildLlamaCppExecutableCandidates orders managed and explicit runtime paths', () => {
  expect(
    buildLlamaCppExecutableCandidates({
      platform: 'win32',
      isPackaged: true,
      resourceRoot: 'C:\\App\\resources',
      appRoot: 'C:\\App\\resources\\app.asar',
      cwd: 'C:\\work\\ZhiYuanAgent',
      userRuntimeRoot: 'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime',
      envPath: 'C:\\custom\\env\\llama-server.exe',
    }).slice(0, 4),
  ).toEqual([
    'C:\\custom\\env\\llama-server.exe',
    'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\build\\bin\\llama-server.exe',
    'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin\\llama-server.exe',
    'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\llama-server.exe',
  ]);
});

test('buildLlamaCppExecutableCandidates only includes dev vendor and system paths outside packaged app', () => {
  const candidates = buildLlamaCppExecutableCandidates({
    platform: 'darwin',
    isPackaged: false,
    resourceRoot: '/app/resources',
    appRoot: '/repo',
    cwd: '/repo',
    userRuntimeRoot: '/Users/tester/Library/Application Support/ZhiYuanAgent/llamacpp-runtime',
  });

  expect(candidates).toEqual(
    expect.arrayContaining([
      '/repo/vendor/llamacpp-runtime/current/llama-server',
      '/repo/vendor/llamacpp-runtime/current/build/bin/llama-server',
      '/repo/vendor/llamacpp-runtime/current/bin/llama-server',
      '/opt/homebrew/bin/llama-server',
    ]),
  );
});

test('buildLlamaCppExecutableCandidates omits dev vendor and system paths in packaged app', () => {
  const candidates = buildLlamaCppExecutableCandidates({
    platform: 'darwin',
    isPackaged: true,
    resourceRoot: '/Applications/ZhiYuanAgent.app/Contents/Resources',
    appRoot: '/Applications/ZhiYuanAgent.app/Contents/Resources/app.asar',
    cwd: '/repo',
    userRuntimeRoot: '/Users/tester/Library/Application Support/ZhiYuanAgent/llamacpp-runtime',
  });

  expect(candidates).not.toContain('/repo/vendor/llamacpp-runtime/current/bin/llama-server');
  expect(candidates).not.toContain('/opt/homebrew/bin/llama-server');
});

test('isPathInside matches only paths inside the managed runtime root', () => {
  expect(
    isPathInside(
      '/Users/tester/AppData/ZhiYuanAgent/llamacpp-runtime/current/bin/llama-server',
      '/Users/tester/AppData/ZhiYuanAgent/llamacpp-runtime',
    ),
  ).toBe(true);
  expect(
    isPathInside(
      '/Users/tester/AppData/ZhiYuanAgent/llamacpp-runtime-older/current/bin/llama-server',
      '/Users/tester/AppData/ZhiYuanAgent/llamacpp-runtime',
    ),
  ).toBe(false);
});

test('buildLlamaServerArgs uses the fixed local router defaults and model discovery flags', () => {
  expect(buildLlamaServerArgs({}, '/models/llamacpp', '/presets/models-preset.ini')).toEqual([
    '--host',
    '127.0.0.1',
    '--port',
    '8080',
    '--models-dir',
    '/models/llamacpp',
    '--models-preset',
    '/presets/models-preset.ini',
    '--props',
    '--slots',
    '--no-ui',
    '--no-models-autoload',
  ]);
});

test('buildLlamaServerArgs maps llama.cpp server and router options from service config', () => {
  expect(
    buildLlamaServerArgs(
      {
        host: '127.0.0.2',
        port: '18080',
        modelsMax: '1',
        modelsAutoload: false,
        timeout: '900',
        threadsHttp: '4',
        cachePrompt: false,
        cacheReuse: '256',
        cacheRam: '4096',
        ctxCheckpoints: '16',
        checkpointEveryNt: '4096',
        ctxSize: '8192',
        parallel: '2',
        batchSize: '512',
        ubatchSize: '128',
        gpuLayers: 'all',
        threads: '8',
        threadsBatch: '4',
        device: 'CUDA0,CUDA1',
        mainGpu: '1',
        splitMode: 'layer',
        tensorSplit: '3,1',
        flashAttn: 'auto',
        reasoning: 'off',
        reasoningFormat: 'none',
        reasoningBudget: '0',
        jinja: 'on',
        chatTemplate: 'chatml',
        noMmap: true,
        mlock: true,
      },
      '/models/custom',
      '/presets/custom.ini',
    ),
  ).toEqual([
    '--host',
    '127.0.0.2',
    '--port',
    '18080',
    '--models-dir',
    '/models/custom',
    '--models-preset',
    '/presets/custom.ini',
    '--props',
    '--slots',
    '--no-ui',
    '--models-max',
    '1',
    '--no-models-autoload',
    '--timeout',
    '900',
    '--threads-http',
    '4',
    '--cache-reuse',
    '256',
    '--cache-ram',
    '4096',
    '--ctx-checkpoints',
    '16',
    '--checkpoint-min-step',
    '4096',
    '--no-cache-prompt',
  ]);
});

test('buildLlamaServerArgs keeps GPU placement flags off the router command line', () => {
  const args = buildLlamaServerArgs(
    {
      gpuLayers: 'all',
      device: 'CUDA0,CUDA1',
      mainGpu: '1',
      splitMode: 'layer',
      tensorSplit: '3,1',
      moeCacheMib: '6144',
      moeCacheCpuShare: '0.25',
    },
    '/models/custom',
    '/presets/custom.ini',
  );

  for (const flag of [
    '--device',
    '--main-gpu',
    '--tensor-split',
    '--gpu-layers',
    '--n-gpu-layers',
    '--split-mode',
    '--moe-cache-mib',
    '--moe-cache-cpu-share',
  ]) {
    expect(args).not.toContain(flag);
  }
});

test('buildLlamaServerArgs always disables router model autoload', () => {
  expect(
    buildLlamaServerArgs(
      {
        modelsAutoload: true,
      },
      '/models/custom',
      '/presets/custom.ini',
    ),
  ).toEqual(expect.arrayContaining(['--no-models-autoload']));

  expect(
    buildLlamaServerArgs(
      {
        modelsMax: '2',
        modelsAutoload: true,
      },
      '/models/custom',
      '/presets/custom.ini',
    ),
  ).toEqual(expect.arrayContaining(['--models-max', '2', '--no-models-autoload']));

  expect(
    buildLlamaServerArgs(
      {
        modelsMax: '1',
        modelsAutoload: true,
      },
      '/models/custom',
      '/presets/custom.ini',
    ),
  ).toEqual(expect.arrayContaining(['--models-max', '1', '--no-models-autoload']));
});

test('wires b12977 --moe-cache-mib, --moe-cache-cpu-share, and f8_e4m3 KV flags across presets and capability probes', () => {
  expect(
    modelLaunchOptionsToPreset({
      gpuLayers: 'auto',
      moeCacheMib: 6144,
      moeCacheCpuShare: 0.25,
    }),
  ).toEqual({
    'n-gpu-layers': 'auto',
    'moe-cache-mib': 6144,
    'moe-cache-cpu-share': 0.25,
  });

  expect(
    buildLlamaCppPresetGlobalGpuSection({
      moeCacheMib: '4096',
      moeCacheCpuShare: '0.2',
    }),
  ).toEqual({
    'moe-cache-mib': '4096',
    'moe-cache-cpu-share': '0.2',
  });

  const support = runtimeServe.buildLlamaCppServiceConfigFieldSupport({
    helpProbeSucceeded: true,
    flags: ['--moe-cache-mib', '--moe-cache-cpu-share', '--cache-type-k', '--cache-type-v'],
    devices: [{ id: 'CUDA0', name: 'RTX 4090 Laptop GPU', backend: 'cuda' }],
    runtimeBackend: LlamaCppRuntimeBackend.Cuda,
  });
  expect(support.moeCacheMib).toBe(true);
  expect(support.moeCacheCpuShare).toBe(true);
});

test('selectLlamaCppRuntimeTarget chooses fixed CUDA 12 on Windows NVIDIA auto mode', () => {
  expect(
    selectLlamaCppRuntimeTarget({
      platform: 'win32',
      arch: 'x64',
      runtimeBackend: LlamaCppRuntimeBackend.Auto,
      runtimeCudaMajor: LlamaCppRuntimeCudaMajor.Cuda12,
      hasNvidiaGpu: true,
    }),
  ).toEqual({
    ok: true,
    targetId: 'win-x64-cuda-12',
  });
});

test('selectLlamaCppRuntimeTarget rejects Windows auto mode without NVIDIA under CUDA-only policy', () => {
  expect(
    selectLlamaCppRuntimeTarget({
      platform: 'win32',
      arch: 'x64',
      runtimeBackend: LlamaCppRuntimeBackend.Auto,
      runtimeCudaMajor: LlamaCppRuntimeCudaMajor.Cuda12,
      hasNvidiaGpu: false,
    }),
  ).toEqual({
    ok: false,
    error: 'CUDA runtime requires an NVIDIA GPU on Windows.',
  });
});

test('selectLlamaCppRuntimeTarget rejects explicit CPU backend on Windows under CUDA-only policy', () => {
  expect(
    selectLlamaCppRuntimeTarget({
      platform: 'win32',
      arch: 'x64',
      runtimeBackend: LlamaCppRuntimeBackend.Cpu,
      runtimeCudaMajor: LlamaCppRuntimeCudaMajor.Cuda12,
      hasNvidiaGpu: true,
    }),
  ).toEqual({
    ok: false,
    error: 'CPU-only local inference is retired; a CUDA GPU is required.',
  });
});

test('selectLlamaCppRuntimeTarget fails when CUDA is forced without NVIDIA', () => {
  expect(
    selectLlamaCppRuntimeTarget({
      platform: 'win32',
      arch: 'x64',
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      runtimeCudaMajor: LlamaCppRuntimeCudaMajor.Cuda12,
      hasNvidiaGpu: false,
    }),
  ).toEqual({
    ok: false,
    error: 'CUDA runtime requires an NVIDIA GPU on Windows.',
  });
});

test('resolveLlamaCppRuntimeTargetPreference defaults to auto CUDA 12 preferences', () => {
  expect(resolveLlamaCppRuntimeTargetPreference({})).toEqual({
    runtimeBackend: LlamaCppRuntimeBackend.Auto,
    runtimeCudaMajor: LlamaCppRuntimeCudaMajor.Cuda12,
  });
});

test('buildLlamaCppPresetGlobalGpuSection renders GPU routing settings into the preset global section', () => {
  expect(
    buildLlamaCppPresetGlobalGpuSection({
      gpuLayers: '999',
      device: '0,1',
      splitMode: 'layer',
      tensorSplit: '3,2',
      mainGpu: '1',
    }),
  ).toEqual({
    'n-gpu-layers': '999',
    device: '0,1',
    'split-mode': 'layer',
    'tensor-split': '3,2',
    'main-gpu': '1',
  });
});

test('buildLlamaCppPresetGlobalGpuSection omits unset keys so stale values are removed on upsert', () => {
  expect(buildLlamaCppPresetGlobalGpuSection({})).toEqual({});
  expect(buildLlamaCppPresetGlobalGpuSection({ gpuLayers: '  ', tensorSplit: '3,2' })).toEqual({
    'tensor-split': '3,2',
  });
});

test('preset global GPU section preserves other global keys and drops stale GPU keys', () => {
  const preset = [
    'version = 1',
    '',
    '[*]',
    'ctx-size = 2048',
    'n-gpu-layers = 99',
    'device = none',
    '',
    '[smol]',
    'model = /models/smol.gguf',
    'n-gpu-layers = 0',
    '',
  ].join('\n');

  const next = replaceIniSectionKeys(
    preset,
    '*',
    LLAMACPP_PRESET_GLOBAL_GPU_KEYS,
    buildLlamaCppPresetGlobalGpuSection({ gpuLayers: '999', tensorSplit: '3,2' }),
  );

  expect(next).toContain('[*]\nctx-size = 2048\nn-gpu-layers = 999\ntensor-split = 3,2');
  // Stale global device key is gone; the per-model section is untouched.
  expect(next).not.toContain('device = none');
  expect(next).toContain('[smol]\nmodel = /models/smol.gguf\nn-gpu-layers = 0');
});

test('filterLlamaCppServiceConfigByRuntimeCapabilities drops unsupported and hidden runtime fields', () => {
  expect(
    filterLlamaCppServiceConfigByRuntimeCapabilities(
      {
        device: 'CUDA0',
        splitMode: 'layer',
        tensorSplit: '3,2',
        mainGpu: '0',
        flashAttn: 'auto',
        cachePrompt: false,
        cacheReuse: '256',
        cacheRam: '4096',
      },
      {
        success: true,
        flags: [],
        deviceProbeSucceeded: true,
        devices: [{ id: 'METAL0', name: 'Apple GPU', backend: 'metal' }],
        backendKinds: ['metal'],
        gpuDeviceCount: 1,
        supports: {
          device: true,
          splitMode: false,
          tensorSplit: false,
          mainGpu: false,
          flashAttn: true,
          cachePrompt: true,
          cacheReuse: true,
          cacheRam: true,
        },
      },
    ),
  ).toEqual({
    flashAttn: 'auto',
    cachePrompt: false,
  });
});

test('buildLlamaCppServeEnv prepends the resolved runtime bin directory to PATH on Windows', () => {
  expect(
    buildLlamaCppServeEnv(
      { PATH: 'C:\\Windows\\System32' },
      'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin\\llama-server.exe',
      'win32',
    ),
  ).toEqual({
    CUDA_DEVICE_ORDER: 'PCI_BUS_ID',
    PATH: 'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin;C:\\Windows\\System32',
  });
});

test('buildLlamaCppServeEnv does not duplicate PATH entries on Windows', () => {
  expect(
    buildLlamaCppServeEnv(
      {
        PATH: 'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin;C:\\Windows\\System32',
      },
      'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin\\llama-server.exe',
      'win32',
    ),
  ).toEqual({
    CUDA_DEVICE_ORDER: 'PCI_BUS_ID',
    PATH: 'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin;C:\\Windows\\System32',
  });
});

test('buildLlamaCppServeEnv deduplicates Windows PATH entries across case and trailing slash differences', () => {
  expect(
    buildLlamaCppServeEnv(
      {
        Path: 'c:\\users\\tester\\appdata\\roaming\\zhiyuanagent\\llamacpp-runtime\\current\\bin\\;C:\\Windows\\System32;c:\\windows\\system32\\',
      },
      'C:\\Users\\tester\\AppData\\Roaming\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin\\llama-server.exe',
      'win32',
    ),
  ).toEqual({
    CUDA_DEVICE_ORDER: 'PCI_BUS_ID',
    Path: 'c:\\users\\tester\\appdata\\roaming\\zhiyuanagent\\llamacpp-runtime\\current\\bin\\;C:\\Windows\\System32',
  });
});

test('parseLlamaCppListDevicesOutput extracts backend and device names', () => {
  expect(
    parseLlamaCppListDevicesOutput(
      [
        'Available devices:',
        '  CUDA0: NVIDIA GeForce RTX 4090 (24564 MiB, 0 MiB free)',
        '  CUDA1: NVIDIA GeForce RTX 3090',
        '  GPU0: Adreno X1-85 (OpenCL)',
        '  CPU: CPU',
      ].join('\n'),
    ),
  ).toEqual([
    { id: 'CUDA0', name: 'NVIDIA GeForce RTX 4090', backend: 'cuda' },
    { id: 'CUDA1', name: 'NVIDIA GeForce RTX 3090', backend: 'cuda' },
    { id: 'GPU0', name: 'Adreno X1-85', backend: 'opencl' },
    { id: 'CPU', name: 'CPU', backend: 'cpu' },
  ]);
});

test('parseLlamaCppHelpFlags extracts normalized long flags from help output', () => {
  expect(
    parseLlamaCppHelpFlags(
      [
        'Usage: llama-server [options]',
        '  --models-max N           maximum concurrently loaded models',
        '  --flash-attn {on,off,auto}',
        '  --no-jinja, --jinja      toggle jinja support',
      ].join('\n'),
    ),
  ).toEqual(['--flash-attn', '--jinja', '--models-max', '--no-jinja']);
});

test('resolveLlamaCppDeviceSelection maps numeric indexes to llama.cpp device ids', () => {
  expect(
    resolveLlamaCppDeviceSelection('0,1', [
      { id: 'CUDA0', name: 'NVIDIA GeForce RTX 4090', backend: 'cuda' },
      { id: 'CUDA1', name: 'NVIDIA GeForce RTX 3090', backend: 'cuda' },
      { id: 'CPU', name: 'CPU', backend: 'cpu' },
    ]),
  ).toBe('CUDA0,CUDA1');
});

test('resolveLlamaCppDeviceSelection preserves explicit llama.cpp device ids', () => {
  expect(
    resolveLlamaCppDeviceSelection('CUDA0,CUDA1', [
      { id: 'CUDA0', name: 'NVIDIA GeForce RTX 4090', backend: 'cuda' },
      { id: 'CUDA1', name: 'NVIDIA GeForce RTX 3090', backend: 'cuda' },
    ]),
  ).toBe('CUDA0,CUDA1');
});

test('resolveLlamaCppDeviceSelection falls back to the default visible-device behavior when an index cannot be resolved', () => {
  expect(
    resolveLlamaCppDeviceSelection('0,4', [
      { id: 'CUDA0', name: 'NVIDIA GeForce RTX 4090', backend: 'cuda' },
      { id: 'CUDA1', name: 'NVIDIA GeForce RTX 3090', backend: 'cuda' },
    ]),
  ).toBe('');
});

test('resolveLlamaCppDeviceSelection falls back to the default visible-device behavior for invalid free-form values', () => {
  expect(
    resolveLlamaCppDeviceSelection('bad-input', [
      { id: 'CUDA0', name: 'NVIDIA GeForce RTX 4090', backend: 'cuda' },
      { id: 'CUDA1', name: 'NVIDIA GeForce RTX 3090', backend: 'cuda' },
    ]),
  ).toBe('');
});

test('listLlamaCppRuntimeDevices executes --list-devices with runtime env', async () => {
  const calls: Array<{ file: string; args: string[]; pathValue?: string }> = [];
  const result = await listLlamaCppRuntimeDevices({
    executablePath: 'C:\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin\\llama-server.exe',
    platform: 'win32',
    baseEnv: { PATH: 'C:\\Windows\\System32' },
    runner: async (file, args, options) => {
      calls.push({ file, args, pathValue: options.env?.PATH });
      return {
        stdout: 'CUDA0: NVIDIA GeForce RTX 4090\n',
        stderr: '',
      };
    },
  });

  expect(calls).toEqual([
    {
      file: 'C:\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin\\llama-server.exe',
      args: ['--list-devices'],
      pathValue: 'C:\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin;C:\\Windows\\System32',
    },
  ]);
  expect(result).toEqual({
    success: true,
    executablePath: 'C:\\ZhiYuanAgent\\llamacpp-runtime\\current\\bin\\llama-server.exe',
    rawOutput: 'CUDA0: NVIDIA GeForce RTX 4090\n',
    devices: [{ id: 'CUDA0', name: 'NVIDIA GeForce RTX 4090', backend: 'cuda' }],
  });
});
