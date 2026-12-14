// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';

import { LlamaCppRuntimeBackend } from '../../../../shared/llamacpp';
import { i18nService } from '../../../services/i18n';
import { HardwareTelemetryStrip } from './HardwareTelemetryStrip';

describe('HardwareTelemetryStrip', () => {
  test('displays combined dual RTX 4090M VRAM and 64 GB RAM memory pool cleanly in zh and en', () => {
    const hardwareSummary = {
      totalVramMiB: 32768,
      freeVramMiB: 31000,
      gpuCount: 2,
      gpuNames: ['NVIDIA GeForce RTX 4090 Laptop GPU', 'NVIDIA GeForce RTX 4090 Laptop GPU'],
      gpus: [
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
      ],
      systemMemoryMiB: 65536,
      freeSystemMemoryMiB: 48000,
      isDualGpu: true,
    };
    const status = {
      status: 'running' as const,
      runtimeBackend: LlamaCppRuntimeBackend.Cuda,
      checkedAt: '2026-12-14T08:00:00Z',
    };

    const prevLang = i18nService.getLanguage();
    try {
      i18nService.setLanguage('zh', { persist: false });
      const { container, rerender } = render(
        <HardwareTelemetryStrip
          status={status}
          hardwareSummary={hardwareSummary}
          hardwareSummaryReady
          runningModels={[]}
        />,
      );
      expect(screen.getByText('2× GeForce RTX 4090 Laptop GPU · 32 GB')).toBeInTheDocument();
      expect(
        container.querySelector('[data-local-inference-memory-pool="true"]'),
      ).toHaveTextContent('显存 · 64 GB 内存');

      i18nService.setLanguage('en', { persist: false });
      rerender(
        <HardwareTelemetryStrip
          status={status}
          hardwareSummary={hardwareSummary}
          hardwareSummaryReady
          runningModels={[]}
        />,
      );
      expect(
        container.querySelector('[data-local-inference-memory-pool="true"]'),
      ).toHaveTextContent('VRAM · 64 GB RAM');
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });
});
