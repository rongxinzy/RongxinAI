// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  LlamaCppIpcChannel,
  LlamaCppModelLaunchLogPhase,
  type LlamaCppModelLaunchLogClearedEvent,
  type LlamaCppModelLaunchLogEvent,
} from '../../../../shared/llamacpp';
import { registerLlamaCppModelLaunchLogIpcHandlers } from '../../../../main/ipcHandlers/llamacppModelLaunchLogs';
import { createLlamaCppModelLaunchLogger } from '../../../../main/libs/llamacppModelLaunchLog';
import { LlamaCppRouterLogSplitter } from '../../../../main/libs/llamacppRouterLogSplitter';
import { i18nService } from '../../../services/i18n';
import { ModelInspectorLogsPanel } from './ModelInspectorLogsPanel';

const ipcMocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcMocks.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('./LocalInferenceLogViewer', () => ({
  LocalInferenceLogViewer: ({ text, toolbar }: { text: string; toolbar?: React.ReactNode }) => (
    <div>
      <div data-testid="log-toolbar">{toolbar}</div>
      <pre data-testid="log-output">{text}</pre>
    </div>
  ),
}));

let userDataPath = '';
let logListeners: Array<(event: LlamaCppModelLaunchLogEvent) => void> = [];
let clearListeners: Array<(event: LlamaCppModelLaunchLogClearedEvent) => void> = [];
let logIpc: ReturnType<typeof registerLlamaCppModelLaunchLogIpcHandlers>;

beforeEach(() => {
  ipcMocks.handlers.clear();
  logListeners = [];
  clearListeners = [];
  userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'model-inspector-logs-'));
  logIpc = registerLlamaCppModelLaunchLogIpcHandlers({
    userDataPath,
    broadcast: (channel, payload) => {
      if (channel === LlamaCppIpcChannel.ModelLaunchLog) {
        for (const listener of logListeners) listener(payload as LlamaCppModelLaunchLogEvent);
      } else if (channel === LlamaCppIpcChannel.ModelLaunchLogCleared) {
        for (const listener of clearListeners)
          listener(payload as LlamaCppModelLaunchLogClearedEvent);
      }
    },
  });

  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      llamacpp: {
        getLatestModelLaunchLogSession: (input?: { modelName?: string }) =>
          Promise.resolve(
            ipcMocks.handlers.get(LlamaCppIpcChannel.GetLatestModelLaunchLogSession)!(
              undefined,
              input,
            ),
          ),
        readModelLaunchLogFile: (input: { sessionId: string; offset?: number }) =>
          Promise.resolve(
            ipcMocks.handlers.get(LlamaCppIpcChannel.ReadModelLaunchLogFile)!(undefined, input),
          ),
        onModelLaunchLog: (cb: (event: LlamaCppModelLaunchLogEvent) => void) => {
          logListeners.push(cb);
          return () => {
            logListeners = logListeners.filter(fn => fn !== cb);
          };
        },
        onModelLaunchLogCleared: (cb: (event: LlamaCppModelLaunchLogClearedEvent) => void) => {
          clearListeners.push(cb);
          return () => {
            clearListeners = clearListeners.filter(fn => fn !== cb);
          };
        },
      },
    },
  });
});

afterEach(() => {
  fs.rmSync(userDataPath, { recursive: true, force: true });
});

describe('ModelInspectorLogsPanel', () => {
  test('drives real Starting -> Succeeded, Failed (preserving OOM stderr), and Cleared status transitions', async () => {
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

      // Initially idle with disabled copy/download buttons.
      expect(await screen.findByText('未启动')).toBeInTheDocument();
      const copyButton = screen.getByRole('button', { name: '复制日志' });
      const downloadButton = screen.getByRole('button', { name: '下载日志' });
      expect(copyButton).toBeDisabled();
      expect(downloadButton).toBeDisabled();

      // Launch 1: Requested -> live splitter stdout -> Succeeded.
      const splitter = new LlamaCppRouterLogSplitter({
        userDataPath,
        createWriter: logIpc.createRouterLogWriter,
      });
      const logger1 = createLlamaCppModelLaunchLogger({
        modelName: 'Qwen3-8B',
        emit: logIpc.sendModelLaunchLog,
      });

      await act(async () => {
        logger1.info(LlamaCppModelLaunchLogPhase.Requested, undefined, { modelName: 'Qwen3-8B' });
        splitter.appendChunk(
          [
            '0.10.000.001 I srv load: spawning server instance with name=Qwen3-8B on port 49111',
            '[49111] 0.10.001.000 I srv main: model loaded',
          ].join('\n') + '\n',
          'stdout',
        );
        await splitter.idle();
      });

      await waitFor(() => {
        expect(screen.getByText('加载中')).toBeInTheDocument();
        expect(screen.getByTestId('log-output').textContent).toContain('main: model loaded');
      });

      await act(async () => {
        logger1.info(LlamaCppModelLaunchLogPhase.Succeeded, undefined, { runningModelCount: 1 });
      });

      await waitFor(() => {
        expect(screen.getByText('已就绪')).toBeInTheDocument();
      });
      expect(copyButton).not.toBeDisabled();
      expect(downloadButton).not.toBeDisabled();

      await user.click(copyButton);
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('main: model loaded'));

      // Launch 2: CUDA OOM stderr + Failed keeps real OOM lines in the same failed session.
      const logger2 = createLlamaCppModelLaunchLogger({
        modelName: 'Qwen3-8B',
        emit: logIpc.sendModelLaunchLog,
      });
      await act(async () => {
        logger2.info(LlamaCppModelLaunchLogPhase.Requested, undefined, { modelName: 'Qwen3-8B' });
        splitter.appendChunk(
          [
            '0.20.000.001 I srv load: spawning server instance with name=Qwen3-8B on port 49112',
            '[49112] ggml-cuda: CUDA error: out of memory',
          ].join('\n') + '\n',
          'stderr',
        );
        await splitter.idle();
        logger2.error(LlamaCppModelLaunchLogPhase.Failed, undefined, 'out of memory');
      });

      await waitFor(() => {
        expect(screen.getByText('加载失败')).toBeInTheDocument();
        expect(screen.getByTestId('log-output').textContent).toContain(
          'ggml-cuda: CUDA error: out of memory',
        );
      });

      // Clear resets back to idle.
      await act(async () => {
        logIpc.clearModelLaunchLog('Qwen3-8B');
      });
      await waitFor(() => {
        expect(screen.getByText('未启动')).toBeInTheDocument();
      });
    } finally {
      i18nService.setLanguage(prevLang, { persist: false });
    }
  });
});
