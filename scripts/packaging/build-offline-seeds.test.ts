import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

import {
  OFFLINE_SEEDS_MANIFEST_FILE,
  ToolchainKind,
  type OfflineSeedsManifest,
} from '../../src/main/toolchains/constants';
import { ToolchainManager } from '../../src/main/toolchains/toolchainManager';
import { buildOfflineSeeds, shouldExcludeFromSeed } from './build-offline-seeds';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fsp.rm(dir, { recursive: true, force: true })));
});

describe('build-offline-seeds', () => {
  test('excludes transient caches and forbidden secret/map files', () => {
    expect(shouldExcludeFromSeed('lib/__pycache__/a.pyc', 'a.pyc')).toBe(true);
    expect(shouldExcludeFromSeed('.env.local', '.env.local')).toBe(true);
    expect(shouldExcludeFromSeed('dist/app.js.map', 'app.js.map')).toBe(true);
    expect(shouldExcludeFromSeed('lib/tokens.py', 'tokens.py')).toBe(false);
    expect(shouldExcludeFromSeed('bin/python3', 'python3')).toBe(false);
  });

  test('produces deterministic archives and manifest consumable directly by ToolchainManager', async () => {
    const pyDir = await makeTempDir('zhiyuan-seed-py-');
    const uvDir = await makeTempDir('zhiyuan-seed-uv-');
    const out1 = await makeTempDir('zhiyuan-seed-out1-');
    const out2 = await makeTempDir('zhiyuan-seed-out2-');
    const l2Root = await makeTempDir('zhiyuan-seed-l2-');

    await fsp.mkdir(path.join(pyDir, 'bin'), { recursive: true });
    await fsp.mkdir(path.join(pyDir, '__pycache__'), { recursive: true });
    await fsp.writeFile(path.join(pyDir, 'bin', 'python3'), '#!/bin/sh\necho py\n', 'utf8');
    await fsp.writeFile(path.join(pyDir, '__pycache__', 'junk.pyc'), 'junk', 'utf8');
    await fsp.writeFile(path.join(uvDir, 'uv'), '#!/bin/sh\necho uv\n', 'utf8');

    const sources = [
      {
        kind: ToolchainKind.Python,
        sourceDir: pyDir,
        archiveFile: 'python-runtime.tar.zst',
        version: '2026.12.11',
        entryExecutable: 'bin/python3',
      },
      {
        kind: ToolchainKind.Uv,
        sourceDir: uvDir,
        archiveFile: 'uv-runtime.tar.zst',
        version: '2026.12.11',
        entryExecutable: 'uv',
      },
    ];

    const m1 = await buildOfflineSeeds({
      platform: 'darwin',
      arch: 'arm64',
      outputDir: out1,
      sources,
    });
    const m2 = await buildOfflineSeeds({
      platform: 'darwin',
      arch: 'arm64',
      outputDir: out2,
      sources,
    });

    expect(m1.seeds[ToolchainKind.Python]?.sha256).toBe(m2.seeds[ToolchainKind.Python]?.sha256);
    expect(m1.seeds[ToolchainKind.Uv]?.sha256).toBe(m2.seeds[ToolchainKind.Uv]?.sha256);
    // __pycache__ must be excluded, leaving only bin/python3.
    expect(m1.seeds[ToolchainKind.Python]?.fileCount).toBe(1);

    const writtenManifest = JSON.parse(
      fs.readFileSync(path.join(out1, OFFLINE_SEEDS_MANIFEST_FILE), 'utf8'),
    ) as OfflineSeedsManifest;
    expect(writtenManifest.seeds[ToolchainKind.Python]?.archiveFile).toBe('python-runtime.tar.zst');

    // End-to-end verification: ToolchainManager unpacks both seeds offline cleanly.
    const manager = new ToolchainManager({ seedsDir: out1, defaultRootDir: l2Root });
    const unpacked = await manager.ensureAllToolchains();
    expect(unpacked[ToolchainKind.Python]).toBeTruthy();
    expect(unpacked[ToolchainKind.Uv]).toBeTruthy();
    expect(fs.existsSync(path.join(unpacked[ToolchainKind.Python]!, 'bin', 'python3'))).toBe(true);
    expect(fs.existsSync(path.join(unpacked[ToolchainKind.Python]!, '__pycache__'))).toBe(false);
  });
});
