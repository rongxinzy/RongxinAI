/**
 * Agent preload surface, split from `../electron.d.ts`.
 *
 * Covers agent profiles/preset experts plus the per-session workbench task
 * surface. `delete`, `importExpertPackage` and `getPresetExperts` derive from
 * the zod IPC contract (`src/shared/ipc/providersContract.ts`); the
 * list/get/create/update methods unwrap the success envelope in the
 * preload and keep their unwrapped signatures.
 * The workbench invoke signatures derive from the zod IPC contract
 * (`src/shared/ipc/workbenchTaskContract.ts`);
 * their result rows are main-owned projections, so the shared result
 * interfaces re-pin what the contracts declare as envelope-only fields.
 */
import type { IpcContractApi } from '../../../shared/ipc/contract';
import type { workbenchTaskContract } from '../../../shared/ipc/workbenchTaskContract';
import type {
  WorkbenchTaskActionResult,
  WorkbenchTaskChangedEvent,
  WorkbenchTaskExportResult,
  WorkbenchTaskListResult,
} from '../../../shared/workbenchTask';
import type { Agent } from '../agent';
import type { providersContract } from '../../../shared/ipc/providersContract';

type ProvidersContractApi = IpcContractApi<typeof providersContract>;

type WorkbenchTaskContractApi = IpcContractApi<typeof workbenchTaskContract>;

/**
 * Contract-derived surface with the row types re-pinned to the shared result
 * interfaces. Re-pinned methods are omitted from the contract view before the
 * intersection (an intersection of two signatures never replaces a member);
 * the arg signatures of the remaining methods stay locked to the contract.
 */
export type WorkbenchTaskApi = Omit<
  WorkbenchTaskContractApi,
  'onChanged' | 'getCurrent' | 'getDetail' | 'listForSession' | 'exportAudit'
> & {
  getCurrent: (sessionId: string) => Promise<WorkbenchTaskActionResult>;
  getDetail: (taskId: string) => Promise<WorkbenchTaskActionResult>;
  listForSession: (sessionId: string) => Promise<WorkbenchTaskListResult>;
  exportAudit: (taskId: string) => Promise<WorkbenchTaskExportResult>;
  onChanged: (callback: (event: WorkbenchTaskChangedEvent) => void) => () => void;
};

export interface AgentsApi {
  list: () => Promise<Agent[]>;
  get: (id: string) => Promise<Agent | null>;
  create: (request: {
    id?: string;
    name: string;
    description?: string;
    systemPrompt?: string;
    identity?: string;
    model?: string;
    workingDirectory?: string;
    icon?: string;
    skillIds?: string[];
    source?: string;
    presetId?: string;
  }) => Promise<Agent>;
  update: (
    id: string,
    updates: {
      name?: string;
      description?: string;
      systemPrompt?: string;
      identity?: string;
      model?: string;
      workingDirectory?: string;
      icon?: string;
      skillIds?: string[];
      enabled?: boolean;
      pinned?: boolean;
    },
  ) => Promise<Agent>;
  delete: ProvidersContractApi['agentsDelete'];
  importExpertPackage: ProvidersContractApi['agentsImportExpertPackage'];
  getPresetExperts: ProvidersContractApi['agentsGetPresetExperts'];
}
