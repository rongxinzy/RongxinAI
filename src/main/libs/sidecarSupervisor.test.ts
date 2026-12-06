import { EventEmitter } from 'node:events';
import { afterEach, expect, test, vi } from 'vitest';

import { SidecarSupervisor, type SupervisedChild } from './sidecarSupervisor';

class FakeChild extends EventEmitter implements SupervisedChild {
  pid: number | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  kill = vi.fn((signal?: NodeJS.Signals | number) => {
    this.signalCode = typeof signal === 'string' ? signal : 'SIGTERM';
    this.emit('exit', null, this.signalCode);
    return true;
  });

  constructor(pid = 1001) {
    super();
    this.pid = pid;
  }

  crash(code = 1): void {
    this.exitCode = code;
    this.emit('exit', code, null);
  }
}

afterEach(() => {
  vi.useRealTimers();
});

test('polls readiness probe before marking running and exposes pid', async () => {
  vi.useFakeTimers();
  const child = new FakeChild(4242);
  let attempts = 0;
  const onReady = vi.fn();

  const supervisor = new SidecarSupervisor<{ port: number }>({
    name: 'probe-test',
    prepareLaunch: () => ({ command: 'fake-bin', context: { port: 9001 } }),
    spawnProcess: () => child,
    probeReady: async () => {
      attempts += 1;
      return attempts >= 3;
    },
    readyPollMs: 50,
    readyTimeoutMs: 500,
    onReady,
  });

  const starting = supervisor.start();
  expect(supervisor.isRunning()).toBe(false);

  await vi.advanceTimersByTimeAsync(100);
  await expect(starting).resolves.toEqual({ port: 9001 });
  expect(attempts).toBe(3);
  expect(supervisor.isRunning()).toBe(true);
  expect(supervisor.pid).toBe(4242);
  expect(onReady).toHaveBeenCalledExactlyOnceWith({ port: 9001 });

  await supervisor.stop();
  expect(supervisor.isRunning()).toBe(false);
  expect(supervisor.pid).toBeUndefined();
});

test('single-flight start coalesces concurrent callers and caches running context', async () => {
  const child = new FakeChild(2001);
  const spawnProcess = vi.fn(() => child);
  const ready = Promise.withResolvers<boolean>();

  const supervisor = new SidecarSupervisor<{ url: string }>({
    name: 'single-flight',
    prepareLaunch: () => ({ command: 'fake-bin', context: { url: 'http://127.0.0.1:7777' } }),
    spawnProcess,
    probeReady: () => ready.promise,
  });

  const p1 = supervisor.start();
  const p2 = supervisor.start();
  expect(p2).toBe(p1);
  await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledOnce());

  ready.resolve(true);
  await expect(p1).resolves.toEqual({ url: 'http://127.0.0.1:7777' });
  await expect(supervisor.start()).resolves.toEqual({ url: 'http://127.0.0.1:7777' });
  expect(spawnProcess).toHaveBeenCalledOnce();

  await supervisor.stop();
});

test('applies bounded exponential backoff and trips circuit breaker on crash loop', async () => {
  vi.useFakeTimers();
  const children: FakeChild[] = [];
  const spawnProcess = vi.fn(() => {
    const child = new FakeChild(3000 + children.length);
    children.push(child);
    return child;
  });
  const scheduled: Array<{ attempt: number; delayMs: number }> = [];
  const onCircuitOpen = vi.fn();

  const supervisor = new SidecarSupervisor<void>({
    name: 'crash-loop',
    prepareLaunch: () => ({ command: 'fake-bin', context: undefined }),
    spawnProcess,
    restart: {
      enabled: true,
      maxRestarts: 3,
      windowMs: 10_000,
      initialDelayMs: 100,
      maxDelayMs: 250,
    },
    onRestartScheduled: info => scheduled.push(info),
    onCircuitOpen,
  });

  await supervisor.start();
  expect(spawnProcess).toHaveBeenCalledTimes(1);

  // Crash 1 -> 100ms backoff
  children[0].crash(1);
  expect(scheduled).toEqual([{ attempt: 1, delayMs: 100 }]);
  await vi.advanceTimersByTimeAsync(100);
  expect(spawnProcess).toHaveBeenCalledTimes(2);

  // Crash 2 -> 200ms backoff
  children[1].crash(1);
  expect(scheduled).toEqual([
    { attempt: 1, delayMs: 100 },
    { attempt: 2, delayMs: 200 },
  ]);
  await vi.advanceTimersByTimeAsync(200);
  expect(spawnProcess).toHaveBeenCalledTimes(3);

  // Crash 3 -> 250ms (capped by maxDelayMs)
  children[2].crash(1);
  expect(scheduled).toEqual([
    { attempt: 1, delayMs: 100 },
    { attempt: 2, delayMs: 200 },
    { attempt: 3, delayMs: 250 },
  ]);
  await vi.advanceTimersByTimeAsync(250);
  expect(spawnProcess).toHaveBeenCalledTimes(4);

  // Crash 4 within window -> circuit breaker opens, no 5th spawn
  children[3].crash(1);
  expect(onCircuitOpen).toHaveBeenCalledExactlyOnceWith({ restartsInWindow: 3, windowMs: 10_000 });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(spawnProcess).toHaveBeenCalledTimes(4);
  expect(supervisor.isRunning()).toBe(false);

  await supervisor.stop();
});

test('resets restart window after process stays healthy beyond windowMs', async () => {
  vi.useFakeTimers();
  const children: FakeChild[] = [];
  const supervisor = new SidecarSupervisor<void>({
    name: 'window-reset',
    prepareLaunch: () => ({ command: 'fake-bin', context: undefined }),
    spawnProcess: () => {
      const child = new FakeChild(4000 + children.length);
      children.push(child);
      return child;
    },
    restart: { enabled: true, maxRestarts: 1, windowMs: 1_000, initialDelayMs: 50 },
  });

  await supervisor.start();
  children[0].crash(1);
  await vi.advanceTimersByTimeAsync(50);
  expect(children).toHaveLength(2);
  expect(supervisor.isRunning()).toBe(true);

  // Survives longer than windowMs, then crashes -> allowed to restart again.
  await vi.advanceTimersByTimeAsync(1_500);
  children[1].crash(1);
  await vi.advanceTimersByTimeAsync(50);
  expect(children).toHaveLength(3);
  expect(supervisor.isRunning()).toBe(true);

  await supervisor.stop();
});

test('does not schedule restart when prepareLaunch returns null or stop cancels launch', async () => {
  vi.useFakeTimers();
  const unavailable = new SidecarSupervisor<void>({
    name: 'missing-bin',
    prepareLaunch: () => null,
    restart: { enabled: true, initialDelayMs: 10 },
  });
  await expect(unavailable.start()).resolves.toBeNull();
  await vi.advanceTimersByTimeAsync(100);
  expect(unavailable.isRunning()).toBe(false);

  const deferred = Promise.withResolvers<null>();
  const spawnProcess = vi.fn(() => new FakeChild());
  const cancelled = new SidecarSupervisor<void>({
    name: 'cancelled-launch',
    prepareLaunch: async () => {
      await deferred.promise;
      return { command: 'fake-bin', context: undefined };
    },
    spawnProcess,
  });
  const starting = cancelled.start();
  await cancelled.stop();
  deferred.resolve(null);
  await expect(starting).resolves.toBeNull();
  expect(spawnProcess).not.toHaveBeenCalled();
});

test('aborts readiness probe immediately when child exits during startup', async () => {
  vi.useFakeTimers();
  const child = new FakeChild(5001);
  const onUnexpectedExit = vi.fn();
  const supervisor = new SidecarSupervisor<void>({
    name: 'early-exit',
    prepareLaunch: () => ({ command: 'fake-bin', context: undefined }),
    spawnProcess: () => child,
    probeReady: async () => false,
    readyTimeoutMs: 10_000,
    readyPollMs: 100,
    onUnexpectedExit,
  });

  const starting = supervisor.start();
  await vi.advanceTimersByTimeAsync(50);
  child.crash(2);
  await expect(starting).resolves.toBeNull();
  expect(onUnexpectedExit).toHaveBeenCalledWith({ code: 2, signal: null });
});

test('stop cancels pending restart timer and coalesces concurrent stop calls', async () => {
  vi.useFakeTimers();
  const child = new FakeChild(6001);
  child.kill.mockImplementation(() => true);
  const spawnProcess = vi.fn(() => child);

  const supervisor = new SidecarSupervisor<void>({
    name: 'stop-coalesce',
    prepareLaunch: () => ({ command: 'fake-bin', context: undefined }),
    spawnProcess,
    stopGraceMs: 200,
    restart: { enabled: true, initialDelayMs: 100 },
  });

  await supervisor.start();
  const stopPromise = Promise.all([supervisor.stop(), supervisor.stop()]);
  expect(supervisor.isStopping()).toBe(true);
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');

  await vi.advanceTimersByTimeAsync(200);
  expect(child.kill).toHaveBeenCalledTimes(2);
  expect(child.kill).toHaveBeenLastCalledWith('SIGKILL');
  child.emit('exit', null, 'SIGKILL');

  await stopPromise;
  expect(supervisor.isStopping()).toBe(false);
  expect(supervisor.isRunning()).toBe(false);

  await vi.advanceTimersByTimeAsync(500);
  expect(spawnProcess).toHaveBeenCalledOnce();
});

test.skipIf(process.platform === 'win32')(
  'gracefully stops a real supervised child process',
  async () => {
    const supervisor = new SidecarSupervisor<void>({
      name: 'real-graceful',
      prepareLaunch: () => ({
        command: process.execPath,
        args: ['-e', "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000);"],
        context: undefined,
      }),
      stopGraceMs: 500,
    });

    await supervisor.start();
    const pid = supervisor.pid;
    expect(pid).toBeTypeOf('number');
    expect(supervisor.isRunning()).toBe(true);

    await supervisor.stop();
    expect(supervisor.isRunning()).toBe(false);
    expect(supervisor.pid).toBeUndefined();
    expect(() => process.kill(pid!, 0)).toThrow();
  },
);

test.skipIf(process.platform === 'win32')(
  'force-kills an unresponsive supervised child and its process group after grace timeout',
  async () => {
    const supervisor = new SidecarSupervisor<void>({
      name: 'real-force-kill',
      prepareLaunch: () => ({
        command: process.execPath,
        args: ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
        context: undefined,
      }),
      stopGraceMs: 150,
    });

    await supervisor.start();
    const pid = supervisor.pid;
    expect(pid).toBeTypeOf('number');

    // Wait briefly so the child installs its SIGTERM handler before stop() signals it.
    await new Promise(resolve => setTimeout(resolve, 100));
    await supervisor.stop();

    expect(supervisor.isRunning()).toBe(false);
    expect(supervisor.pid).toBeUndefined();
    expect(() => process.kill(pid!, 0)).toThrow();
  },
);
