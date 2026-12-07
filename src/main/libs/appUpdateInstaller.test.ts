import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ root: '', spawn: vi.fn(), quit: vi.fn(), exit: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('electron', () => ({
  app: {
    getPath: () => mocks.root,
    getAppPath: () => mocks.root,
    isPackaged: false,
    quit: mocks.quit,
    exit: mocks.exit,
  },
}));

import { appUpdateInstallInProgressPath } from './appUpdateInstallGuard';
import { readInstallResult } from './appUpdateInstallReceipt';
import { installStagedDirectory } from './appUpdateInstaller';

const originalHelperBin = process.env.ZHIYUAN_UPDATE_HELPER_BIN;

afterEach(async () => {
  vi.clearAllMocks();
  if (originalHelperBin === undefined) delete process.env.ZHIYUAN_UPDATE_HELPER_BIN;
  else process.env.ZHIYUAN_UPDATE_HELPER_BIN = originalHelperBin;
  if (mocks.root) await fs.promises.rm(mocks.root, { recursive: true, force: true });
});

test('confirms the Go update helper started before quitting and records the target version', async () => {
  mocks.root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'update-handoff-'));
  const stagingDir = path.join(mocks.root, 'staged-app');
  const helperBin = path.join(mocks.root, 'zhiyuan-update-helper');
  await fs.promises.mkdir(stagingDir, { recursive: true });
  await fs.promises.writeFile(path.join(stagingDir, 'app.asar'), 'payload');
  await fs.promises.writeFile(helperBin, 'binary-helper');
  process.env.ZHIYUAN_UPDATE_HELPER_BIN = helperBin;

  mocks.spawn.mockImplementation((_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { pid: 1234, unref: vi.fn() });
    const handoffIndex = args.indexOf('--handoff-path');
    const handoffPath = handoffIndex >= 0 ? args[handoffIndex + 1] : '';
    queueMicrotask(() => {
      if (handoffPath) fs.writeFileSync(handoffPath, 'started');
      child.emit('spawn');
    });
    return child;
  });

  await installStagedDirectory(stagingDir, '2026.7.2', {
    installDir: path.join(mocks.root, 'ZhiYuan.app'),
  });

  expect(mocks.quit).toHaveBeenCalledOnce();
  expect(mocks.spawn).toHaveBeenCalledWith(
    expect.stringMatching(/zhiyuan-update-helper-\d+/),
    expect.arrayContaining([
      '--pid',
      String(process.pid),
      '--staging-dir',
      stagingDir,
      '--target-version',
      '2026.7.2',
      '--lock-file',
      appUpdateInstallInProgressPath(mocks.root),
    ]),
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    },
  );

  // U-P0-4: Verify update-install-in-progress.json was written with valid helperPid
  const lockContent = JSON.parse(
    await fs.promises.readFile(appUpdateInstallInProgressPath(mocks.root), 'utf8'),
  );
  expect(lockContent).toMatchObject({
    helperPid: 1234,
    targetVersion: '2026.7.2',
  });

  expect(readInstallResult('2026.7.1')).toMatchObject({
    outcome: 'pending',
    targetVersion: '2026.7.2',
  });
});

test('keeps the app open and records a failed handoff when the helper cannot launch', async () => {
  mocks.root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'update-handoff-'));
  const stagingDir = path.join(mocks.root, 'staged-app');
  const helperBin = path.join(mocks.root, 'zhiyuan-update-helper');
  await fs.promises.mkdir(stagingDir, { recursive: true });
  await fs.promises.writeFile(path.join(stagingDir, 'app.asar'), 'payload');
  await fs.promises.writeFile(helperBin, 'binary-helper');
  process.env.ZHIYUAN_UPDATE_HELPER_BIN = helperBin;

  mocks.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { pid: undefined, unref: vi.fn() });
    queueMicrotask(() => child.emit('error', new Error('helper unavailable')));
    return child;
  });

  await expect(
    installStagedDirectory(stagingDir, '2026.7.2', {
      installDir: path.join(mocks.root, 'ZhiYuan.app'),
    }),
  ).rejects.toThrow('helper unavailable');
  expect(mocks.quit).not.toHaveBeenCalled();
  expect(readInstallResult('2026.7.1')?.outcome).toBe('failed');
});
