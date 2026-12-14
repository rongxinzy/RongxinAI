// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { LlamaCppModelLaunchLogSessionStatus } from '../../../../shared/llamacpp';
import { i18nService } from '../../../services/i18n';
import { ModelInspectorLogsPanel } from './ModelInspectorLogsPanel';

vi.mock('./LocalInferenceLogViewer', () => ({
  LocalInferenceLogViewer: ({ text, toolbar }: { text: string; toolbar?: React.ReactNode }) => (
    <div>
      <div data-testid="log-toolbar">{toolbar}</div>
      <pre>{text}</pre>
    </div>
  ),
}));

beforeEach(() => {
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      llamacpp: {
        getLatestModelLaunchLogSession: vi.fn().mockResolvedValue({
          sessionId: 'sess-1',
          modelName: 'Qwen3-8B',
          fileName: 'launch.log',
          filePath: '/tmp/launch.log',
          startedAt: '2026-12-14T00:00:00Z',
          updatedAt: '2026-12-14T00:00:01Z',
          status: LlamaCppModelLaunchLogSessionStatus.Succeeded,
          sequence: 1,
        }),
        readModelLaunchLogFile: vi.fn().mockResolvedValue({
          success: true,
          session: {
            sessionId: 'sess-1',
            modelName: 'Qwen3-8B',
            fileName: 'launch.log',
            filePath: '/tmp/launch.log',
            startedAt: '2026-12-14T00:00:00Z',
            updatedAt: '2026-12-14T00:00:01Z',
            status: LlamaCppModelLaunchLogSessionStatus.Succeeded,
            sequence: 1,
          },
          content: 'model loaded successfully',
          startOffset: 0,
          nextOffset: 25,
        }),
        onModelLaunchLog: vi.fn(() => () => undefined),
        onModelLaunchLogCleared: vi.fn(() => () => undefined),
      },
    },
  });
});

describe('ModelInspectorLogsPanel', () => {
  test('populates toolbar with session status, copy, and download actions', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const prevLang = i18nService.getLanguage();
    try {
      i18nService.setLanguage('zh', { persist: false });
      render(<ModelInspectorLogsPanel modelName="Qwen3-8B" />);

      expect(await screen.findByText('model loaded successfully')).toBeInTheDocument();
      expect(screen.getByText('已就绪')).toBeInTheDocument();

      const copyButton = screen.getByRole('button', { name: '复制日志' });
      const downloadButton = screen.getByRole('button', { name: '下载日志' });
      expect(copyButton).not.toBeDisabled();
      expect(downloadButton).not.toBeDisabled();

      await user.click(copyButton);
      expect(writeText).toHaveBeenCalledWith('model loaded successfully');
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });
});
