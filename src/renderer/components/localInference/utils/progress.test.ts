import { describe, expect, test } from 'vitest';

import { i18nService } from '../../../services/i18n';
import { formatInstallProgressSummary, formatPullProgress } from './progress';

describe('progress formatting', () => {
  test('surfaces normalized progress.error in formatPullProgress on failure', () => {
    const message = formatPullProgress({
      phase: 'failed',
      error: 'Error: Insufficient disk space\n    at downloadFile (worker.ts:42)',
    });

    expect(message).toBe('Insufficient disk space');
  });

  test('returns primary transfer progress when no error is present', () => {
    const message = formatPullProgress({
      phase: 'downloading-progress',
      completed: 512,
      total: 1024,
      percent: 50,
      speed: 256,
    });

    expect(message).toBe('50% | 512 B / 1.0 KB | 256 B/s');
  });

  test('falls back to phase label when error is blank whitespace', () => {
    const summary = formatInstallProgressSummary({
      phase: 'failed',
      error: '   \n  ',
    });

    expect(summary.error).toBeUndefined();
    expect(formatPullProgress({ phase: 'failed', error: '   ' })).toBe(
      i18nService.t('marketplaceInstallFailed'),
    );
  });
});
