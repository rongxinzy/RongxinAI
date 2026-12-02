#!/usr/bin/env node
/**
 * Provisions pinned `desync` (v1.1.5, SHA-256 verified) and compiles the Go
 * `zhiyuan-update-helper` into `resources/updater/<target>/`.
 *
 * Idempotent: skips downloading or compiling binaries that are already present
 * (e.g. restored from GitHub Actions cache).
 *
 * Usage:
 *   node scripts/prepare-updater-runtime.mjs <win32-x64|darwin-arm64|darwin-x64|linux-x64> [--desync-only]
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESYNC_VERSION = '1.1.5';
const DESYNC_BASE_URL = `https://github.com/folbricht/desync/releases/download/v${DESYNC_VERSION}`;

const DESYNC_TARGETS = {
  'win32-x64': {
    archive: `desync_${DESYNC_VERSION}_windows_amd64.zip`,
    sha256: '114a18e415842d939fc3578e7f486f06d78ce536379bb2b6320879baa4c4e80e',
    binary: 'desync.exe',
    helperBinary: 'zhiyuan-update-helper.exe',
  },
  'darwin-arm64': {
    archive: `desync_${DESYNC_VERSION}_darwin_arm64.tar.gz`,
    sha256: 'dcbbaa2c6b6960ccc1b9f6c8095dd724f6e74bc7e6f9a6372219d6754f2b6717',
    binary: 'desync',
    helperBinary: 'zhiyuan-update-helper',
  },
  'darwin-x64': {
    archive: `desync_${DESYNC_VERSION}_darwin_amd64.tar.gz`,
    sha256: '259091c6f11474c08a591fef469ebaaa7e0fee8f4ba39ae5fab95e4db7b8f2bc',
    binary: 'desync',
    helperBinary: 'zhiyuan-update-helper',
  },
  'linux-x64': {
    archive: `desync_${DESYNC_VERSION}_linux_amd64.tar.gz`,
    sha256: '19da8689aff8e85b90c5cafd5999087e390bc5b12982a8a9cea79c9c72c8a412',
    binary: 'desync',
    helperBinary: null,
  },
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_ROOT = path.join(ROOT, 'resources', 'updater');

const args = process.argv.slice(2);
const desyncOnly = args.includes('--desync-only');
const targetName = args.find(arg => !arg.startsWith('--'));
if (!targetName || !(targetName in DESYNC_TARGETS)) {
  throw new Error(
    `usage: prepare-updater-runtime.mjs <${Object.keys(DESYNC_TARGETS).join('|')}> [--desync-only]`,
  );
}

const spec = DESYNC_TARGETS[targetName];
const outDir = path.join(OUT_ROOT, targetName);
const desyncOutPath = path.join(outDir, spec.binary);

async function isNonEmptyFile(filePath) {
  const stat = await fsp.stat(filePath).catch(() => null);
  return Boolean(stat?.isFile() && stat.size > 0);
}

async function downloadWithRetries(url, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} fetching ${url}`);
      }
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        console.warn(`[UpdaterRuntime] download attempt ${attempt} failed; retrying...`);
        await new Promise(resolve => setTimeout(resolve, attempt * 3_000));
      }
    }
  }
  throw lastError;
}

async function findFileRecursive(dir, filename) {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === filename) return full;
    if (entry.isDirectory()) {
      const found = await findFileRecursive(full, filename);
      if (found) return found;
    }
  }
  return null;
}

async function ensureDesync() {
  if (await isNonEmptyFile(desyncOutPath)) {
    console.log(`[UpdaterRuntime] reusing cached ${path.relative(ROOT, desyncOutPath)}`);
    return;
  }

  const url = `${DESYNC_BASE_URL}/${spec.archive}`;
  console.log(`[UpdaterRuntime] downloading ${url}`);
  const archiveBytes = await downloadWithRetries(url);
  const actualSha256 = crypto.createHash('sha256').update(archiveBytes).digest('hex');
  if (actualSha256 !== spec.sha256) {
    throw new Error(
      `SHA-256 mismatch for ${spec.archive}: expected ${spec.sha256}, got ${actualSha256}`,
    );
  }

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'zhiyuan-desync-'));
  try {
    const archivePath = path.join(tmpDir, spec.archive);
    const extractDir = path.join(tmpDir, 'extracted');
    await fsp.mkdir(extractDir, { recursive: true });
    await fsp.writeFile(archivePath, archiveBytes);

    const isZip = spec.archive.endsWith('.zip');
    const tarArgs = process.platform === 'win32' ? ['--force-local'] : [];
    const extractCmd = isZip
      ? spawnSync('unzip', ['-oq', archivePath, '-d', extractDir], { stdio: 'inherit' })
      : spawnSync('tar', [...tarArgs, '-xzf', archivePath, '-C', extractDir], {
          stdio: 'inherit',
        });
    if (extractCmd.error) throw extractCmd.error;
    if (extractCmd.status !== 0) {
      throw new Error(`Failed to extract ${spec.archive} (exit code ${extractCmd.status})`);
    }

    const extractedBinary = await findFileRecursive(extractDir, spec.binary);
    if (!extractedBinary) {
      throw new Error(`Extracted archive ${spec.archive} did not contain ${spec.binary}`);
    }

    await fsp.mkdir(outDir, { recursive: true });
    await fsp.copyFile(extractedBinary, desyncOutPath);
    if (!spec.binary.endsWith('.exe')) {
      await fsp.chmod(desyncOutPath, 0o755);
    }
    console.log(`[UpdaterRuntime] staged ${path.relative(ROOT, desyncOutPath)}`);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function ensureHelper() {
  if (desyncOnly || !spec.helperBinary) return;
  const helperOutPath = path.join(outDir, spec.helperBinary);
  if (await isNonEmptyFile(helperOutPath)) {
    console.log(`[UpdaterRuntime] reusing cached ${path.relative(ROOT, helperOutPath)}`);
    return;
  }
  const buildScript = path.join(ROOT, 'scripts', 'build-update-helper.mjs');
  const result = spawnSync(process.execPath, [buildScript, targetName], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`build-update-helper.mjs failed for ${targetName}`);
  }
}

await ensureDesync();
await ensureHelper();

if (!fs.existsSync(desyncOutPath)) {
  throw new Error(`Expected desync binary at ${desyncOutPath}`);
}
