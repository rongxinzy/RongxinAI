#!/usr/bin/env node
/**
 * Cross-compiles the Go `zhiyuan-update-helper` binary for Windows (x64) and
 * macOS (arm64, x64) into `resources/updater/<platform>-<arch>/`.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HELPER_SRC = path.join(ROOT, 'scripts', 'update-helper');
const OUT_ROOT = path.join(ROOT, 'resources', 'updater');

const TARGETS = [
  {
    platform: 'win32',
    arch: 'x64',
    goos: 'windows',
    goarch: 'amd64',
    binary: 'zhiyuan-update-helper.exe',
  },
  {
    platform: 'darwin',
    arch: 'arm64',
    goos: 'darwin',
    goarch: 'arm64',
    binary: 'zhiyuan-update-helper',
  },
  {
    platform: 'darwin',
    arch: 'x64',
    goos: 'darwin',
    goarch: 'amd64',
    binary: 'zhiyuan-update-helper',
  },
];

const requested = process.argv.slice(2);
const selected =
  requested.length === 0
    ? TARGETS
    : TARGETS.filter(t => requested.includes(`${t.platform}-${t.arch}`));

if (selected.length === 0) {
  throw new Error(
    `Unknown target(s): ${requested.join(', ')}. Supported: ${TARGETS.map(t => `${t.platform}-${t.arch}`).join(', ')}`,
  );
}

for (const target of selected) {
  const outDir = path.join(OUT_ROOT, `${target.platform}-${target.arch}`);
  await fs.mkdir(outDir, { recursive: true });
  const outPath = path.join(outDir, target.binary);
  const result = spawnSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', outPath, '.'], {
    cwd: HELPER_SRC,
    env: { ...process.env, CGO_ENABLED: '0', GOOS: target.goos, GOARCH: target.goarch },
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    throw new Error(`go build failed for ${target.platform}-${target.arch}`);
  }
  console.log(`[UpdateHelper] built ${path.relative(ROOT, outPath)}`);
}
