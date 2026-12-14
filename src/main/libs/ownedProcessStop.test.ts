import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, expect, test, vi } from 'vitest';
import {
  resolveWindowsTaskkillPath,
  stopOwnedProcess,
  terminateProcessTree,
  WINDOWS_TREE_STOP_TIMEOUT_MS,
} from './ownedProcessStop';

function makeChild() {
  return Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: vi.fn((_signal?: NodeJS.Signals) => true),
  });
}
afterEach(() => {
  vi.useRealTimers();
});

test('already exited child is not signalled', async () => {
  const child = makeChild();
  child.exitCode = 0;
  await stopOwnedProcess(child as unknown as ChildProcess);
  expect(child.kill).not.toHaveBeenCalled();
});

test('synchronous exit during signal is observed and clears the timer', async () => {
  vi.useFakeTimers();
  const child = makeChild();
  child.kill.mockImplementation(() => {
    child.exitCode = 0;
    child.emit('exit', 0, null);
    return true;
  });
  await stopOwnedProcess(child as unknown as ChildProcess);
  expect(child.kill).toHaveBeenCalledTimes(1);
  expect(child.listenerCount('exit')).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test('signalling error rejects with no leaked listener or timer', async () => {
  vi.useFakeTimers();
  const child = makeChild();
  child.kill.mockImplementation(() => {
    throw new Error('EPERM');
  });
  await expect(stopOwnedProcess(child as unknown as ChildProcess)).rejects.toThrow('EPERM');
  expect(child.listenerCount('exit')).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test.each(['ESRCH', 'EPERM'])('rechecks a Darwin group after transient EPERM (%s)', async code => {
  const child = Object.assign(makeChild(), { pid: 42, exitCode: 0 });
  const kill = vi
    .spyOn(process, 'kill')
    .mockImplementationOnce(() => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    })
    .mockImplementationOnce(() => {
      throw Object.assign(new Error(code), { code });
    });
  try {
    const stopped = terminateProcessTree(child, { platform: 'darwin' });
    if (code === 'ESRCH') await expect(stopped).resolves.toBeUndefined();
    else await expect(stopped).rejects.toThrow('EPERM');
    expect(kill.mock.calls).toEqual([
      [-42, 'SIGKILL'],
      [-42, 'SIGKILL'],
    ]);
  } finally {
    kill.mockRestore();
  }
});

test('resolveWindowsTaskkillPath resolves System32 taskkill.exe from SystemRoot with fallback', () => {
  expect(resolveWindowsTaskkillPath({ SystemRoot: 'D:\\Win' })).toBe(
    'D:\\Win\\System32\\taskkill.exe',
  );
  expect(resolveWindowsTaskkillPath({})).toBe('C:\\Windows\\System32\\taskkill.exe');
  expect(WINDOWS_TREE_STOP_TIMEOUT_MS).toBe(5_000);
});

test('win32 tree termination waits up to 5s before falling back to direct child stop', async () => {
  vi.useFakeTimers();
  const child = Object.assign(makeChild(), { pid: 101 });
  let resolveTaskkill!: () => void;
  const terminateWindowsTree = vi.fn(
    () =>
      new Promise<void>(resolve => {
        resolveTaskkill = () => {
          child.exitCode = 0;
          child.emit('exit', 0, null);
          resolve();
        };
      }),
  );

  const stopped = terminateProcessTree(child, { platform: 'win32', terminateWindowsTree });
  await vi.advanceTimersByTimeAsync(2_500);
  // Still waiting within the 5s window; direct child.kill fallback must not fire at 1s.
  expect(child.kill).not.toHaveBeenCalled();

  resolveTaskkill();
  await expect(stopped).resolves.toBeUndefined();
  expect(terminateWindowsTree).toHaveBeenCalledExactlyOnceWith(101);
  expect(child.kill).not.toHaveBeenCalled();
});
