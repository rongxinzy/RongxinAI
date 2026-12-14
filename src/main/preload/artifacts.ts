import type { ArtifactStageEvent, CoworkPersistedArtifact } from '../../shared/cowork/artifacts';
import type { IpcContractApi } from '../../shared/ipc/contract';
import type { artifactsContract } from '../../shared/ipc/artifactsContract';
import { ArtifactIpc } from '../../shared/ipc/channels';
import { artifactsContractChannels } from '../../shared/ipc/artifactsContract.channels';
import { onPush } from './pushChannel';
import { createIpcInvokers } from './createIpcInvokers';

export interface ArtifactUpsertEvent {
  scopeId: string;
  artifact: CoworkPersistedArtifact;
}

// Artifact ledger: live event-time artifact upserts, stage controls, and scoped
// reads. Invoke methods come from the contract channel map; push subscriptions
// stay hand-wired.
export const artifactsApi = {
  artifacts: {
    onUpsert: (callback: (event: ArtifactUpsertEvent) => void) =>
      onPush<ArtifactUpsertEvent>(ArtifactIpc.Upsert, callback),
    onStage: (callback: (event: ArtifactStageEvent) => void) =>
      onPush<ArtifactStageEvent>(ArtifactIpc.Stage, callback),
    ...createIpcInvokers(artifactsContractChannels),
  } as IpcContractApi<typeof artifactsContract> & {
    /** Live artifact upserts for any scope (session or coding lane). */
    onUpsert: (callback: (event: ArtifactUpsertEvent) => void) => () => void;
    /** Model-driven stage control events (present, remove, collapse). */
    onStage: (callback: (event: ArtifactStageEvent) => void) => () => void;
  },
};
