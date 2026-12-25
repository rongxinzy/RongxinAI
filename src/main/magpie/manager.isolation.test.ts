import { describe, it, expect } from 'vitest';

import fs from 'node:fs/promises';

import path from 'node:path';

import { isolatedMagpieEnvironment, prepareMagpieHome } from './environment';

import {
  verifyMagpieBinary,
  resolveMagpieBinaryForLaunch,
  MagpieVerificationError,
  MAGPIE_COMMIT,
  MAGPIE_PATCH_SHA256,
  MAGPIE_PATCHED_SOURCE_SHA256,
  MAGPIE_VERSION,
} from './integrity';

import { temporary } from './manager.testHarness';
import upstream from '../../../resources/magpie/upstream.json';

describe('Magpie isolation and integrity', () => {
  it('uses the packaged source pin at app startup', () => {
    expect(MAGPIE_COMMIT).toBe(upstream.commit);
    expect(MAGPIE_VERSION).toBe(upstream.version);
    expect(MAGPIE_PATCH_SHA256).toBe(upstream.patchSha256);
    expect(MAGPIE_PATCHED_SOURCE_SHA256).toBe(upstream.patchedTreeSha256);
  });
  it('keeps real CLI home while isolating service settings and dropping credential environment', () => {
    const env = isolatedMagpieEnvironment('/private', 1234, 'test', {
      HOME: '/real',
      USERPROFILE: '/real',
      OPENAI_API_KEY: 'secret',
      MAGPIE_ADDR: '0.0.0.0:9999',
      PATH: '/bin',
    });
    expect(env.HOME).toBe('/real');
    expect(env.XDG_CONFIG_HOME).toBe(path.join('/private', 'config'));
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.MAGPIE_ADDR).toBe('127.0.0.1:1234');
    expect(env.MAGPIE_NO_ACCOUNTS).toBe('1');
    expect(env.DO_NOT_TRACK).toBe('1');
    expect(
      isolatedMagpieEnvironment('/private', 1234, 'test', { HOME: '/real' }, true)
        .MAGPIE_NO_ACCOUNTS,
    ).toBe('0');
  });
  it('binds the gateway on 0.0.0.0 only when LAN access is enabled', () => {
    const base = { HOME: '/real' };
    expect(isolatedMagpieEnvironment('/private', 1234, 'test', base, false, true).MAGPIE_ADDR).toBe(
      '0.0.0.0:1234',
    );
    expect(isolatedMagpieEnvironment('/private', 1234, 'test', base, true, true).MAGPIE_ADDR).toBe(
      '0.0.0.0:1234',
    );
    expect(
      isolatedMagpieEnvironment('/private', 1234, 'test', base, false, false).MAGPIE_ADDR,
    ).toBe('127.0.0.1:1234');
  });
  it('forces private no-account, no-telemetry and no-update settings without touching home', async () => {
    const root = await temporary();
    try {
      await prepareMagpieHome(root);
      const value = JSON.parse(
        await fs.readFile(path.join(root, 'config/magpie/settings.json'), 'utf8'),
      );
      expect(value).toMatchObject({
        noAccountDiscovery: true,
        noWSLAgents: true,
        noAutoUpdate: true,
        noStats: true,
        noUsageStats: true,
        lan: false,
        gatewayMode: 'off',
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  it('resolves the platform binary without reading manifest hash or version seals', async () => {
    const root = await temporary();
    const dir = path.join(root, `${process.platform}-${process.arch}`);
    await fs.mkdir(dir);
    const binary = process.platform === 'win32' ? 'magpie.exe' : 'magpie';
    try {
      await fs.writeFile(path.join(dir, binary), 'unverified-bytes');
      const options = { verifySignature: async () => {} };
      await expect(verifyMagpieBinary(root, new AbortController().signal, options)).resolves.toBe(
        path.join(dir, binary),
      );
      await fs.writeFile(
        path.join(dir, 'manifest.json'),
        JSON.stringify({ sha256: 'wrong-hash', sizeBytes: 999999, version: 'other' }),
      );
      await expect(verifyMagpieBinary(root, new AbortController().signal, options)).resolves.toBe(
        path.join(dir, binary),
      );
      await fs.writeFile(path.join(dir, 'manifest.json'), '{invalid-json');
      await expect(verifyMagpieBinary(root, new AbortController().signal, options)).resolves.toBe(
        path.join(dir, binary),
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('recovers corrupted or truncated settings.json atomically with backup', async () => {
    const root = await temporary();
    const configDir = path.join(root, 'config', 'magpie');
    const settingsFile = path.join(configDir, 'settings.json');
    try {
      await fs.mkdir(configDir, { recursive: true });
      await fs.writeFile(settingsFile, '{"broken":\0\0\0');
      await prepareMagpieHome(root);

      const repaired = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
      expect(repaired).toMatchObject({
        noAccountDiscovery: true,
        noWSLAgents: true,
        noStats: true,
        noUsageStats: true,
        noAutoUpdate: true,
        lan: false,
        gatewayMode: 'off',
      });
      const files = await fs.readdir(configDir);
      expect(files.some(name => name.startsWith('settings.json.corrupt-'))).toBe(true);
      expect(files.some(name => name.endsWith('.tmp'))).toBe(false);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('caches OS signature verification per binary size and mtime', async () => {
    const root = await temporary();
    const dir = path.join(root, `${process.platform}-${process.arch}`);
    await fs.mkdir(dir);
    const binary = process.platform === 'win32' ? 'magpie.exe' : 'magpie';
    const binaryPath = path.join(dir, binary);
    await fs.writeFile(binaryPath, 'binary-v1');
    let sigChecks = 0;
    const verifySignature = async () => {
      sigChecks += 1;
    };
    try {
      await verifyMagpieBinary(root, new AbortController().signal, { verifySignature });
      await verifyMagpieBinary(root, new AbortController().signal, { verifySignature });
      if (process.platform !== 'linux') {
        expect(sigChecks).toBe(1);
        await fs.writeFile(binaryPath, 'binary-v2-longer');
        await verifyMagpieBinary(root, new AbortController().signal, { verifySignature });
        expect(sigChecks).toBe(2);
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('fails closed in strict mode on os-signature errors and degrades launch on them', async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const root = await temporary();
    const dir = path.join(root, `darwin-${process.arch}`);
    await fs.mkdir(dir);
    const binaryPath = path.join(dir, 'magpie');
    await fs.writeFile(binaryPath, 'binary-bytes');
    const verifySignature = async () => {
      throw new Error('Authenticode timeout');
    };
    try {
      await expect(
        verifyMagpieBinary(root, new AbortController().signal, { verifySignature }),
      ).rejects.toBeInstanceOf(MagpieVerificationError);
      const strictErr = await verifyMagpieBinary(root, new AbortController().signal, {
        verifySignature,
      }).catch(error => error as MagpieVerificationError);
      expect(strictErr.diagnostics).toMatchObject({
        stage: 'os-signature',
        binaryPath,
        error: 'Authenticode timeout',
        degradedLaunch: false,
      });
      const result = await resolveMagpieBinaryForLaunch(root, new AbortController().signal, {
        verifySignature,
      });
      expect(result).toMatchObject({
        binaryPath,
        verified: false,
        diagnostics: {
          stage: 'os-signature',
          binaryPath,
          error: 'Authenticode timeout',
          degradedLaunch: true,
        },
      });
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('still fails verification with structured diagnostics when the binary is missing or not a regular file', async () => {
    const root = await temporary();
    const dir = path.join(root, `${process.platform}-${process.arch}`);
    await fs.mkdir(dir);
    const binaryName = process.platform === 'win32' ? 'magpie.exe' : 'magpie';
    const binaryPath = path.join(dir, binaryName);
    const manifestPath = path.join(dir, 'manifest.json');
    await fs.writeFile(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        platform: process.platform,
        arch: process.arch,
        binary: binaryName,
        source: {
          commit: MAGPIE_COMMIT,
          patchSha256: MAGPIE_PATCH_SHA256,
          treeSha256: MAGPIE_PATCHED_SOURCE_SHA256,
        },
        version: MAGPIE_VERSION,
        sha256: 'a'.repeat(64),
      }),
    );

    try {
      // Missing binary (ENOENT)
      let missingErr: unknown;
      try {
        await resolveMagpieBinaryForLaunch(root, new AbortController().signal);
      } catch (error) {
        missingErr = error;
      }
      expect(missingErr).toBeInstanceOf(MagpieVerificationError);
      expect((missingErr as MagpieVerificationError).diagnostics).toMatchObject({
        stage: 'binary-missing',
        binaryPath,
        manifestPath,
        degradedLaunch: false,
      });

      // Directory instead of regular file
      await fs.mkdir(binaryPath);
      let dirErr: unknown;
      try {
        await resolveMagpieBinaryForLaunch(root, new AbortController().signal);
      } catch (error) {
        dirErr = error;
      }
      expect(dirErr).toBeInstanceOf(MagpieVerificationError);
      expect((dirErr as MagpieVerificationError).diagnostics).toMatchObject({
        stage: 'binary-missing',
        binaryPath,
        manifestPath,
        degradedLaunch: false,
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
