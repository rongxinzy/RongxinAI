import { beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  initializeDesktopPet: vi.fn(),
  disposeDesktopPet: vi.fn(),
  observeDesktopPetEvent: vi.fn(),
  getDesktopPetWindow: vi.fn(() => null),
  refreshDesktopPetState: vi.fn(),
  openDesktopPetSession: vi.fn(),
  isDesktopPetEnabled: vi.fn(() => false),
  setDesktopPetEnabled: vi.fn(),
  drainDesktopPetSensors: vi.fn<() => Promise<void>>(),
  initializeCompanionWindow: vi.fn(),
  disposeCompanionWindow: vi.fn<() => Promise<void> | undefined>(),
  chatInterrupt: vi.fn(),
  unsubscribeUiEvents: vi.fn(),
}));

vi.mock('../desktopPet/controller', () => ({
  initializeDesktopPet: mocks.initializeDesktopPet,
  disposeDesktopPet: mocks.disposeDesktopPet,
  observeDesktopPetEvent: mocks.observeDesktopPetEvent,
  getDesktopPetWindow: mocks.getDesktopPetWindow,
  refreshDesktopPetState: mocks.refreshDesktopPetState,
  openDesktopPetSession: mocks.openDesktopPetSession,
  isDesktopPetEnabled: mocks.isDesktopPetEnabled,
  setDesktopPetEnabled: mocks.setDesktopPetEnabled,
}));
vi.mock('../desktopPet/windows/observer', () => ({
  drainDesktopPetSensors: mocks.drainDesktopPetSensors,
}));
vi.mock('./window', () => ({
  initializeCompanionWindow: mocks.initializeCompanionWindow,
  disposeCompanionWindow: mocks.disposeCompanionWindow,
}));
vi.mock('./profiles', () => ({
  CompanionProfiles: class {},
}));
vi.mock('./chat', () => ({
  CompanionChat: class {
    interrupt = mocks.chatInterrupt;
  },
}));
vi.mock('./tasks', () => ({
  CompanionTasks: class {},
}));

import {
  disposeCompanionHost,
  initCompanionHost,
  startCompanionHost,
  type CompanionHostPorts,
} from './companionHost';

function createPorts() {
  let listener: ((event: never) => void) | undefined;
  const ports: CompanionHostPorts = {
    store: {
      get: vi.fn(),
      set: vi.fn(),
      onDidChange: vi.fn(() => () => {}),
      getDatabase: vi.fn(() => ({}) as never),
    },
    models: {} as never,
    runtime: {} as never,
    sessions: {} as never,
    getMainWindow: vi.fn(() => null),
    focusOrCreateMainWindow: vi.fn(() => null),
    onPetEnabledChanged: vi.fn(),
    subscribeUiEvents: vi.fn(observer => {
      listener = observer as (event: never) => void;
      return mocks.unsubscribeUiEvents;
    }),
  };
  return { ports, emitUiEvent: (event: unknown) => listener?.(event as never) };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.drainDesktopPetSensors.mockResolvedValue(undefined);
  mocks.disposeCompanionWindow.mockReturnValue(undefined);
});

test('init, start, UI event observation, and ordered dispose', async () => {
  const { ports, emitUiEvent } = createPorts();
  const requests = Promise.withResolvers<void>();
  const sensors = Promise.withResolvers<void>();
  mocks.disposeCompanionWindow.mockReturnValue(requests.promise);
  mocks.drainDesktopPetSensors.mockReturnValue(sensors.promise);

  initCompanionHost(ports);
  expect(ports.subscribeUiEvents).toHaveBeenCalledOnce();
  emitUiEvent({ type: 'started' });
  expect(mocks.observeDesktopPetEvent).toHaveBeenCalledWith({ type: 'started' });

  startCompanionHost();
  expect(mocks.initializeDesktopPet).toHaveBeenCalledWith(
    ports.store,
    ports.focusOrCreateMainWindow,
    ports.onPetEnabledChanged,
    expect.any(Object),
    ports.runtime,
    { enterpriseBuild: false },
  );
  expect(mocks.initializeCompanionWindow).toHaveBeenCalledOnce();

  const shutdown = disposeCompanionHost();
  expect(mocks.unsubscribeUiEvents).toHaveBeenCalledOnce();
  expect(mocks.disposeDesktopPet).toHaveBeenCalledBefore(mocks.drainDesktopPetSensors);
  expect(mocks.disposeCompanionWindow).toHaveBeenCalledBefore(mocks.chatInterrupt);
  expect(shutdown.drained).toBe(requests.promise);
  expect(shutdown.sensorsDrained).toBe(sensors.promise);

  requests.resolve();
  sensors.resolve();
  await Promise.all([shutdown.drained, shutdown.sensorsDrained]);
});

test('dispose still drains sensors and interrupts chat when desktop pet disposal throws', async () => {
  const { ports } = createPorts();
  const requests = Promise.withResolvers<void>();
  mocks.disposeDesktopPet.mockImplementationOnce(() => {
    throw new Error('pet teardown failed');
  });
  mocks.disposeCompanionWindow.mockReturnValue(requests.promise);

  initCompanionHost(ports);
  const shutdown = disposeCompanionHost();

  expect(mocks.drainDesktopPetSensors).toHaveBeenCalledOnce();
  expect(mocks.disposeCompanionWindow).toHaveBeenCalledOnce();
  expect(mocks.chatInterrupt).toHaveBeenCalledOnce();
  requests.resolve();
  await expect(shutdown.drained).rejects.toThrow('pet teardown failed');
});
