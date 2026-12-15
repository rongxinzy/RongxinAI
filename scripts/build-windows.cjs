#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ensureWindowsJobRunner } = require('./python-runtime/ensure-job-runner.cjs');
const { signPackagedWindowsMagpie } = require('./magpie-runtime.cjs');

const root = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const enterprise = argv.includes('--enterprise');
const signed = argv.includes('--signed');
const skipRebuild = argv.includes('--skip-rebuild');
const skipBuild = argv.includes('--skip-build');

function readFlag(flag) {
  const index = argv.indexOf(flag);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : '';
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

function resolveWindowsSignParams(env) {
  if (env.ZHIYUAN_WINDOWS_SIGN_TEMPLATE?.trim()) return '';
  if (env.ZHIYUAN_WINDOWS_SIGN_PARAMS?.trim()) return env.ZHIYUAN_WINDOWS_SIGN_PARAMS.trim();
  if (!signed) return '';
  const thumbprint = (env.CERTUM_CERT_THUMBPRINT || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  if (!/^[0-9A-F]{40}$/.test(thumbprint)) {
    throw new Error(
      '--signed requires a 40-character CERTUM_CERT_THUMBPRINT, ZHIYUAN_WINDOWS_SIGN_PARAMS, or ZHIYUAN_WINDOWS_SIGN_TEMPLATE.',
    );
  }
  const timestampUrl = env.ZHIYUAN_WINDOWS_TIMESTAMP_URL?.trim() || 'http://time.certum.pl';
  // Passed via `vpk --signParams` so Velopack invokes signtool directly without cmd.exe quoting.
  return `/v /fd sha256 /sha1 ${thumbprint} /tr ${timestampUrl} /td sha256`;
}

function writeInstallerChecksums(outputDir) {
  if (!fs.existsSync(outputDir)) return;
  const installers = fs
    .readdirSync(outputDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:exe|msi)$/i.test(entry.name))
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

const env = {
  ...process.env,
  ZHIYUAN_ALLOW_HOST_CHANNEL_RUNTIME: '1',
  ZHIYUAN_ENTERPRISE_BUILD: enterprise ? '1' : '0',
};
const edition = (
  enterprise ? 'lite' : readFlag('--edition') || env.ZHIYUAN_UPDATE_VARIANT || 'lite'
)
  .trim()
  .toLowerCase();
const channel = (readFlag('--channel') || env.ZHIYUAN_RELEASE_CHANNEL || 'stable')
  .trim()
  .toLowerCase();
const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const version = (readFlag('--version') || env.APP_BUILD_VERSION || pkgVersion).trim();
const velopackChannel = `win-x64-${edition}-${channel}`;
const outDir = readFlag('--out')
  ? path.resolve(readFlag('--out'))
  : path.join(root, 'release', 'velopack', velopackChannel);

const signParams = resolveWindowsSignParams(env);
if (signParams) {
  env.ZHIYUAN_WINDOWS_SIGN_PARAMS = signParams;
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} failed: ${result.error?.message || result.status}`);
  }
}

if (!skipBuild) {
  // CI installs with `--ignore-scripts`, so ensure Electron runtime binary is present before staging.
  const electronDist = path.join(root, 'node_modules', 'electron', 'dist');
  const electronInstall = path.join(root, 'node_modules', 'electron', 'install.js');
  if (!fs.existsSync(electronDist) && fs.existsSync(electronInstall)) {
    run(process.execPath, [electronInstall]);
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
}

const seedsDir = path.join(root, 'release', `offline-seeds-win32-x64-${edition}`);
const stageDir = path.join(root, 'release', `app-stage-win32-x64-${edition}`);
const versionArgs = version ? ['--version', version] : [];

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
  ...versionArgs,
  ...(enterprise ? ['--enterprise'] : []),
]);
if (
  signed &&
  /^[0-9A-F]{40}$/.test((env.CERTUM_CERT_THUMBPRINT || '').replace(/[^0-9a-f]/gi, ''))
) {
  signPackagedWindowsMagpie(
    {
      electronPlatformName: 'win32',
      arch: 'x64',
      appOutDir: stageDir,
      packager: { projectDir: root },
    },
    { env },
  );
  env.ZHIYUAN_WINDOWS_SIGN_EXCLUDE = String.raw`[\\/]magpie\.exe$`;
}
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
  '--out',
  outDir,
  ...versionArgs,
  ...(enterprise ? ['--enterprise', '--msi'] : []),
]);

pruneStaleBaseNupkgs(outDir, version);
writeInstallerChecksums(outDir);
