import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { readVersionDuringApply } from './read-version-during-apply.mjs';

const execute = promisify(execFile);
const helperDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(helperDir, '../../..');
const evidence = path.join(projectRoot, 'acceptance-diagnostics', 'velopack-lifecycle');
const tempRoot = process.env.RUNNER_TEMP || path.join(projectRoot, '.cache');
const packageRoot = path.join(tempRoot, 'zhiyuan-acceptance-packages');
const sandbox = path.join(tempRoot, 'zhiyuan-velopack-acceptance');
fs.mkdirSync(evidence, { recursive: true });
const installRoot = path.join(sandbox, 'ZhiYuanAgent');
const dataRoot = path.join(sandbox, 'ZhiYuanAgentData');
const toolchainRoot = path.join(dataRoot, 'toolchains');
const modelLibrary = path.join(dataRoot, 'models');
const userDataDir = path.join(sandbox, 'l3-user-data');
const versions = ['1.0.0', '1.0.1', '1.0.2'];
const setupName = 'ZhiYuanAgent-win-x64-lite-stable-Setup.exe';
const appPath = path.join(installRoot, 'current', 'ZhiYuan.exe');
const stagedProduct = JSON.parse(
  fs.readFileSync(
    path.join(
      projectRoot,
      'release',
      'app-stage-win32-x64-lite',
      'resources',
      'app',
      'package.json',
    ),
    'utf8',
  ),
);
const stubPath = path.join(installRoot, `${stagedProduct.productName}.exe`);
const updatePath = path.join(installRoot, 'Update.exe');
const sentinelPath = path.join(userDataDir, 'acceptance-sentinel.txt');
const databasePath = path.join(userDataDir, 'zhiyuan.sqlite');
const unrelatedL2Path = path.join(toolchainRoot, 'user-owned-keep.txt');
const reportPath = path.join(evidence, 'lifecycle-report.json');
const report = {
  passed: false,
  versions,
  installRoot,
  toolchainRoot,
  userDataDir,
  checks: {},
};
const env = {
  ...process.env,
  LOCALAPPDATA: sandbox,
  ZHIYUAN_MEMORY_LEAK_TEST_USER_DATA: userDataDir,
  ZHIYUAN_VELOPACK_FEED_URL: 'http://127.0.0.1:9/win-x64-lite-stable',
  NO_PROXY: '127.0.0.1,localhost',
  no_proxy: '127.0.0.1,localhost',
};
let shortcuts = [];
let uninstalled = false;

function writeReport() {
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
}

async function waitFor(check, label, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function waitChild(child, label) {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`${label} exited with code ${code}`));
    });
  });
}

async function run(file, args, options = {}) {
  const child = spawn(file, args, {
    cwd: projectRoot,
    env: options.env || env,
    stdio: 'inherit',
    windowsHide: options.windowsHide ?? true,
  });
  await waitChild(child, path.basename(file));
}

async function captureWindow({ pid = 0, filename, timeout = 120 }) {
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(helperDir, 'wait-window.ps1'),
    '-Screenshot',
    path.join(evidence, filename),
    '-TimeoutSeconds',
    String(timeout),
  ];
  if (pid) args.push('-TargetProcessId', String(pid));
  else args.push('-AppPath', appPath);
  const { stdout } = await execute('powershell.exe', args, {
    cwd: projectRoot,
    env,
    timeout: (timeout + 15) * 1000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  const parsed = JSON.parse(stdout.trim());
  fs.writeFileSync(
    path.join(evidence, filename.replace(/\.png$/i, '.json')),
    `${JSON.stringify(parsed, null, 2)}\n`,
  );
  return parsed;
}

async function stopOwned() {
  if (!fs.existsSync(installRoot)) return;
  await run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(helperDir, 'stop-owned.ps1'),
      '-InstallRoot',
      installRoot,
    ],
    { windowsHide: true },
  );
}

async function startApp(name) {
  const child = spawn(stubPath, [`--user-data-dir=${userDataDir}`], {
    cwd: installRoot,
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  await new Promise(resolve => setTimeout(resolve, 15_000));
  const window = await captureWindow({ filename: `${name}.png`, timeout: 180 });
  report.checks[`${name}Window`] = window.window;
  writeReport();
}

function readJson(filename) {
  return JSON.parse(fs.readFileSync(filename, 'utf8'));
}

function installedVersion() {
  return readJson(path.join(installRoot, 'current', 'resources', 'app', 'package.json')).version;
}

function assertVersion(expected) {
  assert.equal(installedVersion(), expected);
  for (const filename of [
    appPath,
    stubPath,
    updatePath,
    path.join(installRoot, 'current', 'sq.version'),
    path.join(installRoot, 'current', 'resources', 'offline-seeds', 'manifest.json'),
  ]) {
    assert(fs.existsSync(filename), `Missing installed file: ${filename}`);
  }
}

async function sha256(filename) {
  if (!fs.existsSync(filename)) return null;
  return createHash('sha256')
    .update(await fsp.readFile(filename))
    .digest('hex');
}

async function dataSnapshot() {
  return {
    sentinel: await sha256(sentinelPath),
    database: await sha256(databasePath),
    unrelatedL2: await sha256(unrelatedL2Path),
  };
}

function managedSnapshot() {
  const manifest = readJson(
    path.join(installRoot, 'current', 'resources', 'offline-seeds', 'manifest.json'),
  );
  return Object.values(manifest.seeds)
    .map(seed => {
      const directory = path.join(toolchainRoot, `${seed.kind}-${seed.sha256.slice(0, 16)}`);
      return {
        kind: seed.kind,
        sha256: seed.sha256,
        directory,
        marker: path.join(directory, '.ready.json'),
        executable: seed.entryExecutable
          ? path.join(directory, ...seed.entryExecutable.split('/'))
          : null,
      };
    })
    .sort((a, b) => a.kind.localeCompare(b.kind));
}

async function assertToolchainsReady() {
  const managed = managedSnapshot();
  assert.equal(managed.length, 3, 'lite must install python, uv, and skill-python');
  for (const entry of managed) {
    await waitFor(
      () => fs.existsSync(entry.marker) && fs.existsSync(entry.executable),
      `${entry.kind} L2 extraction`,
      600_000,
    );
    const marker = readJson(entry.marker);
    assert.equal(marker.sha256, entry.sha256);
    await run(entry.executable, ['--version'], {
      env: { ...env, PATH: `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}` },
    });
  }
  report.checks.toolchains = managed;
  writeReport();
  return managed;
}

function assertSameSnapshot(actual, expected, label, includeDatabase = true) {
  assert(actual.sentinel && actual.sentinel === expected.sentinel, `${label}: L3 sentinel changed`);
  assert(
    actual.unrelatedL2 && actual.unrelatedL2 === expected.unrelatedL2,
    `${label}: unrelated L2 file changed`,
  );
  if (includeDatabase) {
    assert(
      actual.database && actual.database === expected.database,
      `${label}: L3 database changed`,
    );
  }
}

async function backupShortcuts() {
  const staged = readJson(
    path.join(
      projectRoot,
      'release',
      'app-stage-win32-x64-lite',
      'resources',
      'app',
      'package.json',
    ),
  );
  const locations = [
    path.join(os.homedir(), 'Desktop', `${staged.productName}.lnk`),
    path.join(
      process.env.APPDATA,
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      `${staged.productName}.lnk`,
    ),
  ];
  const backupRoot = path.join(evidence, 'shortcut-backup');
  await fsp.mkdir(backupRoot, { recursive: true });
  shortcuts = await Promise.all(
    locations.map(async (filename, index) => {
      const existed = fs.existsSync(filename);
      const backup = path.join(backupRoot, `${index}.lnk`);
      if (existed) await fsp.copyFile(filename, backup);
      return { filename, backup, existed };
    }),
  );
  report.shortcutBackup = shortcuts;
  writeReport();
}

async function restoreShortcuts() {
  for (const shortcut of shortcuts) {
    if (shortcut.existed) await fsp.copyFile(shortcut.backup, shortcut.filename);
    else await fsp.rm(shortcut.filename, { force: true });
  }
}

async function assertShortcutsAbsent() {
  for (const shortcut of shortcuts) {
    assert(!fs.existsSync(shortcut.filename), `Shortcut remains: ${shortcut.filename}`);
  }
}

async function runSetup(version, { silent, name }) {
  const setup = path.join(packageRoot, name, setupName);
  const setupSha256 = await sha256(setup);
  const checksums = await fsp.readFile(path.join(packageRoot, name, 'SHA256SUMS.txt'), 'utf8');
  assert(checksums.includes(`${setupSha256}  ${setupName}`), `${name} installer checksum mismatch`);
  report.checks[`${name}InstallerSha256`] = setupSha256;
  const args = ['--installto', installRoot, '--log', path.join(evidence, `${name}-setup.log`)];
  if (silent) args.push('--silent');
  const setupEnv = { ...env, APPDATA: path.join(sandbox, 'l3-setup-roaming') };
  const child = spawn(setup, args, {
    cwd: projectRoot,
    env: setupEnv,
    stdio: 'inherit',
    windowsHide: false,
  });
  const exited = waitChild(child, `${name} Setup.exe`);
  if (!silent)
    await captureWindow({ pid: child.pid, filename: `${name}-splash.png`, timeout: 120 });
  await exited;
  assertVersion(version);
}

async function registryExists() {
  const { stdout } = await execute(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Test-Path -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ZhiYuanAgent'",
    ],
    { env, windowsHide: true },
  );
  return stdout.trim().toLowerCase() === 'true';
}

async function main() {
  assert(!fs.existsSync(sandbox), `Acceptance sandbox must be fresh: ${sandbox}`);
  await fsp.mkdir(userDataDir, { recursive: true });
  await fsp.mkdir(toolchainRoot, { recursive: true });
  await fsp.writeFile(sentinelPath, 'L3 user data must survive install, upgrade, and uninstall\n');
  await fsp.writeFile(unrelatedL2Path, 'Unrelated L2 content must survive managed cleanup\n');
  await backupShortcuts();

  await runSetup(versions[0], { silent: false, name: 'v1' });
  await stopOwned();
  report.checks.coldInstall = true;
  writeReport();
  await startApp('v1-installed-app');
  const managedV1 = await assertToolchainsReady();
  await stopOwned();
  // Reproduce a build.2 library inside the old install root before the new Setup replaces it.
  const oldModels = path.join(installRoot, 'models', 'imported', 'preserved');
  await fsp.mkdir(oldModels, { recursive: true });
  await fsp.writeFile(path.join(oldModels, 'sample.gguf'), 'GGUF-preservation-test');
  await fsp.mkdir(modelLibrary, { recursive: true });
  await fsp.writeFile(path.join(modelLibrary, 'existing.gguf'), 'GGUF-existing');
  const afterV1 = await dataSnapshot();
  assert(afterV1.database, 'Installed app did not create its real L3 SQLite database');
  report.checks.coldLaunchAndRealDatabase = true;
  writeReport();

  await runSetup(versions[1], { silent: true, name: 'v2' });
  await stopOwned();
  const recovered = fs.globSync('**/imported/preserved/sample.gguf', { cwd: modelLibrary });
  assert.equal(recovered.length, 1, 'Setup did not preserve exactly one previous GGUF');
  const preservedModel = path.join(modelLibrary, recovered[0]);
  assert.equal(
    await fsp.readFile(path.join(modelLibrary, 'existing.gguf'), 'utf8'),
    'GGUF-existing',
  );
  assert.equal(await fsp.readFile(preservedModel, 'utf8'), 'GGUF-preservation-test');
  report.checks.setupMigratedModel = true;
  assertSameSnapshot(await dataSnapshot(), afterV1, 'Setup upgrade');
  assert.deepEqual(managedSnapshot(), managedV1, 'Setup upgrade replaced unchanged L2 toolchains');
  report.checks.standaloneSetupUpgrade = true;
  writeReport();
  await startApp('v2-upgraded-app');
  await assertToolchainsReady();
  await stopOwned();
  const afterV2 = await dataSnapshot();
  assertSameSnapshot(afterV2, afterV1, 'Upgraded app restart', false);

  await run(process.execPath, [
    fileURLToPath(new URL('./download-update.mjs', import.meta.url)),
    installRoot,
    path.join(packageRoot, 'v3'),
    path.join(evidence, 'online-update-report.json'),
    userDataDir,
    versions[1],
    versions[2],
  ]);
  await waitFor(
    () =>
      readVersionDuringApply(
        path.join(installRoot, 'current', 'resources', 'app', 'package.json'),
      ) === versions[2],
    'Velopack online apply',
    180_000,
  );
  assertVersion(versions[2]);
  assertSameSnapshot(await dataSnapshot(), afterV2, 'Online update', false);
  assert.deepEqual(managedSnapshot(), managedV1, 'Online update replaced unchanged L2 toolchains');
  report.checks.httpDeltaOnlineUpdate = true;
  writeReport();
  await new Promise(resolve => setTimeout(resolve, 15_000));
  await captureWindow({ filename: 'v3-online-updated-app.png', timeout: 180 });
  report.checks.onlineUpdateRestartedApp = true;
  await assertToolchainsReady();
  await stopOwned();
  const afterV3 = await dataSnapshot();
  assertSameSnapshot(afterV3, afterV2, 'Online-updated app restart', false);

  await run(updatePath, [
    'uninstall',
    '--silent',
    '--rootDir',
    installRoot,
    '--log',
    path.join(evidence, 'v3-uninstall.log'),
  ]);
  await waitFor(() => !fs.existsSync(installRoot), 'install root removal', 60_000);
  uninstalled = true;
  assert(!(await registryExists()), 'Velopack uninstall registry key remains');
  await assertShortcutsAbsent();
  assert.equal(await fsp.readFile(preservedModel, 'utf8'), 'GGUF-preservation-test');
  report.checks.modelSurvivedUninstall = true;
  const afterUninstall = await dataSnapshot();
  assertSameSnapshot(afterUninstall, afterV3, 'Uninstall');
  for (const entry of managedV1) {
    assert(!fs.existsSync(entry.directory), `Managed L2 directory remains: ${entry.directory}`);
  }
  report.checks.nativeUninstall = true;
  report.checks.managedL2Removed = true;
  report.checks.l3AndUnrelatedL2Preserved = true;
  report.passed = true;
  writeReport();
}

try {
  await main();
} catch (error) {
  report.error = error.stack || String(error);
  report.passed = false;
  writeReport();
  console.error(error);
} finally {
  try {
    await stopOwned();
    if (!uninstalled && fs.existsSync(updatePath)) {
      await run(updatePath, ['uninstall', '--silent', '--rootDir', installRoot]);
      await waitFor(() => !fs.existsSync(installRoot), 'failure cleanup uninstall', 60_000);
    }
  } catch (error) {
    report.cleanupError = String(error);
    report.passed = false;
  }
  try {
    await restoreShortcuts();
  } catch (error) {
    report.shortcutRestoreError = String(error);
    report.passed = false;
  }
  writeReport();
}

if (!report.passed) process.exitCode = 1;
