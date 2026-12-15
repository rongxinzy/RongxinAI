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

function sha256FileStreamed(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

const arch = archFlag.slice(2);
const skipRebuild = args.includes('--skip-rebuild');
const skipBuild = args.includes('--skip-build');
const edition = (readFlag('--edition') || process.env.ZHIYUAN_UPDATE_VARIANT || 'lite')
  .trim()
  .toLowerCase();
const channel = (readFlag('--channel') || process.env.ZHIYUAN_RELEASE_CHANNEL || 'stable')
  .trim()
  .toLowerCase();
const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const version = (readFlag('--version') || process.env.APP_BUILD_VERSION || pkgVersion).trim();
const velopackChannel = `osx-${arch}-${edition}-${channel}`;
const outDir = readFlag('--out')
  ? path.resolve(readFlag('--out'))
  : path.join(root, 'release', 'velopack', velopackChannel);

function runCommand(command, cmdArgs) {
  const result = spawnSync(command, cmdArgs, { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    throw new Error(
      `${command} ${cmdArgs.join(' ')} failed: ${result.error?.message ?? result.status ?? result.signal}`,
    );
  }
}

function writeInstallerChecksums(outputDir) {
  if (!fs.existsSync(outputDir)) return;
  const installers = fs
    .readdirSync(outputDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:pkg|dmg)$/i.test(entry.name))
    .map(entry => entry.name)
    .sort();
  if (installers.length === 0) return;
  const lines = installers.map(
    name => `${sha256FileStreamed(path.join(outputDir, name))}  ${name}`,
  );
  fs.writeFileSync(path.join(outputDir, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`, 'utf8');
}

function pruneStaleBaseNupkgs(outputDir, currentVersion) {
  if (!currentVersion || !fs.existsSync(outputDir)) return;
  const marker = `-${currentVersion}-`;
  for (const entry of fs.readdirSync(outputDir, { withFileTypes: true })) {
    if (
      entry.isFile() &&
      entry.name.toLowerCase().endsWith('.nupkg') &&
      !entry.name.includes(marker)
    ) {
      fs.rmSync(path.join(outputDir, entry.name), { force: true });
    }
  }
}

if (!skipBuild) {
  const electronDist = path.join(root, 'node_modules', 'electron', 'dist');
  const electronInstall = path.join(root, 'node_modules', 'electron', 'install.js');
  if (!fs.existsSync(electronDist) && fs.existsSync(electronInstall)) {
    runCommand(process.execPath, [electronInstall]);
  }
  for (const task of [
    ...(!skipRebuild ? ['rebuild:electron-native'] : []),
    'build',
    `channel:runtime:mac-${arch}`,
    `engram:runtime:mac-${arch}`,
  ]) {
    runCommand('bun', ['run', task]);
  }
}

const seedsDir = path.join(root, 'release', `offline-seeds-darwin-${arch}-${edition}`);
const stageDir = path.join(root, 'release', `app-stage-darwin-${arch}-${edition}`);
const versionArgs = version ? ['--version', version] : [];

runCommand('bun', [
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
runCommand('bun', [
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
if (process.env.APPLE_SIGN_APP_IDENTITY?.trim()) {
  runCommand(process.execPath, [
    path.join(root, 'scripts', 'sign-magpie-macos.cjs'),
    path.join(stageDir, 'ZhiYuan.app'),
  ]);
}
runCommand('bun', [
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

pruneStaleBaseNupkgs(outDir, version);
writeInstallerChecksums(outDir);
