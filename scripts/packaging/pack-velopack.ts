import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PackagingArch,
  PackagingEdition,
  PackagingPlatform,
  ReleaseChannel,
  resolveMainExecutableFileName,
  resolveProductIdentity,
  resolveVelopackChannel,
} from './product-identity';
import { APP_MANIFEST_FILE_NAME, type StagedAppManifest } from './build-app-dir';

/**
 * Quiet Winter default splash styling for Velopack Setup.exe.
 * Uses a high-contrast monochrome ink bar that pairs with a solid brand splash card.
 */
export const DEFAULT_SPLASH_PROGRESS_COLOR = '#0A0A0B';
export const WINDOWS_VCREDIST_FRAMEWORK = 'vcredist143-x64';

export interface VelopackPackPlanOptions {
  projectRoot: string;
  packDir: string;
  outputDir: string;
  version: string;
  platform: PackagingPlatform;
  arch: PackagingArch;
  edition: PackagingEdition;
  releaseChannel: ReleaseChannel;
  enterprise: boolean;
  /** Windows Certum sign template, e.g. `signtool sign /sha1 ... {{file}}`. */
  windowsSignTemplate?: string;
  /** macOS Developer ID Application signing identity. */
  macSignAppIdentity?: string;
  /** macOS Developer ID Installer signing identity (for .pkg). */
  macSignInstallIdentity?: string;
  /** macOS notarytool keychain profile name. */
  macNotaryProfile?: string;
  /** Build an enterprise MSI alongside Setup.exe on Windows. */
  buildMsi?: boolean;
  /** Optional custom splash image (.png/.jpg/.gif) for Windows Setup.exe. */
  splashImagePath?: string;
  /** Optional release notes markdown file path. */
  releaseNotesPath?: string;
}

export interface VelopackCommandPlan {
  command: string;
  args: string[];
  channel: string;
  packId: string;
  mainExe: string;
}

/**
 * Build the exact cross-platform `vpk pack` invocation for Windows or macOS.
 * Pure function so CI contract tests can verify every flag without needing `vpk` installed.
 */
export function buildVelopackPackPlan(options: VelopackPackPlanOptions): VelopackCommandPlan {
  const identity = resolveProductIdentity(options.enterprise);
  const channel = resolveVelopackChannel({
    platform: options.platform,
    arch: options.arch,
    edition: options.edition,
    releaseChannel: options.releaseChannel,
  });
  const mainExe = resolveMainExecutableFileName(identity, options.platform);
  const vpkBinary = process.env.VPK_BIN?.trim() || 'vpk';

  const args: string[] = [
    options.platform === PackagingPlatform.Win32 ? '[win]' : '[osx]',
    'pack',
    '--packId',
    identity.packId,
    '--packVersion',
    options.version,
    '--packDir',
    options.packDir,
    '--packTitle',
    identity.displayName,
    '--outputDir',
    options.outputDir,
    '--channel',
    channel,
  ];

  if (options.platform === PackagingPlatform.Win32) {
    args.push('--mainExe', mainExe);
    args.push('--runtime', `win-${options.arch}`);
    // Enterprise installs may run air-gapped; omit online VC++ bootstrapper for enterprise builds.
    if (!options.enterprise) {
      args.push('--framework', WINDOWS_VCREDIST_FRAMEWORK);
    }

    const winIcon = path.join(options.projectRoot, 'build', 'icons', 'win', 'icon.ico');
    if (fs.existsSync(winIcon)) {
      args.push('--icon', winIcon);
    }

    const splashCandidate =
      options.splashImagePath ??
      path.join(options.projectRoot, 'build', 'installer-assets', 'splash.gif');
    const fallbackSplashPng = path.join(
      options.projectRoot,
      'build',
      'installer-assets',
      'splash.png',
    );
    const chosenSplash = fs.existsSync(splashCandidate)
      ? splashCandidate
      : fs.existsSync(fallbackSplashPng)
        ? fallbackSplashPng
        : null;
    if (chosenSplash) {
      args.push('--splashImage', chosenSplash);
      args.push('--splashProgressColor', DEFAULT_SPLASH_PROGRESS_COLOR);
    }

    if (options.buildMsi ?? options.enterprise) {
      args.push('--msi');
    }

    if (options.windowsSignTemplate?.trim()) {
      args.push('--signTemplate', options.windowsSignTemplate.trim());
    }
  } else {
    args.push('--runtime', `osx-${options.arch}`);
    const macIcon = path.join(options.projectRoot, 'build', 'icons', 'mac', 'icon.icns');
    if (fs.existsSync(macIcon)) {
      args.push('--icon', macIcon);
    }
    if (options.macSignAppIdentity?.trim()) {
      args.push('--signAppIdentity', options.macSignAppIdentity.trim());
    }
    if (options.macSignInstallIdentity?.trim()) {
      args.push('--signInstallIdentity', options.macSignInstallIdentity.trim());
    }
    if (options.macNotaryProfile?.trim()) {
      args.push('--notaryProfile', options.macNotaryProfile.trim());
    }
  }

  if (options.releaseNotesPath && fs.existsSync(options.releaseNotesPath)) {
    args.push('--releaseNotes', options.releaseNotesPath);
  }

  return {
    command: vpkBinary,
    args,
    channel,
    packId: identity.packId,
    mainExe,
  };
}

/**
 * Validate staged L1 `app-manifest.json` before invoking `vpk pack` so broken or mismatched
 * builds fail fast with a clear diagnostic message.
 */
export function assertPackDirMatchesPlan(
  packDir: string,
  expected: { packId: string; version: string; platform: PackagingPlatform },
): StagedAppManifest {
  const resourcesRoot =
    expected.platform === PackagingPlatform.Darwin && packDir.endsWith('.app')
      ? path.join(packDir, 'Contents', 'Resources')
      : path.join(packDir, 'resources');
  const manifestPath = path.join(resourcesRoot, APP_MANIFEST_FILE_NAME);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `Missing ${APP_MANIFEST_FILE_NAME} in ${resourcesRoot}. Run build-app-dir.ts before vpk pack.`,
    );
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as StagedAppManifest;
  if (manifest.packId !== expected.packId) {
    throw new Error(
      `Staged packId mismatch: expected "${expected.packId}", found "${manifest.packId}".`,
    );
  }
  if (manifest.version !== expected.version) {
    throw new Error(
      `Staged version mismatch: expected "${expected.version}", found "${manifest.version}".`,
    );
  }
  return manifest;
}

export function runVelopackPack(options: VelopackPackPlanOptions): VelopackCommandPlan {
  const identity = resolveProductIdentity(options.enterprise);
  // On macOS, if caller passes the stage directory containing `<executableName>.app`, target the `.app`.
  let effectivePackDir = options.packDir;
  if (options.platform === PackagingPlatform.Darwin && !effectivePackDir.endsWith('.app')) {
    const nestedApp = path.join(effectivePackDir, `${identity.executableName}.app`);
    if (fs.existsSync(nestedApp)) {
      effectivePackDir = nestedApp;
    }
  }
  const effectiveOptions = { ...options, packDir: effectivePackDir };
  const plan = buildVelopackPackPlan(effectiveOptions);
  assertPackDirMatchesPlan(effectivePackDir, {
    packId: plan.packId,
    version: options.version,
    platform: options.platform,
  });
  fs.mkdirSync(options.outputDir, { recursive: true });
  console.log(`[VelopackPack] executing: ${plan.command} ${plan.args.join(' ')}`);
  const result = spawnSync(plan.command, plan.args, {
    cwd: options.projectRoot,
    stdio: 'inherit',
  });
  if (result.error) {
    throw new Error(
      `Failed to invoke "${plan.command}" (install with: dotnet tool install -g vpk): ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(`vpk pack failed with exit code ${result.status}`);
  }
  return plan;
}

function parseCliArgs(argv: string[]): VelopackPackPlanOptions {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as {
    version: string;
  };

  let platform: PackagingPlatform =
    process.platform === 'win32' ? PackagingPlatform.Win32 : PackagingPlatform.Darwin;
  let arch: PackagingArch = process.arch === 'arm64' ? PackagingArch.Arm64 : PackagingArch.X64;
  let edition: PackagingEdition = PackagingEdition.Lite;
  let releaseChannel: ReleaseChannel = ReleaseChannel.Stable;
  let enterprise = process.env.ZHIYUAN_ENTERPRISE_BUILD === '1';
  let packDir = '';
  let outputDir = '';
  let version = process.env.APP_BUILD_VERSION?.trim() || pkg.version;
  let buildMsi: boolean | undefined;
  let windowsSignTemplate = process.env.ZHIYUAN_WINDOWS_SIGN_TEMPLATE;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--platform' && argv[i + 1]) platform = argv[++i] as PackagingPlatform;
    else if (arg === '--arch' && argv[i + 1]) arch = argv[++i] as PackagingArch;
    else if (arg === '--edition' && argv[i + 1]) edition = argv[++i] as PackagingEdition;
    else if (arg === '--channel' && argv[i + 1]) releaseChannel = argv[++i] as ReleaseChannel;
    else if (arg === '--version' && argv[i + 1]) version = argv[++i];
    else if (arg === '--pack-dir' && argv[i + 1]) packDir = path.resolve(argv[++i]);
    else if (arg === '--out' && argv[i + 1]) outputDir = path.resolve(argv[++i]);
    else if (arg === '--sign-template' && argv[i + 1]) windowsSignTemplate = argv[++i];
    else if (arg === '--enterprise') enterprise = true;
    else if (arg === '--msi') buildMsi = true;
  }

  if (!packDir) {
    packDir = path.join(projectRoot, 'release', `electron-bundle-${platform}-${arch}-${edition}`);
  }
  if (!outputDir) {
    outputDir = path.join(
      projectRoot,
      'release',
      'velopack',
      resolveVelopackChannel({ platform, arch, edition, releaseChannel }),
    );
  }

  return {
    projectRoot,
    packDir,
    outputDir,
    version,
    platform,
    arch,
    edition,
    releaseChannel,
    enterprise,
    buildMsi,
    windowsSignTemplate,
    macSignAppIdentity: process.env.APPLE_SIGN_APP_IDENTITY,
    macSignInstallIdentity: process.env.APPLE_SIGN_INSTALL_IDENTITY,
    macNotaryProfile: process.env.APPLE_NOTARY_PROFILE,
  };
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  runVelopackPack(parseCliArgs(process.argv.slice(2)));
}
