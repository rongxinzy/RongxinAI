import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  listRequiredReleaseTargets,
  resolveReleaseArtifactFormat,
} from './inference-edition-targets.mjs';
import { artifactIdentity } from './update-manifest-lib.mjs';

const releaseToolsDirectory = path.join(process.cwd(), 'scripts', 'release');

function runScript(script: string, args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [path.join(releaseToolsDirectory, script), ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

describe('online update release tools (desync)', () => {
  let temporaryDirectory: string;
  let releaseEnvironment: NodeJS.ProcessEnv;

  beforeEach(() => {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'update-release-tools-'));
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    releaseEnvironment = {
      UPDATE_MANIFEST_KEY_ID: 'test-release-key',
      UPDATE_MANIFEST_PRIVATE_KEY_BASE64: privateKey
        .export({ format: 'der', type: 'pkcs8' })
        .toString('base64'),
      UPDATE_MANIFEST_PUBLIC_KEY_BASE64: publicKey
        .export({ format: 'der', type: 'spki' })
        .toString('base64'),
    };
  });

  afterEach(() => {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  function buildUploadedArtifacts(version: string) {
    const artifacts: Array<Record<string, unknown>> = [];
    for (const [index, target] of listRequiredReleaseTargets().entries()) {
      const [platform, arch, variant] = target.split(':');
      const { extension } = resolveReleaseArtifactFormat(platform, variant, 'installer');
      const installerFile = `installer-${platform}-${arch}-${variant}${extension}`;
      const indexFile = `app-${platform}-${arch}-${variant}.caidx`;
      artifacts.push(
        {
          platform,
          arch,
          variant,
          kind: 'installer',
          filename: installerFile,
          key: `releases/${version}/${platform}-${arch}-${variant}/${installerFile}`,
          size: 1000 + index,
          sha256: crypto.createHash('sha256').update(`inst-${version}-${index}`).digest('hex'),
          sha512: crypto.createHash('sha512').update(`inst-${version}-${index}`).digest('base64'),
        },
        {
          platform,
          arch,
          variant,
          kind: 'desync-index',
          filename: indexFile,
          key: `releases/${version}/${platform}-${arch}-${variant}/${indexFile}`,
          size: 256 + index,
          unpackedSize: 50_000 + index,
          sha256: crypto.createHash('sha256').update(`idx-${version}-${index}`).digest('hex'),
          sha512: crypto.createHash('sha512').update(`idx-${version}-${index}`).digest('base64'),
        },
      );
    }
    return artifacts;
  }

  function createManifestFromMetadata(version: string) {
    const metadataPath = path.join(temporaryDirectory, `uploaded-${version}.json`);
    const manifestPath = path.join(temporaryDirectory, `manifest-${version}.json`);
    const artifacts = buildUploadedArtifacts(version);
    fs.writeFileSync(
      metadataPath,
      JSON.stringify({ schemaVersion: 1, releaseVersion: version, artifacts }),
    );
    const result = runScript(
      'publish-update-manifest.mjs',
      [manifestPath, version, 'a'.repeat(40), '--metadata', metadataPath],
      { ...releaseEnvironment, UPDATE_SOURCE_PIPELINE_ID: '123456789' },
    );
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    return { manifestPath, artifacts };
  }

  test('publishes signed Windows and macOS manifests with desync metadata', () => {
    const { manifestPath } = createManifestFromMetadata('2026.9.0');
    const collection = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      manifests: Array<{ payload: string }>;
    };
    const payloads = collection.manifests.map(envelope =>
      JSON.parse(Buffer.from(envelope.payload, 'base64url').toString('utf8')),
    );

    expect(payloads).toHaveLength(4);
    for (const payload of payloads) {
      expect(payload.artifact.desync).toMatchObject({
        format: 'caidx',
        chunkStores: ['https://downloads.rongxzyai.com/chunks/'],
      });
      expect(payload.artifact.desync.indexUrl).toMatch(/\.caidx$/);
      expect(payload.artifact.desync.indexSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(payload.artifact.desync.unpackedSize).toBeGreaterThan(0);
      expect(artifactIdentity(payload).target).toBe(
        `${payload.artifact.platform}:${payload.artifact.arch}:${payload.artifact.variant}`,
      );
    }
  });

  test('rejects a desync index without its real unpacked size', () => {
    const version = '2026.9.3';
    const metadataPath = path.join(temporaryDirectory, 'missing-unpacked-size.json');
    const artifacts = buildUploadedArtifacts(version);
    for (const artifact of artifacts) {
      if (artifact.kind === 'desync-index') delete artifact.unpackedSize;
    }
    fs.writeFileSync(metadataPath, JSON.stringify({ schemaVersion: 1, releaseVersion: version, artifacts }));
    const result = runScript(
      'publish-update-manifest.mjs',
      [path.join(temporaryDirectory, 'invalid-manifest.json'), version, 'a'.repeat(40), '--metadata', metadataPath],
      { ...releaseEnvironment, UPDATE_SOURCE_PIPELINE_ID: '123456789' },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Missing real unpackedSize');
  });

  test('enforces monotonic version transitions via verify-update-transition', () => {
    const { manifestPath: v1 } = createManifestFromMetadata('2026.9.1');
    const { manifestPath: v2 } = createManifestFromMetadata('2026.9.2');

    const upgrade = runScript(
      'verify-update-transition.mjs',
      [v1, v2, '2026.9.2'],
      releaseEnvironment,
    );
    expect(upgrade.status).toBe(0);

    const downgrade = runScript(
      'verify-update-transition.mjs',
      [v2, v1, '2026.9.1'],
      releaseEnvironment,
    );
    expect(downgrade.status).not.toBe(0);
  });

  test('plans Mark-and-Sweep cleanup for orphan desync chunks while protecting active and grace-window chunks', () => {
    const { manifestPath: stableManifest } = createManifestFromMetadata('2026.9.2');
    const now = Date.now();
    const tenDaysAgo = new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString();
    const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();

    const activeChunkId = '1111' + 'a'.repeat(60);
    const graceChunkId = '2222' + 'b'.repeat(60);
    const orphanChunkId = '3333' + 'c'.repeat(60);

    const activeChunksPath = path.join(temporaryDirectory, 'active-chunks.txt');
    fs.writeFileSync(activeChunksPath, `${activeChunkId}\n`);

    const objectListPath = path.join(temporaryDirectory, 'r2-objects.json');
    fs.writeFileSync(
      objectListPath,
      JSON.stringify({
        Contents: [
          {
            Key: `chunks/${activeChunkId.slice(0, 4)}/${activeChunkId}.cacnk`,
            LastModified: tenDaysAgo,
          },
          {
            Key: `chunks/${graceChunkId.slice(0, 4)}/${graceChunkId}.cacnk`,
            LastModified: twoDaysAgo,
          },
          {
            Key: `chunks/${orphanChunkId.slice(0, 4)}/${orphanChunkId}.cacnk`,
            LastModified: tenDaysAgo,
          },
          {
            Key: 'releases/2026.1.0/win32-x64-lite/old.caidx',
            LastModified: tenDaysAgo,
          },
        ],
      }),
    );

    const outDir = path.join(temporaryDirectory, 'cleanup-plan');
    const result = runScript(
      'plan-r2-cleanup.mjs',
      [
        stableManifest,
        '-',
        '-',
        '2026.9.2',
        '-',
        objectListPath,
        outDir,
        activeChunksPath,
      ],
      releaseEnvironment,
    );
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);

    const batch = JSON.parse(fs.readFileSync(path.join(outDir, 'delete-001.json'), 'utf8')) as {
      Objects: Array<{ Key: string }>;
    };
    const deletedKeys = batch.Objects.map(o => o.Key).sort();
    expect(deletedKeys).toEqual([
      `chunks/${orphanChunkId.slice(0, 4)}/${orphanChunkId}.cacnk`,
      'releases/2026.1.0/win32-x64-lite/old.caidx',
    ]);
  });
});
