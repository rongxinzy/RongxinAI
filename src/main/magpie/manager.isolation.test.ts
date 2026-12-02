import { describe, it, expect, vi } from 'vitest';

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';

import path from 'node:path';

import * as fileHasher from '../libs/fileHasher';
import { isolatedMagpieEnvironment, prepareMagpieHome } from './environment';

import {
  verifyMagpieBinary,
  resolveMagpieBinaryForLaunch,
  MagpieVerificationError,
  assertPeHasAuthenticodeSignature,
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
  it('requires pinned platform manifest and verified binary bytes', async () => {
    const root = await temporary();
    const dir = path.join(root, `${process.platform}-${process.arch}`);
    await fs.mkdir(dir);
    const binary = process.platform === 'win32' ? 'magpie.exe' : 'magpie';
    const manifest = {
      schemaVersion: 1,
      platform: process.platform,
      arch: process.arch,
      binary,
      source: {
        commit: MAGPIE_COMMIT,
        patchSha256: MAGPIE_PATCH_SHA256,
        treeSha256: MAGPIE_PATCHED_SOURCE_SHA256,
      },
      version: MAGPIE_VERSION,
      sha256: 'a'.repeat(64),
    };
    try {
      await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
      await expect(
        verifyMagpieBinary(root, new AbortController().signal, async () => 'b'.repeat(64)),
      ).rejects.toThrow('integrity');
      expect(
        await verifyMagpieBinary(root, new AbortController().signal, async () => 'a'.repeat(64)),
      ).toBe(path.join(dir, binary));
      await fs.writeFile(
        path.join(dir, 'manifest.json'),
        JSON.stringify({ ...manifest, source: { ...manifest.source, patchSha256: undefined } }),
      );
      await expect(
        verifyMagpieBinary(root, new AbortController().signal, async () => 'a'.repeat(64)),
      ).rejects.toThrow('manifest');
      await fs.writeFile(
        path.join(dir, 'manifest.json'),
        JSON.stringify({ ...manifest, source: { commit: 'moving-main' } }),
      );
      await expect(
        verifyMagpieBinary(root, new AbortController().signal, async () => 'a'.repeat(64)),
      ).rejects.toThrow('manifest');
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

  it('validates manifest signing metadata and PE Authenticode certificate table', async () => {
    const root = await temporary();
    const dir = path.join(root, `${process.platform}-${process.arch}`);
    await fs.mkdir(dir);
    const binary = process.platform === 'win32' ? 'magpie.exe' : 'magpie';
    const expectedFormat =
      process.platform === 'win32'
        ? 'authenticode'
        : process.platform === 'darwin'
          ? 'codesign'
          : undefined;
    const baseManifest = {
      schemaVersion: 1,
      platform: process.platform,
      arch: process.arch,
      binary,
      source: {
        commit: MAGPIE_COMMIT,
        patchSha256: MAGPIE_PATCH_SHA256,
        treeSha256: MAGPIE_PATCHED_SOURCE_SHA256,
      },
      version: MAGPIE_VERSION,
      sha256: 'a'.repeat(64),
      buildSha256: 'b'.repeat(64),
    };
    try {
      if (expectedFormat) {
        await fs.writeFile(
          path.join(dir, 'manifest.json'),
          JSON.stringify({
            ...baseManifest,
            signing: { platform: process.platform, format: 'wrong' },
          }),
        );
        await expect(
          verifyMagpieBinary(root, new AbortController().signal, async () => 'a'.repeat(64)),
        ).rejects.toThrow('signing seal');

        await fs.writeFile(
          path.join(dir, 'manifest.json'),
          JSON.stringify({
            ...baseManifest,
            buildSha256: 'a'.repeat(64),
            signing: { platform: process.platform, format: expectedFormat },
          }),
        );
        await expect(
          verifyMagpieBinary(root, new AbortController().signal, async () => 'a'.repeat(64)),
        ).rejects.toThrow('signing seal');

        let sigChecks = 0;
        await fs.writeFile(
          path.join(dir, 'manifest.json'),
          JSON.stringify({
            ...baseManifest,
            signing: { platform: process.platform, format: expectedFormat },
          }),
        );
        await verifyMagpieBinary(root, new AbortController().signal, async () => 'a'.repeat(64), {
          verifySignature: async () => {
            sigChecks += 1;
          },
        });
        expect(sigChecks).toBe(1);
      }

      // Synthetic minimal PE32+ executable with an embedded WIN_CERTIFICATE entry.
      const pePath = path.join(root, 'fake-magpie.exe');
      const peOffset = 0x80;
      const optionalSize = 0xf0;
      const certOffset = 0x200;
      const certBytes = 16;
      const buf = Buffer.alloc(certOffset + certBytes);
      buf.write('MZ', 0, 'ascii');
      buf.writeUInt32LE(peOffset, 60);
      buf.writeUInt32LE(0x4550, peOffset); // PE\0\0
      buf.writeUInt16LE(1, peOffset + 6); // 1 section
      buf.writeUInt16LE(optionalSize, peOffset + 20);
      buf.writeUInt16LE(0x20b, peOffset + 24); // PE32+
      buf.writeUInt32LE(16, peOffset + 24 + 108); // NumberOfRvaAndSizes
      buf.writeUInt32LE(certOffset, peOffset + 24 + 144); // Security Dir offset
      buf.writeUInt32LE(certBytes, peOffset + 24 + 148); // Security Dir size
      buf.writeUInt32LE(certBytes, certOffset); // dwLength
      buf.writeUInt16LE(0x200, certOffset + 4); // WIN_CERT_REVISION_2_0
      buf.writeUInt16LE(2, certOffset + 6); // WIN_CERT_TYPE_PKCS_SIGNED_DATA
      await fs.writeFile(pePath, buf);
      await expect(assertPeHasAuthenticodeSignature(pePath)).resolves.toBeUndefined();

      // Stripping certificate table must fail immediately.
      buf.writeUInt32LE(0, peOffset + 24 + 144);
      buf.writeUInt32LE(0, peOffset + 24 + 148);
      await fs.writeFile(pePath, buf);
      await expect(assertPeHasAuthenticodeSignature(pePath)).rejects.toThrow(
        'Authenticode certificate table',
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('fails closed with structured diagnostics on sha256, size, hash-error, manifest, and pe-signature failures, and degrades only on os-signature', async () => {
    const root = await temporary();
    const dir = path.join(root, `${process.platform}-${process.arch}`);
    await fs.mkdir(dir);
    const binaryName = process.platform === 'win32' ? 'magpie.exe' : 'magpie';
    const binaryPath = path.join(dir, binaryName);
    const manifestPath = path.join(dir, 'manifest.json');
    const binaryContents = Buffer.from('fake-magpie-binary-bytes');
    await fs.writeFile(binaryPath, binaryContents);

    const baseManifest = {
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
      sizeBytes: binaryContents.length,
    };

    const expectVerifyFailure = async (
      fn: () => Promise<unknown>,
    ): Promise<MagpieVerificationError> => {
      let caught: unknown;
      try {
        await fn();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(MagpieVerificationError);
      return caught as MagpieVerificationError;
    };

    try {
      // 1. SHA-256 mismatch -> fails closed with rich diagnostics
      await fs.writeFile(manifestPath, JSON.stringify(baseManifest));
      const shaErr = await expectVerifyFailure(() =>
        resolveMagpieBinaryForLaunch(root, new AbortController().signal, async () =>
          'b'.repeat(64),
        ),
      );
      expect(shaErr.diagnostics).toMatchObject({
        stage: 'sha256',
        binaryPath,
        manifestPath,
        expectedSha256: 'a'.repeat(64),
        actualSha256: 'b'.repeat(64),
        expectedSizeBytes: binaryContents.length,
        actualSizeBytes: binaryContents.length,
        manifestVersion: MAGPIE_VERSION,
        manifestCommit: MAGPIE_COMMIT,
        degradedLaunch: false,
      });
      expect(shaErr.diagnostics.mtimeIso).toMatch(/^\d{4}-\d{2}-\d{2}T/);

      // 2. Size mismatch (checked before hashing with default hasher) -> fails closed
      await fs.writeFile(
        manifestPath,
        JSON.stringify({ ...baseManifest, sizeBytes: binaryContents.length + 100 }),
      );
      const sizeErr = await expectVerifyFailure(() =>
        resolveMagpieBinaryForLaunch(root, new AbortController().signal),
      );
      expect(sizeErr.diagnostics).toMatchObject({
        stage: 'size',
        binaryPath,
        manifestPath,
        expectedSizeBytes: binaryContents.length + 100,
        actualSizeBytes: binaryContents.length,
        degradedLaunch: false,
      });

      // 3. Hash error (e.g. concurrent verification or I/O error) -> fails closed
      await fs.writeFile(manifestPath, JSON.stringify(baseManifest));
      const hashErr = await expectVerifyFailure(() =>
        resolveMagpieBinaryForLaunch(root, new AbortController().signal, async () => {
          throw new Error('Runtime verification already running');
        }),
      );
      expect(hashErr.diagnostics).toMatchObject({
        stage: 'hash-error',
        binaryPath,
        manifestPath,
        error: 'Runtime verification already running',
        degradedLaunch: false,
      });

      // 4. Unreadable/invalid manifest when binary exists -> fails closed
      await fs.writeFile(manifestPath, '{invalid-json');
      const manifestErr = await expectVerifyFailure(() =>
        resolveMagpieBinaryForLaunch(root, new AbortController().signal),
      );
      expect(manifestErr.diagnostics).toMatchObject({
        stage: 'manifest',
        binaryPath,
        manifestPath,
        actualSizeBytes: binaryContents.length,
        degradedLaunch: false,
      });

      // 5. PE signature failure on Windows -> fails closed; OS signature failure -> degraded launch
      const originalPlatform = process.platform;
      const winDir = path.join(root, `win32-${process.arch}`);
      const winBinaryPath = path.join(winDir, 'magpie.exe');
      const winManifestPath = path.join(winDir, 'manifest.json');
      await fs.mkdir(winDir, { recursive: true });
      await fs.writeFile(winBinaryPath, binaryContents);
      const actualBinarySha = createHash('sha256').update(binaryContents).digest('hex');
      await fs.writeFile(
        winManifestPath,
        JSON.stringify({
          ...baseManifest,
          platform: 'win32',
          binary: 'magpie.exe',
          sha256: actualBinarySha,
          buildSha256: 'c'.repeat(64),
          signing: { platform: 'win32', format: 'authenticode' },
        }),
      );

      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      const hashSpy = vi
        .spyOn(fileHasher, 'sha256FileStream')
        .mockResolvedValueOnce(actualBinarySha);
      try {
        // Non-PE bytes fail at pe-signature with degradedLaunch: false
        const peErr = await expectVerifyFailure(() =>
          resolveMagpieBinaryForLaunch(root, new AbortController().signal),
        );
        expect(peErr.diagnostics).toMatchObject({
          stage: 'pe-signature',
          binaryPath: winBinaryPath,
          manifestPath: winManifestPath,
          expectedSha256: actualBinarySha,
          actualSha256: actualBinarySha,
          degradedLaunch: false,
        });

        // OS signature failure after manifest/size/sha256 pass -> degraded launch
        const sigResult = await resolveMagpieBinaryForLaunch(
          root,
          new AbortController().signal,
          async () => actualBinarySha,
          {
            verifySignature: async () => {
              throw new Error('Authenticode timestamp check failed');
            },
          },
        );
        expect(sigResult).toMatchObject({
          binaryPath: winBinaryPath,
          verified: false,
          diagnostics: {
            stage: 'os-signature',
            binaryPath: winBinaryPath,
            manifestPath: winManifestPath,
            expectedSha256: actualBinarySha,
            actualSha256: actualBinarySha,
            error: 'Authenticode timestamp check failed',
            degradedLaunch: true,
          },
        });
      } finally {
        hashSpy.mockRestore();
        Object.defineProperty(process, 'platform', {
          value: originalPlatform,
          configurable: true,
        });
      }
    } finally {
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
        manifestVersion: MAGPIE_VERSION,
        manifestCommit: MAGPIE_COMMIT,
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
