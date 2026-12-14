// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { i18nService } from '../../../services/i18n';
import { RuntimeInstallCard } from './RuntimeInstallCard';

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
          .mockResolvedValue({ status: 'not-installed', checkedAt: '2026-12-14T00:00:00Z' }),
        listBackends: vi.fn().mockResolvedValue({
          success: true,
          backends: [
            {
              version: 'b14500',
              backend: 'cuda-12.4',
              versionBackend: 'b14500-cuda-12.4',
              platform: 'win32',
              arch: 'x64',
              accelerator: 'cuda',
              installed: false,
              recommended: true,
              current: false,
              source: 'manifest',
            },
          ],
          recommended: {
            version: 'b14500',
            backend: 'cuda-12.4',
            versionBackend: 'b14500-cuda-12.4',
          },
        }),
        installBackend: vi.fn().mockResolvedValue({ success: true }),
        cancelRuntimeInstall: vi.fn().mockResolvedValue({ cancelled: true }),
        onStatusChanged: vi.fn(() => () => undefined),
      },
    },
  });
});

describe('RuntimeInstallCard', () => {
  test('tucks version selector behind disclosure and keeps install CTA one-click', async () => {
    const user = userEvent.setup();
    const prevLang = i18nService.getLanguage();
    try {
      i18nService.setLanguage('zh', { persist: false });
      render(
        <RuntimeInstallCard runtimeInstallSnapshot={{ active: false }} hasCudaGpu hideTitle />,
      );

      const installButton = await screen.findByRole('button', { name: '安装推理引擎' });
      expect(installButton).toBeEnabled();
      expect(screen.queryByText('b14500-cuda-12.4')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: '选择指定版本' }));
      expect(screen.getByText('b14500-cuda-12.4')).toBeInTheDocument();
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });
});
