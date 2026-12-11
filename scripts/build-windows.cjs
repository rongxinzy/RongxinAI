#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ensureWindowsJobRunner } = require('./python-runtime/ensure-job-runner.cjs');

const root = path.resolve(__dirname, '..');
const enterprise = process.argv.includes('--enterprise');
const skipRebuild = process.argv.includes('--skip-rebuild');
const env = {
  ...process.env,
  ZHIYUAN_ALLOW_HOST_CHANNEL_RUNTIME: '1',
  ZHIYUAN_ENTERPRISE_BUILD: enterprise ? '1' : '0',
};
const edition = (enterprise ? 'lite' : env.ZHIYUAN_UPDATE_VARIANT || 'lite').trim().toLowerCase();
const channel = (env.ZHIYUAN_RELEASE_CHANNEL || 'stable').trim().toLowerCase();

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} failed: ${result.error?.message || result.status}`);
  }
}

ensureWindowsJobRunner({ projectRoot: root });

for (const task of [
  'channel:runtime:win-x64',
  'engram:runtime:win-x64',
  ...(!skipRebuild ? ['rebuild:electron-native'] : []),
  'build',
]) {
  run('bun', ['run', task]);
}
if (enterprise) run('bun', ['run', 'build:enterprise:verified']);

const seedsDir = path.join(root, 'release', `offline-seeds-win32-x64-${edition}`);
const stageDir = path.join(root, 'release', `app-stage-win32-x64-${edition}`);

run('bun', [
  'run',
  'packaging:seeds',
  '--',
  '--platform',
  'win32',
  '--arch',
  'x64',
  '--edition',
  edition,
  '--out',
  seedsDir,
]);
run('bun', [
  'run',
  'packaging:stage',
  '--',
  '--platform',
  'win32',
  '--arch',
  'x64',
  '--edition',
  edition,
  '--seeds-dir',
  seedsDir,
  '--out',
  stageDir,
  '--with-electron',
  ...(enterprise ? ['--enterprise'] : []),
]);
run('bun', [
  'run',
  'packaging:velopack',
  '--',
  '--platform',
  'win32',
  '--arch',
  'x64',
  '--edition',
  edition,
  '--channel',
  channel,
  '--pack-dir',
  stageDir,
  ...(enterprise ? ['--enterprise', '--msi'] : []),
]);
