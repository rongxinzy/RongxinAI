import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ root: '', spawn: vi.fn(), quit: vi.fn(), exit: vi.fn() }));
vi.mock('child_process', () => ({ spawn: mocks.spawn }));
vi.mock('electron', () => ({
  app: { getPath: () => mocks.root, quit: mocks.quit, exit: mocks.exit },
}));

import { readInstallResult } from './appUpdateInstallReceipt';
import { installWindowsNsis } from './appUpdateInstaller';

afterEach(async () => {
  vi.useRealTimers();
  vi.clearAllMocks();
  if (mocks.root) await fs.promises.rm(mocks.root, { recursive: true, force: true });
});

test('confirms the Windows helper started before quitting and records the target version', async () => {
  mocks.root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'update-handoff-'));
  const installer = path.join(mocks.root, 'ZhiYuan-Setup.exe');
  await fs.promises.writeFile(installer, 'installer');
  mocks.spawn.mockImplementation((_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { pid: 1234, unref: vi.fn() });
    queueMicrotask(() => {
      fs.writeFileSync(args[0].replace(/\.vbs$/, '.started'), 'started');
      child.emit('spawn');
    });
    return child;
  });

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await installWindowsNsis(installer, '2026.7.2');
  vi.advanceTimersByTime(20_000);

  expect(mocks.quit).toHaveBeenCalledOnce();
  expect(mocks.exit).not.toHaveBeenCalled();
  expect(mocks.spawn).toHaveBeenCalledWith('wscript.exe', [expect.stringMatching(/\.vbs$/)], {
    detached: true,
    stdio: 'ignore',
  });
  expect(readInstallResult('2026.7.1')).toMatchObject({
    outcome: 'pending',
    targetVersion: '2026.7.2',
  });
  const scriptPath = path.join(
    mocks.root,
    fs.readdirSync(mocks.root).find(name => name.endsWith('.ps1'))!,
  );
  const script = await fs.promises.readFile(scriptPath, 'utf8');
  expect(script).toContain("$installerStart.Arguments = '/S --updated'");
  expect(script).toContain('$installerStart.UseShellExecute = $false');
  expect(script).toContain('[System.Diagnostics.Process]::Start($installerStart)');
  expect(script).toContain('Wait-Process -Id $appPid -Timeout 120');
  expect(script).toContain(
    'if (Get-Process -Id $appPid -ErrorAction SilentlyContinue) { throw "Application did not exit before update install" }',
  );
  expect(script.indexOf('$appExited = $true')).toBeLessThan(
    script.indexOf('[System.Diagnostics.Process]::Start($installerStart)'),
  );
  expect(script).toContain('if (-not $appExited) { return }\r\nif (Test-Path $appPath)');
  expect(script).not.toContain('Start-Sleep');
  // A bare $null binds as an empty path and throws; [NullString]::Value is the
  // documented way to ask .NET for "no backup file".
  expect(script).toContain('[IO.File]::Replace($tmp, $receiptPath, [NullString]::Value)');
  expect(script).not.toContain('[IO.File]::Replace($tmp, $receiptPath, $null)');
  expect(script).toContain('if ($installerExitCode -ne 0)');
  expect(script).toContain('Write-Receipt "failed"');
  // The installed NSIS wizard must never appear, in any update scenario.
  expect(script).not.toContain('Start-Process -FilePath $installerPath');
  // A silent install has no finish page, so the helper owns the relaunch and
  // cannot rely on --force-run to start the application.
  expect(script).not.toContain('--force-run');
  expect(script).toContain('Start-Process -FilePath $appPath');
  expect(script).toContain('update-install-in-progress.json');
  expect(script).toContain('helperPid = $PID');
  expect(script).toContain('Write-InstallGuard');
  expect(script).toContain('} finally {');
  expect(script).toContain('Remove-InstallGuard');
  expect(script.indexOf('try { Write-InstallGuard }')).toBeGreaterThan(-1);
  expect(script.indexOf('try { Write-InstallGuard }')).toBeLessThan(
    script.indexOf('[IO.File]::WriteAllText($handoffPath, "started")'),
  );
  expect(script.indexOf('try { Write-InstallGuard }')).toBeLessThan(
    script.indexOf('[System.Diagnostics.Process]::Start($installerStart)'),
  );
  expect(script.indexOf('} finally {')).toBeGreaterThan(
    script.indexOf('[System.Diagnostics.Process]::Start($installerStart)'),
  );
  expect(script.indexOf('try { Remove-InstallGuard }')).toBeGreaterThan(
    script.indexOf('} finally {'),
  );
  expect(script.indexOf('try { Remove-InstallGuard }')).toBeLessThan(
    script.indexOf('Start-Process -FilePath $appPath'),
  );
  expect(script.indexOf('Write-Receipt "succeeded" $null')).toBeLessThan(
    script.indexOf('Start-Process -FilePath $appPath'),
  );
  const vbsPath = path.join(
    mocks.root,
    fs.readdirSync(mocks.root).find(name => name.endsWith('.vbs'))!,
  );
  const vbs = await fs.promises.readFile(vbsPath, 'utf8');
  expect(vbs).toContain('-NoProfile -NonInteractive -NoLogo');
});

test('keeps the app open and records a failed handoff when the helper cannot launch', async () => {
  mocks.root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'update-handoff-'));
  const installer = path.join(mocks.root, 'ZhiYuan-Setup.exe');
  await fs.promises.writeFile(installer, 'installer');
  mocks.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { pid: undefined, unref: vi.fn() });
    queueMicrotask(() => child.emit('error', new Error('wscript unavailable')));
    return child;
  });

  await expect(installWindowsNsis(installer, '2026.7.2')).rejects.toThrow('wscript unavailable');
  expect(mocks.quit).not.toHaveBeenCalled();
  expect(readInstallResult('2026.7.1')?.outcome).toBe('failed');
});
