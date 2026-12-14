// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';

import { LlamaCppRuntimeBackend } from '../../../../shared/llamacpp';
import { i18nService } from '../../../services/i18n';
import { HardwareTelemetryStrip } from './HardwareTelemetryStrip';

const dual4090Hardware = {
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

const runningStatus = {
  status: 'running' as const,
  runtimeBackend: LlamaCppRuntimeBackend.Cuda,
  checkedAt: '2026-12-14T08:00:00Z',
};

describe('HardwareTelemetryStrip', () => {
  test('displays combined dual RTX 4090M VRAM, RAM pool, labeled headroom, and focusable GPU button in zh and en', () => {
    const prevLang = i18nService.getLanguage();
    try {
      i18nService.setLanguage('zh', { persist: false });
      const { container, rerender } = render(
        <HardwareTelemetryStrip
          status={runningStatus}
          hardwareSummary={dual4090Hardware}
          hardwareSummaryReady
          runningModels={[]}
        />,
      );
      expect(screen.getByRole('button', { name: '查看显卡与内存详情' })).toBeInTheDocument();
      expect(screen.getByText('2× GeForce RTX 4090 Laptop GPU · 32 GB')).toBeInTheDocument();
      expect(
        container.querySelector('[data-local-inference-memory-pool="true"]'),
      ).toHaveTextContent('显存 · 64 GB 内存');
      expect(screen.getByText(/32 GB 剩余/)).toBeInTheDocument();
      expect(screen.queryByText('已停止')).not.toBeInTheDocument();

      i18nService.setLanguage('en', { persist: false });
      rerender(
        <HardwareTelemetryStrip
          status={runningStatus}
          hardwareSummary={dual4090Hardware}
          hardwareSummaryReady
          runningModels={[]}
        />,
      );
      expect(
        container.querySelector('[data-local-inference-memory-pool="true"]'),
      ).toHaveTextContent('VRAM · 64 GB RAM');
      expect(screen.getByText(/32 GB free/)).toBeInTheDocument();
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });

  test('caps VRAM bar with scaleX neutral segments and displays RAM spill for hybrid MoE models', () => {
    const prevLang = i18nService.getLanguage();
    try {
      i18nService.setLanguage('zh', { persist: false });
      const { container } = render(
        <HardwareTelemetryStrip
          status={runningStatus}
          hardwareSummary={dual4090Hardware}
          hardwareSummaryReady
          runningModels={[
            {
              name: 'Qwen3-235B-A22B-Q4_K_M.gguf',
              size: 48 * 1024 ** 3,
              size_vram: 32 * 1024 ** 3,
            },
          ]}
        />,
      );

      const segment = container.querySelector('[data-local-inference-vram-segment="true"]');
      expect(segment).toHaveClass('bg-foreground');
      expect(segment?.className).not.toContain('bg-primary');
      expect(segment?.className).not.toContain('transition-[width]');
      expect(segment).toHaveStyle({ transform: 'translateX(0.00%) scaleX(1.0000)' });

      expect(container.querySelector('[data-local-inference-ram-spill="true"]')).toHaveTextContent(
        '+16 GB 内存',
      );
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });

  test('shows inline Install Engine CTA when runtime is not installed', async () => {
    const user = userEvent.setup();
    const onOpenRuntimeSettings = vi.fn();
    const prevLang = i18nService.getLanguage();
    try {
      i18nService.setLanguage('zh', { persist: false });
      render(
        <HardwareTelemetryStrip
          status={{ status: 'not-installed', checkedAt: '2026-12-14T08:00:00Z' }}
          hardwareSummary={dual4090Hardware}
          hardwareSummaryReady
          runningModels={[]}
          onOpenRuntimeSettings={onOpenRuntimeSettings}
        />,
      );

      const installButton = screen.getByRole('button', { name: '安装推理引擎' });
      await user.click(installButton);
      expect(onOpenRuntimeSettings).toHaveBeenCalledOnce();
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });
});
