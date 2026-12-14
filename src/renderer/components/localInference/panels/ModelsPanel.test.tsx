// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';

import {
  LlamaCppRuntimeBackend,
  type LlamaCppModel,
  type LlamaCppRunningModel,
  type LlamaCppStatusSnapshot,
} from '../../../../shared/llamacpp';
import { i18nService } from '../../../services/i18n';
import { ModelsPanel } from './ModelsPanel';

const sampleModels: LlamaCppModel[] = [
  {
    name: 'Qwen3-8B-Q4_K_M.gguf',
    id: 'qwen3-8b',
    size: 5_000_000_000,
    mmprojPath: '/models/mmproj.gguf',
    details: {
      parameter_size: '8B',
      quantization_level: 'Q4_K_M',
      context_length: 32768,
    },
  },
  {
    name: 'DeepSeek-R1-14B-Q4_K_M.gguf',
    id: 'deepseek-r1-14b',
    size: 9_000_000_000,
    details: {
      parameter_size: '14B',
      quantization_level: 'Q4_K_M',
      context_length: 65536,
    },
  },
];

const runningModel: LlamaCppRunningModel = {
  ...sampleModels[0],
  size_vram: 5_368_709_120,
  runtime_context_length: 32768,
};

const runningStatus: LlamaCppStatusSnapshot = {
  status: 'running',
  runtimeBackend: LlamaCppRuntimeBackend.Cuda,
  checkedAt: '2026-12-01T12:00:00Z',
};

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

describe('ModelsPanel grouped table, inline recovery, and first-run setup', () => {
  test('renders one grouped table without duplicate running card and wires Chat/Unload/Load/Inspector', async () => {
    const user = userEvent.setup();
    const onUnload = vi.fn();
    const onLoadModel = vi.fn();
    const onOpenInspector = vi.fn();
    const onChatWithModel = vi.fn();
    const prevLang = i18nService.getLanguage();
    try {
      i18nService.setLanguage('zh', { persist: false });
      const { container } = render(
        <ModelsPanel
          loading={false}
          loadingModelName={null}
          cancellingModelLoad={false}
          unloadingModelName={null}
          localModels={sampleModels}
          runningModels={[runningModel]}
          modelPreferences={{}}
          status={runningStatus}
          hardwareSummaryReady
          hardwareSummary={dual4090Hardware}
          onLoadModel={onLoadModel}
          onCancelModelLoad={vi.fn()}
          onUnload={onUnload}
          onDelete={vi.fn()}
          onChatWithModel={onChatWithModel}
          onOpenInspector={onOpenInspector}
        />,
      );

      expect(container.querySelector('[data-local-inference-active-slots="true"]')).toBeNull();
      const runningGroup = container.querySelector(
        '[data-local-inference-running-group="true"]',
      ) as HTMLElement;
      const installedGroup = container.querySelector(
        '[data-local-inference-installed-group="true"]',
      ) as HTMLElement;
      expect(runningGroup).toBeInTheDocument();
      expect(installedGroup).toBeInTheDocument();

      expect(within(runningGroup).getByText('Qwen3-8B-Q4_K_M')).toBeInTheDocument();
      expect(within(runningGroup).getByText('支持视觉')).toBeInTheDocument();
      expect(within(installedGroup).queryByText('Qwen3-8B-Q4_K_M')).not.toBeInTheDocument();
      expect(within(installedGroup).getByText('DeepSeek-R1-14B-Q4_K_M')).toBeInTheDocument();

      const statusDot = runningGroup.querySelector('[data-local-inference-status-dot="running"]');
      expect(statusDot).toHaveClass('bg-success');

      await user.click(within(runningGroup).getByRole('button', { name: '去对话' }));
      expect(onChatWithModel).toHaveBeenCalledWith(sampleModels[0]);

      await user.click(within(runningGroup).getByRole('button', { name: '卸载' }));
      expect(onUnload).toHaveBeenCalledWith('Qwen3-8B-Q4_K_M.gguf');

      await user.click(within(installedGroup).getByRole('button', { name: '加载' }));
      expect(onLoadModel).toHaveBeenCalledWith(sampleModels[1]);

      await user.click(
        within(installedGroup).getByRole('button', { name: 'DeepSeek-R1-14B-Q4_K_M' }),
      );
      expect(onOpenInspector).toHaveBeenCalledWith(sampleModels[1]);
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });

  test('keeps model name visible while loading and renders inline failure recovery actions', async () => {
    const user = userEvent.setup();
    const onOpenLaunchLog = vi.fn();
    const onRetryLowerContext = vi.fn();
    const onDismissLoadFailure = vi.fn();
    const prevLang = i18nService.getLanguage();
    try {
      i18nService.setLanguage('zh', { persist: false });
      const { container } = render(
        <ModelsPanel
          loading
          loadingModelName={sampleModels[0].name}
          cancellingModelLoad={false}
          unloadingModelName={null}
          localModels={sampleModels}
          runningModels={[]}
          modelPreferences={{}}
          status={runningStatus}
          hardwareSummaryReady
          hardwareSummary={dual4090Hardware}
          loadFailures={{
            [sampleModels[1].name]: {
              modelName: sampleModels[1].name,
              message: 'Out of VRAM',
              canLowerContext: true,
            },
          }}
          onLoadModel={vi.fn()}
          onCancelModelLoad={vi.fn()}
          onUnload={vi.fn()}
          onDelete={vi.fn()}
          onOpenLaunchLog={onOpenLaunchLog}
          onRetryLowerContext={onRetryLowerContext}
          onDismissLoadFailure={onDismissLoadFailure}
        />,
      );

      expect(within(container).getByText('Qwen3-8B-Q4_K_M')).toBeVisible();
      const failureBar = container.querySelector(
        '[data-local-inference-load-failure="true"]',
      ) as HTMLElement;
      expect(failureBar).toBeInTheDocument();
      expect(within(failureBar).getByText('Out of VRAM')).toBeInTheDocument();

      await user.click(within(failureBar).getByRole('button', { name: '运行日志' }));
      expect(onOpenLaunchLog).toHaveBeenCalledWith(sampleModels[1]);

      await user.click(within(failureBar).getByRole('button', { name: '忽略' }));
      expect(onDismissLoadFailure).toHaveBeenCalledWith(sampleModels[1].name);
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });

  test('shows in-page FirstRunSetupCard when no GPU or no models are installed', async () => {
    const user = userEvent.setup();
    const onOpenModelSettings = vi.fn();
    const onOpenMarketplace = vi.fn();
    const prevLang = i18nService.getLanguage();
    try {
      i18nService.setLanguage('zh', { persist: false });
      const { container, rerender } = render(
        <ModelsPanel
          loading={false}
          loadingModelName={null}
          cancellingModelLoad={false}
          unloadingModelName={null}
          localModels={[]}
          runningModels={[]}
          modelPreferences={{}}
          status={runningStatus}
          hardwareSummaryReady
          hardwareSummary={{
            totalVramMiB: 0,
            freeVramMiB: 0,
            gpuCount: 0,
            gpuNames: [],
            systemMemoryMiB: 32768,
            freeSystemMemoryMiB: 20000,
            isDualGpu: false,
          }}
          onLoadModel={vi.fn()}
          onCancelModelLoad={vi.fn()}
          onUnload={vi.fn()}
          onDelete={vi.fn()}
          onOpenModelSettings={onOpenModelSettings}
          onOpenMarketplace={onOpenMarketplace}
        />,
      );

      expect(
        container.querySelector('[data-local-inference-first-run="no-gpu"]'),
      ).toBeInTheDocument();
      await user.click(within(container).getByRole('button', { name: '配置云端模型' }));
      expect(onOpenModelSettings).toHaveBeenCalledOnce();

      rerender(
        <ModelsPanel
          loading={false}
          loadingModelName={null}
          cancellingModelLoad={false}
          unloadingModelName={null}
          localModels={[]}
          runningModels={[]}
          modelPreferences={{}}
          status={runningStatus}
          hardwareSummaryReady
          hardwareSummary={dual4090Hardware}
          onLoadModel={vi.fn()}
          onCancelModelLoad={vi.fn()}
          onUnload={vi.fn()}
          onDelete={vi.fn()}
          onOpenMarketplace={onOpenMarketplace}
          onImportModelFiles={vi.fn()}
        />,
      );

      expect(
        container.querySelector('[data-local-inference-first-run="first-model"]'),
      ).toBeInTheDocument();
      await user.click(within(container).getByRole('button', { name: '浏览推荐模型' }));
      expect(onOpenMarketplace).toHaveBeenCalledOnce();
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });
});
