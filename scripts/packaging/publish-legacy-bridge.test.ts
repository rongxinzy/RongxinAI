import crypto from 'node:crypto';
import fs from 'node:fs';
import { describe, expect, test } from 'vitest';

import {
  buildLegacyBridgeCollection,
  LEGACY_BRIDGE_TARGETS,
  publishLegacyBridgeForChannel,
  resolveSetupFileName,
  type InstallerDigest,
} from './publish-legacy-bridge';
import type { S3StoragePort } from './r2-storage';

function makeKeys() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return { keyId: 'test-key-2026', privateKey, publicKey };
}

function makeDigests(channel: 'stable' | 'beta'): Record<string, InstallerDigest> {
  const bases = [
    ['win-x64-lite', 'exe'],
    ['win-x64-cuda', 'exe'],
    ['osx-arm64-lite', 'pkg'],
    ['osx-x64-lite', 'pkg'],
  ] as const;
  return Object.fromEntries(
    bases.map(([base, ext], index) => {
      const fileName = resolveSetupFileName(base, channel, ext);
      return [
        base,
        {
          sourceKey: `v2/velopack/${base}-${channel}/${fileName}`,
          fileName,
          size: 100_000_000 + index,
          sha256: String(index + 1).repeat(64),
        },
      ];
    }),
  );
}

describe('publish-legacy-bridge', () => {
  test('builds and Ed25519-signs valid v1 manifests for all legacy Windows and macOS targets', () => {
    const keys = makeKeys();
    const collection = buildLegacyBridgeCollection({
      channel: 'stable',
      version: '2026.12.15-build.7',
      keys,
      digestsByBase: makeDigests('stable'),
      publishedAt: '2026-12-16T00:00:00.000Z',
    });

    expect(collection.schemaVersion).toBe(1);
    expect(collection.manifests).toHaveLength(LEGACY_BRIDGE_TARGETS.length);

    for (const envelope of collection.manifests) {
      expect(envelope.algorithm).toBe('Ed25519');
      expect(envelope.keyId).toBe('test-key-2026');
      const payloadBytes = Buffer.from(envelope.payload, 'base64url');
      const signature = Buffer.from(envelope.signature, 'base64url');
      expect(crypto.verify(null, payloadBytes, keys.publicKey, signature)).toBe(true);

      const payload = JSON.parse(payloadBytes.toString('utf8')) as {
        channel: string;
        version: string;
        artifact: {
          url: string;
          desync: { format: string; indexUrl: string; chunkStores: string[] };
        };
      };
      expect(payload.channel).toBe('stable');
      expect(payload.version).toBe('2026.12.15-build.7');
      expect(payload.artifact.url).toMatch(
        /^https:\/\/downloads\.rongxzyai\.com\/releases\/2026\.12\.15-build\.7\//,
      );
      expect(payload.artifact.desync.format).toBe('caidx');
      expect(payload.artifact.desync.indexUrl).toMatch(/\.caidx$/);
      expect(payload.artifact.desync.chunkStores).toEqual([
        'https://downloads.rongxzyai.com/chunks/',
      ]);
    }
  });

  test('copies installers server-side and publishes manifest before switching pointer', async () => {
    const keys = makeKeys();
    const writes: string[] = [];
    const copies: Array<{ sourceKey: string; destKey: string }> = [];
    const puts: Record<string, string> = {};

    const storage: S3StoragePort = {
      getObject: () => null,
      copyObject: (_bucket, sourceKey, destKey) => {
        copies.push({ sourceKey, destKey });
        writes.push(`copy:${destKey}`);
      },
      putObject: (_bucket, key, bodyPath) => {
        puts[key] = fs.readFileSync(bodyPath, 'utf8');
        writes.push(`put:${key}`);
      },
      listObjects: () => [],
      deleteObjects: () => {},
    };

    const digests = makeDigests('stable');
    const result = await publishLegacyBridgeForChannel(storage, {
      bucket: 'zhiyuan-releases',
      channel: 'stable',
      version: '2026.12.15-build.7',
      keys,
      measureInstaller: async base => digests[base],
    });

    expect(result).toEqual({
      version: '2026.12.15-build.7',
      copiedInstallers: LEGACY_BRIDGE_TARGETS.length,
      manifestCount: LEGACY_BRIDGE_TARGETS.length,
    });
    expect(copies).toHaveLength(LEGACY_BRIDGE_TARGETS.length);
    expect(writes.at(-2)).toBe('put:generations/2026.12.15-build.7/legacy/stable.json');
    expect(writes.at(-1)).toBe('put:channels/stable-pointer.json');
    expect(JSON.parse(puts['channels/stable-pointer.json'])).toEqual({
      schemaVersion: 1,
      generation: '2026.12.15-build.7',
    });
  });
});
