import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

import { APP_MANIFEST_FILE_NAME, APP_MANIFEST_SCHEMA_VERSION } from './build-app-dir';
import {
  assertPackDirMatchesPlan,
  buildVelopackPackPlan,
  DEFAULT_SPLASH_PROGRESS_COLOR,
  WINDOWS_VCREDIST_FRAMEWORK,
} from './pack-velopack';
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

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fsp.rm(dir, { recursive: true, force: true })));
});

describe('pack-velopack', () => {
  test('builds Windows Standard vpk pack plan with ASCII mainExe, vcredist, and splash', async () => {
    const project = await makeTempDir('zhiyuan-vpk-proj-');
    const splash = path.join(project, 'build', 'installer-assets', 'splash.png');
    await fsp.mkdir(path.dirname(splash), { recursive: true });
    await fsp.writeFile(splash, 'png');

    const plan = buildVelopackPackPlan({
      projectRoot: project,
      packDir: path.join(project, 'stage'),
      outputDir: path.join(project, 'out'),
      version: '2026.12.11',
      platform: PackagingPlatform.Win32,
      arch: PackagingArch.X64,
      edition: PackagingEdition.Lite,
      releaseChannel: ReleaseChannel.Stable,
      enterprise: false,
      windowsSignTemplate: 'signtool sign /fd sha256 {{file}}',
      windowsSignExclude: '[\\\\/]magpie\\.exe$',
    });

    expect(plan.packId).toBe('QinyaoAgent');
    expect(plan.mainExe).toBe('ZhiYuan.exe');
    expect(plan.channel).toBe('win-x64-lite-stable');
    expect(plan.args).toContain('[win]');
    expect(
      plan.args.slice(plan.args.indexOf('--packAuthors'), plan.args.indexOf('--packAuthors') + 2),
    ).toEqual(['--packAuthors', '陕西科控技术产业研究院']);
    expect(plan.args).toContain('--framework');
    expect(plan.args).toContain(WINDOWS_VCREDIST_FRAMEWORK);
    expect(plan.args).toContain('--splashImage');
    expect(plan.args).toContain(splash);
    expect(plan.args).toContain(DEFAULT_SPLASH_PROGRESS_COLOR);
    expect(plan.args).toContain('--signTemplate');
    expect(
      plan.args.slice(plan.args.indexOf('--signExclude'), plan.args.indexOf('--signExclude') + 2),
    ).toEqual(['--signExclude', '[\\\\/]magpie\\.exe$']);
    expect(plan.args).not.toContain('--msi');

    // When animated splash.gif is present alongside splash.png, vpk prefers splash.gif.
    const splashGif = path.join(project, 'build', 'installer-assets', 'splash.gif');
    await fsp.writeFile(splashGif, 'gif');
    const gifPlan = buildVelopackPackPlan({
      projectRoot: project,
      packDir: path.join(project, 'stage'),
      outputDir: path.join(project, 'out'),
      version: '2026.12.11',
      platform: PackagingPlatform.Win32,
      arch: PackagingArch.X64,
      edition: PackagingEdition.Lite,
      releaseChannel: ReleaseChannel.Stable,
      enterprise: false,
    });
    expect(gifPlan.args).toContain(splashGif);
  });

  test('builds Windows Enterprise vpk plan with isolated packId and --msi enabled by default', async () => {
    const project = await makeTempDir('zhiyuan-vpk-ent-');
    const plan = buildVelopackPackPlan({
      projectRoot: project,
      packDir: path.join(project, 'stage'),
      outputDir: path.join(project, 'out'),
      version: '2026.12.11',
      platform: PackagingPlatform.Win32,
      arch: PackagingArch.X64,
      edition: PackagingEdition.Lite,
      releaseChannel: ReleaseChannel.Stable,
      enterprise: true,
    });

    expect(plan.packId).toBe('QinyaoAgentEnterprise');
    expect(plan.mainExe).toBe('ZhiYuanEnterprise.exe');
    expect(plan.args).toContain('--msi');
    expect(plan.args).toContain('--msiVersion');
    expect(plan.args).toContain('26.12.11.0');
    // Enterprise builds must not rely on online VC++ bootstrapper downloads.
    expect(plan.args).not.toContain('--framework');
  });

  test('builds macOS arm64 plan with signing and notarization flags', async () => {
    const project = await makeTempDir('zhiyuan-vpk-mac-');
    await fsp.mkdir(path.join(project, 'build'), { recursive: true });
    await fsp.writeFile(path.join(project, 'build', 'entitlements.mac.entitlements'), '<plist/>');
    const plan = buildVelopackPackPlan({
      projectRoot: project,
      packDir: path.join(project, 'ZhiYuan.app'),
      outputDir: path.join(project, 'out'),
      version: '2026.12.11',
      platform: PackagingPlatform.Darwin,
      arch: PackagingArch.Arm64,
      edition: PackagingEdition.Lite,
      releaseChannel: ReleaseChannel.Beta,
      enterprise: false,
      macSignAppIdentity: 'Developer ID Application: Test',
      macSignInstallIdentity: 'Developer ID Installer: Test',
      macNotaryProfile: 'zhiyuan-notary',
      macKeychain: '/tmp/test.keychain-db',
    });

    expect(plan.channel).toBe('osx-arm64-lite-beta');
    expect(plan.mainExe).toBe('ZhiYuan');
    expect(plan.args).toContain('[osx]');
    expect(
      plan.args.slice(plan.args.indexOf('--mainExe'), plan.args.indexOf('--mainExe') + 2),
    ).toEqual(['--mainExe', 'ZhiYuan']);
    expect(plan.args).toContain('--signAppIdentity');
    expect(plan.args).toContain('--signDisableDeep');
    expect(plan.args).toContain('--signEntitlements');
    const entitlementsPath = path.join(project, 'build', 'entitlements.mac.entitlements');
    expect(entitlementsPath.endsWith('.entitlements')).toBe(true);
    expect(plan.args).toContain(entitlementsPath);
    expect(plan.args).toContain('--signInstallIdentity');
    expect(plan.args).toContain('--notaryProfile');
    expect(plan.args).toContain('--keychain');
    expect(plan.args).toContain('/tmp/test.keychain-db');
  });

  test('assertPackDirMatchesPlan rejects missing or mismatched app-manifest.json', async () => {
    const packDir = await makeTempDir('zhiyuan-vpk-check-');
    expect(() =>
      assertPackDirMatchesPlan(packDir, {
        packId: 'QinyaoAgent',
        version: '2026.12.11',
        platform: PackagingPlatform.Win32,
      }),
    ).toThrow(/Missing app-manifest.json/);

    const resourcesDir = path.join(packDir, 'resources');
    await fsp.mkdir(resourcesDir, { recursive: true });
    await fsp.writeFile(
      path.join(resourcesDir, APP_MANIFEST_FILE_NAME),
      JSON.stringify({
        schemaVersion: APP_MANIFEST_SCHEMA_VERSION,
        packId: 'QinyaoAgent',
        version: '2026.12.11',
      }),
    );

    expect(
      assertPackDirMatchesPlan(packDir, {
        packId: 'QinyaoAgent',
        version: '2026.12.11',
        platform: PackagingPlatform.Win32,
      }).packId,
    ).toBe('QinyaoAgent');

    expect(() =>
      assertPackDirMatchesPlan(packDir, {
        packId: 'QinyaoAgentEnterprise',
        version: '2026.12.11',
        platform: PackagingPlatform.Win32,
      }),
    ).toThrow(/packId mismatch/);
  });
});
