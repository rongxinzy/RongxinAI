import { beforeEach, describe, expect, it } from 'vitest';

import { setLanguage } from '../src/main/i18n';
import { assessLlamaCppAgentEligibility } from '../src/shared/llamacpp';
import { ProviderName } from '../src/shared/providers';
import type { NvidiaSmiSnapshot } from '../src/shared/hardware';

import {
  assertLlamaCppWorkModeContext,
  assertWorkModeContextWindow,
  WORK_MODE_MIN_CONTEXT_WINDOW,
} from '../src/main/libs/llamacppWorkModeContextGuard';
import {
  resolveAutomaticLlamaCppCacheRamMiB,
  resolveAutomaticLlamaCppContextSize,
  resolveAutomaticLlamaCppThreads,
} from '../src/shared/llamacpp/defaults';

describe('Empirical Verification Harness — Context Window Guard, Sizing & Auto-Retry', () => {
  beforeEach(() => {
    setLanguage('en');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // Suite 1: assertWorkModeContextWindow & assertLlamaCppWorkModeContext
  // ═══════════════════════════════════════════════════════════════════════════
  describe('Suite 1: Work Mode Context Guards Boundary & Provider Matrix', () => {
    const testProviders = [
      ProviderName.LlamaCpp,
      ProviderName.OpenAI,
      ProviderName.Anthropic,
      ProviderName.Custom,
    ];

    const contextValues = [
      { val: undefined, expectThrow: false, desc: 'undefined (unprobed/custom)' },
      { val: null as unknown as number, expectThrow: false, desc: 'null (unprobed/custom)' },
      { val: 0, expectThrow: false, desc: '0 (unspecified)' },
      { val: -100, expectThrow: false, desc: '-100 (invalid non-positive)' },
      { val: 4096, expectThrow: true, desc: '4096 (small model)' },
      { val: 8192, expectThrow: true, desc: '8192 (standard small model)' },
      { val: 16383, expectThrow: true, desc: '16383 (critical boundary: 1 token below minimum)' },
      { val: 16384, expectThrow: false, desc: '16384 (exact boundary: minimum required)' },
      { val: 32767, expectThrow: false, desc: '32767 (above Work mode minimum)' },
      { val: 32768, expectThrow: false, desc: '32768 (standard 32k window)' },
      { val: 65536, expectThrow: false, desc: '65536 (standard 64k window)' },
    ];

    it.each(
      testProviders.flatMap(provider =>
        contextValues.map(ctx => ({
          provider,
          ...ctx,
        })),
      ),
    )(
      'assertWorkModeContextWindow for $provider with context $desc -> throws: $expectThrow',
      ({ provider, val, expectThrow }) => {
        const modelId = `${provider}/test-model`;
        if (expectThrow) {
          expect(() =>
            assertWorkModeContextWindow({
              providerName: provider,
              modelId,
              contextWindow: val,
            }),
          ).toThrow(
            new RegExp(
              `Model "${modelId}" context window \\(${val} tokens\\) is below the minimum ${WORK_MODE_MIN_CONTEXT_WINDOW} required for Work mode`,
            ),
          );
        } else {
          expect(() =>
            assertWorkModeContextWindow({
              providerName: provider,
              modelId,
              contextWindow: val,
            }),
          ).not.toThrow();
        }
      },
    );

    describe('assertLlamaCppWorkModeContext', () => {
      it('throws when LlamaCpp model is not running', () => {
        expect(() => assertLlamaCppWorkModeContext(null)).toThrow(/not running/i);
      });

      it.each([
        { runtimeCtx: 4096, shouldThrow: true },
        { runtimeCtx: 8192, shouldThrow: true },
        { runtimeCtx: 16383, shouldThrow: true },
        { runtimeCtx: 16384, shouldThrow: true },
        { runtimeCtx: 32767, shouldThrow: true },
        { runtimeCtx: 32768, shouldThrow: false },
        { runtimeCtx: 65536, shouldThrow: false },
      ])(
        'enforces 32768 runtime minimum for LlamaCpp: runtimeCtx=$runtimeCtx throws=$shouldThrow',
        ({ runtimeCtx, shouldThrow }) => {
          const eligibility = assessLlamaCppAgentEligibility({ runtimeContextWindow: runtimeCtx });
          if (shouldThrow) {
            expect(() => assertLlamaCppWorkModeContext(eligibility)).toThrow(
              /too small a context window/i,
            );
          } else {
            expect(() => assertLlamaCppWorkModeContext(eligibility)).not.toThrow();
          }
        },
      );

      it('handles LlamaCpp Unknown and TrainedContextTooSmall eligibility reasons', () => {
        const unknown = assessLlamaCppAgentEligibility({});
        expect(() => assertLlamaCppWorkModeContext(unknown)).toThrow(
          /not report an effective context window|unknown/i,
        );

        const trainedContextTooSmall = assessLlamaCppAgentEligibility({
          runtimeContextWindow: 16384,
          trainedContextWindow: 8192,
        });
        expect(() => assertLlamaCppWorkModeContext(trainedContextTooSmall)).toThrow(
          /trained for only \d+ context tokens|training/i,
        );
      });
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // Suite 2: resolveAutomaticLlamaCppContextSize Matrix
  // ═══════════════════════════════════════════════════════════════════════════
  describe('Suite 2: resolveAutomaticLlamaCppContextSize Matrix', () => {
    const memoryScenarios = [
      { mem: undefined, desc: 'undefined RAM' },
      { mem: 8192, desc: '8GB RAM' },
      { mem: 16384, desc: '16GB RAM' },
      { mem: 24575, desc: '24GB - 1MiB RAM' },
      { mem: 24576, desc: '24GB RAM (exact threshold)' },
      { mem: 32768, desc: '32GB RAM' },
      { mem: 65536, desc: '64GB RAM' },
    ];

    const platforms: Array<'darwin' | 'win32' | 'linux'> = ['darwin', 'win32', 'linux'];

    describe('With high VRAM Nvidia GPU (>= 20GB / 20480 MiB)', () => {
      const highVramSnapshot: NvidiaSmiSnapshot = {
        source: 'nvidia-smi',
        available: true,
        checkedAt: '2026-11-10T00:00:00.000Z',
        gpus: [{ index: 0, name: 'RTX 4090', memoryTotalMiB: 24576 }],
      };

      it.each(
        platforms.flatMap(platform =>
          memoryScenarios.map(mem => ({
            platform,
            ...mem,
          })),
        ),
      )(
        'returns 32768 on $platform with $desc when high VRAM GPU is present',
        ({ platform, mem }) => {
          const result = resolveAutomaticLlamaCppContextSize(highVramSnapshot, {
            platform,
            totalMemoryMiB: mem,
          });
          expect(result).toBe('32768');
        },
      );

      it('aggregates dual RTX 4090M (2×16GB = 32GB VRAM) into the 32768 context tier', () => {
        const dual4090M: NvidiaSmiSnapshot = {
          source: 'nvidia-smi',
          available: true,
          checkedAt: '2026-12-14T00:00:00.000Z',
          gpus: [
            { index: 0, name: 'NVIDIA GeForce RTX 4090 Laptop GPU', memoryTotalMiB: 16384 },
            { index: 1, name: 'NVIDIA GeForce RTX 4090 Laptop GPU', memoryTotalMiB: 16384 },
          ],
        };
        expect(
          resolveAutomaticLlamaCppContextSize(dual4090M, {
            platform: 'win32',
            totalMemoryMiB: 16384,
          }),
        ).toBe('32768');
        expect(resolveAutomaticLlamaCppCacheRamMiB(64 * 1024)).toBe('16384');
        expect(resolveAutomaticLlamaCppThreads(24)).toBe('12');
      });
    });

    describe('With low VRAM Nvidia GPU (< 20GB, e.g. 8GB)', () => {
      const lowVramSnapshot: NvidiaSmiSnapshot = {
        source: 'nvidia-smi',
        available: true,
        checkedAt: '2026-11-10T00:00:00.000Z',
        gpus: [{ index: 0, name: 'RTX 3070', memoryTotalMiB: 8192 }],
      };

      it.each([
        // High RAM (>= 24GB) -> 32768
        { platform: 'linux', mem: 24576, expected: '32768' },
        { platform: 'linux', mem: 32768, expected: '32768' },
        { platform: 'linux', mem: 65536, expected: '32768' },
        { platform: 'win32', mem: 24576, expected: '32768' },
        { platform: 'win32', mem: 32768, expected: '32768' },
        { platform: 'darwin', mem: 24576, expected: '32768' },
        { platform: 'darwin', mem: 32768, expected: '32768' },
        // Low RAM (< 24GB) -> 8192
        { platform: 'linux', mem: 8192, expected: '8192' },
        { platform: 'linux', mem: 16384, expected: '8192' },
        { platform: 'linux', mem: 24575, expected: '8192' },
        { platform: 'win32', mem: 8192, expected: '8192' },
        { platform: 'win32', mem: 16384, expected: '8192' },
        { platform: 'win32', mem: 24575, expected: '8192' },
        { platform: 'darwin', mem: 8192, expected: '8192' },
        { platform: 'darwin', mem: 16384, expected: '8192' },
        { platform: 'darwin', mem: 24575, expected: '8192' },
      ] as const)('on $platform with $mem MiB -> $expected', ({ platform, mem, expected }) => {
        const result = resolveAutomaticLlamaCppContextSize(lowVramSnapshot, {
          platform,
          totalMemoryMiB: mem,
        });
        expect(result).toBe(expected);
      });
    });

    describe('Without Nvidia GPU (null snapshot or available: false)', () => {
      const unavailableSnapshot: NvidiaSmiSnapshot = {
        source: 'nvidia-smi',
        available: false,
        checkedAt: '2026-11-10T00:00:00.000Z',
        gpus: [],
      };

      it.each([null, undefined, unavailableSnapshot])('handles snapshot %s', snapshot => {
        // High RAM: always 32768 across all platforms
        expect(
          resolveAutomaticLlamaCppContextSize(snapshot, {
            platform: 'darwin',
            totalMemoryMiB: 32768,
          }),
        ).toBe('32768');
        expect(
          resolveAutomaticLlamaCppContextSize(snapshot, {
            platform: 'win32',
            totalMemoryMiB: 32768,
          }),
        ).toBe('32768');
        expect(
          resolveAutomaticLlamaCppContextSize(snapshot, {
            platform: 'linux',
            totalMemoryMiB: 32768,
          }),
        ).toBe('32768');

        // Low RAM (< 24GB): 8192 across all platforms
        expect(
          resolveAutomaticLlamaCppContextSize(snapshot, {
            platform: 'darwin',
            totalMemoryMiB: 16384,
          }),
        ).toBe('8192');
        expect(
          resolveAutomaticLlamaCppContextSize(snapshot, {
            platform: 'win32',
            totalMemoryMiB: 16384,
          }),
        ).toBe('8192');
        expect(
          resolveAutomaticLlamaCppContextSize(snapshot, {
            platform: 'linux',
            totalMemoryMiB: 16384,
          }),
        ).toBe('8192');

        // Unspecified RAM (undefined):
        // macOS Apple Silicon defaults to 32768
        expect(
          resolveAutomaticLlamaCppContextSize(snapshot, {
            platform: 'darwin',
            totalMemoryMiB: undefined,
          }),
        ).toBe('32768');
        // Win32 / Linux without Nvidia GPU defaults to 8192
        expect(
          resolveAutomaticLlamaCppContextSize(snapshot, {
            platform: 'win32',
            totalMemoryMiB: undefined,
          }),
        ).toBe('8192');
        expect(
          resolveAutomaticLlamaCppContextSize(snapshot, {
            platform: 'linux',
            totalMemoryMiB: undefined,
          }),
        ).toBe('8192');
      });
    });
  });
});
