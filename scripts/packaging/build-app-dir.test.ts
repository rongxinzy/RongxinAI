import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';
import { afterEach, describe, expect, test } from 'vitest';

import { APP_MANIFEST_FILE_NAME, buildAppDir } from './build-app-dir';
import {
  PackagingArch,
  PackagingEdition,
  PackagingPlatform,
  ReleaseChannel,
  resolveVelopackChannel,
  resolveVelopackFeedUrl,
  resolveProductIdentity,
} from './product-identity';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fsp.rm(dir, { recursive: true, force: true })));
});

describe('product-identity & build-app-dir (Two-package.json L1 staging)', () => {
  test.each([false, true])(
    'embeds the shortcut icon and Windows identity before signing (enterprise=%s)',
    async enterprise => {
      const project = await makeTempDir('zhiyuan-pe-');
      const dist = path.join(project, 'node_modules', 'electron', 'dist');
      const icon = path.join('build', 'icons', 'win', 'icon.ico');
      const iconBytes = await fsp.readFile(icon);
      const images = Data.IconFile.from(iconBytes).icons.map(item => item.data);
      const version = '2026.12.25-build.3';
      const identity = resolveProductIdentity(enterprise);
      const original = NtExecutable.createEmpty(false, false);
      const resources = NtExecutableResource.from(original);
      Resource.IconGroupEntry.replaceIconsForResource(
        resources.entries,
        1,
        1033,
        images.slice(0, 1),
      );
      const language = { lang: 1033, codepage: 1200 };
      Resource.VersionInfo.create(1033, {}, [
        { ...language, values: { ProductName: 'Electron', SquirrelAwareVersion: '1' } },
      ]).outputToResourceEntries(resources.entries);
      resources.outputResource(original);
      const electron = Buffer.from(original.generate());
      for (const dir of [
        dist,
        path.join(project, path.dirname(icon)),
        path.join(project, 'dist'),
        path.join(project, 'dist-electron'),
      ]) {
        await fsp.mkdir(dir, { recursive: true });
      }
      await fsp.writeFile(
        path.join(project, 'package.json'),
        JSON.stringify({ name: 'app', version }),
      );
      await fsp.writeFile(path.join(dist, 'electron.exe'), electron);
      await fsp.writeFile(path.join(project, icon), iconBytes);
      const outputDir = path.join(project, 'stage');
      const options = {
        projectRoot: project,
        outputDir,
        platform: PackagingPlatform.Win32,
        arch: PackagingArch.X64,
        edition: enterprise ? PackagingEdition.Lite : PackagingEdition.Cuda,
        enterprise,
        withElectron: true,
        resourceMappings: [],
        runtimeDependencies: [],
      };
      const manifest = await buildAppDir(options);
      const exe = NtExecutable.from(
        await fsp.readFile(path.join(outputDir, manifest.executableName)),
      );
      const { entries } = NtExecutableResource.from(exe);
      const [group] = Resource.IconGroupEntry.fromEntries(entries);
      const bytes = (image: (typeof images)[number]) =>
        Buffer.from(image.isIcon() ? image.generate() : image.bin);
      expect(group.getIconItemsFromEntries(entries).map(bytes)).toEqual(images.map(bytes));
      const [info] = Resource.VersionInfo.fromEntries(entries);
      expect(info.getStringValues(language)).toMatchObject({
        CompanyName: '陕西科控技术产业研究院',
        ProductName: identity.displayName,
        FileDescription: identity.displayName,
        OriginalFilename: manifest.executableName,
        ProductVersion: version,
        FileVersion: version,
        SquirrelAwareVersion: '1',
      });
      expect(info.fixedInfo.fileVersionLS).toBe((25 << 16) | 3);
      expect(await fsp.readFile(path.join(dist, 'electron.exe'))).toEqual(electron);
      await fsp.unlink(path.join(project, icon));
      await expect(buildAppDir(options)).rejects.toThrow('icon.ico');
    },
  );

  test('generates deterministic ASCII executable names and Velopack channel URLs', () => {
    expect(
      resolveVelopackChannel({
        platform: PackagingPlatform.Win32,
        arch: PackagingArch.X64,
        edition: PackagingEdition.Lite,
        releaseChannel: ReleaseChannel.Stable,
      }),
    ).toBe('win-x64-lite-stable');

    expect(
      resolveVelopackFeedUrl({
        platform: PackagingPlatform.Darwin,
        arch: PackagingArch.Arm64,
        edition: PackagingEdition.Lite,
        releaseChannel: ReleaseChannel.Beta,
      }),
    ).toBe('https://updates.rongxzyai.com/v2/velopack/osx-arm64-lite-beta');
  });

  test('stages Two-package.json app dir with pruned native deps, trimmed velopack natives, and app-manifest.json', async () => {
    const project = await makeTempDir('zhiyuan-stage-proj-');
    const outDir = await makeTempDir('zhiyuan-stage-out-');

    await fsp.writeFile(
      path.join(project, 'package.json'),
      JSON.stringify({
        name: 'zhiyuan-agent',
        version: '2026.12.11',
        dependencies: {
          'better-sqlite3': '13.0.3',
          'node-pty': '1.1.0',
          velopack: '1.3.39-g8d2844f',
        },
        devDependencies: {
          react: '19.0.0',
          typescript: '5.9.0',
        },
      }),
    );

    // Built bundles + forbidden files that must be stripped.
    await fsp.mkdir(path.join(project, 'dist'), { recursive: true });
    await fsp.writeFile(path.join(project, 'dist', 'index.html'), '<html></html>');
    await fsp.writeFile(path.join(project, 'dist', 'index.js.map'), 'sourcemap');

    await fsp.mkdir(path.join(project, 'dist-electron'), { recursive: true });
    await fsp.writeFile(path.join(project, 'dist-electron', 'main.js'), 'console.log("ok");');
    await fsp.writeFile(path.join(project, 'dist-electron', '.env.local'), 'SECRET=1');

    // Fake node_modules with both allowed native deps and forbidden renderer deps.
    const vpNativeDir = path.join(project, 'node_modules', 'velopack', 'lib', 'native');
    await fsp.mkdir(vpNativeDir, { recursive: true });
    await fsp.writeFile(
      path.join(project, 'node_modules', 'velopack', 'package.json'),
      JSON.stringify({ name: 'velopack', version: '1.3.39-g8d2844f' }),
    );
    await fsp.writeFile(path.join(vpNativeDir, 'velopack_nodeffi_win_x64_msvc.node'), 'win64');
    await fsp.writeFile(path.join(vpNativeDir, 'velopack_nodeffi_osx.node'), 'osx');
    await fsp.writeFile(path.join(vpNativeDir, 'velopack_nodeffi_linux_x64_gnu.node'), 'linux');

    const sqliteDir = path.join(project, 'node_modules', 'better-sqlite3');
    await fsp.mkdir(path.join(sqliteDir, 'prebuilds'), { recursive: true });
    await fsp.writeFile(
      path.join(sqliteDir, 'package.json'),
      JSON.stringify({ name: 'better-sqlite3', version: '13.0.3' }),
    );
    await fsp.writeFile(path.join(sqliteDir, 'prebuilds', 'win32-x64.node'), 'win64');
    await fsp.writeFile(path.join(sqliteDir, 'prebuilds', 'darwin-arm64.node'), 'mac-arm64');

    const ptyDir = path.join(project, 'node_modules', 'node-pty');
    await fsp.mkdir(path.join(ptyDir, 'prebuilds', 'win32-x64'), { recursive: true });
    await fsp.mkdir(path.join(ptyDir, 'prebuilds', 'darwin-arm64'), { recursive: true });
    await fsp.writeFile(
      path.join(ptyDir, 'package.json'),
      JSON.stringify({ name: 'node-pty', version: '1.1.0' }),
    );
    await fsp.writeFile(path.join(ptyDir, 'prebuilds', 'win32-x64', 'pty.node'), 'win64');
    await fsp.writeFile(path.join(ptyDir, 'prebuilds', 'darwin-arm64', 'pty.node'), 'mac-arm64');

    await fsp.mkdir(path.join(project, 'node_modules', 'react'), { recursive: true });
    await fsp.writeFile(
      path.join(project, 'node_modules', 'react', 'package.json'),
      JSON.stringify({ name: 'react', version: '19.0.0' }),
    );

    // L1 resources (SKILLs & MCPs — note NO brittle markdown sentinel required!).
    await fsp.mkdir(path.join(project, 'SKILLs'), { recursive: true });
    await fsp.writeFile(path.join(project, 'SKILLs', 'skills.config.json'), '{}');
    await fsp.mkdir(path.join(project, 'MCPs', 'feishu', 'runtime'), { recursive: true });
    await fsp.writeFile(path.join(project, 'MCPs', 'feishu', 'runtime', 'cache.bin'), 'skip');
    await fsp.writeFile(path.join(project, 'MCPs', 'index.json'), '{}');

    const manifest = await buildAppDir({
      projectRoot: project,
      outputDir: outDir,
      platform: PackagingPlatform.Win32,
      arch: PackagingArch.X64,
      edition: PackagingEdition.Lite,
      enterprise: false,
      runtimeDependencies: ['velopack', 'better-sqlite3', 'node-pty'],
    });

    // Pure ASCII Windows exe name.
    expect(manifest.executableName).toBe('ZhiYuan.exe');
    expect(manifest.packId).toBe('QinyaoAgent');
    expect(manifest.appId).toBe('com.qinyaoagent.app');
    expect(manifest.runtimeDependencies).toEqual(['better-sqlite3', 'node-pty', 'velopack']);

    // Forbidden dev/renderer packages & secret/map files must never enter L1.
    expect(fs.existsSync(path.join(outDir, 'resources', 'app', 'node_modules', 'react'))).toBe(
      false,
    );
    expect(fs.existsSync(path.join(outDir, 'resources', 'app', 'dist', 'index.js.map'))).toBe(
      false,
    );
    expect(
      fs.existsSync(path.join(outDir, 'resources', 'app', 'dist-electron', '.env.local')),
    ).toBe(false);

    // Packaged minimal package.json carries both zhiyuanUpdateVariant and zhiyuanPackaging.edition.
    const stagedPkg = JSON.parse(
      fs.readFileSync(path.join(outDir, 'resources', 'app', 'package.json'), 'utf8'),
    ) as { zhiyuanUpdateVariant?: string; zhiyuanPackaging?: { edition?: string } };
    expect(stagedPkg.zhiyuanUpdateVariant).toBe('lite');
    expect(stagedPkg.zhiyuanPackaging?.edition).toBe('lite');

    // Only win-x64 Velopack `.node` binary should remain in staged node_modules.
    const stagedVpNative = path.join(
      outDir,
      'resources',
      'app',
      'node_modules',
      'velopack',
      'lib',
      'native',
    );
    expect(fs.existsSync(path.join(stagedVpNative, 'velopack_nodeffi_win_x64_msvc.node'))).toBe(
      true,
    );
    expect(fs.existsSync(path.join(stagedVpNative, 'velopack_nodeffi_osx.node'))).toBe(false);
    expect(fs.existsSync(path.join(stagedVpNative, 'velopack_nodeffi_linux_x64_gnu.node'))).toBe(
      false,
    );

    const stagedModules = path.join(outDir, 'resources', 'app', 'node_modules');
    expect(
      fs.existsSync(path.join(stagedModules, 'better-sqlite3', 'prebuilds', 'win32-x64.node')),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(stagedModules, 'better-sqlite3', 'prebuilds', 'darwin-arm64.node')),
    ).toBe(false);
    expect(
      fs.existsSync(path.join(stagedModules, 'node-pty', 'prebuilds', 'win32-x64', 'pty.node')),
    ).toBe(true);
    expect(fs.existsSync(path.join(stagedModules, 'node-pty', 'prebuilds', 'darwin-arm64'))).toBe(
      false,
    );

    // feishu/runtime excluded, app-manifest.json written cleanly.
    expect(fs.existsSync(path.join(outDir, 'resources', 'MCPs', 'feishu', 'runtime'))).toBe(false);
    expect(fs.existsSync(path.join(outDir, 'resources', APP_MANIFEST_FILE_NAME))).toBe(true);
  });
});
