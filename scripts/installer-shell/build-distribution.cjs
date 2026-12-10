#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { writeSetupManifest } = require('./sfx-format.cjs');
const { verifyRetainedHost } = require('./retain-uninstaller.cjs');
const {
  verifyFinalSetupBudget,
  verifyFinalNsisBudget,
  describeEditionByteBreakdown,
  resolveEditionSetupBudget,
  reportMeasurement,
} = require('./distribution-budget.cjs');
const { resolveInferenceEdition } = require('../resolve-nsis-offline-components.cjs');
const { resolveWindowsProduct } = require('../packaging/windows-product.cjs');

const root = path.resolve(__dirname, '..', '..');
const signed = process.argv.includes('--signed');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const product = resolveWindowsProduct(root);
const setup = path.join(root, 'release', product.setupFileName);
const uninstall = path.join(__dirname, 'out', 'ZhiYuanUninstall.exe');

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} failed: ${result.error?.message || result.status}`);
  }
}

function sign(file) {
  run('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(__dirname, 'sign-shell.ps1'),
    '-Path',
    file,
  ]);
}

// electron-builder has already produced and signed the app and NSIS updater.
// Preserve latest.yml / its blockmap unchanged: electron-updater requires NSIS.
run(process.execPath, [path.join(__dirname, 'build-shell.cjs')]);
// NSIS's official !finalize hook retained the exact native uninstaller after
// electron-builder signed it. Do not overwrite or re-sign that copy.
verifyRetainedHost(root, uninstall);
run(process.execPath, [
  path.join(__dirname, 'pack-setup.cjs'),
  '--app-dir',
  path.join(root, 'release', 'win-unpacked'),
  '--components-dir',
  path.join(root, 'build-tar', 'windows-components'),
  '--uninstall-host',
  uninstall,
  '--out',
  setup,
]);
if (signed) sign(setup);
const finalBudget = verifyFinalSetupBudget(
  setup,
  path.join(root, 'build-tar', 'windows-components'),
);
console.log(`[installer-shell] final signed-byte budget ${JSON.stringify(finalBudget)}`);
const edition = resolveInferenceEdition();
console.log(
  `[installer-shell] NSIS byte budget profile ${JSON.stringify(describeEditionByteBreakdown(edition))}`,
);
const nsisBudget = verifyFinalNsisBudget(
  path.join(root, 'release'),
  finalBudget.componentArchiveBytes,
  edition,
  product.setupFileName,
);
console.log(`[installer-shell] final NSIS updater budget ${JSON.stringify(nsisBudget)}`);
// Always measured. These lines are the only input for changing a cpu limit
// (measured + explicit margin, see distribution-budget.cjs); cuda is uncapped.
reportMeasurement(`windows-webview2-setup edition=${edition}`, {
  uncapped: finalBudget.uncapped,
  installerBytes: finalBudget.installerBytes,
  componentArchiveBytes: finalBudget.componentArchiveBytes,
  nonComponentBytes: finalBudget.nonComponentBytes,
});
reportMeasurement(`windows-nsis-updater edition=${edition}`, {
  uncapped: nsisBudget.uncapped,
  file: nsisBudget.file,
  installerBytes: nsisBudget.installerBytes,
  componentArchiveBytes: nsisBudget.componentArchiveBytes,
  nonComponentBytes: nsisBudget.nonComponentBytes,
});
// The report must describe the final signed bytes, never the pre-signing file.
const report = writeSetupManifest(setup, version, {
  maxBytes: resolveEditionSetupBudget(edition).maxInstallerBytes,
});
if (report.signed !== signed) throw new Error('Unexpected setup signature state');
console.log(`[installer-shell] distribution ready: ${setup} (${report.sha256})`);
