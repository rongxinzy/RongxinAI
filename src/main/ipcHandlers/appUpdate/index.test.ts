import { ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { expect, test, vi } from 'vitest';

import {
  AppUpdateChannelPreference,
  AppUpdateFailureStage,
  AppUpdateStatus,
  type AppUpdateRuntimeState,
} from '../../../shared/appUpdate/constants';
import { appSystemContract } from '../../../shared/ipc/appSystemContract';
import type { AppUpdateCoordinatorPort } from '../../updater/velopackUpdater';
import { registerAppUpdateIpc } from './index';

function makeState(overrides: Partial<AppUpdateRuntimeState> = {}): AppUpdateRuntimeState {
  return {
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
  };
}

test('appUpdate IPC handlers report truthful success flags and reveal verified readyFilePath', async () => {
  using registration = vi.spyOn(ipcMain, 'handle');
  using revealSpy = vi.spyOn(shell, 'showItemInFolder').mockImplementation(() => {});

  let currentState = makeState({ status: AppUpdateStatus.Downloading });
  const coordinator: AppUpdateCoordinatorPort = {
    getChannelPreference: () => AppUpdateChannelPreference.Stable,
    setChannelPreference: vi.fn(),
    getState: () => currentState,
    checkNow: vi.fn(),
    retryDownload: vi
      .fn()
      .mockImplementationOnce(async () => {
        currentState = makeState({
          status: AppUpdateStatus.Error,
          failureStage: AppUpdateFailureStage.Download,
        });
        return currentState;
      })
      .mockImplementationOnce(async () => {
        currentState = makeState({
          status: AppUpdateStatus.Ready,
          readyFilePath: '/tmp/ZhiYuanAgent-2.0.0-full.nupkg',
          readyFileHash: 'a'.repeat(64),
        });
        return currentState;
      }),
    pauseDownload: () => currentState,
    resumeDownload: () => currentState,
    cancelDownload: () => {
      if (currentState.status === AppUpdateStatus.Downloading) {
        currentState = makeState({ status: AppUpdateStatus.Available });
      }
      return currentState;
    },
    installReadyUpdate: vi.fn(),
    shutdown: vi.fn(async () => {}),
    dispose: vi.fn(),
  };

  registerAppUpdateIpc({
    getAppUpdateCoordinator: () => coordinator,
    hasRunningSessions: () => false,
  });

  const invoke = (channel: string) => {
    const entry = registration.mock.calls.find(([ch]) => ch === channel);
    if (!entry) throw new Error(`Missing handler for ${channel}`);
    return entry[1]({} as IpcMainInvokeEvent);
  };

  // Pause & resume are unsupported in Velopack and honestly return success: false.
  await expect(invoke(appSystemContract.appUpdatePauseDownload.channel)).resolves.toMatchObject({
    success: false,
  });
  await expect(invoke(appSystemContract.appUpdateResumeDownload.channel)).resolves.toMatchObject({
    success: false,
  });

  // Cancel reports true only when cancelling an active transfer, false when idle/available.
  await expect(invoke(appSystemContract.appUpdateCancelDownload.channel)).resolves.toMatchObject({
    success: true,
    state: { status: AppUpdateStatus.Available },
  });
  await expect(invoke(appSystemContract.appUpdateCancelDownload.channel)).resolves.toMatchObject({
    success: false,
  });

  // Retry reports success: false on Error, true on Ready, and reveal opens readyFilePath.
  await expect(invoke(appSystemContract.appUpdateRetryDownload.channel)).resolves.toMatchObject({
    success: false,
    state: { status: AppUpdateStatus.Error },
  });
  await expect(invoke(appSystemContract.appUpdateRetryDownload.channel)).resolves.toMatchObject({
    success: true,
    state: { status: AppUpdateStatus.Ready },
  });
  await expect(invoke(appSystemContract.appUpdateRevealDownload.channel)).resolves.toEqual({
    success: true,
    path: '/tmp/ZhiYuanAgent-2.0.0-full.nupkg',
  });
  expect(revealSpy).toHaveBeenCalledWith('/tmp/ZhiYuanAgent-2.0.0-full.nupkg');
});
