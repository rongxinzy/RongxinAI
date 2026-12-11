#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ensureWindowsJobRunner } = require('./python-runtime/ensure-job-runner.cjs');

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

function resolveSignToolPath() {
  const kitsRoot = path.join(
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    'Windows Kits',
    '10',
    'bin',
  );
  if (fs.existsSync(kitsRoot)) {
    const candidates = fs
      .readdirSync(kitsRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(kitsRoot, entry.name, 'x64', 'signtool.exe'))
      .filter(candidate => fs.existsSync(candidate))
      .sort();
    if (candidates.length > 0) {
      return candidates[candidates.length - 1];
    }
  }
  return 'signtool.exe';
}

function resolveWindowsSignTemplate(env) {
  const explicit = env.ZHIYUAN_WINDOWS_SIGN_TEMPLATE?.trim();
  if (explicit) return explicit;
  if (!signed) return '';
  const thumbprint = (env.CERTUM_CERT_THUMBPRINT || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  if (!/^[0-9A-F]{40}$/.test(thumbprint)) {
    throw new Error(
      '--signed requires a 40-character CERTUM_CERT_THUMBPRINT or ZHIYUAN_WINDOWS_SIGN_TEMPLATE.',
    );
  }
  const timestampUrl = env.ZHIYUAN_WINDOWS_TIMESTAMP_URL?.trim() || 'http://time.certum.pl';
  const signTool = resolveSignToolPath();
  return `"${signTool}" sign /v /fd sha256 /sha1 ${thumbprint} /tr ${timestampUrl} /td sha256 {{file}}`;
}

function writeInstallerChecksums(outputDir) {
  if (!fs.existsSync(outputDir)) return;
  const installers = fs
    .readdirSync(outputDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:exe|msi)$/i.test(entry.name))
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
const version = (readFlag('--version') || env.APP_BUILD_VERSION || '').trim();
const velopackChannel = `win-x64-${edition}-${channel}`;
const outDir = readFlag('--out')
  ? path.resolve(readFlag('--out'))
  : path.join(root, 'release', 'velopack', velopackChannel);

const signTemplate = resolveWindowsSignTemplate(env);
if (signTemplate) {
  env.ZHIYUAN_WINDOWS_SIGN_TEMPLATE = signTemplate;
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} failed: ${result.error?.message || result.status}`);
  }
}

if (!skipBuild) {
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

writeInstallerChecksums(outDir);
