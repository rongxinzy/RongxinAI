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
import { ModelsPanel } from './ModelsPanel';

const sampleModels: LlamaCppModel[] = [
  {
    name: 'Qwen3-8B-Q4_K_M.gguf',
    id: 'qwen3-8b',
    size: 5_000_000_000,
    modified_at: '2026-11-20T10:00:00Z',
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
    modified_at: '2026-11-21T10:00:00Z',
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

describe('ModelsPanel Hardware Console & Rack', () => {
  test('renders hardware telemetry strip, pinned active slot, and aligned model rack table', async () => {
    const user = userEvent.setup();
    const onUnload = vi.fn();
    const onLoadModel = vi.fn();
    const onOpenInspector = vi.fn();
    const onOpenLibrarySettings = vi.fn();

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
        hardwareSummary={{
          totalVramMiB: 0,
          freeVramMiB: 0,
          gpuCount: 0,
          gpuNames: [],
          systemMemoryMiB: 36864,
          freeSystemMemoryMiB: 28000,
          isDualGpu: false,
        }}
        onLoadModel={onLoadModel}
        onCancelModelLoad={vi.fn()}
        onUnload={onUnload}
        onDelete={vi.fn()}
        onOpenInspector={onOpenInspector}
        onOpenLibrarySettings={onOpenLibrarySettings}
      />,
    );

    const telemetryStrip = container.querySelector('[data-local-inference-telemetry-strip="true"]');
    expect(telemetryStrip).toBeInTheDocument();
    expect(within(telemetryStrip as HTMLElement).getByText('cuda')).toBeInTheDocument();

    const activeSlots = container.querySelector('[data-local-inference-active-slots="true"]');
    expect(activeSlots).toBeInTheDocument();
    expect(within(activeSlots as HTMLElement).getByText('Qwen3-8B-Q4_K_M')).toBeInTheDocument();

    const rack = container.querySelector('[data-local-inference-model-rack="true"]');
    expect(rack).toBeInTheDocument();
    expect(within(rack as HTMLElement).getByText('8B')).toBeInTheDocument();
    expect(within(rack as HTMLElement).getByText('14B')).toBeInTheDocument();
    expect(within(rack as HTMLElement).getByText('32K')).toBeInTheDocument();
    expect(within(rack as HTMLElement).getByText('64K')).toBeInTheDocument();

    await user.click(within(activeSlots as HTMLElement).getByRole('button', { name: '关闭' }));
    expect(onUnload).toHaveBeenCalledWith('Qwen3-8B-Q4_K_M.gguf');

    await user.click(within(rack as HTMLElement).getByRole('button', { name: '启动' }));
    expect(onLoadModel).toHaveBeenCalledWith(sampleModels[1]);

    await user.click(
      within(rack as HTMLElement).getByRole('button', { name: 'DeepSeek-R1-14B-Q4_K_M' }),
    );
    expect(onOpenInspector).toHaveBeenCalledWith(sampleModels[1]);
  });

  test('displays 2x dual RTX 4090M telemetry and wires Import Local GGUF action', async () => {
    const user = userEvent.setup();
    const onImportModelFiles = vi.fn();

    const { container } = render(
      <ModelsPanel
        loading={false}
        loadingModelName={null}
        cancellingModelLoad={false}
        unloadingModelName={null}
        localModels={sampleModels}
        runningModels={[]}
        modelPreferences={{}}
        status={runningStatus}
        hardwareSummaryReady
        hardwareSummary={{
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
        }}
        onLoadModel={vi.fn()}
        onCancelModelLoad={vi.fn()}
        onUnload={vi.fn()}
        onDelete={vi.fn()}
        onImportModelFiles={onImportModelFiles}
      />,
    );

    const telemetryStrip = container.querySelector(
      '[data-local-inference-telemetry-strip="true"]',
    ) as HTMLElement;
    expect(
      within(telemetryStrip).getByText('2× GeForce RTX 4090 Laptop GPU · 32 GB'),
    ).toBeInTheDocument();
    expect(within(telemetryStrip).getByText(/GPU 0:/)).toBeInTheDocument();
    expect(within(telemetryStrip).getByText(/GPU 1:/)).toBeInTheDocument();

    const importButton = within(container).getByRole('button', { name: /导入本地 GGUF/ });
    await user.click(importButton);
    expect(onImportModelFiles).toHaveBeenCalledOnce();
  });
});
