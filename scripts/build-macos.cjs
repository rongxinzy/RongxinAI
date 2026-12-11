#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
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

function readFlag(flag) {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : '';
}

const arch = archFlag.slice(2);
const skipRebuild = args.includes('--skip-rebuild');
const skipBuild = args.includes('--skip-build');
const edition = (readFlag('--edition') || process.env.ZHIYUAN_UPDATE_VARIANT || 'cpu')
  .trim()
  .toLowerCase();
const channel = (readFlag('--channel') || process.env.ZHIYUAN_RELEASE_CHANNEL || 'stable')
  .trim()
  .toLowerCase();
const version = (readFlag('--version') || process.env.APP_BUILD_VERSION || '').trim();
const velopackChannel = `osx-${arch}-${edition}-${channel}`;
const outDir = readFlag('--out')
  ? path.resolve(readFlag('--out'))
  : path.join(root, 'release', 'velopack', velopackChannel);

function run(bunArgs) {
  const result = spawnSync('bun', bunArgs, { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    throw new Error(
      `bun ${bunArgs.join(' ')} failed: ${result.error?.message ?? result.status ?? result.signal}`,
    );
  }
}

function writeInstallerChecksums(outputDir) {
  if (!fs.existsSync(outputDir)) return;
  const installers = fs
    .readdirSync(outputDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:pkg|dmg|zip)$/i.test(entry.name))
    .map(entry => entry.name)
    .sort();
  if (installers.length === 0) return;
  const lines = installers.map(name => {
    const hash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(outputDir, name)))
      .digest('hex');
    return `${hash}  ${name}`;
  });
  fs.writeFileSync(path.join(outputDir, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`, 'utf8');
}

if (!skipBuild) {
  for (const task of [
    ...(!skipRebuild ? ['rebuild:electron-native'] : []),
    'build',
    `channel:runtime:mac-${arch}`,
    `engram:runtime:mac-${arch}`,
  ]) {
    run(['run', task]);
  }
}

const seedsDir = path.join(root, 'release', `offline-seeds-darwin-${arch}-${edition}`);
const stageDir = path.join(root, 'release', `app-stage-darwin-${arch}-${edition}`);
const versionArgs = version ? ['--version', version] : [];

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
  ...versionArgs,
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
  '--out',
  outDir,
  ...versionArgs,
]);

writeInstallerChecksums(outDir);
