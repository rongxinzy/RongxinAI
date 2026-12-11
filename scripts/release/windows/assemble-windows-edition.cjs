#!/usr/bin/env node
'use strict';

/**
 * Package another Windows inference edition (`cpu` or `cuda`) using the unified Velopack pipeline.
 */

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..', '..');
const edition = (process.env.ZHIYUAN_UPDATE_VARIANT || process.argv[2] || '').trim().toLowerCase();

if (!['cpu', 'cuda'].includes(edition)) {
  console.error('[assemble-windows-edition] Only cpu and cuda editions are assembled here.');
  process.exit(1);
}

const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'build-windows.cjs')], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, ZHIYUAN_ENTERPRISE_BUILD: '0', ZHIYUAN_UPDATE_VARIANT: edition },
});
if (result.error || result.status !== 0) {
  throw new Error(
    `build-windows.cjs failed for ${edition}: ${result.error?.message || result.status}`,
  );
}

console.log(`[assemble-windows-edition] ${edition} edition ready under release/velopack/`);
