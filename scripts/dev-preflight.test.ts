import { expect, test, vi } from 'vitest';

import {
  formatMagpiePreflight,
  GoStatus,
  inspectGoToolchain,
  inspectMagpiePreflight,
  PreflightStatus,
  runMagpiePreflight,
  SKIP_MAGPIE_CHECK_ENV,
} from './dev-preflight.mjs';

test('inspectGoToolchain distinguishes exact match, mismatch, and missing go binary', () => {
  const match = inspectGoToolchain('go1.26.8', () => ({
    status: 0,
    stdout: 'go version go1.26.8 linux/amd64\n',
  }));
  expect(match.status).toBe(GoStatus.Match);
  expect(match.detectedVersion).toBe('go1.26.8');

  const mismatch = inspectGoToolchain('go1.26.8', () => ({
    status: 0,
    stdout: 'go version go1.24.3 linux/amd64\n',
  }));
  expect(mismatch.status).toBe(GoStatus.Mismatch);
  expect(mismatch.detectedVersion).toBe('go1.24.3');

  const prefixOnly = inspectGoToolchain('go1.26.8', () => ({
    status: 0,
    stdout: 'go version go1.26.8rc1 linux/amd64\n',
  }));
  expect(prefixOnly.status).toBe(GoStatus.Mismatch);

  const missing = inspectGoToolchain('go1.26.8', () => ({
    status: null,
    error: Object.assign(new Error('spawnSync go ENOENT'), { code: 'ENOENT' }),
  }));
  expect(missing.status).toBe(GoStatus.Missing);
  expect(missing.detectedVersion).toBeNull();
});

test('inspectMagpiePreflight returns Ready when verifyRuntime succeeds', () => {
  const verify = vi.fn(() => ({ version: 'zhiyuan-test-v3', sha256: 'abc' }));
  const spawn = vi.fn();

  const result = inspectMagpiePreflight({
    projectRoot: '/tmp/repo',
    platform: 'linux',
    arch: 'x64',
    env: {},
    verify,
    spawn,
  });

  expect(result.status).toBe(PreflightStatus.Ready);
  expect(result.target).toBe('linux-x64');
  expect(verify).toHaveBeenCalledTimes(1);
  expect(spawn).not.toHaveBeenCalled();
  expect(formatMagpiePreflight(result)).toContain('Magpie runtime ready for linux-x64');
});

test('inspectMagpiePreflight reports remediation when magpie is missing and Go matches', () => {
  const result = inspectMagpiePreflight({
    projectRoot: '/tmp/repo',
    platform: 'darwin',
    arch: 'arm64',
    env: {},
    expectedGoVersion: 'go1.26.8',
    verify: () => {
      throw new Error('Magpie darwin-arm64 is unavailable or invalid: ENOENT');
    },
    spawn: () => ({
      status: 0,
      stdout: 'go version go1.26.8 darwin/arm64\n',
    }),
  });

  expect(result.status).toBe(PreflightStatus.MissingOrInvalid);
  expect(result.go?.status).toBe(GoStatus.Match);

  const message = formatMagpiePreflight(result);
  expect(message).toContain('resources/magpie/darwin-arm64/');
  expect(message).toContain('Detected Go 1.26.8');
  expect(message).toContain('bun run magpie:build');
  expect(message).toContain('bun run web:preview');
  expect(message).toContain(`${SKIP_MAGPIE_CHECK_ENV}=1`);
});

test('inspectMagpiePreflight reports Go version mismatch and install guidance', () => {
  const result = inspectMagpiePreflight({
    projectRoot: '/tmp/repo',
    platform: 'linux',
    arch: 'x64',
    env: {},
    expectedGoVersion: 'go1.26.8',
    verify: () => {
      throw new Error('Binary SHA-256 mismatch');
    },
    spawn: () => ({
      status: 0,
      stdout: 'go version go1.24.3 linux/amd64\n',
    }),
  });

  expect(result.status).toBe(PreflightStatus.MissingOrInvalid);
  expect(result.go?.status).toBe(GoStatus.Mismatch);

  const message = formatMagpiePreflight(result);
  expect(message).toContain('go1.24.3');
  expect(message).toContain('Go 1.26.8');
  expect(message).toContain('https://go.dev/dl/');
  expect(message).toContain('bun run magpie:build');
  expect(message).toContain(`${SKIP_MAGPIE_CHECK_ENV}=1`);
});

test('inspectMagpiePreflight reports missing Go binary guidance', () => {
  const result = inspectMagpiePreflight({
    projectRoot: '/tmp/repo',
    platform: 'win32',
    arch: 'x64',
    env: {},
    expectedGoVersion: 'go1.26.8',
    verify: () => {
      throw new Error('Not a directory');
    },
    spawn: () => ({
      status: null,
      error: new Error('ENOENT'),
    }),
  });

  expect(result.status).toBe(PreflightStatus.MissingOrInvalid);
  expect(result.go?.status).toBe(GoStatus.Missing);

  const message = formatMagpiePreflight(result);
  expect(message).toContain('Go was not found in PATH');
  expect(message).toContain('Go 1.26.8');
  expect(message).toContain('bun run magpie:build');
});

test('runMagpiePreflight honors ZHIYUAN_SKIP_MAGPIE_CHECK=1 with a warning', () => {
  const verify = vi.fn();
  const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };

  const { ok, result } = runMagpiePreflight({
    projectRoot: '/tmp/repo',
    platform: 'linux',
    arch: 'x64',
    env: { [SKIP_MAGPIE_CHECK_ENV]: '1' },
    verify,
    logger,
  });

  expect(ok).toBe(true);
  expect(result.status).toBe(PreflightStatus.Skipped);
  expect(verify).not.toHaveBeenCalled();
  expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(`${SKIP_MAGPIE_CHECK_ENV}=1`));
  expect(logger.error).not.toHaveBeenCalled();
});

test('runMagpiePreflight returns ok=false and logs error on failure', () => {
  const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };

  const { ok, result } = runMagpiePreflight({
    projectRoot: '/tmp/repo',
    platform: 'linux',
    arch: 'x64',
    env: {},
    expectedGoVersion: 'go1.26.8',
    verify: () => {
      throw new Error('missing manifest');
    },
    spawn: () => ({ status: 0, stdout: 'go version go1.26.8 linux/amd64\n' }),
    logger,
  });

  expect(ok).toBe(false);
  expect(result.status).toBe(PreflightStatus.MissingOrInvalid);
  expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('bun run magpie:build'));
});
