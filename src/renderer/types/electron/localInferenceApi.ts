/**
 * Local inference preload surface, split from `../electron.d.ts`.
 *
 * Covers the llama.cpp and Strata runtimes, the model marketplace search,
 * hardware snapshots.
 */
import type { NvidiaSmiSnapshot, SystemMemorySnapshot } from '../../../shared/hardware';
import type {
  LlamaCppModelLaunchLogClearedEvent,
  LlamaCppModelLaunchLogEvent,
  LlamaCppModelLaunchLogWindowTarget,
} from '../../../shared/llamacpp';
import type { LlamaCppStatusSnapshot, LlamaCppInstallProgress } from '../../../shared/llamacpp';
import type { IpcContractApi } from '../../../shared/ipc/contract';
import type { marketplaceContract } from '../../../shared/marketplace/contract';
import type { llamacppContract } from '../../../shared/ipc/llamacppContract';
import type { strataContract } from '../../../shared/ipc/strataContract';
import type { StrataStatusSnapshot } from '../../../shared/strata/types';

/**
 * llama.cpp surface: invoke methods derive from the zod contract (work
 * package M.4); push subscriptions stay hand-typed.
 */
export interface LlamaCppApi extends Omit<
  IpcContractApi<typeof llamacppContract>,
  | 'onStatusChanged'
  | 'onModelBindingsChanged'
  | 'onInstallProgress'
  | 'onModelLaunchLog'
  | 'onModelLaunchLogCleared'
  | 'onModelLaunchLogWindowTargetChanged'
  | 'onPullProgress'
> {
  onStatusChanged: (callback: (snapshot: LlamaCppStatusSnapshot) => void) => () => void;
  onModelBindingsChanged: (callback: () => void) => () => void;
  onInstallProgress: (callback: (progress: LlamaCppInstallProgress) => void) => () => void;
  onModelLaunchLog: (callback: (event: LlamaCppModelLaunchLogEvent) => void) => () => void;
  onModelLaunchLogCleared: (
    callback: (event: LlamaCppModelLaunchLogClearedEvent) => void,
  ) => () => void;
  onModelLaunchLogWindowTargetChanged: (
    callback: (target: LlamaCppModelLaunchLogWindowTarget) => void,
  ) => () => void;
  onPullProgress: (
    callback: (payload: { name: string; chunk: Record<string, unknown> }) => void,
  ) => () => void;
}

export interface MarketplaceApi extends IpcContractApi<typeof marketplaceContract> {}

export interface HardwareApi {
  nvidiaSmi: () => Promise<NvidiaSmiSnapshot>;
  systemMemory: () => Promise<SystemMemorySnapshot>;
}

export interface StrataApi extends Omit<IpcContractApi<typeof strataContract>, 'onStatusChanged'> {
  onStatusChanged: (callback: (snapshot: StrataStatusSnapshot) => void) => () => void;
}
