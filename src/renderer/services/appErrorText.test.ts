import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { appErrorText, reportAppError } from './appErrorText';
import { i18nService } from './i18n';

const CJK = /[\u4e00-\u9fff]/;

beforeEach(() => i18nService.setLanguage('zh', { persist: false }));
afterEach(() => i18nService.setLanguage('zh', { persist: false }));

describe('app error text', () => {
  test('classifies an aborted turn instead of printing the raw engine text', () => {
    const text = appErrorText('This operation was aborted');
    expect(text).toBe(i18nService.t('coworkErrorStreamInterrupted'));
    expect(text).toMatch(CJK);
  });

  test('classifies a stalled turn that only carries the watchdog message', () => {
    expect(appErrorText('The model produced no output for 120s, so the turn was stopped.')).toBe(
      i18nService.t('coworkErrorTurnTimeout'),
    );
  });

  test('keeps a cleaned reason for third-party failures', () => {
    const text = appErrorText('git push failed with exit code 128.');
    expect(text).toBe('操作失败：git push failed with exit code 128');
  });

  test('falls back to the caller copy when there is no error', () => {
    expect(appErrorText(undefined)).toBe(i18nService.t('operationFailed'));
    expect(appErrorText('', 'coworkQueueUpdateFailed')).toBe(
      i18nService.t('coworkQueueUpdateFailed'),
    );
  });

  test('sends the raw detail to the application log', () => {
    const fromRenderer = vi.fn();
    vi.stubGlobal('window', { electron: { log: { fromRenderer } } });
    try {
      const text = reportAppError(new Error('This operation was aborted'), undefined, 'App');
      expect(text).toBe(i18nService.t('coworkErrorStreamInterrupted'));
      expect(fromRenderer).toHaveBeenCalledWith('error', 'App', 'This operation was aborted');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
