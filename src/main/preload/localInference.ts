import { ipcRenderer } from 'electron';

import { HardwareIpc } from '../../shared/ipc/channels';
import { LlamaCppIpcChannel } from '../../shared/llamacpp/constants';
import { llamacppContractChannels } from '../../shared/ipc/llamacppContract.channels';
import { strataContractChannels } from '../../shared/ipc/strataContract.channels';
import { StrataIpcChannel } from '../../shared/strata/constants';
import { createIpcInvokers } from './createIpcInvokers';
import { onPush, onPushVoid } from './pushChannel';

// Local inference runtimes (llama.cpp and Strata) plus hardware probes.
export const localInferenceApi = {
  llamacpp: {
    ...createIpcInvokers(llamacppContractChannels),
    onStatusChanged: (callback: (snapshot: unknown) => void) =>
      onPush(LlamaCppIpcChannel.StatusChanged, callback),
    onModelBindingsChanged: (callback: () => void) =>
      onPushVoid(LlamaCppIpcChannel.ModelBindingsChanged, callback),
    onInstallProgress: (callback: (progress: unknown) => void) =>
      onPush(LlamaCppIpcChannel.InstallProgress, callback),
    onModelLaunchLog: (callback: (event: unknown) => void) =>
      onPush(LlamaCppIpcChannel.ModelLaunchLog, callback),
    onModelLaunchLogCleared: (callback: (event: unknown) => void) =>
      onPush(LlamaCppIpcChannel.ModelLaunchLogCleared, callback),
    onModelLaunchLogWindowTargetChanged: (callback: (target: unknown) => void) =>
      onPush(LlamaCppIpcChannel.ModelLaunchLogWindowTargetChanged, callback),
    onPullProgress: (
      callback: (payload: { name: string; chunk: Record<string, unknown> }) => void,
    ) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: Record<string, unknown>) => {
        const name = String(progress?.modelId || progress?.modelName || '');
        callback({ name, chunk: { ...progress, status: progress?.phase } });
      };
      ipcRenderer.on(LlamaCppIpcChannel.InstallProgress, handler);
      return () => {
        ipcRenderer.removeListener(LlamaCppIpcChannel.InstallProgress, handler);
      };
    },
  },

  hardware: {
    nvidiaSmi: () => ipcRenderer.invoke(HardwareIpc.NvidiaSmi),
    systemMemory: () => ipcRenderer.invoke(HardwareIpc.SystemMemory),
  },

  strata: {
    ...createIpcInvokers(strataContractChannels),
    onStatusChanged: (callback: (snapshot: unknown) => void) =>
      onPush(StrataIpcChannel.StatusChanged, callback),
  },
};
