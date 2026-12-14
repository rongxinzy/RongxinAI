import { spawnSync } from 'node:child_process';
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
    expect(writtenManifest.seeds[ToolchainKind.Python]?.externalSymlinks).toBeUndefined();
  });

  test.skipIf(process.platform === 'win32')(
    'packs cross-seed and chained venv symlinks deterministically, invalidates cache on target change, and executes after L2 unpack',
    async () => {
      const workspaceRoot = await makeTempDir('zhiyuan-cross-seed-');
      const pyDir = path.join(workspaceRoot, 'resources', 'python-mac');
      const skillDir = path.join(workspaceRoot, 'resources', 'skill-python');
      const sharedDir = path.join(skillDir, 'layers', 'shared');
      const out1 = await makeTempDir('zhiyuan-cross-out1-');
      const out2 = await makeTempDir('zhiyuan-cross-out2-');
      const l2Root = await makeTempDir('zhiyuan-cross-l2-');

      await fsp.mkdir(path.join(pyDir, 'bin'), { recursive: true });
      await fsp.mkdir(path.join(sharedDir, 'bin'), { recursive: true });

      const hostPython =
        spawnSync('python3', ['--version'], { encoding: 'utf8' }).status === 0 ? 'python3' : null;
      const pyBinaryBody = hostPython
        ? '#!/bin/sh\nexec python3 "$@"\n'
        : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Python 3.14.6"; exit 0; fi\necho "ok"\n';
      const py314 = path.join(pyDir, 'bin', 'python3.14');
      await fsp.writeFile(py314, pyBinaryBody, 'utf8');
      await fsp.chmod(py314, 0o755);
      await fsp.symlink('python3.14', path.join(pyDir, 'bin', 'python3'));

      // Reproduce exact macOS setup-skill-python-runtime layout: direct cross-seed link + chained links.
      await fsp.symlink(
        '../../../../python-mac/bin/python3',
        path.join(sharedDir, 'bin', 'python'),
      );
      await fsp.symlink('python', path.join(sharedDir, 'bin', 'python3'));
      await fsp.symlink('python', path.join(sharedDir, 'bin', 'python3.14'));
      await fsp.writeFile(
        path.join(sharedDir, 'pyvenv.cfg'),
        `home = ${path.join(pyDir, 'bin')}\r\nrelocatable = true\r\n`,
        'utf8',
      );
      await fsp.writeFile(
        path.join(sharedDir, 'bin', 'demo-cli'),
        '#!/bin/sh\n\'\'\'exec\' "$(dirname -- "$(realpath -- "$0")")"/\'python3\' "$0" "$@"\n\' \'\'\'\nprint("cli-ok")\n',
        { encoding: 'utf8', mode: 0o755 },
      );

      // Declare SkillPython BEFORE Python to prove sibling resolution is order-independent.
      const sources = [
        {
          kind: ToolchainKind.SkillPython,
          sourceDir: skillDir,
          archiveFile: 'skill-python.tar.zst',
          version: '2026.12.13',
          entryExecutable: 'layers/shared/bin/python',
        },
        {
          kind: ToolchainKind.Python,
          sourceDir: pyDir,
          archiveFile: 'python-runtime.tar.zst',
          version: '2026.12.13',
          entryExecutable: 'bin/python3',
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

      const skillEntry = m1.seeds[ToolchainKind.SkillPython];
      expect(skillEntry?.sha256).toBe(m2.seeds[ToolchainKind.SkillPython]?.sha256);
      expect(skillEntry?.externalSymlinks).toEqual([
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
        {
          linkPath: 'layers/shared/bin/python3.14',
          targetKind: ToolchainKind.Python,
          targetPath: 'bin/python3.14',
        },
      ]);
      expect(m1.seeds[ToolchainKind.Python]?.externalSymlinks).toBeUndefined();

      // Cache invalidation: if sibling Python retargets python3 -> python3.15, manifest must update.
      const py315 = path.join(pyDir, 'bin', 'python3.15');
      await fsp.writeFile(py315, pyBinaryBody, 'utf8');
      await fsp.chmod(py315, 0o755);
      await fsp.rm(path.join(pyDir, 'bin', 'python3'));
      await fsp.symlink('python3.15', path.join(pyDir, 'bin', 'python3'));
      const mUpdated = await buildOfflineSeeds({
        platform: 'darwin',
        arch: 'arm64',
        outputDir: out2,
        sources,
      });
      expect(mUpdated.seeds[ToolchainKind.SkillPython]?.externalSymlinks).toEqual([
        {
          linkPath: 'layers/shared/bin/python',
          targetKind: ToolchainKind.Python,
          targetPath: 'bin/python3.15',
        },
        {
          linkPath: 'layers/shared/bin/python3',
          targetKind: ToolchainKind.Python,
          targetPath: 'bin/python3.15',
        },
        {
          linkPath: 'layers/shared/bin/python3.14',
          targetKind: ToolchainKind.Python,
          targetPath: 'bin/python3.15',
        },
      ]);

      // Delete original build-host source tree before L2 unpack so runtime cannot fall back to it.
      await fsp.rm(workspaceRoot, { recursive: true, force: true });

      const manager = new ToolchainManager({ seedsDir: out1, defaultRootDir: l2Root });
      const unpacked = await manager.ensureAllToolchains();
      const unpackedPy = unpacked[ToolchainKind.Python]!;
      const unpackedSkill = unpacked[ToolchainKind.SkillPython]!;
      expect(unpackedPy).toBeTruthy();
      expect(unpackedSkill).toBeTruthy();

      const l2Python = path.join(unpackedSkill, 'layers', 'shared', 'bin', 'python');
      const l2Python3 = path.join(unpackedSkill, 'layers', 'shared', 'bin', 'python3');
      expect(await fsp.readlink(l2Python)).toBe(
        `../../../../${path.basename(unpackedPy)}/bin/python3.14`,
      );
      expect(await fsp.readlink(l2Python3)).toBe(
        `../../../../${path.basename(unpackedPy)}/bin/python3.14`,
      );

      // Verify pyvenv.cfg home rewrite preserved CRLF endings and points to L2 python bin.
      const cfg = await fsp.readFile(
        path.join(unpackedSkill, 'layers', 'shared', 'pyvenv.cfg'),
        'utf8',
      );
      expect(cfg).toBe(
        `home = ${path.join(path.resolve(l2Root), path.basename(unpackedPy), 'bin')}\r\nrelocatable = true\r\n`,
      );

      const ver = spawnSync(l2Python, ['--version'], { encoding: 'utf8' });
      expect(ver.status, ver.stderr).toBe(0);
      expect(`${ver.stdout}${ver.stderr}`).toContain('Python');

      if (hostPython) {
        const probe = spawnSync(
          l2Python3,
          ['-c', 'import encodings, sys; print(sys.version_info[0])'],
          {
            encoding: 'utf8',
          },
        );
        expect(probe.status, probe.stderr).toBe(0);
        expect(probe.stdout.trim()).toBe('3');

        const cli = spawnSync(path.join(unpackedSkill, 'layers', 'shared', 'bin', 'demo-cli'), [], {
          encoding: 'utf8',
        });
        expect(cli.status, cli.stderr).toBe(0);
        expect(cli.stdout.trim()).toBe('cli-ok');
      }
    },
  );

  test.skipIf(process.platform === 'win32')(
    'still rejects symlinks escaping outside declared sibling seeds and dangling symlinks',
    async () => {
      const pyDir = await makeTempDir('zhiyuan-reject-py-');
      const skillDir = await makeTempDir('zhiyuan-reject-skill-');
      const outDir = await makeTempDir('zhiyuan-reject-out-');

      await fsp.mkdir(path.join(pyDir, 'bin'), { recursive: true });
      await fsp.writeFile(path.join(pyDir, 'bin', 'python3'), '#!/bin/sh\n', 'utf8');
      await fsp.symlink('/etc/hosts', path.join(skillDir, 'escape-hosts'));

      const sources = [
        {
          kind: ToolchainKind.Python,
          sourceDir: pyDir,
          archiveFile: 'python-runtime.tar.zst',
          version: '1.0.0',
        },
        {
          kind: ToolchainKind.SkillPython,
          sourceDir: skillDir,
          archiveFile: 'skill-python.tar.zst',
          version: '1.0.0',
        },
      ];

      await expect(
        buildOfflineSeeds({ platform: 'darwin', arch: 'arm64', outputDir: outDir, sources }),
      ).rejects.toThrow(/escapes destination root/);

      await fsp.rm(path.join(skillDir, 'escape-hosts'));
      await fsp.symlink(
        path.relative(skillDir, path.join(pyDir, 'bin', 'nonexistent')),
        path.join(skillDir, 'dangling-link'),
      );

      await expect(
        buildOfflineSeeds({ platform: 'darwin', arch: 'arm64', outputDir: outDir, sources }),
      ).rejects.toThrow();

      // Symlink targeting a sibling directory must stay unexcluded and fail closed.
      await fsp.rm(path.join(skillDir, 'dangling-link'));
      await fsp.symlink(
        path.relative(skillDir, path.join(pyDir, 'bin')),
        path.join(skillDir, 'dir-link'),
      );
      await expect(
        buildOfflineSeeds({ platform: 'darwin', arch: 'arm64', outputDir: outDir, sources }),
      ).rejects.toThrow(/escapes destination root/);

      // Symlinks targeting sibling excluded files (.env, __pycache__) must fail closed.
      await fsp.rm(path.join(skillDir, 'dir-link'));
      await fsp.writeFile(path.join(pyDir, '.env'), 'SECRET=1\n', 'utf8');
      await fsp.symlink(
        path.relative(skillDir, path.join(pyDir, '.env')),
        path.join(skillDir, 'env-link'),
      );
      await expect(
        buildOfflineSeeds({ platform: 'darwin', arch: 'arm64', outputDir: outDir, sources }),
      ).rejects.toThrow(/escapes destination root/);

      await fsp.rm(path.join(skillDir, 'env-link'));
      await fsp.mkdir(path.join(pyDir, '__pycache__'), { recursive: true });
      await fsp.writeFile(path.join(pyDir, '__pycache__', 'a.pyc'), 'pyc', 'utf8');
      await fsp.symlink(
        path.relative(skillDir, path.join(pyDir, '__pycache__', 'a.pyc')),
        path.join(skillDir, 'pyc-link'),
      );
      await expect(
        buildOfflineSeeds({ platform: 'darwin', arch: 'arm64', outputDir: outDir, sources }),
      ).rejects.toThrow(/escapes destination root/);
    },
  );

  test.skipIf(process.platform === 'win32')(
    'executes a real standalone CPython venv cleanly after L2 seed pack and unpack when bundled Python is available',
    async () => {
      const suffix = process.platform === 'darwin' ? 'mac' : 'linux';
      const candidatePython =
        process.env.PYTHON_RUNTIME_BUNDLED_PYTHON ||
        path.resolve('resources', `python-${suffix}`, 'bin', 'python3');
      if (!fs.existsSync(candidatePython)) return;

      const basePythonRoot = path.dirname(path.dirname(path.resolve(candidatePython)));
      const sandbox = await makeTempDir('zhiyuan-real-py-seed-');
      const skillDir = path.join(sandbox, 'skill-python');
      const sharedDir = path.join(skillDir, 'layers', 'shared');
      const seedsOut = await makeTempDir('zhiyuan-real-py-out-');
      const l2Root = await makeTempDir('zhiyuan-real-py-l2-');

      const created = spawnSync(candidatePython, ['-m', 'venv', '--without-pip', sharedDir], {
        encoding: 'utf8',
      });
      expect(created.status, created.stderr).toBe(0);

      // Rebase venv python links to relative cross-seed links like setup-skill-python-runtime.js.
      const binDir = path.join(sharedDir, 'bin');
      const realBinDir = await fsp.realpath(binDir);
      for (const name of await fsp.readdir(binDir)) {
        const full = path.join(binDir, name);
        const st = await fsp.lstat(full);
        if (!st.isSymbolicLink()) continue;
        const target = await fsp.readlink(full);
        if (path.isAbsolute(target)) {
          await fsp.rm(full);
          await fsp.symlink(path.relative(realBinDir, target), full);
        }
      }

      const sitePackages = spawnSync(
        path.join(binDir, 'python'),
        ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'],
        { encoding: 'utf8' },
      );
      expect(sitePackages.status, sitePackages.stderr).toBe(0);
      await fsp.writeFile(
        path.join(sitePackages.stdout.trim(), 'seed_probe_mod.py'),
        'ANSWER = 42\n',
        'utf8',
      );

      await buildOfflineSeeds({
        platform: 'darwin',
        arch: process.arch === 'arm64' ? 'arm64' : 'x64',
        outputDir: seedsOut,
        compressionLevel: 1,
        sources: [
          {
            kind: ToolchainKind.Python,
            sourceDir: basePythonRoot,
            archiveFile: 'python-runtime.tar.zst',
            version: '3.14.6',
            entryExecutable: 'bin/python3',
          },
          {
            kind: ToolchainKind.SkillPython,
            sourceDir: skillDir,
            archiveFile: 'skill-python.tar.zst',
            version: '3.14.6',
            entryExecutable: 'layers/shared/bin/python',
          },
        ],
      });

      // Remove original source venv so post-unpack execution cannot read it.
      await fsp.rm(sandbox, { recursive: true, force: true });

      const manager = new ToolchainManager({ seedsDir: seedsOut, defaultRootDir: l2Root });
      const unpacked = await manager.ensureAllToolchains();
      const l2PyDir = unpacked[ToolchainKind.Python]!;
      const l2SkillDir = unpacked[ToolchainKind.SkillPython]!;
      const l2SharedPython = path.join(l2SkillDir, 'layers', 'shared', 'bin', 'python');
      const scriptPath = path.join(l2Root, 'probe-script.py');
      await fsp.writeFile(
        scriptPath,
        [
          'import encodings, json, os, sys, seed_probe_mod',
          'print(json.dumps({',
          '  "prefix": os.path.realpath(sys.prefix),',
          '  "base_prefix": os.path.realpath(sys.base_prefix),',
          '  "is_venv": sys.prefix != sys.base_prefix,',
          '  "answer": seed_probe_mod.ANSWER,',
          '}))',
        ].join('\n'),
        'utf8',
      );

      const ver = spawnSync(l2SharedPython, ['--version'], { encoding: 'utf8' });
      expect(ver.status, ver.stderr).toBe(0);
      expect(`${ver.stdout}${ver.stderr}`).toContain('Python 3.');

      const run = spawnSync(l2SharedPython, [scriptPath], { encoding: 'utf8' });
      expect(run.status, run.stderr).toBe(0);
      const parsed = JSON.parse(run.stdout) as {
        prefix: string;
        base_prefix: string;
        is_venv: boolean;
        answer: number;
      };
      expect(parsed.is_venv).toBe(true);
      expect(parsed.answer).toBe(42);
      expect(parsed.prefix).toBe(await fsp.realpath(path.join(l2SkillDir, 'layers', 'shared')));
      expect(parsed.base_prefix).toBe(await fsp.realpath(l2PyDir));
    },
    60_000,
  );
});
