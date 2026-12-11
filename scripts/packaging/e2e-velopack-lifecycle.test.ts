import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

import { OFFLINE_SEEDS_DIR_NAME, ToolchainKind } from '../../src/main/toolchains/constants';
import { ToolchainManager } from '../../src/main/toolchains/toolchainManager';
import { buildAppDir } from './build-app-dir';
import { buildOfflineSeeds } from './build-offline-seeds';
import { assertPackDirMatchesPlan, buildVelopackPackPlan } from './pack-velopack';
import {
  PackagingArch,
  PackagingEdition,
  PackagingPlatform,
  ReleaseChannel,
} from './product-identity';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createMinimalProject(
  version: string,
  mainJsBody: string,
  pythonPayload: string,
): Promise<{ projectRoot: string; pySrc: string; uvSrc: string }> {
  const projectRoot = await makeTempDir(`zhiyuan-e2e-proj-${version}-`);
  await fsp.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({
      name: 'zhiyuan-agent',
      version,
      dependencies: { velopack: '1.3.39-g8d2844f' },
      devDependencies: { react: '19.0.0' },
    }),
  );
  await fsp.mkdir(path.join(projectRoot, 'dist'), { recursive: true });
  await fsp.writeFile(path.join(projectRoot, 'dist', 'index.html'), `<html>${version}</html>`);
  await fsp.mkdir(path.join(projectRoot, 'dist-electron'), { recursive: true });
  await fsp.writeFile(path.join(projectRoot, 'dist-electron', 'main.js'), mainJsBody);
  await fsp.mkdir(path.join(projectRoot, 'SKILLs'), { recursive: true });
  await fsp.writeFile(path.join(projectRoot, 'SKILLs', 'skills.config.json'), '{}');
  await fsp.mkdir(path.join(projectRoot, 'MCPs'), { recursive: true });
  await fsp.writeFile(path.join(projectRoot, 'MCPs', 'catalog.json'), '{}');

  const pySrc = path.join(projectRoot, 'resources', 'python-src');
  const pyExeRel = process.platform === 'win32' ? 'python.exe' : 'bin/python3';
  await fsp.mkdir(path.dirname(path.join(pySrc, ...pyExeRel.split('/'))), { recursive: true });
  await fsp.writeFile(path.join(pySrc, ...pyExeRel.split('/')), pythonPayload, 'utf8');

  const uvSrc = path.join(projectRoot, 'resources', 'uv-src');
  const uvExeRel = process.platform === 'win32' ? 'uv.exe' : 'uv';
  await fsp.mkdir(uvSrc, { recursive: true });
  await fsp.writeFile(path.join(uvSrc, uvExeRel), 'uv-binary-v1', 'utf8');

  return { projectRoot, pySrc, uvSrc };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fsp.rm(dir, { recursive: true, force: true })));
});

describe('greenfield Velopack V1 -> V2 -> V3 lifecycle', () => {
  test('guarantees 0-byte seed drift on app-only upgrade and atomic L2 switch on toolchain upgrade', async () => {
    const l2Root = await makeTempDir('zhiyuan-e2e-l2-');
    const l3UserData = await makeTempDir('zhiyuan-e2e-l3-');
    await fsp.writeFile(path.join(l3UserData, 'zhiyuan.sqlite'), 'user-db-bytes');

    const platform =
      process.platform === 'win32' ? PackagingPlatform.Win32 : PackagingPlatform.Darwin;
    const arch = process.arch === 'arm64' ? PackagingArch.Arm64 : PackagingArch.X64;
    const pyExeRel = process.platform === 'win32' ? 'python.exe' : 'bin/python3';
    const uvExeRel = process.platform === 'win32' ? 'uv.exe' : 'uv';

    const buildRelease = async (version: string, jsCode: string, pythonCode: string) => {
      const { projectRoot, pySrc, uvSrc } = await createMinimalProject(version, jsCode, pythonCode);
      const seedsOut = await makeTempDir(`zhiyuan-e2e-seeds-${version}-`);
      const stageOut = await makeTempDir(`zhiyuan-e2e-stage-${version}-`);
      const seedsManifest = await buildOfflineSeeds({
        platform,
        arch,
        outputDir: seedsOut,
        sources: [
          {
            kind: ToolchainKind.Python,
            sourceDir: pySrc,
            archiveFile: 'python-runtime.tar.zst',
            version,
            entryExecutable: pyExeRel,
          },
          {
            kind: ToolchainKind.Uv,
            sourceDir: uvSrc,
            archiveFile: 'uv-runtime.tar.zst',
            version,
            entryExecutable: uvExeRel,
          },
        ],
      });
      const appManifest = await buildAppDir({
        projectRoot,
        outputDir: stageOut,
        platform,
        arch,
        edition: PackagingEdition.Lite,
        enterprise: false,
        offlineSeedsDir: seedsOut,
        runtimeDependencies: [],
      });
      const plan = buildVelopackPackPlan({
        projectRoot,
        packDir: stageOut,
        outputDir: path.join(stageOut, 'vpk-out'),
        version,
        platform,
        arch,
        edition: PackagingEdition.Lite,
        releaseChannel: ReleaseChannel.Stable,
        enterprise: false,
      });
      assertPackDirMatchesPlan(stageOut, { packId: plan.packId, version, platform });
      return { stageOut, seedsManifest, appManifest };
    };

    // 1. V1.0.0 cold install: offline seeds unpack into L2 cleanly.
    const v1 = await buildRelease('1.0.0', 'console.log("v1");', 'python-runtime-v1');
    const v1SeedsDir = path.join(v1.stageOut, 'resources', OFFLINE_SEEDS_DIR_NAME);
    const mgrV1 = new ToolchainManager({ seedsDir: v1SeedsDir, defaultRootDir: l2Root });
    const v1Dirs = await mgrV1.ensureAllToolchains();
    expect(v1Dirs[ToolchainKind.Python]).toBeTruthy();
    expect(v1Dirs[ToolchainKind.Uv]).toBeTruthy();

    // 2. V1.0.1 app-only upgrade (JS changed, Python/uv unchanged):
    //    - `.tar.zst` bytes MUST be 100% identical (Velopack delta = 0 bytes for seeds!)
    //    - ToolchainManager reuses V1's unpacked L2 directory synchronously without re-extracting.
    const v2 = await buildRelease('1.0.1', 'console.log("v2");', 'python-runtime-v1');
    expect(v2.appManifest.appTreeSha256).not.toBe(v1.appManifest.appTreeSha256);
    expect(v2.seedsManifest.seeds[ToolchainKind.Python]?.sha256).toBe(
      v1.seedsManifest.seeds[ToolchainKind.Python]?.sha256,
    );
    expect(
      fs
        .readFileSync(path.join(v1SeedsDir, 'python-runtime.tar.zst'))
        .equals(
          fs.readFileSync(
            path.join(v2.stageOut, 'resources', OFFLINE_SEEDS_DIR_NAME, 'python-runtime.tar.zst'),
          ),
        ),
    ).toBe(true);

    const mgrV2 = new ToolchainManager({
      seedsDir: path.join(v2.stageOut, 'resources', OFFLINE_SEEDS_DIR_NAME),
      defaultRootDir: l2Root,
    });
    expect(mgrV2.getReadyToolchainDirSync(ToolchainKind.Python)).toBe(v1Dirs[ToolchainKind.Python]);

    // 3. V1.0.2 toolchain upgrade (Python changed, uv unchanged):
    //    - Only Python gets a new hash directory; uv stays untouched & reused;
    //    - GC removes stale Python V1 while keeping L3 userData completely intact.
    const v3 = await buildRelease('1.0.2', 'console.log("v3");', 'python-runtime-v2-upgraded');
    expect(v3.seedsManifest.seeds[ToolchainKind.Python]?.sha256).not.toBe(
      v1.seedsManifest.seeds[ToolchainKind.Python]?.sha256,
    );
    expect(v3.seedsManifest.seeds[ToolchainKind.Uv]?.sha256).toBe(
      v1.seedsManifest.seeds[ToolchainKind.Uv]?.sha256,
    );

    const mgrV3 = new ToolchainManager({
      seedsDir: path.join(v3.stageOut, 'resources', OFFLINE_SEEDS_DIR_NAME),
      defaultRootDir: l2Root,
    });
    const v3Dirs = await mgrV3.ensureAllToolchains();
    expect(v3Dirs[ToolchainKind.Python]).not.toBe(v1Dirs[ToolchainKind.Python]);
    expect(v3Dirs[ToolchainKind.Uv]).toBe(v1Dirs[ToolchainKind.Uv]);

    const gcRemoved = await mgrV3.gcStaleToolchains();
    expect(gcRemoved).toHaveLength(1);
    expect(fs.existsSync(v1Dirs[ToolchainKind.Python]!)).toBe(false);
    expect(fs.existsSync(v3Dirs[ToolchainKind.Python]!)).toBe(true);
    expect(fs.readFileSync(path.join(l3UserData, 'zhiyuan.sqlite'), 'utf8')).toBe('user-db-bytes');
  });
});
