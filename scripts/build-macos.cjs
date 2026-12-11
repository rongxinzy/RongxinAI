#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const archFlags = ['--arm64', '--x64'];
const selected = archFlags.filter(flag => args.includes(flag));
const archFlag = selected[0] ?? `--${process.arch}`;
if (args.includes('--universal') || selected.length > 1 || !archFlags.includes(archFlag)) {
  throw new Error('Choose one macOS packaging architecture: --arm64 or --x64.');
}
const arch = archFlag.slice(2);
const skipRebuild = args.includes('--skip-rebuild');
const edition = (process.env.ZHIYUAN_UPDATE_VARIANT || 'cpu').trim().toLowerCase();
const channel = (process.env.ZHIYUAN_RELEASE_CHANNEL || 'stable').trim().toLowerCase();

function run(bunArgs) {
  const result = spawnSync('bun', bunArgs, { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    throw new Error(
      `bun ${bunArgs.join(' ')} failed: ${result.error?.message ?? result.status ?? result.signal}`,
    );
  }
}

for (const task of [
  ...(!skipRebuild ? ['rebuild:electron-native'] : []),
  'build',
  `channel:runtime:mac-${arch}`,
  `engram:runtime:mac-${arch}`,
]) {
  run(['run', task]);
}

const seedsDir = path.join(root, 'release', `offline-seeds-darwin-${arch}-${edition}`);
const stageDir = path.join(root, 'release', `app-stage-darwin-${arch}-${edition}`);

run([
  'run',
  'packaging:seeds',
  '--',
  '--platform',
  'darwin',
  '--arch',
  arch,
  '--edition',
  edition,
  '--out',
  seedsDir,
]);
run([
  'run',
  'packaging:stage',
  '--',
  '--platform',
  'darwin',
  '--arch',
  arch,
  '--edition',
  edition,
  '--seeds-dir',
  seedsDir,
  '--out',
  stageDir,
  '--with-electron',
]);
run([
  'run',
  'packaging:velopack',
  '--',
  '--platform',
  'darwin',
  '--arch',
  arch,
  '--edition',
  edition,
  '--channel',
  channel,
  '--pack-dir',
  stageDir,
]);
