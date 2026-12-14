// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { MarketplaceModel } from '../../../../shared/marketplace';
import { MarketplaceModelCard } from './MarketplaceModelCard';

function makeModel(overrides: Partial<MarketplaceModel> = {}): MarketplaceModel {
  return {
    source: 'modelscope-gguf',
    id: 'alpha',
    repoId: 'acme/alpha-GGUF',
    name: 'Alpha',
    description: '',
    tags: [],
    sizes: ['1.1B'],
    recommendedTag: 'Q4_K_M',
    capability: 'chat',
    installed: false,
    metadataStatus: 'verified',
    fit: { status: 'excellent', reason: 'fits' },
    score: {
      stars: 4.5,
      value: 4.5,
      confidence: 'B',
      taskQuality: 0.8,
      deviceFit: 0.8,
      runtimeCompatibility: 0.8,
      trust: 0.8,
      community: 0.8,
      reasons: [],
      scoreVersion: 'test',
    },
    files: [
      {
        path: 'model.gguf',
        isRecommended: true,
        downloadUrl: 'https://example.com/model.gguf',
        sha256: 'a'.repeat(64),
        sizeBytes: 1024,
        quantization: 'Q4_K_M',
      },
    ],
    filePath: 'model.gguf',
    downloads: 100,
    runtime: {
      format: 'gguf',
      status: 'verified',
      ggufFilesVerified: true,
      sha256Verified: true,
      chatTemplate: 'documented',
      toolCalling: 'documented',
      mmproj: 'not-required',
      source: 'modelscope-file-api',
      observedAt: '2026-01-01',
      reasons: [],
    },
    ...overrides,
  };
}

function renderCard(
  model: MarketplaceModel = makeModel(),
  overrides: Partial<Parameters<typeof MarketplaceModelCard>[0]> = {},
) {
  const props = {
    model,
    loading: false,
    isDownloadActive: false,
    onInstall: vi.fn(),
    onOpenDownload: vi.fn(),
    ...overrides,
  };
  return { ...render(<MarketplaceModelCard {...props} />), props };
}

describe('MarketplaceModelCard', () => {
  beforeEach(() => {
    (window as unknown as { electron?: unknown }).electron = {
      llamacpp: { cancelInstall: vi.fn() },
      shell: { openExternal: vi.fn().mockResolvedValue({ success: true }) },
    };
  });

  test.each([
    ['excellent', '推荐运行', 'text-success'],
    ['good', '适合运行', 'text-muted-foreground'],
    ['limited', '性能受限', 'text-warning'],
    ['unsupported', '暂不适配', 'text-destructive'],
    ['unknown', '待检测', 'text-muted-foreground'],
  ] as const)(
    'renders the %s device-fit state with its visual treatment',
    (status, label, tone) => {
      renderCard(makeModel({ fit: { status } }));

      const statusLabel = screen.getByText(label);
      expect(statusLabel.parentElement).toHaveClass(tone);
    },
  );
  test('renders the display name and a secondary install button for verified models', () => {
    renderCard(makeModel({ name: 'Alpha Model', repoId: 'acme/Alpha Model-GGUF' }));

    expect(screen.getByText('Alpha Model')).toBeInTheDocument();
    const installButton = screen.getByRole('button', { name: /下载/ });
    expect(installButton).toBeEnabled();
    expect(installButton).toHaveClass('theme-button-secondary');
  });

  test('moves the ModelScope link to the model title', async () => {
    const user = userEvent.setup();
    const detailUrl = 'https://modelscope.cn/models/acme/Alpha-Model';
    renderCard(makeModel({ name: 'Alpha Model', repoId: 'acme/Alpha Model-GGUF', detailUrl }));

    const titleLink = screen.getByRole('link', { name: 'Alpha Model' });
    expect(titleLink).toHaveAttribute('href', detailUrl);
    expect(screen.queryByRole('button', { name: /魔搭链接/ })).not.toBeInTheDocument();

    await user.click(titleLink);
    expect(
      (window as unknown as { electron: { shell: { openExternal: ReturnType<typeof vi.fn> } } })
        .electron.shell.openExternal,
    ).toHaveBeenCalledWith(detailUrl);
  });

  test('pending models stay actionable with a clean download button', async () => {
    // Listing-only catalogue records carry no file metadata yet; the button
    // stays actionable so the install flow can hydrate the model on demand.
    const user = userEvent.setup();
    const onInstall = vi.fn();
    const model = makeModel({ metadataStatus: 'pending', files: [] });

    renderCard(model, { onInstall });

    const downloadButton = screen.getByRole('button', { name: /下载|Install/ });
    expect(downloadButton).toBeEnabled();

    await user.click(downloadButton);
    expect(onInstall).toHaveBeenCalledWith(expect.objectContaining({ repoId: model.repoId }));
  });

  test('disables install when NVIDIA CUDA GPU is required', async () => {
    const user = userEvent.setup();
    const onInstall = vi.fn();
    renderCard(
      makeModel({
        fit: { status: 'unsupported', gpuRequired: true },
      }),
      { onInstall },
    );

    const installButton = screen.getByRole('button', { name: /下载|Install/ });
    expect(installButton).toBeDisabled();
    await user.click(installButton);
    expect(onInstall).not.toHaveBeenCalled();
  });
  test('opens the download sidebar from an active download card', async () => {
    const user = userEvent.setup();
    const onOpenDownload = vi.fn();
    renderCard(makeModel(), { isDownloadActive: true, onOpenDownload });

    await user.click(screen.getByRole('button', { name: /下载中|Downloading/ }));

    expect(onOpenDownload).toHaveBeenCalledOnce();
    expect(screen.queryByText('42%')).not.toBeInTheDocument();
  });

  test('offers a quantization selector when a repo ships multiple GGUF files', async () => {
    // unsloth-style repos bundle several quantizations of one model as files
    // under a single repo; the card must let the user pick which one installs.
    const user = userEvent.setup();
    const onInstall = vi.fn();
    const model = makeModel({
      filePath: 'model-Q4_K_M.gguf',
      files: [
        {
          path: 'model-Q4_K_M.gguf',
          quantization: 'Q4_K_M',
          sizeBytes: 4_683_073_248,
          isRecommended: true,
          downloadUrl: 'https://example.com/q4.gguf',
          sha256: 'b'.repeat(64),
        },
        {
          path: 'model-Q5_K_M.gguf',
          quantization: 'Q5_K_M',
          sizeBytes: 5_444_830_944,
          downloadUrl: 'https://example.com/q5.gguf',
          sha256: 'c'.repeat(64),
        },
      ],
    });
    renderCard(model, { onInstall });

    // The selector shows the recommended file first.
    expect(screen.getByRole('combobox', { name: '选择量化版本' })).toHaveTextContent('Q4_K_M');

    await user.click(screen.getByRole('combobox', { name: '选择量化版本' }));
    await user.click(await screen.findByRole('option', { name: /Q5_K_M/ }));

    await user.click(screen.getByRole('button', { name: /下载/ }));
    expect(onInstall).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: 'model-Q5_K_M.gguf' }),
    );
  });

  test('shows the only quantization inline for single-file repos', () => {
    renderCard(makeModel());
    expect(screen.getByText('Q4_K_M')).toBeVisible();
    expect(screen.queryByRole('combobox', { name: '选择量化版本' })).toBeNull();
  });

  test('split-only repos are installable and install the first part', async () => {
    // QwQ-32B-style repo: a single quantization sharded across many parts.
    const user = userEvent.setup();
    const onInstall = vi.fn();
    const model = makeModel({
      filePath: 'qwq-32b-fp16-00001-of-00017.gguf',
      files: [
        {
          path: 'qwq-32b-fp16-00001-of-00017.gguf',
          sizeBytes: 3_900_000_000,
          isRecommended: true,
          downloadUrl: 'https://example.com/p1.gguf',
          sha256: 'd'.repeat(64),
        },
        {
          path: 'qwq-32b-fp16-00002-of-00017.gguf',
          sizeBytes: 3_900_000_000,
          downloadUrl: 'https://example.com/p2.gguf',
          sha256: 'e'.repeat(64),
        },
      ],
    });
    renderCard(model, { onInstall });

    // A single split variant has nothing to choose, but it must be installable
    // (previously such repos were dropped entirely as "pending").
    expect(screen.queryByRole('combobox', { name: '选择量化版本' })).toBeNull();
    const installButton = screen.getByRole('button', { name: /下载/ });
    expect(installButton).toBeEnabled();

    await user.click(installButton);
    expect(onInstall).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: 'qwq-32b-fp16-00001-of-00017.gguf' }),
    );
  });

  test('renders a visual VRAM fit bar scaled with transform scaleX', () => {
    const { container } = renderCard(
      makeModel({
        fit: { status: 'excellent', estimatedVramMiB: 8192 },
      }),
      {
        hardwareSummary: {
          totalVramMiB: 16384,
          freeVramMiB: 14000,
          gpuCount: 1,
          gpuNames: ['RTX 4080'],
          systemMemoryMiB: 65536,
          freeSystemMemoryMiB: 48000,
          isDualGpu: false,
        },
      },
    );

    const fitBar = container.querySelector('[data-marketplace-vram-fit-bar="true"]');
    expect(fitBar).toBeInTheDocument();
    expect(fitBar?.firstElementChild).toHaveStyle({ transform: 'scaleX(0.5)' });
    expect(fitBar?.firstElementChild).toHaveAttribute('data-fit-percent', '50');
  });

  test('auto-selects highest-quality fitting quant and dynamically recalculates fit on switch', async () => {
    const user = userEvent.setup();
    const dual4090M = {
      totalVramMiB: 32768,
      freeVramMiB: 31000,
      gpuCount: 2,
      gpuNames: ['NVIDIA GeForce RTX 4090 Laptop GPU', 'NVIDIA GeForce RTX 4090 Laptop GPU'],
      gpus: [
        {
          index: 0,
          name: 'NVIDIA GeForce RTX 4090 Laptop GPU',
          totalVramMiB: 16384,
          freeVramMiB: 15500,
        },
        {
          index: 1,
          name: 'NVIDIA GeForce RTX 4090 Laptop GPU',
          totalVramMiB: 16384,
          freeVramMiB: 15500,
        },
      ],
      systemMemoryMiB: 65536,
      freeSystemMemoryMiB: 48000,
      isDualGpu: true,
    };
    const multiQuant = makeModel({
      repoId: 'unsloth/Qwen4-35B-A3B-GGUF',
      name: 'Qwen4-35B-A3B',
      minLlamaCppBuild: 12969,
      filePath: 'qwen4-Q4_K_M.gguf',
      files: [
        {
          path: 'qwen4-Q4_K_M.gguf',
          quantization: 'Q4_K_M',
          sizeBytes: 19 * 1024 ** 3,
          isRecommended: true,
          downloadUrl: 'https://example.com/q4.gguf',
          sha256: 'a'.repeat(64),
        },
        {
          path: 'qwen4-Q5_K_M.gguf',
          quantization: 'Q5_K_M',
          sizeBytes: 23 * 1024 ** 3,
          downloadUrl: 'https://example.com/q5.gguf',
          sha256: 'b'.repeat(64),
        },
        {
          path: 'qwen4-Q8_0.gguf',
          quantization: 'Q8_0',
          sizeBytes: 42 * 1024 ** 3,
          downloadUrl: 'https://example.com/q8.gguf',
          sha256: 'c'.repeat(64),
        },
      ],
    });

    const onOpenRuntimeSettings = vi.fn();
    const { container } = renderCard(multiQuant, {
      hardwareSummary: dual4090M,
      installedRuntimeBuild: 9244,
      onOpenRuntimeSettings,
    });

    // Auto-selects Q5_K_M (highest quality fitting 32GB VRAM) and shows clickable runtime upgrade action for b9244 < b12969
    expect(screen.getByRole('combobox', { name: '选择量化版本' })).toHaveTextContent('Q5_K_M');
    const runtimeWarning = container.querySelector('[data-marketplace-runtime-warning="true"]');
    expect(runtimeWarning).toHaveTextContent('需升级引擎');
    expect(runtimeWarning).toHaveAttribute('aria-label', expect.stringContaining('b12969'));
    await user.click(runtimeWarning as HTMLElement);
    expect(onOpenRuntimeSettings).toHaveBeenCalledOnce();
    expect(screen.getByText(/双卡拆分/)).toBeInTheDocument();

    // Switching sparse MoE Qwen4-35B-A3B to Q8_0 (42GB) on 32GB VRAM + 64GB RAM activates hybrid VRAM+RAM MoE offload
    await user.click(screen.getByRole('combobox', { name: '选择量化版本' }));
    await user.click(await screen.findByRole('option', { name: /Q8_0/ }));
    expect(screen.getByText('适合运行')).toBeInTheDocument();
    expect(container.querySelector('[data-marketplace-hybrid-moe-badge="true"]')).toHaveTextContent(
      '显存+内存 MoE 混跑',
    );
    expect(container.querySelector('[data-marketplace-hybrid-ram-usage="true"]')).toHaveTextContent(
      /\+\d+\.\d GB 内存/,
    );
  });

  test('keeps oversized 70B dense models unsupported without hybrid MoE offload on dual 4090M + 64GB RAM', () => {
    const dual4090M = {
      totalVramMiB: 32768,
      freeVramMiB: 31000,
      gpuCount: 2,
      gpuNames: ['NVIDIA GeForce RTX 4090 Laptop GPU', 'NVIDIA GeForce RTX 4090 Laptop GPU'],
      systemMemoryMiB: 65536,
      freeSystemMemoryMiB: 48000,
      isDualGpu: true,
    };
    const dense70B = makeModel({
      repoId: 'meta-llama/Llama-3.3-70B-Instruct-GGUF',
      name: 'Llama-3.3-70B-Instruct',
      parameterCount: 70,
      fit: undefined,
      filePath: 'llama-3.3-70b-Q4_K_M.gguf',
      files: [
        {
          path: 'llama-3.3-70b-Q4_K_M.gguf',
          quantization: 'Q4_K_M',
          sizeBytes: 42 * 1024 ** 3,
          isRecommended: true,
          downloadUrl: 'https://example.com/llama70b.gguf',
          sha256: 'd'.repeat(64),
        },
      ],
    });

    const { container } = renderCard(dense70B, { hardwareSummary: dual4090M });
    expect(screen.getByText('暂不适配')).toBeInTheDocument();
    expect(container.querySelector('[data-marketplace-hybrid-moe-badge="true"]')).toBeNull();
  });
});
