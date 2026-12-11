import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

import {
  OFFLINE_SEEDS_MANIFEST_FILE,
  OFFLINE_SEEDS_SCHEMA_VERSION,
  ToolchainKind,
  ToolchainStatus,
  type OfflineSeedsManifest,
} from './constants';
import { packDeterministicTarZst } from './tarZst';
import { ToolchainManager, toolchainDirectoryName } from './toolchainManager';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createSeedFixture(
  seedsDir: string,
  version: string,
  payloadContent: string,
): Promise<{ sha256: string; archivePath: string }> {
  const srcDir = await makeTempDir('zhiyuan-seed-src-');
  const exeRel = process.platform === 'win32' ? 'python.exe' : 'bin/python3';
  const exeAbs = path.join(srcDir, ...exeRel.split('/'));
  await fsp.mkdir(path.dirname(exeAbs), { recursive: true });
  await fsp.writeFile(exeAbs, payloadContent, 'utf8');
  if (process.platform !== 'win32') {
    await fsp.chmod(exeAbs, 0o755);
  }

  const archiveFile = 'python-runtime.tar.zst';
  const archivePath = path.join(seedsDir, archiveFile);
  const packed = await packDeterministicTarZst(srcDir, archivePath);

  const manifest: OfflineSeedsManifest = {
    schemaVersion: OFFLINE_SEEDS_SCHEMA_VERSION,
    platform: process.platform,
    arch: process.arch,
    seeds: {
      [ToolchainKind.Python]: {
        kind: ToolchainKind.Python,
        archiveFile,
        sha256: packed.sha256,
        archiveBytes: packed.archiveBytes,
        unpackedBytes: packed.unpackedBytes,
        fileCount: packed.fileCount,
        version,
        entryExecutable: exeRel,
      },
    },
  };
  await fsp.writeFile(
    path.join(seedsDir, OFFLINE_SEEDS_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );
  return { sha256: packed.sha256, archivePath };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fsp.rm(dir, { recursive: true, force: true })));
});

describe('ToolchainManager', () => {
  test('unpacks offline seeds without mutating read-only seedsDir and deduplicates concurrent calls', async () => {
    const seedsDir = await makeTempDir('zhiyuan-seeds-');
    const rootDir = await makeTempDir('zhiyuan-tc-root-');
    const { sha256, archivePath } = await createSeedFixture(
      seedsDir,
      '3.14.6',
      '#!/bin/sh\necho v1',
    );
    const originalSeedBytes = fs.readFileSync(archivePath);

    const manager = new ToolchainManager({ seedsDir, defaultRootDir: rootDir });
    expect(manager.hasOfflineSeeds()).toBe(true);
    expect(manager.getReadyToolchainDirSync(ToolchainKind.Python)).toBeNull();

    const [dirA, dirB] = await Promise.all([
      manager.ensureToolchain(ToolchainKind.Python),
      manager.ensureToolchain(ToolchainKind.Python),
    ]);

    expect(dirA).toBe(dirB);
    expect(dirA).toBe(path.join(rootDir, toolchainDirectoryName(ToolchainKind.Python, sha256)));
    expect(manager.getReadyToolchainDirSync(ToolchainKind.Python)).toBe(dirA);
    expect(manager.getSnapshot().entries[ToolchainKind.Python]?.status).toBe(ToolchainStatus.Ready);
    // Read-only invariant on L1 seeds directory (required for Velopack delta patching).
    expect(fs.readFileSync(archivePath).equals(originalSeedBytes)).toBe(true);
  });

  test('reuses ready toolchain on restart and garbage collects stale versions after upgrade', async () => {
    const seedsDirV1 = await makeTempDir('zhiyuan-seeds-v1-');
    const seedsDirV2 = await makeTempDir('zhiyuan-seeds-v2-');
    const rootDir = await makeTempDir('zhiyuan-tc-upgrade-');

    const v1 = await createSeedFixture(seedsDirV1, '3.14.6', '#!/bin/sh\necho v1');
    const v2 = await createSeedFixture(seedsDirV2, '3.14.7', '#!/bin/sh\necho v2');

    const mgrV1 = new ToolchainManager({ seedsDir: seedsDirV1, defaultRootDir: rootDir });
    const dirV1 = await mgrV1.ensureToolchain(ToolchainKind.Python);
    expect(dirV1).not.toBeNull();

    // Re-instantiating with same V1 seeds immediately sees ready state synchronously.
    const mgrV1Restart = new ToolchainManager({ seedsDir: seedsDirV1, defaultRootDir: rootDir });
    expect(mgrV1Restart.getReadyToolchainDirSync(ToolchainKind.Python)).toBe(dirV1);

    // Upgrade to V2 seeds unpacks new hash directory and GC removes V1 cleanly.
    const mgrV2 = new ToolchainManager({ seedsDir: seedsDirV2, defaultRootDir: rootDir });
    const dirV2 = await mgrV2.ensureToolchain(ToolchainKind.Python);
    expect(dirV2).toBe(path.join(rootDir, toolchainDirectoryName(ToolchainKind.Python, v2.sha256)));
    expect(dirV2).not.toBe(dirV1);

    const removed = await mgrV2.gcStaleToolchains();
    expect(removed).toContain(toolchainDirectoryName(ToolchainKind.Python, v1.sha256));
    expect(fs.existsSync(dirV1!)).toBe(false);
    expect(fs.existsSync(dirV2!)).toBe(true);
  });

  test('relocates L2 toolchains safely without wiping unrelated files and rolls back on failure', async () => {
    const seedsDir = await makeTempDir('zhiyuan-seeds-reloc-');
    const defaultRoot = await makeTempDir('zhiyuan-tc-default-');
    const customRoot = path.join(await makeTempDir('zhiyuan-tc-custom-parent-'), 'D-Drive-TC');
    await createSeedFixture(seedsDir, '3.14.6', '#!/bin/sh\necho v1');

    // Place an unrelated user file inside defaultRoot; relocation must NEVER delete it.
    const unrelatedFile = path.join(defaultRoot, 'user-notes.txt');
    await fsp.writeFile(unrelatedFile, 'keep-me', 'utf8');

    const persisted: Array<string | null> = [];
    const manager = new ToolchainManager({
      seedsDir,
      defaultRootDir: defaultRoot,
      onPersistRootDir: next => persisted.push(next),
    });

    const initialDir = await manager.ensureToolchain(ToolchainKind.Python);
    expect(initialDir).toBeTruthy();

    // Parent/child overlap must be rejected before modifying anything.
    await expect(manager.relocateRootDir(path.join(defaultRoot, 'nested'))).rejects.toThrow(
      /nested/,
    );

    const snapshot = await manager.relocateRootDir(customRoot);
    expect(snapshot.rootDir).toBe(path.resolve(customRoot));
    expect(persisted).toEqual([path.resolve(customRoot)]);
    expect(
      manager.getReadyToolchainDirSync(ToolchainKind.Python)?.startsWith(path.resolve(customRoot)),
    ).toBe(true);
    // Managed subdir was removed from old root, while unrelated user file stayed intact!
    expect(fs.existsSync(initialDir!)).toBe(false);
    expect(fs.existsSync(unrelatedFile)).toBe(true);

    // Corrupting the seed archive causes relocation to fail strictly while keeping current root intact.
    await fsp.writeFile(path.join(seedsDir, 'python-runtime.tar.zst'), 'corrupt-bytes', 'utf8');
    const anotherTarget = path.join(await makeTempDir('zhiyuan-tc-fail-'), 'E-Drive-TC');
    await expect(manager.relocateRootDir(anotherTarget)).rejects.toThrow();
    expect(manager.getRootDir()).toBe(path.resolve(customRoot));
    expect(
      manager.getReadyToolchainDirSync(ToolchainKind.Python)?.startsWith(path.resolve(customRoot)),
    ).toBe(true);
  });
});
