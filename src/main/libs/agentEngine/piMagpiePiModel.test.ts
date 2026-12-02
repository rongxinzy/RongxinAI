import { expect, test, vi } from 'vitest';
import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../../../shared/magpie/constants';
import type { MagpieModelService } from '../../magpie/modelService';
import { resolvePiModel } from './piMagpiePiModel';
import type { PiModules } from './piRuntimeSessionState';

function createStubPiModules(): PiModules {
  return {
    createAgentSession: vi.fn(),
    DefaultResourceLoader: vi.fn() as never,
    formatSkillsForPrompt: vi.fn(() => ''),
    getAgentDir: vi.fn(() => '/tmp/pi'),
    createProvider: vi.fn(provider => provider as never),
    anthropicMessagesApi: vi.fn(() => ({ stream: vi.fn(), streamSimple: vi.fn() })) as never,
    openAICompletionsApi: vi.fn(() => ({ stream: vi.fn(), streamSimple: vi.fn() })) as never,
    openAIResponsesApi: vi.fn(() => ({ stream: vi.fn(), streamSimple: vi.fn() })) as never,
    ModelRuntime: {
      create: vi.fn(async () => ({
        registerNativeProvider: vi.fn(),
        completeSimple: vi.fn(),
      })),
    },
  };
}

test.each([
  {
    name: 'built-in local GPU model',
    ownedBy: LOCAL_GPU_MAGPIE_PROVIDER_ID,
    baseUrl: 'http://127.0.0.1:18080/v1',
    expectedLocal: true,
  },
  {
    name: 'custom loopback 127.0.0.1 provider',
    ownedBy: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    expectedLocal: true,
  },
  {
    name: 'custom loopback localhost provider',
    ownedBy: 'lmstudio',
    baseUrl: 'http://localhost:1234/v1',
    expectedLocal: true,
  },
  {
    name: 'custom IPv6 loopback provider',
    ownedBy: 'vllm',
    baseUrl: 'http://[::1]:8000/v1',
    expectedLocal: true,
  },
  {
    name: 'remote cloud model (e.g. glm-5.3-flash)',
    ownedBy: 'provider-mvho5j68-r6ue',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    expectedLocal: false,
  },
])(
  'resolvePiModel sets isLocalModel=$expectedLocal for $name',
  async ({ ownedBy, baseUrl, expectedLocal }) => {
    const magpieService = {
      resolve: vi.fn(async () => ({
        gatewayUrl: 'http://127.0.0.1:43123/',
        isCurrentGateway: () => true,
        isCurrentRoute: () => true,
        gatewayModel: {
          id: `${ownedBy}/test-model`,
          owned_by: ownedBy,
          context_window: 32768,
          max_output_tokens: 4096,
        },
        provider: {
          id: ownedBy,
          name: ownedBy,
          api: 'openai-completions',
          baseUrl,
          models: ['test-model'],
          off: false,
          hasKey: true,
        },
      })),
    } as unknown as MagpieModelService;

    const resolved = await resolvePiModel(
      createStubPiModules(),
      magpieService,
      `${ownedBy}/test-model`,
    );
    expect(resolved.isLocalModel).toBe(expectedLocal);
  },
);
