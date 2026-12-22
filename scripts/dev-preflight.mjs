#!/usr/bin/env node
/**
 * Fast dev preflight check for the local Magpie model gateway runtime.
 *
 * Verifies `resources/magpie/<platform>-<arch>/` via `verifyRuntime` from
 * `scripts/magpie-runtime.cjs`. On failure, inspects the local `go` binary
 * against the pinned `goVersion` in `resources/magpie/upstream.json` and prints
 * actionable build/install guidance without ever downloading binaries.
 *
 * Set `ZHIYUAN_SKIP_MAGPIE_CHECK=1` to bypass the check for UI-only Electron
 * work when model routing is not needed.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { upstream, verifyRuntime } = require('./magpie-runtime.cjs');

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultProjectRoot = path.resolve(scriptDirectory, '..');

export const SKIP_MAGPIE_CHECK_ENV = 'ZHIYUAN_SKIP_MAGPIE_CHECK';

export const PreflightStatus = Object.freeze({
  Ready: 'ready',
  Skipped: 'skipped',
  MissingOrInvalid: 'missing-or-invalid',
});

export const GoStatus = Object.freeze({
  Match: 'match',
  Mismatch: 'mismatch',
  Missing: 'missing',
});

function formatGoDisplayVersion(goVersion) {
  return String(goVersion).replace(/^go/i, '');
}

/**
 * Inspect the local `go` binary version against the pinned SDK version.
 * @param {string} [expectedGoVersion]
 * @param {typeof spawnSync} [spawn]
 */
export function inspectGoToolchain(expectedGoVersion = upstream.goVersion, spawn = spawnSync) {
  const result = spawn('go', ['version'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 3_000,
  });

  if (result.error || result.status !== 0) {
    return {
      status: GoStatus.Missing,
      expectedVersion: expectedGoVersion,
      detectedVersion: null,
      rawOutput: '',
    };
  }

  const rawOutput = String(result.stdout ?? '').trim();
  const match = rawOutput.match(/^go version (go\S+)/);
  const detectedVersion = match ? match[1] : null;
  const isExactMatch = rawOutput.startsWith(`go version ${expectedGoVersion} `);

  return {
    status: isExactMatch ? GoStatus.Match : GoStatus.Mismatch,
    expectedVersion: expectedGoVersion,
    detectedVersion,
    rawOutput,
  };
}

/**
 * Inspect local Magpie runtime readiness for development launches.
 * @param {object} [options]
 */
export function inspectMagpiePreflight(options = {}) {
  const projectRoot = options.projectRoot ?? defaultProjectRoot;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const target = `${platform}-${arch}`;
  const env = options.env ?? process.env;
  const expectedGoVersion = options.expectedGoVersion ?? upstream.goVersion;
  const verify = options.verify ?? verifyRuntime;
  const spawn = options.spawn ?? spawnSync;

  if (env[SKIP_MAGPIE_CHECK_ENV] === '1') {
    return {
      status: PreflightStatus.Skipped,
      target,
      expectedGoVersion,
    };
  }

  const magpieRoot = path.join(projectRoot, 'resources', 'magpie');
  try {
    const manifest = verify(magpieRoot, target);
    return {
      status: PreflightStatus.Ready,
      target,
      expectedGoVersion,
      manifest,
    };
  } catch (error) {
    const go = inspectGoToolchain(expectedGoVersion, spawn);
    return {
      status: PreflightStatus.MissingOrInvalid,
      target,
      expectedGoVersion,
      errorMessage: error instanceof Error ? error.message : String(error),
      go,
    };
  }
}

/**
 * Format a concise, actionable message describing the preflight result.
 * @param {ReturnType<typeof inspectMagpiePreflight>} result
 */
export function formatMagpiePreflight(result) {
  const goDisplay = formatGoDisplayVersion(result.expectedGoVersion);

  if (result.status === PreflightStatus.Ready) {
    const version = result.manifest?.version ?? 'verified';
    return `[dev:preflight] Magpie runtime ready for ${result.target} (${version}).`;
  }

  if (result.status === PreflightStatus.Skipped) {
    return [
      `[dev:preflight] Warning: ${SKIP_MAGPIE_CHECK_ENV}=1 is set; skipping Magpie runtime check (${result.target}).`,
      '[dev:preflight] Model service routing will be unavailable until you run `bun run magpie:build`.',
    ].join('\n');
  }

  const lines = [
    `[dev:preflight] Missing or invalid Magpie runtime in resources/magpie/${result.target}/.`,
    `[dev:preflight] Reason: ${result.errorMessage}`,
  ];

  if (result.go?.status === GoStatus.Match) {
    lines.push(
      `[dev:preflight] Detected Go ${goDisplay} (${result.go.expectedVersion}). Build the local gateway from source:`,
      '[dev:preflight]   bun run magpie:build',
    );
  } else if (result.go?.status === GoStatus.Mismatch) {
    const detected = result.go.detectedVersion ?? (result.go.rawOutput || 'unknown');
    lines.push(
      `[dev:preflight] Detected ${detected}, but magpie:build requires exact Go ${goDisplay} (${result.expectedGoVersion}).`,
      `[dev:preflight] Install official Go ${goDisplay} from https://go.dev/dl/ (checksums in resources/magpie/upstream.json), then run:`,
      '[dev:preflight]   bun run magpie:build',
      '[dev:preflight]   # or specify a non-PATH binary: bun run magpie:build -- --go /path/to/go',
    );
  } else {
    lines.push(
      `[dev:preflight] Go was not found in PATH. Building Magpie from source requires exact Go ${goDisplay} (${result.expectedGoVersion}).`,
      `[dev:preflight] Install official Go ${goDisplay} from https://go.dev/dl/ (checksums in resources/magpie/upstream.json), then run:`,
      '[dev:preflight]   bun run magpie:build',
    );
  }

  lines.push(
    `[dev:preflight] For UI-only work without Go, run \`bun run web:preview\` or set ${SKIP_MAGPIE_CHECK_ENV}=1.`,
  );
  return lines.join('\n');
}

/**
 * Execute the Magpie dev preflight check and log the outcome.
 * @param {object} [options]
 */
export function runMagpiePreflight(options = {}) {
  const { logReady = false, logger = console, ...inspectOptions } = options;
  const result = inspectMagpiePreflight(inspectOptions);
  const message = formatMagpiePreflight(result);

  if (result.status === PreflightStatus.Ready) {
    if (logReady) logger.log(message);
    return { ok: true, result };
  }

  if (result.status === PreflightStatus.Skipped) {
    logger.warn(message);
    return { ok: true, result };
  }

  logger.error(message);
  return { ok: false, result };
}

const scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (scriptPath === fileURLToPath(import.meta.url)) {
  const { ok } = runMagpiePreflight({ logReady: true });
  process.exitCode = ok ? 0 : 1;
}
