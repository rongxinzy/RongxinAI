/** Single main-process lifecycle boundary for desktop pet and companion surfaces. */
import type { BrowserWindow } from 'electron';

import type { PiUiEvent } from '../../shared/cowork/piUiEvent';
import type { CoworkSessionIpcDeps } from '../ipcHandlers/cowork/sessionStart';
import type { PiRuntimeAdapter } from '../libs/agentEngine/piRuntimeAdapter';
import type { MagpieModelService } from '../magpie/modelService';
import type { SqliteStore } from '../sqliteStore';
import {
  disposeDesktopPet,
  getDesktopPetWindow,
  initializeDesktopPet,
  isDesktopPetEnabled,
  observeDesktopPetEvent,
  openDesktopPetSession,
  refreshDesktopPetState,
  setDesktopPetEnabled,
} from '../desktopPet/controller';
import { drainDesktopPetSensors } from '../desktopPet/windows/observer';
import { CompanionChat } from './chat';
import { recoverInterruptedCompanionWork } from './database';
import { CompanionProfiles } from './profiles';
import { CompanionTasks } from './tasks';
import { disposeCompanionWindow, initializeCompanionWindow } from './window';

export interface CompanionHostPorts {
  readonly store: Pick<SqliteStore, 'get' | 'set' | 'onDidChange' | 'getDatabase'>;
  readonly models: MagpieModelService;
  readonly runtime: PiRuntimeAdapter;
  readonly sessions: CoworkSessionIpcDeps;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly focusOrCreateMainWindow: () => BrowserWindow | null;
  readonly onPetEnabledChanged: () => void;
  readonly subscribeUiEvents: (observer: (event: PiUiEvent) => void) => () => void;
  readonly isEnterprise?: boolean;
}

export interface CompanionHostShutdown {
  readonly drained: Promise<void> | undefined;
  readonly sensorsDrained: Promise<void>;
}

interface CompanionServices {
  readonly companions: {
    readonly profiles: CompanionProfiles;
    readonly chat: CompanionChat;
  };
  readonly tasks: CompanionTasks;
}

let ports: CompanionHostPorts | undefined;
let services: CompanionServices | undefined;
let unsubscribeUiEvents: (() => void) | undefined;

export function initCompanionHost(nextPorts: CompanionHostPorts): void {
  if (services) return;
  const db = nextPorts.store.getDatabase();
  ports = nextPorts;
  services = {
    companions: {
      profiles: new CompanionProfiles(nextPorts.store),
      chat: new CompanionChat(db, nextPorts.models, nextPorts.runtime),
    },
    tasks: new CompanionTasks({
      db,
      models: nextPorts.models,
      sessions: nextPorts.sessions,
    }),
  };
  unsubscribeUiEvents = nextPorts.subscribeUiEvents(observeDesktopPetEvent);
}

export function startCompanionHost(): void {
  if (!ports || !services) throw new Error('Companion host is not initialized');
  const currentServices = services;
  initializeDesktopPet(
    ports.store,
    ports.focusOrCreateMainWindow,
    ports.onPetEnabledChanged,
    currentServices.companions,
    ports.runtime,
    { enterpriseBuild: Boolean(ports.isEnterprise) },
  );
  initializeCompanionWindow({
    store: ports.store,
    getMainWindow: ports.getMainWindow,
    getPetWindow: getDesktopPetWindow,
    onVisibilityChanged: refreshDesktopPetState,
    getCompanions: () => currentServices.companions,
    getTasks: () => currentServices.tasks,
    openTask: openDesktopPetSession,
  });
}

export function disposeCompanionHost(): CompanionHostShutdown {
  unsubscribeUiEvents?.();
  unsubscribeUiEvents = undefined;

  let disposeError: unknown;
  let hasDisposeError = false;
  try {
    disposeDesktopPet();
  } catch (error) {
    disposeError = error;
    hasDisposeError = true;
  }

  // Always drain sensors after stopping the desktop pet so shutdown stays ordered.
  const sensorsDrained = drainDesktopPetSensors();

  let requestsDrained: Promise<void> | undefined;
  try {
    requestsDrained = disposeCompanionWindow();
  } catch (error) {
    if (!hasDisposeError) {
      disposeError = error;
      hasDisposeError = true;
    }
  }

  try {
    services?.companions.chat.interrupt();
  } catch (error) {
    // Interrupt closes admission before attempting the synchronous status write.
    console.warn('[CompanionHost] Failed to persist companion chat interruptions:', error);
  }

  services = undefined;
  ports = undefined;

  if (hasDisposeError) {
    return {
      drained: Promise.allSettled([requestsDrained]).then(() => {
        throw disposeError;
      }),
      sensorsDrained,
    };
  }
  return { drained: requestsDrained, sensorsDrained };
}

export { isDesktopPetEnabled, recoverInterruptedCompanionWork, setDesktopPetEnabled };
