// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { LlamaCppMemoryPolicy } from '../../../../shared/llamacpp';
import { i18nService } from '../../../services/i18n';
import { LocalInferenceSettingsSheet } from './LocalInferenceSettingsSheet';

beforeEach(() => {
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      platform: 'win32',
      arch: 'x64',
      appInfo: {
        usesBundledLlamaCppRuntime: vi.fn().mockResolvedValue(false),
      },
      llamacpp: {
        status: vi
          .fn()
          .mockResolvedValue({ status: 'installed', checkedAt: '2026-12-14T00:00:00Z' }),
        listBackends: vi.fn().mockResolvedValue({ success: true, backends: [] }),
        onStatusChanged: vi.fn(() => () => undefined),
      },
    },
  });
});

describe('LocalInferenceSettingsSheet', () => {
  test('renders unified flat sections with collapsed developer access by default', async () => {
    const user = userEvent.setup();
    const onSaveMemorySettings = vi.fn();
    const onSaveAccessSettings = vi.fn();
    const prevLang = i18nService.getLanguage();
    try {
      i18nService.setLanguage('zh', { persist: false });
      render(
        <LocalInferenceSettingsSheet
          open
          saving={false}
          importingModels={false}
          modelsDir="/models/local"
          memoryPolicy={LlamaCppMemoryPolicy.Auto}
          memoryBudgetPercent={50}
          systemMemorySnapshot={{
            source: 'system',
            available: true,
            checkedAt: '2026-12-14T00:00:00Z',
            totalMemoryMiB: 65536,
            freeMemoryMiB: 40000,
          }}
          runtimeInstallSnapshot={{ active: false }}
          hasCudaGpu
          allowLanAccess={false}
          willRestartOnSave={false}
          port="8080"
          lanToken=""
          onOpenChange={vi.fn()}
          onPickDirectory={vi.fn()}
          onOpenDirectory={vi.fn()}
          onImportModelFiles={vi.fn()}
          onMemoryPolicyChange={vi.fn()}
          onMemoryBudgetPercentChange={vi.fn()}
          onSaveMemorySettings={onSaveMemorySettings}
          onAllowLanAccessChange={vi.fn()}
          onPortChange={vi.fn()}
          onSaveAccessSettings={onSaveAccessSettings}
          onRegenerateLanToken={vi.fn()}
          onNotify={vi.fn()}
        />,
      );

      expect(screen.getByText('本地推理设置')).toBeInTheDocument();
      expect(screen.getByText('存储与导入')).toBeInTheDocument();
      expect(screen.getByText('显存与内存策略')).toBeInTheDocument();
      expect(screen.getByDisplayValue('/models/local')).toHaveAttribute('readonly');

      // Developer section starts collapsed.
      expect(screen.queryByRole('switch', { name: '允许局域网访问' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: '开发者与局域网访问' }));
      expect(screen.getByRole('switch', { name: '允许局域网访问' })).toBeInTheDocument();
      expect(
        screen.queryByRole('switch', { name: '退出应用后保持服务运行' }),
      ).not.toBeInTheDocument();
      expect(screen.getByLabelText('端口')).toHaveValue(8080);

      const saveButtons = screen.getAllByRole('button', { name: '保存' });
      await user.click(saveButtons[0]);
      expect(onSaveMemorySettings).toHaveBeenCalledOnce();
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });
});
