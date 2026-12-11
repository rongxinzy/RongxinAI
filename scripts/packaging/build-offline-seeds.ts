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

async function computeSourceTreeFingerprint(sourceDir: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const walk = async (dir: string, relPrefix: string): Promise<void> => {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (shouldExcludeFromSeed(rel, entry.name)) continue;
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
): Promise<OfflineSeedEntry | null> {
  if (!fs.existsSync(archivePath) || !fs.existsSync(cachePath)) return null;
  try {
    const cached = JSON.parse(await fsp.readFile(cachePath, 'utf8')) as Partial<SeedCacheRecord>;
    if (
      cached.sourceFingerprint !== fingerprint ||
      cached.compressionLevel !== compressionLevel ||
      cached.dereferenceSymlinks !== dereferenceSymlinks ||
      !cached.entry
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

    const archivePath = path.join(options.outputDir, spec.archiveFile);
    const cachePath = path.join(cacheDir, `${spec.kind}.cache.json`);
    const fingerprint = await computeSourceTreeFingerprint(spec.sourceDir);
    const cached = await tryReuseCachedSeed(
      archivePath,
      cachePath,
      fingerprint,
      compressionLevel,
      dereferenceSymlinks,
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
      exclude: shouldExcludeFromSeed,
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
