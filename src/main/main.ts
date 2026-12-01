/**
 * Main-process entry point.
 *
 * This module is a thin orchestrator: it wires the single-instance lock, then
 * delegates all bootstrap work (IPC registration, runtime setup, window
 * creation, startup sequencing) to the modules under `./appBootstrap/`.
 * The order of the calls below preserves the original bootstrap sequence.
 */
import './libs/anysearchGatewayCredentials';
import { app } from 'electron';

import {
  applyAppIdentity,
  configureRendererSwitches,
  isDev,
  isEnterprise,
} from './appBootstrap/appEnv';
import { bootstrapProcess } from './appBootstrap/processGuards';
import { handleSecondInstanceExit } from './appBootstrap/singleInstance';
import {
  registerCommunityAuthBootstrap,
  registerCommunityAuthIpc,
} from './appBootstrap/communityAuth';
import { registerAppIpc } from './ipcHandlers/app';
import { registerSkillsIpc } from './skills/ipc';
import { registerWorkspaceIpc } from './appBootstrap/workspaceIpc';
import { setupMagpieRuntime } from './appBootstrap/magpieRuntime';
import { createLocalInferenceRuntime } from './appBootstrap/localInferenceRuntime';
import { registerCoworkQueueIpc } from './ipcHandlers/cowork/queue';
import { registerCoreIpc } from './ipcHandlers/appSystem/core';
import { registerManagedProvidersIpc } from './ipcHandlers/appSystem/managedProviders';
import { registerAppUpdateIpc } from './ipcHandlers/appUpdate';
import { createCodingRoomRuntime } from './appBootstrap/codingRoomRuntime';
import { registerIntegrationsIpc } from './ipcHandlers/integrations';
import { registerMcpIpc } from './ipcHandlers/mcp';
import { registerProjectIpc } from './ipcHandlers/project';
import { registerPermissionsIpc } from './ipcHandlers/permissions';
import { registerDialogIpc } from './ipcHandlers/dialog';
import { registerCoworkSessionIpc } from './ipcHandlers/cowork/session';
import { registerCoworkSessionAdminIpc } from './ipcHandlers/cowork/sessionAdmin';
import { registerArtifactIpc } from './artifactLedger/artifactIpc';
import { registerCoworkConfigIpc } from './ipcHandlers/cowork/config';
import { registerAgentIpc } from './ipcHandlers/agent';
import { registerScheduledTaskIpc } from '../scheduledTask/ipc';
import {
  getActivityService,
  getCoworkStore,
  getMcpStore,
  getSkillManager,
  getStore,
  getIMStore,
} from './appBootstrap/runtimeServices';
import { forgetCoworkSession } from './appBootstrap/coworkSessionImages';
import { createCoworkSessionDeletion } from './coworkSessionDeletion';
import {
  coworkSessionDependencies,
  getCanonicalScheduledTaskService,
  getPiRuntimeAdapter,
  getProjectMemoryService,
  getWorkbenchTaskService,
  hasRunningPiSessions,
  markPiMcpConfigurationChanged,
} from './appBootstrap/sessionServices';
import { lifecycleRuntime } from './appBootstrap/lifecycleRuntimeState';
import { getAgentManager, setPreventSleepBlockerEnabled } from './appBootstrap/runtimeServices';
import {
  getDefaultProjectBaseDir,
  getUnmanagedWorkspaceBaseDir,
  isInternalWorkspacePath,
} from './appBootstrap/workspacePaths';
import { getDefaultConversationWorkspacePath } from './defaultConversationWorkspace';
import { getAppUpdateCoordinator } from './appBootstrap/runtimeServices';
import {
  getIMGatewayManager,
  getChannelAccountRuntimeStatus,
  hasIMGatewayManager,
  reconcileCcConnectChannelSidecars,
  refreshCcConnectPlatformStatuses,
  setupCcConnectWeixin,
} from './appBootstrap/ccConnectRuntime';
import { showSystemMenu } from './appBootstrap/windowManagement';
import { resolveDefaultAgentModelRef } from './appBootstrap/defaultAgentModel';
import { registerImGatewayIpc } from './ipcHandlers/im/gateway';
import { registerImInstanceIpc } from './ipcHandlers/im/instance';
import { registerAppLifecycleHandlers } from './appBootstrap/appLifecycle';
import { initApp } from './appBootstrap/initApp';
import { AppQuitOrigin, recordAppQuitOrigin } from './appQuitOrigin';
import { checkWindowsUpdateInstallInProgress } from './libs/appUpdateInstallGuard';

// App identity and privileged schemes must be configured before app ready.
applyAppIdentity();
// User-data path, logger and crash/pipe guards.
bootstrapProcess();
// Chromium renderer switches (software rendering, logging, cache).
configureRendererSwitches();

// On Windows, exit early if a silent auto-update installer helper is currently
// running so a user-triggered launch cannot race NSIS / component activation.
const updateInstallGuard =
  process.platform === 'win32' ? checkWindowsUpdateInstallInProgress() : null;

if (updateInstallGuard && updateInstallGuard.inProgress === false) {
  if (updateInstallGuard.reason !== 'missing') {
    console.info(
      `[Main] Ignored Windows update install guard (${updateInstallGuard.reason}, cleanedUp=${updateInstallGuard.cleanedUp}); continuing startup.`,
    );
  }
}

// 确保应用程序只有一个实例
if (updateInstallGuard?.inProgress) {
  console.warn(
    `[Main] Windows update installation is still in progress (helperPid=${updateInstallGuard.marker.helperPid}); exiting so installer can complete and relaunch.`,
  );
  app.exit(0);
} else if (!app.requestSingleInstanceLock()) {
  // Second instance: focus the first instance or, on Linux, ask before
  // taking over a stale older-version instance, then exit.
  handleSecondInstanceExit();
} else {
  const deleteCoworkSessions = createCoworkSessionDeletion({
    getCoworkStore,
    getProjectMemoryService,
    getIMStore,
    getWorkbenchTaskService,
    forgetSession: forgetCoworkSession,
  });
  registerCommunityAuthBootstrap();
  registerCoreIpc({ getStore });
  const localInference = createLocalInferenceRuntime(getStore);
  const codingRoom = createCodingRoomRuntime();
  const magpie = setupMagpieRuntime(localInference.readModelBindings);
  registerManagedProvidersIpc({
    isMagpieRunning: magpie.isRunning,
    synchronizeManagedCatalog: magpie.synchronizeCatalog,
  });
  registerAppIpc({
    isDev: () => isDev,
    isEnterprise: () => isEnterprise,
    getStore,
    setPreventSleepBlockerEnabled,
    showSystemMenu,
    reconcileCcConnectChannelSidecars,
    getMainWindow: () => lifecycleRuntime.mainWindow,
    hasIMGatewayManager,
  });
  registerCommunityAuthIpc();
  registerSkillsIpc({ getSkillManager, getStore });
  const shutdownMcpAuthorizations = registerMcpIpc({
    getMcpStore,
    getStore,
    onConfigurationChanged: () => {
      markPiMcpConfigurationChanged();
      codingRoom.bumpCommandCatalog();
    },
  });
  registerWorkspaceIpc(workspaceId =>
    deleteCoworkSessions({ workspaceId }, () =>
      getCoworkStore().workspaces.deleteWorkspace(workspaceId),
    ),
  );
  registerProjectIpc({
    getDefaultProjectBaseDir,
    getUnmanagedWorkspaceBaseDir,
    getDefaultConversationWorkspacePath,
  });
  registerCoworkSessionIpc(coworkSessionDependencies);
  registerCoworkQueueIpc({ getPiRuntimeAdapter });
  registerCoworkSessionAdminIpc({
    getCoworkStore,
    getPiRuntimeAdapter,
    getIMStore,
    deleteSessions: ids => deleteCoworkSessions({ ids }),
  });
  registerArtifactIpc();
  registerCoworkConfigIpc({
    getCoworkStore,
    getSkillManager,
    getPiRuntimeAdapter,
  });
  registerAgentIpc({
    getAgentManager,
    getSkillManager,
    deleteAgentWithSessions: agentId =>
      deleteCoworkSessions({ agentId }, () => getAgentManager().deleteAgent(agentId)),
    bumpCodingCommandCatalog: codingRoom.bumpCommandCatalog,
    resolveDefaultAgentModelRef,
  });
  registerScheduledTaskIpc({
    getActivityService,
    getScheduledTaskService: getCanonicalScheduledTaskService,
    getIMStore,
  });
  registerPermissionsIpc();
  registerImGatewayIpc({
    getIMGatewayManager,
    reconcileCcConnectChannelSidecars,
    refreshCcConnectPlatformStatuses,
    setupCcConnectWeixin,
    resolveCcConnectAccountRuntimeStatus: getChannelAccountRuntimeStatus,
  });
  registerImInstanceIpc({
    getIMGatewayManager,
    reconcileCcConnectChannelSidecars,
  });
  registerIntegrationsIpc({
    isInternalWorkspacePath,
    getCoworkStore,
    checkApiConfig: async () =>
      lifecycleRuntime.isQuitting
        ? { hasConfig: false, config: null }
        : magpie.modelService.checkReadiness(),
  });
  registerDialogIpc();
  registerAppUpdateIpc({
    getAppUpdateCoordinator,
    hasRunningSessions: hasRunningPiSessions,
  });
  const startup = initApp(magpie, localInference, codingRoom);
  registerAppLifecycleHandlers(
    shutdownMcpAuthorizations,
    magpie,
    localInference,
    codingRoom.stop,
    startup,
  );

  // 当所有窗口关闭时退出应用
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      recordAppQuitOrigin(AppQuitOrigin.WindowAllClosed);
      app.quit();
    }
  });
}
