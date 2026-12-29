import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

import { ELECTRON_RUNTIME_DEPENDENCIES } from '../electron-runtime-dependencies.mjs';
import { OFFLINE_SEEDS_DIR_NAME } from '../../src/main/toolchains/constants';
import {
  PackagingArch,
  PackagingEdition,
  PackagingPlatform,
  resolveMainExecutableFileName,
  resolveProductIdentity,
  WINDOWS_COMPANY_NAME,
  type ProductIdentity,
} from './product-identity';

export const APP_MANIFEST_FILE_NAME = 'app-manifest.json';
export const APP_MANIFEST_SCHEMA_VERSION = 1;

const EXCLUDED_DIR_NAMES = new Set([
  '.cache',
  '.git',
  '.github',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.venv',
  '__pycache__',
  '__tests__',
  'test',
  'tests',
]);

const FORBIDDEN_BASENAME_RE =
  /^(?:\.env(?:\..+)?|\.connection|\.server\.(?:log|pid)|.*\.local\.json|.*\.map|.*\.d\.[cm]?ts|.*\.test\.[jt]sx?|.*\.spec\.[jt]sx?|(?:.*(?:^|[._-]))?tokens?\.json|modelscope\.tokens.*\.json)$/i;

const VELOPACK_NATIVE_FILENAME_FOR_TARGET: Record<string, string> = {
  'win32-x64': 'velopack_nodeffi_win_x64_msvc.node',
  'win32-arm64': 'velopack_nodeffi_win_arm64_msvc.node',
  'darwin-x64': 'velopack_nodeffi_osx.node',
  'darwin-arm64': 'velopack_nodeffi_osx.node',
};

export interface L1ResourceMapping {
  from: string;
  to: string;
  required: boolean;
  excludeRelativePrefixes?: string[];
}

const PINNED_ELECTRON_LOCALES = new Set([
  'en-US',
  'zh-CN',
  'zh-TW',
  'ja',
  'ko',
  'fr',
  'es',
  'es-419',
]);

export interface BuildAppDirOptions {
  projectRoot: string;
  outputDir: string;
  platform: PackagingPlatform;
  arch: PackagingArch;
  edition: PackagingEdition;
  enterprise: boolean;
  /** Optional SemVer override (defaults to `APP_BUILD_VERSION` or root `package.json#version`). */
  version?: string;
  offlineSeedsDir?: string;
  /** Assemble the real Electron runtime binary (`ZhiYuan.exe` / `ZhiYuan.app`) into `outputDir`. */
  withElectron?: boolean;
  /** Override runtime dependency allowlist (defaults to ELECTRON_RUNTIME_DEPENDENCIES + velopack). */
  runtimeDependencies?: string[];
  /** Custom resource mappings override (primarily for tests). */
  resourceMappings?: L1ResourceMapping[];
}

export interface StagedAppManifest {
  schemaVersion: number;
  packId: string;
  appId: string;
  version: string;
  executableName: string;
  displayName: string;
  platform: PackagingPlatform;
  arch: PackagingArch;
  edition: PackagingEdition;
  enterprise: boolean;
  runtimeDependencies: string[];
  appFileCount: number;
  resourcesFileCount: number;
  appTreeSha256: string;
}

export function shouldExcludeFromL1(relativePosixPath: string, entryName: string): boolean {
  const segments = relativePosixPath.split('/');
  if (segments.some(segment => EXCLUDED_DIR_NAMES.has(segment.toLowerCase()))) {
    return true;
  }
  return FORBIDDEN_BASENAME_RE.test(entryName);
}

export function resolveDefaultResourceMappings(options: {
  projectRoot: string;
  platform: PackagingPlatform;
  enterprise: boolean;
  offlineSeedsDir?: string;
}): L1ResourceMapping[] {
  const isWin = options.platform === PackagingPlatform.Win32;
  const mappings: L1ResourceMapping[] = [
    {
      from: path.join(options.projectRoot, 'SKILLs'),
      to: 'SKILLs',
      required: true,
    },
    {
      from: path.join(options.projectRoot, 'MCPs'),
      to: 'MCPs',
      required: true,
      excludeRelativePrefixes: ['feishu/runtime'],
    },
    {
      from: path.join(options.projectRoot, 'vendor', 'channel-runtime', 'current'),
      to: 'channel-runtime',
      required: false,
    },
    {
      from: path.join(options.projectRoot, 'vendor', 'engram-runtime', 'current'),
      to: 'memory',
      required: false,
    },
    {
      from: path.join(options.projectRoot, 'resources', 'model-catalog.sqlite'),
      to: 'model-catalog.sqlite',
      required: false,
    },
    {
      from: path.join(options.projectRoot, 'build', 'icons', 'win', 'icon.ico'),
      to: path.join('app-icons', 'icon.ico'),
      required: false,
    },
    {
      from: path.join(options.projectRoot, 'build', 'icons', 'png', '256x256.png'),
      to: path.join('app-icons', 'icon.png'),
      required: false,
    },
    {
      from: path.join(options.projectRoot, 'resources', 'tray'),
      to: 'tray',
      required: false,
    },
    {
      from: path.join(options.projectRoot, 'resources', 'ocr'),
      to: 'ocr',
      required: false,
    },
    {
      from: path.join(options.projectRoot, 'resources', 'magpie'),
      to: 'magpie',
      required: false,
    },
  ];

  if (isWin) {
    mappings.push({
      from: path.join(options.projectRoot, 'resources', 'python-runtime', 'job-runner.exe'),
      to: path.join('python-runtime', 'job-runner.exe'),
      required: false,
    });
  }

  if (options.offlineSeedsDir) {
    mappings.push({
      from: options.offlineSeedsDir,
      to: OFFLINE_SEEDS_DIR_NAME,
      required: true,
    });
  }

  if (options.enterprise) {
    mappings.push({
      from: path.join(options.projectRoot, 'resources', 'zhiyuan-enterprise'),
      to: 'zhiyuan-enterprise',
      required: true,
    });
  }

  return mappings;
}

async function copyFilteredTree(
  srcPath: string,
  destPath: string,
  options: {
    excludeRelativePrefixes?: string[];
    filter?: (relPosix: string, entryName: string) => boolean;
  } = {},
): Promise<number> {
  const stat = await fsp.lstat(srcPath);
  if (stat.isFile()) {
    await fsp.mkdir(path.dirname(destPath), { recursive: true });
    await fsp.copyFile(srcPath, destPath);
    return 1;
  }
  if (!stat.isDirectory()) return 0;

  let count = 0;
  const prefixes = (options.excludeRelativePrefixes ?? []).map(prefix =>
    prefix.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase(),
  );

  const visit = async (
    currentSrc: string,
    currentDest: string,
    relPrefix: string,
  ): Promise<void> => {
    await fsp.mkdir(currentDest, { recursive: true });
    const entries = await fsp.readdir(currentSrc, { withFileTypes: true });
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

    for (const entry of entries) {
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const lowerRel = relPosix.toLowerCase();
      if (prefixes.some(prefix => lowerRel === prefix || lowerRel.startsWith(`${prefix}/`))) {
        continue;
      }
      if (shouldExcludeFromL1(relPosix, entry.name)) {
        continue;
      }
      if (options.filter && !options.filter(relPosix, entry.name)) {
        continue;
      }

      const nextSrc = path.join(currentSrc, entry.name);
      const nextDest = path.join(currentDest, entry.name);
      const entryStat = await fsp.lstat(nextSrc);
      if (entryStat.isDirectory()) {
        await visit(nextSrc, nextDest, relPosix);
      } else if (entryStat.isSymbolicLink()) {
        if (process.platform === 'win32') {
          const realTarget = await fsp.realpath(nextSrc);
          const realStat = await fsp.stat(realTarget);
          if (realStat.isDirectory()) {
            await visit(realTarget, nextDest, relPosix);
          } else if (realStat.isFile()) {
            await fsp.copyFile(realTarget, nextDest);
            count += 1;
          }
        } else {
          const target = await fsp.readlink(nextSrc);
          await fsp.symlink(target, nextDest);
        }
      } else if (entryStat.isFile()) {
        await fsp.copyFile(nextSrc, nextDest);
        count += 1;
      }
    }
  };

  await visit(srcPath, destPath, '');
  return count;
}

/**
 * Collect the transitive production dependency graph starting from `roots` using the workspace's
 * hoisted `node_modules`. Only these packages are staged into L1 `app/node_modules`, preventing
 * renderer/dev dependencies from ever entering the packaged app.
 */
function resolveTransitiveRuntimePackages(
  projectNodeModules: string,
  roots: string[],
): Map<string, string> {
  const visited = new Map<string, string>();
  const queue = [...roots];

  while (queue.length > 0) {
    const pkgName = queue.shift();
    if (!pkgName || visited.has(pkgName)) continue;
    const pkgDir = path.join(projectNodeModules, ...pkgName.split('/'));
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) continue;

    visited.set(pkgName, pkgDir);
    const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    for (const dep of Object.keys(pkgJson.dependencies ?? {})) {
      if (!visited.has(dep)) queue.push(dep);
    }
    for (const optDep of Object.keys(pkgJson.optionalDependencies ?? {})) {
      const optPath = path.join(projectNodeModules, ...optDep.split('/'), 'package.json');
      if (!visited.has(optDep) && fs.existsSync(optPath)) {
        queue.push(optDep);
      }
    }
  }

  return visited;
}

async function computeDirectoryTreeSha256(
  rootDir: string,
): Promise<{ sha256: string; files: number }> {
  const hash = crypto.createHash('sha256');
  let files = 0;

  const visit = async (dir: string, relPrefix: string): Promise<void> => {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      const stat = await fsp.lstat(abs);
      if (stat.isDirectory()) {
        await visit(abs, rel);
      } else if (stat.isFile()) {
        files += 1;
        hash.update(`F:${rel}:${stat.size}\n`);
        for await (const chunk of fs.createReadStream(abs)) {
          hash.update(chunk as Buffer);
        }
      }
    }
  };

  if (fs.existsSync(rootDir)) {
    await visit(rootDir, '');
  }
  return { sha256: hash.digest('hex'), files };
}

async function brandWindowsExecutable(
  executable: string,
  iconPath: string,
  identity: ProductIdentity,
  version: string,
): Promise<void> {
  // Velopack creates and refreshes desktop shortcuts with mainExe,0. Edit only the unsigned staging copy.
  const images = Data.IconFile.from(await fsp.readFile(iconPath)).icons.map(item => item.data);
  const exe = NtExecutable.from(await fsp.readFile(executable));
  const resources = NtExecutableResource.from(exe);
  const { entries } = resources;
  const [group] = Resource.IconGroupEntry.fromEntries(entries);
  const [info] = Resource.VersionInfo.fromEntries(entries);
  if (!images.length || !group || !info?.getAllLanguagesForStringValues().length) {
    throw new Error('Missing Windows icon or executable version resources');
  }
  Resource.IconGroupEntry.replaceIconsForResource(entries, group.id, group.lang, images);
  const numericVersion = version.replace(/-(?:build|acceptance)\.(\d+).*$/, '.$1').split(/[-+]/)[0];
  info.setFileVersion(numericVersion);
  info.setProductVersion(numericVersion);
  for (const language of info.getAllLanguagesForStringValues()) {
    info.setStringValues(language, {
      CompanyName: WINDOWS_COMPANY_NAME,
      ProductName: identity.displayName,
      FileDescription: identity.displayName,
      InternalName: identity.executableName,
      OriginalFilename: path.basename(executable),
      ProductVersion: version,
      FileVersion: version,
    });
  }
  info.outputToResourceEntries(entries);
  resources.outputResource(exe);
  await fsp.writeFile(executable, Buffer.from(exe.generate()));
}

async function assembleElectronRuntime(options: {
  projectRoot: string;
  outputDir: string;
  platform: PackagingPlatform;
  identity: ProductIdentity;
  version: string;
}): Promise<{ resourcesDir: string; bundleRoot: string }> {
  const electronDist = path.join(options.projectRoot, 'node_modules', 'electron', 'dist');
  if (!fs.existsSync(electronDist)) {
    throw new Error(
      `Electron runtime binary missing at ${electronDist}. Run "node node_modules/electron/install.js" before packaging.`,
    );
  }

  if (options.platform === PackagingPlatform.Win32) {
    await fsp.cp(electronDist, options.outputDir, { recursive: true, force: true });
    const defaultExe = path.join(options.outputDir, 'electron.exe');
    const targetExe = path.join(
      options.outputDir,
      resolveMainExecutableFileName(options.identity, options.platform),
    );
    if (!fs.existsSync(defaultExe)) {
      throw new Error(`Expected electron.exe inside ${electronDist} for Windows packaging.`);
    }
    await fsp.rename(defaultExe, targetExe);
    await brandWindowsExecutable(
      targetExe,
      path.join(options.projectRoot, 'build', 'icons', 'win', 'icon.ico'),
      options.identity,
      options.version,
    );

    // Prune Chromium locales to the 8 pinned languages.
    const localesDir = path.join(options.outputDir, 'locales');
    if (fs.existsSync(localesDir)) {
      for (const file of await fsp.readdir(localesDir)) {
        const locale = file.replace(/\.pak$/i, '');
        if (!PINNED_ELECTRON_LOCALES.has(locale)) {
          await fsp.rm(path.join(localesDir, file), { force: true });
        }
      }
    }

    const resourcesDir = path.join(options.outputDir, 'resources');
    await fsp.rm(path.join(resourcesDir, 'default_app.asar'), { force: true });
    return { resourcesDir, bundleRoot: options.outputDir };
  }

  const srcApp = path.join(electronDist, 'Electron.app');
  if (!fs.existsSync(srcApp)) {
    throw new Error(`Expected Electron.app inside ${electronDist} for macOS packaging.`);
  }
  const destApp = path.join(options.outputDir, `${options.identity.executableName}.app`);
  await fsp.cp(srcApp, destApp, { recursive: true, force: true, verbatimSymlinks: true });

  const oldBin = path.join(destApp, 'Contents', 'MacOS', 'Electron');
  const newBin = path.join(destApp, 'Contents', 'MacOS', options.identity.executableName);
  if (fs.existsSync(oldBin)) {
    await fsp.rename(oldBin, newBin);
  }

  const plistPath = path.join(destApp, 'Contents', 'Info.plist');
  if (fs.existsSync(plistPath)) {
    let plist = await fsp.readFile(plistPath, 'utf8');
    const replaceKey = (key: string, value: string): void => {
      const re = new RegExp(`(<key>${key}</key>\\s*<string>)([^<]*)(</string>)`);
      plist = plist.replace(re, `$1${value}$3`);
    };
    replaceKey('CFBundleExecutable', options.identity.executableName);
    replaceKey('CFBundleIdentifier', options.identity.appId);
    replaceKey('CFBundleName', options.identity.displayName);
    replaceKey('CFBundleDisplayName', options.identity.displayName);
    replaceKey('CFBundleShortVersionString', options.version);
    replaceKey('CFBundleVersion', options.version);
    await fsp.writeFile(plistPath, plist, 'utf8');
  }

  const resourcesDir = path.join(destApp, 'Contents', 'Resources');
  await fsp.rm(path.join(resourcesDir, 'default_app.asar'), { force: true });
  return { resourcesDir, bundleRoot: destApp };
}

/**
 * Assemble a clean, Two-`package.json` L1 directory matching real Electron layout:
 *   - Windows: `<outputDir>/resources/app/` + `<outputDir>/resources/` (+ `ZhiYuan.exe` when `withElectron`)
 *   - macOS:   `<outputDir>/ZhiYuan.app/Contents/Resources/app/` (or `<outputDir>/resources/app/` without Electron)
 */
export async function buildAppDir(options: BuildAppDirOptions): Promise<StagedAppManifest> {
  const rootPkg = JSON.parse(
    await fsp.readFile(path.join(options.projectRoot, 'package.json'), 'utf8'),
  ) as {
    name: string;
    version: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  const identity: ProductIdentity = resolveProductIdentity(options.enterprise);
  const resolvedVersion =
    options.version?.trim() || process.env.APP_BUILD_VERSION?.trim() || rootPkg.version;

  await fsp.rm(options.outputDir, { recursive: true, force: true });
  await fsp.mkdir(options.outputDir, { recursive: true });

  let resourcesDir = path.join(options.outputDir, 'resources');
  if (options.withElectron) {
    const assembled = await assembleElectronRuntime({
      projectRoot: options.projectRoot,
      outputDir: options.outputDir,
      platform: options.platform,
      identity,
      version: resolvedVersion,
    });
    resourcesDir = assembled.resourcesDir;
  }

  const appDir = path.join(resourcesDir, 'app');
  await fsp.mkdir(appDir, { recursive: true });
  await fsp.mkdir(resourcesDir, { recursive: true });

  // 1. Copy compiled renderer (`dist`) and main (`dist-electron`) bundles.
  const requiredBundles = ['dist', 'dist-electron'];
  for (const dirName of requiredBundles) {
    const src = path.join(options.projectRoot, dirName);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing built bundle directory "${dirName}": run bun run build first.`);
    }
    await copyFilteredTree(src, path.join(appDir, dirName));
  }

  const systemPromptSrc = path.join(options.projectRoot, 'resources', 'SYSTEM_PROMPT.md');
  if (fs.existsSync(systemPromptSrc)) {
    await copyFilteredTree(systemPromptSrc, path.join(appDir, 'resources', 'SYSTEM_PROMPT.md'));
  }

  // 2. Write minimal Two-`package.json` declaring ONLY true external runtime/native dependencies.
  const runtimeDepsList = options.runtimeDependencies ?? [
    ...ELECTRON_RUNTIME_DEPENDENCIES,
    'velopack',
  ];
  const stagedDependencies: Record<string, string> = {};
  for (const depName of [...new Set(runtimeDepsList)].sort()) {
    const version = rootPkg.dependencies?.[depName] ?? rootPkg.devDependencies?.[depName];
    if (version) {
      stagedDependencies[depName] = version;
    }
  }

  const minimalPkg = {
    name: identity.enterprise ? 'zhiyuan-agent-enterprise' : rootPkg.name,
    productName: identity.displayName,
    version: resolvedVersion,
    main: 'dist-electron/main.js',
    private: true,
    zhiyuanUpdateVariant: options.edition,
    zhiyuanPackaging: {
      schemaVersion: APP_MANIFEST_SCHEMA_VERSION,
      packId: identity.packId,
      edition: options.edition,
      enterprise: identity.enterprise,
    },
    dependencies: stagedDependencies,
  };
  await fsp.writeFile(
    path.join(appDir, 'package.json'),
    `${JSON.stringify(minimalPkg, null, 2)}\n`,
    'utf8',
  );

  // 3. Stage pruned runtime node_modules (trimming non-target Velopack `.node` binaries).
  const projectNodeModules = path.join(options.projectRoot, 'node_modules');
  const transitivePackages = resolveTransitiveRuntimePackages(
    projectNodeModules,
    Object.keys(stagedDependencies),
  );
  const keepVelopackNative =
    VELOPACK_NATIVE_FILENAME_FOR_TARGET[`${options.platform}-${options.arch}`];
  const targetPlatformArch = `${options.platform}-${options.arch}`;

  for (const [pkgName, pkgSrcDir] of transitivePackages.entries()) {
    const destPkgDir = path.join(appDir, 'node_modules', ...pkgName.split('/'));
    await copyFilteredTree(pkgSrcDir, destPkgDir, {
      filter: (relPosix, entryName) => {
        if (
          pkgName === 'velopack' &&
          relPosix.startsWith('lib/native/') &&
          entryName.endsWith('.node') &&
          keepVelopackNative
        ) {
          return entryName === keepVelopackNative;
        }
        if (
          pkgName === 'better-sqlite3' &&
          relPosix.startsWith('prebuilds/') &&
          entryName.endsWith('.node')
        ) {
          return relPosix === `prebuilds/${targetPlatformArch}.node`;
        }
        if (pkgName === 'node-pty' && relPosix.startsWith('prebuilds/')) {
          const targetPrebuild = `prebuilds/${targetPlatformArch}`;
          return relPosix === targetPrebuild || relPosix.startsWith(`${targetPrebuild}/`);
        }
        return true;
      },
    });
  }

  // 4. Stage L1 resources identically across Windows and macOS.
  const mappings =
    options.resourceMappings ??
    resolveDefaultResourceMappings({
      projectRoot: options.projectRoot,
      platform: options.platform,
      enterprise: options.enterprise,
      offlineSeedsDir: options.offlineSeedsDir,
    });

  let resourcesFileCount = 0;
  for (const mapping of mappings) {
    if (!fs.existsSync(mapping.from)) {
      if (mapping.required) {
        throw new Error(`Required L1 resource missing: ${mapping.from} (-> ${mapping.to})`);
      }
      continue;
    }
    resourcesFileCount += await copyFilteredTree(
      mapping.from,
      path.join(resourcesDir, mapping.to),
      { excludeRelativePrefixes: mapping.excludeRelativePrefixes },
    );
  }

  // 5. Generate authoritative `app-manifest.json` (replacing brittle business-file sentinels).
  const appTree = await computeDirectoryTreeSha256(appDir);
  const manifest: StagedAppManifest = {
    schemaVersion: APP_MANIFEST_SCHEMA_VERSION,
    packId: identity.packId,
    appId: identity.appId,
    version: resolvedVersion,
    executableName: resolveMainExecutableFileName(identity, options.platform),
    displayName: identity.displayName,
    platform: options.platform,
    arch: options.arch,
    edition: options.edition,
    enterprise: identity.enterprise,
    runtimeDependencies: Object.keys(stagedDependencies).sort(),
    appFileCount: appTree.files,
    resourcesFileCount,
    appTreeSha256: appTree.sha256,
  };
  await fsp.writeFile(
    path.join(resourcesDir, APP_MANIFEST_FILE_NAME),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );

  console.log(
    `[BuildAppDir] staged ${identity.packId} v${resolvedVersion} (${options.platform}-${options.arch}-${options.edition}): ${appTree.files} app files, ${resourcesFileCount} resource files`,
  );
  return manifest;
}

function parseCliArgs(argv: string[]): BuildAppDirOptions {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  let platform: PackagingPlatform =
    process.platform === 'win32' ? PackagingPlatform.Win32 : PackagingPlatform.Darwin;
  let arch: PackagingArch = process.arch === 'arm64' ? PackagingArch.Arm64 : PackagingArch.X64;
  let edition: PackagingEdition = PackagingEdition.Lite;
  let enterprise = process.env.ZHIYUAN_ENTERPRISE_BUILD === '1';
  let withElectron = false;
  let outputDir = '';
  let offlineSeedsDir: string | undefined;
  let version: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--platform' && argv[i + 1]) {
      platform = argv[++i] as PackagingPlatform;
    } else if (arg === '--arch' && argv[i + 1]) {
      arch = argv[++i] as PackagingArch;
    } else if (arg === '--edition' && argv[i + 1]) {
      edition = argv[++i] as PackagingEdition;
    } else if (arg === '--version' && argv[i + 1]) {
      version = argv[++i];
    } else if (arg === '--enterprise') {
      enterprise = true;
    } else if (arg === '--with-electron') {
      withElectron = true;
    } else if (arg === '--seeds-dir' && argv[i + 1]) {
      offlineSeedsDir = path.resolve(argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      outputDir = path.resolve(argv[++i]);
    }
  }

  if (!outputDir) {
    outputDir = path.join(projectRoot, 'release', `app-stage-${platform}-${arch}-${edition}`);
  }
  return {
    projectRoot,
    outputDir,
    platform,
    arch,
    edition,
    enterprise,
    version,
    withElectron,
    offlineSeedsDir,
  };
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  await buildAppDir(parseCliArgs(process.argv.slice(2)));
}
