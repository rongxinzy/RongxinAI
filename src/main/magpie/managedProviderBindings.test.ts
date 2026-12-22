import { expect, test, vi } from 'vitest';
import { ManagedMagpieProviderBindings } from './managedProviderBindings';
import {
  COMMUNITY_FREE_MAGPIE_PROVIDER_ID,
  LOCAL_GPU_MAGPIE_PROVIDER_ID,
} from '../../shared/magpie/constants';
import { ZhiyuanManagedProviderBridge } from '../enterpriseExtension/managedProviderBridge';
import { buildLlamaCppRunningModelBinding } from '../libs/llamacppAgentBinding';
const model = buildLlamaCppRunningModelBinding({
  name: 'local-model',
  runtime_context_length: 8192,
})!;
test('publishes live GPU endpoint/model changes and removes unavailable models instead of preserving stale choices', async () => {
  const sink = { syncHostProviders: vi.fn(async () => {}) };
  const bindings = new ManagedMagpieProviderBindings(new ZhiyuanManagedProviderBridge(), sink, {
    readLocalModels: async () => {
      throw new Error('daemon stopped');
    },
  });
  bindings.setGpuSnapshot('http://127.0.0.1:1234/v1', [model]);
  expect(bindings.localGpuEligibility(`${LOCAL_GPU_MAGPIE_PROVIDER_ID}/${model.id}`)).toEqual(
    model.agentEligibility,
  );
  expect(bindings.localGpuEligibility(model.id)).toEqual(model.agentEligibility);
  await bindings.synchronize();
  expect(sink.syncHostProviders).toHaveBeenLastCalledWith(
    [
      expect.objectContaining({
        id: LOCAL_GPU_MAGPIE_PROVIDER_ID,
        baseUrl: 'http://127.0.0.1:1234/v1',
        models: [expect.objectContaining({ id: 'local-model' })],
      }),
    ],
    undefined,
  );
  bindings.setGpuSnapshot('http://127.0.0.1:2345/v1', [{ ...model, id: 'new-model' }]);
  expect(bindings.localGpuEligibility(model.id)).toBeUndefined();
  await bindings.synchronize();
  expect(sink.syncHostProviders.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({
    baseUrl: 'http://127.0.0.1:2345/v1',
    models: [{ id: 'new-model' }],
  });
  await bindings.beforeCatalog();
  expect(sink.syncHostProviders).toHaveBeenLastCalledWith([], undefined);
  expect(bindings.localGpuEligibility('new-model')).toBeUndefined();
});
test('does not accept a network GPU endpoint or retain its previous model after rejection', async () => {
  const sink = { syncHostProviders: vi.fn(async () => {}) };
  const bindings = new ManagedMagpieProviderBindings(new ZhiyuanManagedProviderBridge(), sink);
  bindings.setGpuSnapshot('http://127.0.0.1:1234/v1', [model]);
  expect(() => bindings.setGpuSnapshot('https://external.example/v1', [model])).toThrow('loopback');
  await bindings.synchronize();
  expect(sink.syncHostProviders).toHaveBeenLastCalledWith([], undefined);
});

test('combines both host sources without losing enterprise restrictions when GPU is present', async () => {
  const enterprise = new ZhiyuanManagedProviderBridge();
  const definition = {
    id: 'zhiyuan-host-enterprise-fixture',
    name: 'Enterprise',
    api: 'openai-completions' as const,
    baseUrl: 'http://127.0.0.1:4321/v1',
    models: [{ id: 'ent-model' }],
  };
  vi.spyOn(enterprise, 'hostProviders').mockReturnValue([definition]);
  vi.spyOn(enterprise, 'allowedModel').mockImplementation(
    ref => ref === 'zhiyuan-host-enterprise-fixture/ent-model',
  );
  const sink = { syncHostProviders: vi.fn(async () => {}) };
  const bindings = new ManagedMagpieProviderBindings(enterprise, sink);
  bindings.setGpuSnapshot('http://127.0.0.1:1234/v1', [model]);
  await bindings.synchronize();
  expect(sink.syncHostProviders).toHaveBeenLastCalledWith(
    [definition, expect.objectContaining({ id: LOCAL_GPU_MAGPIE_PROVIDER_ID })],
    undefined,
  );
  expect(bindings.allowedModel('zhiyuan-host-local-gpu/local-model')).toBe(false);
  expect(bindings.allowedModel('zhiyuan-host-enterprise-fixture/ent-model')).toBe(true);
});

test('a GPU refresh abandoned by its gateway cannot publish a stale endpoint', async () => {
  const sink = { syncHostProviders: vi.fn(async () => {}) };
  const owner = new AbortController();
  const pending = Promise.withResolvers<{ baseUrl: string; models: (typeof model)[] }>();
  const bindings = new ManagedMagpieProviderBindings(new ZhiyuanManagedProviderBridge(), sink, {
    readLocalModels: () => pending.promise,
  });
  const refresh = bindings.beforeCatalog(owner.signal);
  owner.abort();
  pending.resolve({ baseUrl: 'http://127.0.0.1:1234/v1', models: [model] });
  await expect(refresh).rejects.toMatchObject({ name: 'AbortError' });
  expect(bindings.localGpuEligibility(model.id)).toBeUndefined();
  expect(sink.syncHostProviders).not.toHaveBeenCalled();
});

test('propagates local GPU multimodal image input and reasoning levels to Magpie', async () => {
  const sink = { syncHostProviders: vi.fn(async () => {}) };
  const bindings = new ManagedMagpieProviderBindings(new ZhiyuanManagedProviderBridge(), sink);
  const visionModel = buildLlamaCppRunningModelBinding({
    name: 'minicpm5-v',
    runtime_context_length: 32768,
    mmprojPath: '/models/minicpm5/mmproj-F16.gguf',
    supportsThinkingToggle: true,
  })!;
  bindings.setGpuSnapshot('http://127.0.0.1:8080/v1', [visionModel]);
  await bindings.synchronize();
  expect(sink.syncHostProviders).toHaveBeenLastCalledWith(
    [
      expect.objectContaining({
        id: LOCAL_GPU_MAGPIE_PROVIDER_ID,
        models: [
          expect.objectContaining({
            id: 'minicpm5-v',
            input: ['text', 'image'],
            reasoningLevels: ['none', 'low', 'medium', 'high'],
          }),
        ],
      }),
    ],
    undefined,
  );
});

test('preserves active local GPU snapshot across transient router probe timeouts and gateway rebinds', async () => {
  const sink = { syncHostProviders: vi.fn(async () => {}) };
  let readOutcome:
    | { kind: 'throw'; error: unknown }
    | {
        kind: 'resolve';
        value: { baseUrl: string | null; models: (typeof model)[]; transient?: boolean };
      } = {
    kind: 'throw',
    error: new Error('Request timed out'),
  };
  const bindings = new ManagedMagpieProviderBindings(new ZhiyuanManagedProviderBridge(), sink, {
    readLocalModels: async () => {
      if (readOutcome.kind === 'throw') throw readOutcome.error;
      return readOutcome.value;
    },
  });

  bindings.setGpuSnapshot('http://127.0.0.1:8080/v1', [model]);

  // 1. Transient probe timeout error preserves active GPU binding (no provider/off).
  await bindings.beforeCatalog();
  expect(sink.syncHostProviders).toHaveBeenLastCalledWith(
    [
      expect.objectContaining({
        id: LOCAL_GPU_MAGPIE_PROVIDER_ID,
        baseUrl: 'http://127.0.0.1:8080/v1',
      }),
    ],
    undefined,
  );
  expect(bindings.localGpuEligibility(model.id)).toEqual(model.agentEligibility);

  // 2. Router changing state error also preserves active GPU binding.
  readOutcome = {
    kind: 'throw',
    error: new Error('The local inference router is changing state.'),
  };
  await bindings.beforeCatalog();
  expect(sink.syncHostProviders).toHaveBeenLastCalledWith(
    [expect.objectContaining({ id: LOCAL_GPU_MAGPIE_PROVIDER_ID })],
    undefined,
  );

  // 3. Transient gateway rebind gap (models still running, baseUrl briefly null) preserves binding.
  readOutcome = { kind: 'resolve', value: { baseUrl: null, models: [model] } };
  await bindings.beforeCatalog();
  expect(sink.syncHostProviders).toHaveBeenLastCalledWith(
    [
      expect.objectContaining({
        id: LOCAL_GPU_MAGPIE_PROVIDER_ID,
        baseUrl: 'http://127.0.0.1:8080/v1',
      }),
    ],
    undefined,
  );

  // 4. Explicit unload (empty models list) still removes the GPU provider cleanly.
  readOutcome = { kind: 'resolve', value: { baseUrl: 'http://127.0.0.1:8080/v1', models: [] } };
  await bindings.beforeCatalog();
  expect(sink.syncHostProviders).toHaveBeenLastCalledWith([], undefined);
  expect(bindings.localGpuEligibility(model.id)).toBeUndefined();
});

test('registers zhiyuan-host-community-free when organization mode is inactive and omits it in organization mode', async () => {
  const communityProvider = {
    id: COMMUNITY_FREE_MAGPIE_PROVIDER_ID,
    name: 'ZhiYuan',
    api: 'openai-completions' as const,
    baseUrl: 'http://127.0.0.1:4567/v1',
    apiKey: 'a'.repeat(64),
    models: [{ id: 'zhiyuan-free', name: 'ZhiYuan Free' }],
  };

  const sink = { syncHostProviders: vi.fn(async () => {}) };
  const communityBindings = new ManagedMagpieProviderBindings(
    new ZhiyuanManagedProviderBridge(),
    sink,
    { communityFreeProvider: () => communityProvider },
  );
  await communityBindings.synchronize();
  expect(sink.syncHostProviders).toHaveBeenLastCalledWith([communityProvider], undefined);

  const orgProvider = {
    id: 'zhiyuan-host-aisphere-org',
    name: 'AISphere',
    api: 'openai-completions' as const,
    baseUrl: 'http://127.0.0.1:5678/v1',
    models: [{ id: 'org-model' }],
  };
  const orgSink = { syncHostProviders: vi.fn(async () => {}) };
  const orgBindings = new ManagedMagpieProviderBindings(
    new ZhiyuanManagedProviderBridge(),
    orgSink,
    {
      organization: {
        hostProvider: () => orgProvider,
        allowedModel: () => true,
      },
      communityFreeProvider: () => communityProvider,
    },
  );
  await orgBindings.synchronize();
  expect(orgSink.syncHostProviders).toHaveBeenLastCalledWith([orgProvider], undefined);
});
