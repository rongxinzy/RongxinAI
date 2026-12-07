import { describe, expect, test } from 'vitest';

import {
  AppUpdateFailureStage,
  type AppUpdateInfo,
  AppUpdateInstallOutcome,
  type AppUpdateRuntimeState,
  AppUpdateStatus,
} from '../../../../shared/appUpdate/constants';
import {
  resolveUpdateViewModel,
  UpdateRetryAction,
  UpdateViewMode,
  validLatestVersion,
} from './updateViewModel';

const makeInfo = (overrides: Partial<AppUpdateInfo> = {}): AppUpdateInfo => ({
  latestVersion: '2026.8.1',
  url: 'https://example.com/download',
  expectedSize: 1024,
  expectedSha256: 'a'.repeat(64),
  desync: {
    format: 'caidx',
    indexUrl: 'https://example.com/app.caidx',
    indexSize: 128,
    indexSha256: 'b'.repeat(64),
    chunkStores: ['https://example.com/chunks/'],
    unpackedSize: 4096,
  },
  manualDownloadOnly: false,
  mandatory: false,
  minimumSupportedVersion: null,
  ...overrides,
});

const makeState = (overrides: Partial<AppUpdateRuntimeState> = {}): AppUpdateRuntimeState => ({
  status: AppUpdateStatus.Idle,
  source: null,
  info: null,
  progress: null,
  lastCheckedAt: null,
  readyFilePath: null,
  readyFileHash: null,
  errorMessage: null,
  failureStage: null,
  lastInstallResult: null,
  ...overrides,
});

describe('validLatestVersion', () => {
  test('returns trimmed version or null for missing/blank values', () => {
    expect(validLatestVersion(null)).toBeNull();
    expect(validLatestVersion(undefined)).toBeNull();
    expect(validLatestVersion(makeInfo({ latestVersion: '' }))).toBeNull();
    expect(validLatestVersion(makeInfo({ latestVersion: '   ' }))).toBeNull();
    expect(validLatestVersion(makeInfo({ latestVersion: ' 2026.8.2 ' }))).toBe('2026.8.2');
  });
});

describe('resolveUpdateViewModel', () => {
  test('maps idle without lastCheckedAt to idle, and idle with lastCheckedAt to up_to_date', () => {
    const idle = resolveUpdateViewModel(makeState({ status: AppUpdateStatus.Idle }));
    expect(idle.mode).toBe(UpdateViewMode.Idle);
    expect(idle.canCheck).toBe(true);
    expect(idle.isBusy).toBe(false);

    const checkedIdle = resolveUpdateViewModel(
      makeState({ status: AppUpdateStatus.Idle, lastCheckedAt: 1_700_000_000_000 }),
    );
    expect(checkedIdle.mode).toBe(UpdateViewMode.UpToDate);
    expect(checkedIdle.canCheck).toBe(true);

    const upToDate = resolveUpdateViewModel(
      makeState({ status: AppUpdateStatus.UpToDate, lastCheckedAt: 1_700_000_000_000 }),
    );
    expect(upToDate.mode).toBe(UpdateViewMode.UpToDate);
    expect(upToDate.canCheck).toBe(true);
  });

  test('marks checking, verifying, and installing as busy states', () => {
    for (const status of [
      AppUpdateStatus.Checking,
      AppUpdateStatus.Verifying,
      AppUpdateStatus.Installing,
    ]) {
      const vm = resolveUpdateViewModel(makeState({ status, info: makeInfo() }));
      expect(vm.mode).toBe(status);
      expect(vm.isBusy).toBe(true);
      expect(vm.canCheck).toBe(false);
    }
  });

  test('maps downloading, paused, available, and ready modes accurately', () => {
    const available = resolveUpdateViewModel(
      makeState({
        status: AppUpdateStatus.Available,
        info: makeInfo({ manualDownloadOnly: true }),
      }),
    );
    expect(available.mode).toBe(UpdateViewMode.Available);
    expect(available.latestVersion).toBe('2026.8.1');
    expect(available.manualDownloadOnly).toBe(true);

    const downloading = resolveUpdateViewModel(
      makeState({ status: AppUpdateStatus.Downloading, info: makeInfo() }),
    );
    expect(downloading.mode).toBe(UpdateViewMode.Downloading);
    expect(downloading.isBusy).toBe(false);

    const paused = resolveUpdateViewModel(
      makeState({ status: AppUpdateStatus.Paused, info: makeInfo() }),
    );
    expect(paused.mode).toBe(UpdateViewMode.Paused);

    const ready = resolveUpdateViewModel(
      makeState({ status: AppUpdateStatus.Ready, info: makeInfo() }),
    );
    expect(ready.mode).toBe(UpdateViewMode.Ready);
    expect(ready.latestVersion).toBe('2026.8.1');
  });

  test('falls back to idle when available or ready has empty or missing latestVersion', () => {
    for (const status of [AppUpdateStatus.Available, AppUpdateStatus.Ready]) {
      expect(
        resolveUpdateViewModel(makeState({ status, info: makeInfo({ latestVersion: '' }) })).mode,
      ).toBe(UpdateViewMode.Idle);
      expect(resolveUpdateViewModel(makeState({ status, info: null })).mode).toBe(
        UpdateViewMode.Idle,
      );
    }
  });

  test('distinguishes error retryAction from failureStage and valid latestVersion', () => {
    expect(
      resolveUpdateViewModel(
        makeState({
          status: AppUpdateStatus.Error,
          failureStage: AppUpdateFailureStage.Check,
          info: makeInfo(),
        }),
      ).retryAction,
    ).toBe(UpdateRetryAction.Check);

    expect(
      resolveUpdateViewModel(
        makeState({
          status: AppUpdateStatus.Error,
          failureStage: AppUpdateFailureStage.Download,
          info: makeInfo(),
        }),
      ).retryAction,
    ).toBe(UpdateRetryAction.Download);

    expect(
      resolveUpdateViewModel(
        makeState({
          status: AppUpdateStatus.Error,
          failureStage: AppUpdateFailureStage.Verify,
          info: makeInfo(),
        }),
      ).retryAction,
    ).toBe(UpdateRetryAction.Download);

    expect(
      resolveUpdateViewModel(
        makeState({
          status: AppUpdateStatus.Error,
          failureStage: AppUpdateFailureStage.Install,
          info: makeInfo(),
        }),
      ).retryAction,
    ).toBe(UpdateRetryAction.Install);

    expect(
      resolveUpdateViewModel(
        makeState({
          status: AppUpdateStatus.Error,
          failureStage: AppUpdateFailureStage.Install,
          info: makeInfo({ latestVersion: ' ' }),
          errorMessage: 'Checksum verification failed',
        }),
      ),
    ).toMatchObject({
      retryAction: UpdateRetryAction.Check,
      canDownloadStandalone: true,
      errorMessage: 'Checksum verification failed',
    });
  });

  test('computes hasVisibleLastInstallResult cleanly', () => {
    expect(
      resolveUpdateViewModel(
        makeState({
          status: AppUpdateStatus.Idle,
          lastInstallResult: {
            outcome: AppUpdateInstallOutcome.Succeeded,
            targetVersion: '2026.8.1',
            detail: null,
            recordedAt: 1,
          },
        }),
      ).hasVisibleLastInstallResult,
    ).toBe(true);

    expect(
      resolveUpdateViewModel(
        makeState({
          status: AppUpdateStatus.Idle,
          lastInstallResult: {
            outcome: AppUpdateInstallOutcome.Succeeded,
            targetVersion: '   ',
            detail: null,
            recordedAt: 1,
          },
        }),
      ).hasVisibleLastInstallResult,
    ).toBe(false);

    expect(
      resolveUpdateViewModel(
        makeState({
          status: AppUpdateStatus.Idle,
          lastInstallResult: {
            outcome: AppUpdateInstallOutcome.Failed,
            targetVersion: '',
            detail: 'boom',
            recordedAt: 1,
          },
        }),
      ).hasVisibleLastInstallResult,
    ).toBe(true);

    expect(
      resolveUpdateViewModel(
        makeState({
          status: AppUpdateStatus.Idle,
          lastInstallResult: {
            outcome: AppUpdateInstallOutcome.Pending,
            targetVersion: '2026.8.1',
            detail: null,
            recordedAt: 1,
          },
        }),
      ).hasVisibleLastInstallResult,
    ).toBe(false);

    expect(
      resolveUpdateViewModel(
        makeState({
          status: AppUpdateStatus.Installing,
          lastInstallResult: {
            outcome: AppUpdateInstallOutcome.Failed,
            targetVersion: '2026.8.1',
            detail: 'boom',
            recordedAt: 1,
          },
        }),
      ).hasVisibleLastInstallResult,
    ).toBe(false);
  });
});
