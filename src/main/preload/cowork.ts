import type { IpcContractApi } from '../../shared/ipc/contract';
import type { coworkContract } from '../../shared/ipc/coworkContract';
import type { workbenchTaskContract } from '../../shared/ipc/workbenchTaskContract';
import { coworkContractChannels } from '../../shared/ipc/coworkContract.channels';
import { workbenchTaskContractChannels } from '../../shared/ipc/workbenchTaskContract.channels';
import type { CoworkRunSnapshot } from '../../shared/cowork/runState';
import type { PiUiEvent } from '../../shared/cowork/piUiEvent';
import { CoworkStreamIpc } from '../../shared/ipc/channels';
import { WorkbenchTaskIpc, type WorkbenchTaskChangedEvent } from '../../shared/workbenchTask';
import { onPush } from './pushChannel';
import { createIpcInvokers } from './createIpcInvokers';

// Cowork sessions and workbench tasks. Invoke methods come from the
// contract channel maps via createIpcInvokers; push subscriptions
// (onStream* / onSessionsChanged / onChanged) stay hand-wired below.
export const coworkApi = {
  cowork: {
    ...createIpcInvokers(coworkContractChannels),
    onStreamRunState: (callback: (snapshot: CoworkRunSnapshot) => void) =>
      onPush(CoworkStreamIpc.RunState, callback),
    onStreamUiEvent: (callback: (event: PiUiEvent) => void) =>
      onPush(CoworkStreamIpc.UiEvent, callback),
    onSessionsChanged: (
      callback: (data: {
        sessionId?: string;
        deletedSessionIds?: string[];
        agentId?: string;
      }) => void,
    ) => onPush(CoworkStreamIpc.SessionsChanged, callback),
  } as IpcContractApi<typeof coworkContract> & {
    onStreamRunState: (callback: (snapshot: CoworkRunSnapshot) => void) => () => void;
    onStreamUiEvent: (callback: (event: PiUiEvent) => void) => () => void;
    onSessionsChanged: (
      callback: (data: {
        sessionId?: string;
        deletedSessionIds?: string[];
        agentId?: string;
      }) => void,
    ) => () => void;
  },

  workbenchTask: {
    ...createIpcInvokers(workbenchTaskContractChannels),
    onChanged: (callback: (event: WorkbenchTaskChangedEvent) => void) =>
      onPush(WorkbenchTaskIpc.Changed, callback),
  } as IpcContractApi<typeof workbenchTaskContract> & {
    onChanged: (callback: (event: WorkbenchTaskChangedEvent) => void) => () => void;
  },
};
