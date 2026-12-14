import {
  LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID,
  type LlamaCppInstallProgress,
  type LlamaCppRuntimeInstallSnapshot,
} from '../../../../shared/llamacpp';
import { useCallback, useEffect, useRef, useState } from 'react';

import { i18nService } from '../../../services/i18n';
import { showAppToast } from '../../../services/toastNotification';
import { isInstallTerminalPhase } from '../utils/progress';
import { isRuntimeInstallActive } from './useRuntimeInstallProgress';

const RuntimeInstallNotificationPhase = {
  Done: 'done',
  Cancelled: 'cancelled',
} as const;

const idleRuntimeInstallSnapshot: LlamaCppRuntimeInstallSnapshot = { active: false };

const continuationListeners = new Set<() => void>();

export function requestRuntimeInstallBackgroundContinuation(): void {
  continuationListeners.forEach(listener => listener());
}

type RuntimeInstallBackgroundNotificationsInput = {
  enabled?: boolean;
  isVisible: boolean;
  snapshot?: LlamaCppRuntimeInstallSnapshot;
  refresh?: () => Promise<LlamaCppRuntimeInstallSnapshot>;
};

function showGlobalToast(message: string, isError = false): void {
  showAppToast({ message, durationMs: 4_000, isError });
}

function getRuntimeVersion(snapshot: LlamaCppRuntimeInstallSnapshot): string | undefined {
  return snapshot.progress?.modelName?.trim() || undefined;
}

export function useRuntimeInstallBackgroundNotifications({
  enabled = true,
  isVisible,
  snapshot: externalSnapshot,
  refresh: externalRefresh,
}: RuntimeInstallBackgroundNotificationsInput) {
  const [internalSnapshot, setInternalSnapshot] = useState<LlamaCppRuntimeInstallSnapshot>(
    idleRuntimeInstallSnapshot,
  );
  const previousVisibleRef = useRef(isVisible);
  const backgroundTaskRef = useRef(false);

  const snapshot = externalSnapshot ?? internalSnapshot;

  useEffect(() => {
    if (!enabled || externalSnapshot !== undefined) return;
    const subscribe = window.electron?.llamacpp?.onInstallProgress;
    if (!subscribe) return;
    return subscribe((progress: LlamaCppInstallProgress) => {
      if (progress.modelId !== LLAMACPP_RUNTIME_INSTALL_PROGRESS_ID) return;
      setInternalSnapshot({
        active: !isInstallTerminalPhase(progress.phase),
        progress,
      });
    });
  }, [enabled, externalSnapshot]);

  const refresh = useCallback(async (): Promise<LlamaCppRuntimeInstallSnapshot> => {
    if (externalRefresh) return externalRefresh();
    const getSnapshot = window.electron?.llamacpp?.getRuntimeInstallSnapshot;
    if (!getSnapshot) return idleRuntimeInstallSnapshot;
    const nextSnapshot = await getSnapshot();
    setInternalSnapshot(nextSnapshot);
    return nextSnapshot;
  }, [externalRefresh]);

  const notifyBackgroundContinuation = useCallback(async () => {
    if (!enabled) return;
    const nextSnapshot = await refresh().catch(() => idleRuntimeInstallSnapshot);
    if (!isRuntimeInstallActive(nextSnapshot) || backgroundTaskRef.current) return;

    backgroundTaskRef.current = true;
    const version = getRuntimeVersion(nextSnapshot);
    showGlobalToast(
      version
        ? i18nService
            .t('localInferenceRuntimeBackgroundInstallContinues')
            .replace('{version}', version)
        : i18nService.t('localInferenceRuntimeBackgroundInstallContinuesGeneric'),
    );
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled) return;
    const listener = () => {
      void notifyBackgroundContinuation();
    };
    continuationListeners.add(listener);
    return () => {
      continuationListeners.delete(listener);
    };
  }, [enabled, notifyBackgroundContinuation]);

  useEffect(() => {
    const wasVisible = previousVisibleRef.current;
    previousVisibleRef.current = isVisible;
    if (enabled && wasVisible && !isVisible) void notifyBackgroundContinuation();
  }, [enabled, isVisible, notifyBackgroundContinuation]);

  useEffect(() => {
    if (!enabled) return;
    const progress = snapshot.progress;
    if (!progress || snapshot.active || !isInstallTerminalPhase(progress.phase)) return;
    if (!backgroundTaskRef.current) return;

    const version = getRuntimeVersion(snapshot);
    backgroundTaskRef.current = false;
    if (progress.phase === RuntimeInstallNotificationPhase.Done) {
      showGlobalToast(
        version
          ? i18nService
              .t('localInferenceRuntimeBackgroundInstallDone')
              .replace('{version}', version)
          : i18nService.t('localInferenceRuntimeReady'),
      );
      return;
    }
    if (progress.phase === RuntimeInstallNotificationPhase.Cancelled) {
      showGlobalToast(i18nService.t('localInferenceRuntimeInstallCancelled'));
      return;
    }
    showGlobalToast(
      version
        ? i18nService
            .t('localInferenceRuntimeBackgroundInstallFailed')
            .replace('{version}', version)
        : i18nService.t('localInferenceRuntimeMissing'),
      true,
    );
  }, [enabled, snapshot]);

  return { notifyBackgroundContinuation };
}
