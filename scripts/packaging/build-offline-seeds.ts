import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  OFFLINE_SEEDS_MANIFEST_FILE,
  OFFLINE_SEEDS_SCHEMA_VERSION,
  ToolchainKind,
  type OfflineSeedEntry,
  type OfflineSeedExternalSymlink,
  type OfflineSeedsManifest,
} from '../../src/main/toolchains/constants';
import { packDeterministicTarZst } from '../../src/main/toolchains/tarZst';

const TRANSIENT_DIRS = new Set([
  '.cache',
  '.git',
  '.github',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '__pycache__',
]);

const FORBIDDEN_BASENAME_RE =
  /^(?:\.env(?:\..+)?|\.connection|\.server\.(?:log|pid)|.*\.local\.json|.*\.map|(?:.*(?:^|[._-]))?tokens?\.json|modelscope\.tokens.*\.json)$/i;

export interface OfflineSeedSourceSpec {
  kind: ToolchainKind;
  sourceDir: string;
  archiveFile: string;
  version: string;
  entryExecutable?: string;
}

export interface BuildOfflineSeedsOptions {
  platform: 'win32' | 'darwin';
  arch: 'x64' | 'arm64';
  outputDir: string;
  sources: OfflineSeedSourceSpec[];
  compressionLevel?: number;
}

export function shouldExcludeFromSeed(relativePosixPath: string, entryName: string): boolean {
  const segments = relativePosixPath.split('/');
  if (segments.some(segment => TRANSIENT_DIRS.has(segment.toLowerCase()))) {
    return true;
  }
  return FORBIDDEN_BASENAME_RE.test(entryName);
}

/**
 * Resolve default source directories for a platform/edition build.
 * Missing optional runtimes (such as `llamacpp` in `lite` edition) are skipped unless required.
 */
export function resolveDefaultSeedSources(options: {
  projectRoot: string;
  platform: 'win32' | 'darwin';
  edition?: 'lite' | 'cpu' | 'cuda';
  version: string;
}): OfflineSeedSourceSpec[] {
  const isWin = options.platform === 'win32';
  const suffix = isWin ? 'win' : 'mac';
  const sources: OfflineSeedSourceSpec[] = [
    {
      kind: ToolchainKind.Python,
      sourceDir: path.join(options.projectRoot, 'resources', `python-${suffix}`),
      archiveFile: 'python-runtime.tar.zst',
      version: options.version,
      entryExecutable: isWin ? 'python.exe' : 'bin/python3',
    },
    {
      kind: ToolchainKind.Uv,
      sourceDir: path.join(options.projectRoot, 'resources', `uv-${suffix}`),
      archiveFile: 'uv-runtime.tar.zst',
      version: options.version,
      entryExecutable: isWin ? 'uv.exe' : 'uv',
    },
    {
      kind: ToolchainKind.SkillPython,
      sourceDir: path.join(options.projectRoot, 'resources', 'skill-python'),
      archiveFile: 'skill-python.tar.zst',
      version: options.version,
      entryExecutable: isWin ? 'layers/shared/Scripts/python.exe' : 'layers/shared/bin/python',
    },
  ];

  if (options.edition === 'cpu' || options.edition === 'cuda') {
    const vendorEditionDir = path.join(options.projectRoot, 'vendor', 'llamacpp', options.edition);
    const legacyBundledDir = path.join(options.projectRoot, 'resources', 'llamacpp-bundled');
    sources.push({
      kind: ToolchainKind.LlamaCpp,
      sourceDir: fs.existsSync(vendorEditionDir) ? vendorEditionDir : legacyBundledDir,
      archiveFile: `llamacpp-${options.edition}.tar.zst`,
      version: options.version,
      entryExecutable: 'manifest.json',
    });
  }

  return sources;
}

function toPosixPath(value: string): string {
  return value.replaceAll('\\', '/');
}

function isPathStrictlyWithinRoot(rootDir: string, candidatePath: string): boolean {
  const relative = path.relative(rootDir, candidatePath);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function areExternalSymlinksEqual(
  left: readonly OfflineSeedExternalSymlink[] | undefined,
  right: readonly OfflineSeedExternalSymlink[],
): boolean {
  const leftList = left ?? [];
  if (leftList.length !== right.length) return false;
  return leftList.every(
    (entry, index) =>
      entry.linkPath === right[index].linkPath &&
      entry.targetKind === right[index].targetKind &&
      entry.targetPath === right[index].targetPath,
  );
}

/**
 * Identify symlinks inside `realSourceRoot` whose resolved or canonical target escapes the seed
 * into a regular file owned by another declared sibling seed (e.g., POSIX venv `bin/python*` ->
 * `python-mac/bin/python3.14`). Dangling symlinks, directories, and targets outside all declared
 * sibling seeds are left unexcluded so `packDeterministicTarZst` still rejects them.
 */
async function collectExternalSymlinks(
  realSourceRoot: string,
  kind: ToolchainKind,
  siblingRoots: ReadonlyArray<{ kind: ToolchainKind; realRoot: string }>,
): Promise<OfflineSeedExternalSymlink[]> {
  const links: OfflineSeedExternalSymlink[] = [];

  const visit = async (dir: string, relPrefix: string): Promise<void> => {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (shouldExcludeFromSeed(rel, entry.name)) continue;

      const abs = path.join(dir, entry.name);
      const stat = await fsp.lstat(abs);
      if (stat.isDirectory()) {
        await visit(abs, rel);
        continue;
      }
      if (!stat.isSymbolicLink()) continue;

      const rawTarget = await fsp.readlink(abs);
      const resolvedTarget = path.resolve(path.dirname(abs), rawTarget);
      let realTarget: string;
      try {
        realTarget = await fsp.realpath(abs);
      } catch {
        continue;
      }
      if (
        isPathStrictlyWithinRoot(realSourceRoot, resolvedTarget) &&
        isPathStrictlyWithinRoot(realSourceRoot, realTarget)
      ) {
        continue;
      }

      const sibling = siblingRoots.find(
        candidate =>
          candidate.kind !== kind && isPathStrictlyWithinRoot(candidate.realRoot, realTarget),
      );
      if (!sibling) continue;

      const targetStat = await fsp.lstat(realTarget);
      if (!targetStat.isFile()) continue;

      const targetPath = toPosixPath(path.relative(sibling.realRoot, realTarget));
      if (shouldExcludeFromSeed(targetPath, path.posix.basename(targetPath))) continue;

      links.push({
        linkPath: rel,
        targetKind: sibling.kind,
        targetPath,
      });
    }
  };

  await visit(realSourceRoot, '');
  links.sort((left, right) =>
    left.linkPath < right.linkPath ? -1 : left.linkPath > right.linkPath ? 1 : 0,
  );
  return links;
}

async function computeSourceTreeFingerprint(
  sourceDir: string,
  externalSymlinks: readonly OfflineSeedExternalSymlink[],
): Promise<string> {
  const externalLinkPaths = new Set(externalSymlinks.map(link => link.linkPath));
  const hash = crypto.createHash('sha256');
  const walk = async (dir: string, relPrefix: string): Promise<void> => {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (shouldExcludeFromSeed(rel, entry.name) || externalLinkPaths.has(rel)) continue;
      const abs = path.join(dir, entry.name);
      const stat = await fsp.lstat(abs);
      if (stat.isDirectory()) {
        hash.update(`D:${rel}\n`);
        await walk(abs, rel);
      } else if (stat.isSymbolicLink()) {
        hash.update(`L:${rel}:${await fsp.readlink(abs)}\n`);
      } else if (stat.isFile()) {
        hash.update(`F:${rel}:${stat.size}:${stat.mode & 0o111 ? 1 : 0}\n`);
        for await (const chunk of fs.createReadStream(abs)) {
          hash.update(chunk as Buffer);
        }
      }
    }
  };
  await walk(sourceDir, '');
  for (const link of externalSymlinks) {
    hash.update(`E:${link.linkPath}:${link.targetKind}:${link.targetPath}\n`);
  }
  return hash.digest('hex');
}

interface SeedCacheRecord {
  sourceFingerprint: string;
  compressionLevel: number;
  dereferenceSymlinks: boolean;
  entry: OfflineSeedEntry;
}

async function tryReuseCachedSeed(
  archivePath: string,
  cachePath: string,
  fingerprint: string,
  compressionLevel: number,
  dereferenceSymlinks: boolean,
  externalSymlinks: readonly OfflineSeedExternalSymlink[],
): Promise<OfflineSeedEntry | null> {
  if (!fs.existsSync(archivePath) || !fs.existsSync(cachePath)) return null;
  try {
    const cached = JSON.parse(await fsp.readFile(cachePath, 'utf8')) as Partial<SeedCacheRecord>;
    if (
      cached.sourceFingerprint !== fingerprint ||
      cached.compressionLevel !== compressionLevel ||
      cached.dereferenceSymlinks !== dereferenceSymlinks ||
      !cached.entry ||
      !areExternalSymlinksEqual(cached.entry.externalSymlinks, externalSymlinks)
    ) {
      return null;
    }
    const stat = await fsp.stat(archivePath);
    if (stat.size !== cached.entry.archiveBytes) return null;
    return cached.entry;
  } catch {
    return null;
  }
}

/**
 * Pack every declared toolchain source directory into a reproducible `.tar.zst` archive and
 * write `manifest.json` inside `outputDir`. Unchanged sources reuse cached archives so
 * consecutive Velopack builds keep delta size at 0 bytes for untouched toolchains.
 */
export async function buildOfflineSeeds(
  options: BuildOfflineSeedsOptions,
): Promise<OfflineSeedsManifest> {
  await fsp.mkdir(options.outputDir, { recursive: true });
  const cacheDir = path.join(
    path.dirname(path.resolve(options.outputDir)),
    `.seed-cache-${options.platform}-${options.arch}`,
  );
  await fsp.mkdir(cacheDir, { recursive: true });

  const compressionLevel = options.compressionLevel ?? 6;
  const dereferenceSymlinks = options.platform === 'win32';
  const seeds: Partial<Record<ToolchainKind, OfflineSeedEntry>> = {};

  // Pre-validate and canonicalize all source roots upfront so cross-seed symlink resolution
  // works regardless of source declaration order and across macOS /var -> /private/var aliases.
  const siblingRoots: Array<{ kind: ToolchainKind; realRoot: string }> = [];
  const realRootByKind = new Map<ToolchainKind, string>();
  for (const spec of options.sources) {
    if (!fs.existsSync(spec.sourceDir) || !fs.statSync(spec.sourceDir).isDirectory()) {
      throw new Error(
        `Offline seed source directory missing for "${spec.kind}": ${spec.sourceDir}`,
      );
    }
    if (spec.entryExecutable) {
      const expectedExe = path.join(spec.sourceDir, ...spec.entryExecutable.split('/'));
      if (!fs.existsSync(expectedExe)) {
        throw new Error(
          `Offline seed source "${spec.kind}" is missing required executable: ${expectedExe}`,
        );
      }
    }
    const realRoot = await fsp.realpath(path.resolve(spec.sourceDir));
    realRootByKind.set(spec.kind, realRoot);
    siblingRoots.push({ kind: spec.kind, realRoot });
  }

  for (const spec of options.sources) {
    const realSourceRoot = realRootByKind.get(spec.kind)!;
    const externalSymlinks = dereferenceSymlinks
      ? []
      : await collectExternalSymlinks(realSourceRoot, spec.kind, siblingRoots);
    const externalLinkPaths = new Set(externalSymlinks.map(link => link.linkPath));

    const archivePath = path.join(options.outputDir, spec.archiveFile);
    const cachePath = path.join(cacheDir, `${spec.kind}.cache.json`);
    const fingerprint = await computeSourceTreeFingerprint(spec.sourceDir, externalSymlinks);
    const cached = await tryReuseCachedSeed(
      archivePath,
      cachePath,
      fingerprint,
      compressionLevel,
      dereferenceSymlinks,
      externalSymlinks,
    );

    if (cached) {
      seeds[spec.kind] = { ...cached, version: spec.version };
      console.log(
        `[OfflineSeeds] reused ${spec.archiveFile} (${(cached.archiveBytes / (1024 * 1024)).toFixed(1)} MB, sha256=${cached.sha256.slice(0, 12)})`,
      );
      continue;
    }

    const startedAt = Date.now();
    const packed = await packDeterministicTarZst(spec.sourceDir, archivePath, {
      compressionLevel,
      dereferenceSymlinks,
      exclude: (relPosix, entryName) =>
        shouldExcludeFromSeed(relPosix, entryName) || externalLinkPaths.has(relPosix),
    });
    const entry: OfflineSeedEntry = {
      kind: spec.kind,
      archiveFile: spec.archiveFile,
      sha256: packed.sha256,
      archiveBytes: packed.archiveBytes,
      unpackedBytes: packed.unpackedBytes,
      fileCount: packed.fileCount,
      version: spec.version,
      ...(spec.entryExecutable ? { entryExecutable: spec.entryExecutable } : {}),
      ...(externalSymlinks.length > 0 ? { externalSymlinks } : {}),
    };
    const cacheRecord: SeedCacheRecord = {
      sourceFingerprint: fingerprint,
      compressionLevel,
      dereferenceSymlinks,
      entry,
    };
    await fsp.writeFile(cachePath, `${JSON.stringify(cacheRecord, null, 2)}\n`, 'utf8');
    seeds[spec.kind] = entry;
    console.log(
      `[OfflineSeeds] packed ${spec.archiveFile} (${(entry.archiveBytes / (1024 * 1024)).toFixed(1)} MB, ${entry.fileCount} files, ${((Date.now() - startedAt) / 1000).toFixed(1)}s)`,
    );
  }

  const manifest: OfflineSeedsManifest = {
    schemaVersion: OFFLINE_SEEDS_SCHEMA_VERSION,
    platform: options.platform,
    arch: options.arch,
    seeds,
  };
  await fsp.writeFile(
    path.join(options.outputDir, OFFLINE_SEEDS_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );
  return manifest;
}

function parseCliArgs(argv: string[]): {
  platform: 'win32' | 'darwin';
  arch: 'x64' | 'arm64';
  edition: 'lite' | 'cpu' | 'cuda';
  outputDir: string;
} {
  let platform: 'win32' | 'darwin' = process.platform === 'win32' ? 'win32' : 'darwin';
  let arch: 'x64' | 'arm64' = process.arch === 'arm64' ? 'arm64' : 'x64';
  let edition: 'lite' | 'cpu' | 'cuda' =
    (process.env.ZHIYUAN_UPDATE_VARIANT?.trim().toLowerCase() as 'lite' | 'cpu' | 'cuda') || 'lite';
  let outputDir = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--platform' && argv[i + 1]) {
      const value = argv[++i];
      if (value !== 'win32' && value !== 'darwin')
        throw new Error(`Unsupported platform: ${value}`);
      platform = value;
    } else if (arg === '--arch' && argv[i + 1]) {
      const value = argv[++i];
      if (value !== 'x64' && value !== 'arm64') throw new Error(`Unsupported arch: ${value}`);
      arch = value;
    } else if (arg === '--edition' && argv[i + 1]) {
      const value = argv[++i];
      if (value !== 'lite' && value !== 'cpu' && value !== 'cuda') {
        throw new Error(`Unsupported edition: ${value}`);
      }
      edition = value;
    } else if (arg === '--out' && argv[i + 1]) {
      outputDir = path.resolve(argv[++i]);
    }
  }

  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  if (!outputDir) {
    outputDir = path.join(projectRoot, 'release', `offline-seeds-${platform}-${arch}-${edition}`);
  }
  return { platform, arch, edition, outputDir };
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as {
    version: string;
  };
  const cli = parseCliArgs(process.argv.slice(2));
  const sources = resolveDefaultSeedSources({
    projectRoot,
    platform: cli.platform,
    edition: cli.edition,
    version: pkg.version,
  });
  await buildOfflineSeeds({
    platform: cli.platform,
    arch: cli.arch,
    outputDir: cli.outputDir,
    sources,
  });
}
