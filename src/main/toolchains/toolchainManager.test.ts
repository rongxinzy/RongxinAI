import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  OFFLINE_SEEDS_MANIFEST_FILE,
  OFFLINE_SEEDS_SCHEMA_VERSION,
  TOOLCHAIN_READY_MARKER_FILE,
  ToolchainKind,
  ToolchainStatus,
  type OfflineSeedsManifest,
} from './constants';
import { packDeterministicTarZst } from './tarZst';
import {
  ToolchainManager,
  toolchainDirectoryName,
  setToolchainManagerForBootstrap,
  ensureManagedToolchain,
} from './toolchainManager';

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
  setToolchainManagerForBootstrap(null);
  await Promise.all(tempDirs.splice(0).map(dir => fsp.rm(dir, { recursive: true, force: true })));
});

describe('ToolchainManager', () => {
  test('redeploys an incomplete Windows CUDA directory despite an intact ready marker', async () => {
    const seedsDir = await makeTempDir('zy-cuda-seeds-');
    const rootDir = await makeTempDir('zy-cuda-dest-');
    const src = await makeTempDir('zy-cuda-src-');
    await fsp.mkdir(path.join(src, 'bin'));
    await fsp.writeFile(
      path.join(src, 'manifest.json'),
      JSON.stringify({ executable: 'bin/llama-server.exe' }),
    );
    await fsp.writeFile(path.join(src, 'bin', 'llama-server.exe'), 'fixture');
    const archiveFile = 'llamacpp-cuda.tar.zst';
    const packed = await packDeterministicTarZst(src, path.join(seedsDir, archiveFile));
    await fsp.writeFile(
      path.join(seedsDir, OFFLINE_SEEDS_MANIFEST_FILE),
      JSON.stringify({
        schemaVersion: OFFLINE_SEEDS_SCHEMA_VERSION,
        platform: 'win32',
        arch: 'x64',
        seeds: {
          [ToolchainKind.LlamaCpp]: {
            ...packed,
            kind: ToolchainKind.LlamaCpp,
            version: '1',
            archiveFile,
            entryExecutable: 'manifest.json',
          },
        },
      }),
    );
    const manager = new ToolchainManager({ seedsDir, defaultRootDir: rootDir });
    const dir = (await manager.ensureToolchain(ToolchainKind.LlamaCpp))!;
    const binary = path.join(dir, 'bin', 'llama-server.exe');
    await fsp.unlink(binary);
    expect(manager.getReadyToolchainDirSync(ToolchainKind.LlamaCpp)).toBeNull();
    await manager.ensureToolchain(ToolchainKind.LlamaCpp);
    expect(await fsp.readFile(binary, 'utf8')).toBe('fixture');
  });
  test('retries transient Windows publication errors while sharing extraction with a caller', async () => {
    const seedsDir = await makeTempDir('zy-seeds-');
    const rootDir = await makeTempDir('zy-managed-');
    await createSeedFixture(seedsDir, '1', 'data');
    const manager = new ToolchainManager({ seedsDir, defaultRootDir: rootDir });
    setToolchainManagerForBootstrap(manager);
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    using rename = vi
      .spyOn(fsp, 'rename')
      .mockRejectedValueOnce(Object.assign(new Error('temporarily occupied'), { code: 'EPERM' }));
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      const warmup = manager.ensureAllToolchains();
      await ensureManagedToolchain(ToolchainKind.Python);
      expect(manager.getReadyToolchainDirSync(ToolchainKind.Python)).not.toBeNull();
      await warmup;
      expect(rename).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
  test('allows on-demand recovery after a failed initial deployment', async () => {
    const seedsDir = await makeTempDir('zy-seeds-');
    const rootDir = await makeTempDir('zy-managed-');
    await createSeedFixture(seedsDir, '1', 'data');
    const manager = new ToolchainManager({ seedsDir, defaultRootDir: rootDir });
    setToolchainManagerForBootstrap(manager);
    using rename = vi
      .spyOn(fsp, 'rename')
      .mockRejectedValueOnce(Object.assign(new Error('out of space'), { code: 'ENOSPC' }));
    await manager.ensureAllToolchains();
    expect(manager.getSnapshot().entries.python?.status).toBe(ToolchainStatus.Error);
    await ensureManagedToolchain(ToolchainKind.Python);
    expect(manager.getSnapshot().entries.python?.status).toBe(ToolchainStatus.Ready);
    expect(rename).toHaveBeenCalledTimes(2);
  });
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

  test('rejects invalid, escaping, self-referencing, duplicate, missing-dep, and cyclic externalSymlinks manifests', async () => {
    const seedsDir = await makeTempDir('zhiyuan-seeds-invalid-links-');
    const rootDir = await makeTempDir('zhiyuan-tc-invalid-links-');

    const pySrc = await makeTempDir('zhiyuan-py-src-');
    const skillSrc = await makeTempDir('zhiyuan-skill-src-');
    await fsp.mkdir(path.join(pySrc, 'bin'), { recursive: true });
    await fsp.writeFile(path.join(pySrc, 'bin', 'python3'), 'py', 'utf8');
    await fsp.writeFile(path.join(skillSrc, 'runtime.json'), '{}', 'utf8');

    const pyPacked = await packDeterministicTarZst(pySrc, path.join(seedsDir, 'python.tar.zst'));
    const skillPacked = await packDeterministicTarZst(
      skillSrc,
      path.join(seedsDir, 'skill.tar.zst'),
    );

    const writeManifest = async (seeds: Record<string, unknown>) => {
      await fsp.writeFile(
        path.join(seedsDir, OFFLINE_SEEDS_MANIFEST_FILE),
        `${JSON.stringify({ schemaVersion: OFFLINE_SEEDS_SCHEMA_VERSION, platform: process.platform, arch: process.arch, seeds }, null, 2)}\n`,
        'utf8',
      );
    };

    const baseSkill = {
      kind: ToolchainKind.SkillPython,
      archiveFile: 'skill.tar.zst',
      sha256: skillPacked.sha256,
      archiveBytes: skillPacked.archiveBytes,
      unpackedBytes: skillPacked.unpackedBytes,
      fileCount: skillPacked.fileCount,
      version: '1.0.0',
    };
    const basePy = {
      kind: ToolchainKind.Python,
      archiveFile: 'python.tar.zst',
      sha256: pyPacked.sha256,
      archiveBytes: pyPacked.archiveBytes,
      unpackedBytes: pyPacked.unpackedBytes,
      fileCount: pyPacked.fileCount,
      version: '1.0.0',
    };

    const invalidCases: unknown[] = [
      [{ linkPath: '../escape', targetKind: ToolchainKind.Python, targetPath: 'bin/python3' }],
      [{ linkPath: '/abs/python', targetKind: ToolchainKind.Python, targetPath: 'bin/python3' }],
      [
        {
          linkPath: TOOLCHAIN_READY_MARKER_FILE,
          targetKind: ToolchainKind.Python,
          targetPath: 'bin/python3',
        },
      ],
      [{ linkPath: 'bin/python', targetKind: ToolchainKind.Python, targetPath: '../etc/passwd' }],
      [
        {
          linkPath: 'bin/python',
          targetKind: ToolchainKind.SkillPython,
          targetPath: 'bin/python3',
        },
      ],
      [
        { linkPath: 'bin/python', targetKind: ToolchainKind.Python, targetPath: 'bin/python3' },
        { linkPath: 'bin/python', targetKind: ToolchainKind.Python, targetPath: 'bin/python3' },
      ],
      'not-an-array',
    ];

    for (const externalSymlinks of invalidCases) {
      await writeManifest({
        [ToolchainKind.Python]: basePy,
        [ToolchainKind.SkillPython]: { ...baseSkill, externalSymlinks },
      });
      const manager = new ToolchainManager({ seedsDir, defaultRootDir: rootDir });
      expect(await manager.ensureToolchain(ToolchainKind.SkillPython)).toBeNull();
    }

    // Valid syntax but missing sibling seed must fail closed instead of leaving broken state.
    await writeManifest({
      [ToolchainKind.SkillPython]: {
        ...baseSkill,
        externalSymlinks: [
          {
            linkPath: 'layers/shared/bin/python',
            targetKind: ToolchainKind.Python,
            targetPath: 'bin/python3',
          },
        ],
      },
    });
    const missingDepMgr = new ToolchainManager({ seedsDir, defaultRootDir: rootDir });
    await expect(missingDepMgr.ensureToolchain(ToolchainKind.SkillPython)).rejects.toThrow(
      /missing sibling seed/,
    );
    expect(missingDepMgr.getSnapshot().entries[ToolchainKind.SkillPython]?.status).toBe(
      ToolchainStatus.Error,
    );

    // Cyclic dependency between Python and SkillPython must fail immediately without deadlocking.
    await writeManifest({
      [ToolchainKind.Python]: {
        ...basePy,
        externalSymlinks: [
          {
            linkPath: 'bin/loop',
            targetKind: ToolchainKind.SkillPython,
            targetPath: 'runtime.json',
          },
        ],
      },
      [ToolchainKind.SkillPython]: {
        ...baseSkill,
        externalSymlinks: [
          {
            linkPath: 'layers/shared/bin/python',
            targetKind: ToolchainKind.Python,
            targetPath: 'bin/python3',
          },
        ],
      },
    });
    const cyclicMgr = new ToolchainManager({ seedsDir, defaultRootDir: rootDir });
    await expect(cyclicMgr.ensureToolchain(ToolchainKind.SkillPython)).rejects.toThrow(
      /Cyclic toolchain seed dependency/,
    );
    expect(cyclicMgr.getSnapshot().entries[ToolchainKind.SkillPython]?.status).toBe(
      ToolchainStatus.Error,
    );
  });

  test.skipIf(process.platform === 'win32')(
    'orders parallel unpack, re-hydrates external symlinks on relocation, and re-links on Python-only upgrade before GC',
    async () => {
      const seedsV1 = await makeTempDir('zhiyuan-seeds-ext-v1-');
      const seedsV2 = await makeTempDir('zhiyuan-seeds-ext-v2-');
      const defaultRoot = await makeTempDir('zhiyuan-tc-ext-default-');
      const relocatedRoot = path.join(await makeTempDir('zhiyuan-tc-ext-reloc-'), 'moved-tc');

      const pySrcV1 = await makeTempDir('zhiyuan-py-ext-v1-');
      const pySrcV2 = await makeTempDir('zhiyuan-py-ext-v2-');
      const skillSrc = await makeTempDir('zhiyuan-skill-ext-');

      await fsp.mkdir(path.join(pySrcV1, 'bin'), { recursive: true });
      await fsp.writeFile(path.join(pySrcV1, 'bin', 'python3.14'), '#!/bin/sh\necho py-v1\n', {
        mode: 0o755,
      });
      await fsp.mkdir(path.join(pySrcV2, 'bin'), { recursive: true });
      await fsp.writeFile(path.join(pySrcV2, 'bin', 'python3.14'), '#!/bin/sh\necho py-v2\n', {
        mode: 0o755,
      });
      await fsp.mkdir(path.join(skillSrc, 'layers', 'shared', 'bin'), { recursive: true });
      await fsp.writeFile(
        path.join(skillSrc, 'layers', 'shared', 'pyvenv.cfg'),
        'home = /build/runner/resources/python-mac/bin\nrelocatable = true\n',
        'utf8',
      );

      const pyV1 = await packDeterministicTarZst(
        pySrcV1,
        path.join(seedsV1, 'python-runtime.tar.zst'),
      );
      const pyV2 = await packDeterministicTarZst(
        pySrcV2,
        path.join(seedsV2, 'python-runtime.tar.zst'),
      );
      const skillPackedV1 = await packDeterministicTarZst(
        skillSrc,
        path.join(seedsV1, 'skill-python.tar.zst'),
      );
      await fsp.copyFile(
        path.join(seedsV1, 'skill-python.tar.zst'),
        path.join(seedsV2, 'skill-python.tar.zst'),
      );

      const externalSymlinks = [
        {
          linkPath: 'layers/shared/bin/python',
          targetKind: ToolchainKind.Python,
          targetPath: 'bin/python3.14',
        },
        {
          linkPath: 'layers/shared/bin/python3',
          targetKind: ToolchainKind.Python,
          targetPath: 'bin/python3.14',
        },
      ];

      const writePairManifest = async (dir: string, py: typeof pyV1, version: string) => {
        const manifest: OfflineSeedsManifest = {
          schemaVersion: OFFLINE_SEEDS_SCHEMA_VERSION,
          platform: 'darwin',
          arch: process.arch,
          seeds: {
            [ToolchainKind.Python]: {
              kind: ToolchainKind.Python,
              archiveFile: 'python-runtime.tar.zst',
              sha256: py.sha256,
              archiveBytes: py.archiveBytes,
              unpackedBytes: py.unpackedBytes,
              fileCount: py.fileCount,
              version,
              entryExecutable: 'bin/python3.14',
            },
            [ToolchainKind.SkillPython]: {
              kind: ToolchainKind.SkillPython,
              archiveFile: 'skill-python.tar.zst',
              sha256: skillPackedV1.sha256,
              archiveBytes: skillPackedV1.archiveBytes,
              unpackedBytes: skillPackedV1.unpackedBytes,
              fileCount: skillPackedV1.fileCount,
              version,
              entryExecutable: 'layers/shared/bin/python',
              externalSymlinks,
            },
          },
        };
        await fsp.writeFile(
          path.join(dir, OFFLINE_SEEDS_MANIFEST_FILE),
          `${JSON.stringify(manifest, null, 2)}\n`,
          'utf8',
        );
      };

      await writePairManifest(seedsV1, pyV1, '1.0.0');
      await writePairManifest(seedsV2, pyV2, '2.0.0');

      // 1. Parallel ensureAllToolchains resolves Python before SkillPython link hydration.
      const mgrV1 = new ToolchainManager({ seedsDir: seedsV1, defaultRootDir: defaultRoot });
      const v1Dirs = await mgrV1.ensureAllToolchains();
      expect(v1Dirs[ToolchainKind.Python]).toBeTruthy();
      expect(v1Dirs[ToolchainKind.SkillPython]).toBeTruthy();
      const v1PyName = toolchainDirectoryName(ToolchainKind.Python, pyV1.sha256);
      const v1Link = path.join(
        v1Dirs[ToolchainKind.SkillPython]!,
        'layers',
        'shared',
        'bin',
        'python',
      );
      expect(await fsp.readlink(v1Link)).toBe(`../../../../${v1PyName}/bin/python3.14`);

      // 2. Relocation re-hydrates symlinks and pyvenv.cfg inside the new rootDir.
      await mgrV1.relocateRootDir(relocatedRoot);
      const relocatedSkillDir = mgrV1.getReadyToolchainDirSync(ToolchainKind.SkillPython)!;
      expect(relocatedSkillDir.startsWith(path.resolve(relocatedRoot))).toBe(true);
      const relocatedCfg = await fsp.readFile(
        path.join(relocatedSkillDir, 'layers', 'shared', 'pyvenv.cfg'),
        'utf8',
      );
      expect(relocatedCfg).toContain(
        `home = ${path.join(path.resolve(relocatedRoot), v1PyName, 'bin')}`,
      );

      // 3. Python-only upgrade (SkillPython SHA-256 unchanged!) invalidates stale links & re-links before GC.
      const mgrV2 = new ToolchainManager({ seedsDir: seedsV2, defaultRootDir: relocatedRoot });
      expect(mgrV2.getReadyToolchainDirSync(ToolchainKind.SkillPython)).toBeNull();

      const v2Dirs = await mgrV2.ensureAllToolchains();
      const v2PyName = toolchainDirectoryName(ToolchainKind.Python, pyV2.sha256);
      const v2SkillDir = v2Dirs[ToolchainKind.SkillPython]!;
      expect(v2SkillDir).toBe(relocatedSkillDir);

      const gcRemoved = await mgrV2.gcStaleToolchains();
      expect(gcRemoved).toContain(v1PyName);

      // After GC deleted python-v1, skill-python symlinks and pyvenv.cfg point cleanly to python-v2.
      const v2Link = path.join(v2SkillDir, 'layers', 'shared', 'bin', 'python');
      expect(await fsp.readlink(v2Link)).toBe(`../../../../${v2PyName}/bin/python3.14`);
      expect(fs.existsSync(v2Link)).toBe(true);
      expect(await fsp.readFile(v2Link, 'utf8')).toContain('py-v2');
      const v2Cfg = await fsp.readFile(
        path.join(v2SkillDir, 'layers', 'shared', 'pyvenv.cfg'),
        'utf8',
      );
      expect(v2Cfg).toContain(`home = ${path.join(path.resolve(relocatedRoot), v2PyName, 'bin')}`);
      expect(mgrV2.getReadyToolchainDirSync(ToolchainKind.SkillPython)).toBe(v2SkillDir);
    },
  );

  test.skipIf(process.platform === 'win32')(
    'canonicalizes symlinked rootDir aliases, preserves $ in pyvenv.cfg home, and ignores non-Python links for pyvenv.cfg',
    async () => {
      const seedsDir = await makeTempDir('zhiyuan-seeds-edge-');
      const outerDir = await makeTempDir('zhiyuan-tc-edge-outer-');
      const dollarRoot = path.join(outerDir, 'tc-$&-root');
      const symlinkRootAlias = path.join(outerDir, 'tc-alias');
      await fsp.mkdir(dollarRoot, { recursive: true });
      await fsp.symlink(dollarRoot, symlinkRootAlias);

      const pySrc = await makeTempDir('zhiyuan-py-edge-');
      const uvSrc = await makeTempDir('zhiyuan-uv-edge-');
      const skillSrc = await makeTempDir('zhiyuan-skill-edge-');
      await fsp.mkdir(path.join(pySrc, 'bin'), { recursive: true });
      await fsp.writeFile(path.join(pySrc, 'bin', 'python3.14'), '#!/bin/sh\necho py\n', {
        mode: 0o755,
      });
      await fsp.writeFile(path.join(uvSrc, 'uv'), '#!/bin/sh\necho uv\n', { mode: 0o755 });
      await fsp.mkdir(path.join(skillSrc, 'layers', 'shared', 'bin'), { recursive: true });
      await fsp.writeFile(
        path.join(skillSrc, 'layers', 'shared', 'pyvenv.cfg'),
        'home = /build/runner/resources/python-mac/bin\nrelocatable = true\n',
        'utf8',
      );

      const pyPacked = await packDeterministicTarZst(
        pySrc,
        path.join(seedsDir, 'python-runtime.tar.zst'),
      );
      const uvPacked = await packDeterministicTarZst(
        uvSrc,
        path.join(seedsDir, 'uv-runtime.tar.zst'),
      );
      const skillPacked = await packDeterministicTarZst(
        skillSrc,
        path.join(seedsDir, 'skill-python.tar.zst'),
      );

      const manifest: OfflineSeedsManifest = {
        schemaVersion: OFFLINE_SEEDS_SCHEMA_VERSION,
        platform: 'darwin',
        arch: process.arch,
        seeds: {
          [ToolchainKind.Python]: {
            kind: ToolchainKind.Python,
            archiveFile: 'python-runtime.tar.zst',
            sha256: pyPacked.sha256,
            archiveBytes: pyPacked.archiveBytes,
            unpackedBytes: pyPacked.unpackedBytes,
            fileCount: pyPacked.fileCount,
            version: '1.0.0',
            entryExecutable: 'bin/python3.14',
          },
          [ToolchainKind.Uv]: {
            kind: ToolchainKind.Uv,
            archiveFile: 'uv-runtime.tar.zst',
            sha256: uvPacked.sha256,
            archiveBytes: uvPacked.archiveBytes,
            unpackedBytes: uvPacked.unpackedBytes,
            fileCount: uvPacked.fileCount,
            version: '1.0.0',
            entryExecutable: 'uv',
          },
          [ToolchainKind.SkillPython]: {
            kind: ToolchainKind.SkillPython,
            archiveFile: 'skill-python.tar.zst',
            sha256: skillPacked.sha256,
            archiveBytes: skillPacked.archiveBytes,
            unpackedBytes: skillPacked.unpackedBytes,
            fileCount: skillPacked.fileCount,
            version: '1.0.0',
            entryExecutable: 'layers/shared/bin/python',
            externalSymlinks: [
              // Non-Python link listed BEFORE python must not hijack pyvenv.cfg home.
              {
                linkPath: 'layers/shared/bin/aaa-uv',
                targetKind: ToolchainKind.Uv,
                targetPath: 'uv',
              },
              {
                linkPath: 'layers/shared/bin/python',
                targetKind: ToolchainKind.Python,
                targetPath: 'bin/python3.14',
              },
            ],
          },
        },
      };
      await fsp.writeFile(
        path.join(seedsDir, OFFLINE_SEEDS_MANIFEST_FILE),
        `${JSON.stringify(manifest, null, 2)}\n`,
        'utf8',
      );

      const manager = new ToolchainManager({ seedsDir, defaultRootDir: symlinkRootAlias });
      const unpacked = await manager.ensureAllToolchains();
      const pyDirName = toolchainDirectoryName(ToolchainKind.Python, pyPacked.sha256);
      const skillDir = unpacked[ToolchainKind.SkillPython]!;
      const cfgPath = path.join(skillDir, 'layers', 'shared', 'pyvenv.cfg');
      const cfg = await fsp.readFile(cfgPath, 'utf8');
      expect(cfg).toContain(
        `home = ${path.join(path.resolve(symlinkRootAlias), pyDirName, 'bin')}`,
      );
      expect(cfg).not.toContain('uv-');

      // Re-instantiating with both the canonicalized realpath (macOS /var vs /private/var)
      // and the target directory containing literal `$&` must report Ready synchronously.
      const canonicalManager = new ToolchainManager({
        seedsDir,
        defaultRootDir: fs.realpathSync(symlinkRootAlias),
      });
      expect(canonicalManager.getReadyToolchainDirSync(ToolchainKind.SkillPython)).toBeTruthy();

      const dollarDirectRoot = path.join(outerDir, 'tc-$&-direct');
      const directDollarManager = new ToolchainManager({
        seedsDir,
        defaultRootDir: dollarDirectRoot,
      });
      await directDollarManager.ensureAllToolchains();
      const dollarSkillDir = directDollarManager.getReadyToolchainDirSync(
        ToolchainKind.SkillPython,
      )!;
      expect(dollarSkillDir).toBeTruthy();
      expect(
        await fsp.readFile(path.join(dollarSkillDir, 'layers', 'shared', 'pyvenv.cfg'), 'utf8'),
      ).toContain(`home = ${path.join(path.resolve(dollarDirectRoot), pyDirName, 'bin')}`);

      // Empty `home =` in pyvenv.cfg must invalidate readiness.
      await fsp.writeFile(cfgPath, 'home =   \nrelocatable = true\n', 'utf8');
      expect(canonicalManager.getReadyToolchainDirSync(ToolchainKind.SkillPython)).toBeNull();
    },
  );
});
