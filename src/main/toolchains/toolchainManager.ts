import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import {
  ALL_TOOLCHAIN_KINDS,
  OFFLINE_SEEDS_MANIFEST_FILE,
  OFFLINE_SEEDS_SCHEMA_VERSION,
  TOOLCHAIN_HASH_PREFIX_LENGTH,
  TOOLCHAIN_READY_MARKER_FILE,
  ToolchainKind,
  ToolchainStatus,
  type OfflineSeedEntry,
  type OfflineSeedExternalSymlink,
  type OfflineSeedsManifest,
  type ToolchainEntryState,
  type ToolchainManagerSnapshot,
  type ToolchainReadyMarker,
} from './constants';
import { extractTarZstSafely } from './tarZst';
import { renameWithRetry, rmWithRetry } from '../libs/win32FsRetry';
import {
  resolveDefaultToolchainsRoot,
  resolveOfflineSeedsDir,
  resolveToolchainsRoot,
} from '../paths/appPaths';

export interface ToolchainManagerOptions {
  seedsDir?: string;
  defaultRootDir?: string;
  customRootDir?: string | null;
  isEnterprise?: boolean;
  onPersistRootDir?: (nextRootDir: string | null) => void;
}

type SnapshotListener = (snapshot: ToolchainManagerSnapshot) => void;

const STAGING_PREFIX = '.staging-';
const TOOLCHAINS_LOCATION_POINTER_FILE = 'toolchains-location.json';

function isToolchainKind(value: string): value is ToolchainKind {
  return (ALL_TOOLCHAIN_KINDS as readonly string[]).includes(value);
}

export function isManagedToolchainEntryName(entryName: string): boolean {
  return (
    entryName.startsWith(STAGING_PREFIX) ||
    ALL_TOOLCHAIN_KINDS.some(kind => entryName.startsWith(`${kind}-`))
  );
}

function pathsOverlap(a: string, b: string): boolean {
  const resA = path.resolve(a);
  const resB = path.resolve(b);
  const relAB = path.relative(resA, resB);
  const relBA = path.relative(resB, resA);
  return (
    relAB === '' ||
    (!relAB.startsWith('..') && !path.isAbsolute(relAB)) ||
    (!relBA.startsWith('..') && !path.isAbsolute(relBA))
  );
}

function isSafeRelativePosixPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (
    value.includes('\0') ||
    value.includes('\\') ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    /^[a-zA-Z]:/.test(value)
  ) {
    return false;
  }
  return value
    .split('/')
    .every(segment => segment.length > 0 && segment !== '.' && segment !== '..');
}

function isValidExternalSymlinks(
  value: unknown,
  ownerKind: ToolchainKind,
): value is OfflineSeedExternalSymlink[] {
  if (!Array.isArray(value)) return false;
  const seenLinkPaths = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') return false;
    const link = item as Record<string, unknown>;
    if (
      !isSafeRelativePosixPath(link.linkPath) ||
      link.linkPath === TOOLCHAIN_READY_MARKER_FILE ||
      typeof link.targetKind !== 'string' ||
      !isToolchainKind(link.targetKind) ||
      link.targetKind === ownerKind ||
      !isSafeRelativePosixPath(link.targetPath) ||
      seenLinkPaths.has(link.linkPath)
    ) {
      return false;
    }
    seenLinkPaths.add(link.linkPath);
  }
  return true;
}

function isOfflineSeedEntry(value: unknown): value is OfflineSeedEntry {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (
    !(
      typeof record.kind === 'string' &&
      isToolchainKind(record.kind) &&
      typeof record.archiveFile === 'string' &&
      record.archiveFile.length > 0 &&
      typeof record.sha256 === 'string' &&
      /^[a-f0-9]{64}$/i.test(record.sha256) &&
      typeof record.version === 'string'
    )
  ) {
    return false;
  }
  if (
    record.externalSymlinks !== undefined &&
    !isValidExternalSymlinks(record.externalSymlinks, record.kind)
  ) {
    return false;
  }
  return true;
}

function parseOfflineSeedsManifest(raw: string): OfflineSeedsManifest | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    if (record.schemaVersion !== OFFLINE_SEEDS_SCHEMA_VERSION) return null;
    if (typeof record.platform !== 'string' || typeof record.arch !== 'string') return null;
    if (!record.seeds || typeof record.seeds !== 'object') return null;
    const rawSeeds = record.seeds as Record<string, unknown>;
    const seeds: Partial<Record<ToolchainKind, OfflineSeedEntry>> = {};
    for (const [key, entry] of Object.entries(rawSeeds)) {
      if (!isToolchainKind(key) || !isOfflineSeedEntry(entry) || entry.kind !== key) {
        continue;
      }
      seeds[key] = entry;
    }
    return {
      schemaVersion: record.schemaVersion,
      platform: record.platform,
      arch: record.arch,
      seeds,
    };
  } catch {
    return null;
  }
}

export function toolchainDirectoryName(kind: ToolchainKind, sha256: string): string {
  return `${kind}-${sha256.toLowerCase().slice(0, TOOLCHAIN_HASH_PREFIX_LENGTH)}`;
}

const PYVENV_HOME_LINE_RE = /^home\s*=[^\r\n]*/m;
const PYVENV_HOME_VALUE_RE = /^home\s*=\s*([^\r\n]*)/m;

function expectedExternalSymlinkTarget(
  seed: OfflineSeedEntry,
  link: OfflineSeedExternalSymlink,
  depSeed: OfflineSeedEntry,
): string {
  const seedDirName = toolchainDirectoryName(seed.kind, seed.sha256);
  const depDirName = toolchainDirectoryName(depSeed.kind, depSeed.sha256);
  return path.posix.relative(
    path.posix.dirname(`${seedDirName}/${link.linkPath}`),
    `${depDirName}/${link.targetPath}`,
  );
}

function inferVenvRootRelPath(linkPath: string): string | null {
  const match = /^(?:(.+)\/)?bin\/[^/]+$/.exec(linkPath);
  if (!match) return null;
  return match[1] ?? '';
}

function assertPathStrictlyWithin(rootDir: string, candidatePath: string): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Toolchain path escapes root: ${candidatePath}`);
  }
}

async function assertNoSymlinkAncestors(realRoot: string, targetPath: string): Promise<void> {
  const resolved = path.resolve(targetPath);
  const relative = path.relative(realRoot, resolved);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Toolchain path escapes root: ${targetPath}`);
  }
  const parts = relative.split(path.sep).filter(Boolean);
  let cursor = realRoot;
  for (let i = 0; i < parts.length - 1; i += 1) {
    cursor = path.join(cursor, parts[i]);
    try {
      const stat = await fsp.lstat(cursor);
      if (stat.isSymbolicLink()) {
        throw new Error(`Toolchain path traverses symlink ancestor: ${cursor}`);
      }
      if (!stat.isDirectory()) {
        throw new Error(`Toolchain path parent is not a directory: ${cursor}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }
}

function assertDependencyGraphValid(
  startKind: ToolchainKind,
  manifest: OfflineSeedsManifest,
): void {
  const visiting = new Set<ToolchainKind>();
  const visited = new Set<ToolchainKind>();
  const visit = (kind: ToolchainKind): void => {
    if (visited.has(kind)) return;
    if (visiting.has(kind)) {
      throw new Error(`Cyclic toolchain seed dependency detected involving "${kind}"`);
    }
    const seed = manifest.seeds[kind];
    if (!seed) {
      throw new Error(`Missing required sibling toolchain seed "${kind}"`);
    }
    visiting.add(kind);
    for (const link of seed.externalSymlinks ?? []) {
      if (!manifest.seeds[link.targetKind]) {
        throw new Error(`Toolchain "${kind}" requires missing sibling seed "${link.targetKind}"`);
      }
      visit(link.targetKind);
    }
    visiting.delete(kind);
    visited.add(kind);
  };
  visit(startKind);
}

/**
 * Reconstruct controlled cross-seed symlinks inside `stagingDir` pointing to already-unpacked
 * sibling L2 toolchains, and rewrite `pyvenv.cfg` `home` to the actual L2 Python bin directory.
 */
async function hydrateExternalSymlinks(
  stagingDir: string,
  rootDir: string,
  seed: OfflineSeedEntry,
  manifest: OfflineSeedsManifest,
): Promise<void> {
  const links = seed.externalSymlinks;
  if (!links?.length) return;

  const resolvedRootDir = path.resolve(rootDir);
  const realStagingDir = await fsp.realpath(stagingDir);
  const venvHomes = new Map<string, string>();

  for (const link of links) {
    const depSeed = manifest.seeds[link.targetKind];
    if (!depSeed) {
      throw new Error(
        `Toolchain "${seed.kind}" requires missing sibling seed "${link.targetKind}"`,
      );
    }
    const depDir = path.join(resolvedRootDir, toolchainDirectoryName(depSeed.kind, depSeed.sha256));
    const realDepDir = await fsp.realpath(depDir);
    const targetAbs = path.join(depDir, ...link.targetPath.split('/'));
    assertPathStrictlyWithin(depDir, targetAbs);
    const targetLstat = await fsp.lstat(targetAbs);
    if (!targetLstat.isFile()) {
      throw new Error(
        `External symlink target in "${link.targetKind}" must be a regular file: ${link.targetPath}`,
      );
    }
    const realTargetAbs = await fsp.realpath(targetAbs);
    assertPathStrictlyWithin(realDepDir, realTargetAbs);

    const stagingLinkAbs = path.join(realStagingDir, ...link.linkPath.split('/'));
    assertPathStrictlyWithin(realStagingDir, stagingLinkAbs);
    await assertNoSymlinkAncestors(realStagingDir, stagingLinkAbs);
    const parentDir = path.dirname(stagingLinkAbs);
    await fsp.mkdir(parentDir, { recursive: true });
    const realParentDir = await fsp.realpath(parentDir);
    if (realParentDir !== realStagingDir) {
      assertPathStrictlyWithin(realStagingDir, realParentDir);
    }

    const relativeTarget = expectedExternalSymlinkTarget(seed, link, depSeed);
    await fsp.rm(stagingLinkAbs, { force: true });
    await fsp.symlink(relativeTarget, stagingLinkAbs);

    if (link.targetKind === ToolchainKind.Python) {
      const venvRootRel = inferVenvRootRelPath(link.linkPath);
      if (venvRootRel !== null && !venvHomes.has(venvRootRel)) {
        venvHomes.set(venvRootRel, path.dirname(targetAbs));
      }
    }
  }

  for (const [venvRootRel, expectedHome] of venvHomes.entries()) {
    const pyvenvPath = venvRootRel
      ? path.join(realStagingDir, ...venvRootRel.split('/'), 'pyvenv.cfg')
      : path.join(realStagingDir, 'pyvenv.cfg');
    assertPathStrictlyWithin(realStagingDir, pyvenvPath);
    await assertNoSymlinkAncestors(realStagingDir, pyvenvPath);
    let cfgStat: fs.Stats;
    try {
      cfgStat = await fsp.lstat(pyvenvPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (!cfgStat.isFile()) {
      throw new Error(`Expected regular file for pyvenv.cfg: ${pyvenvPath}`);
    }
    const raw = await fsp.readFile(pyvenvPath, 'utf8');
    if (PYVENV_HOME_LINE_RE.test(raw)) {
      const updated = raw.replace(PYVENV_HOME_LINE_RE, () => `home = ${expectedHome}`);
      if (updated !== raw) {
        await fsp.writeFile(pyvenvPath, updated, 'utf8');
      }
    }
  }
}

function tryRealpathSync(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function isMarkerValidSync(
  targetDir: string,
  seed: OfflineSeedEntry,
  rootDir: string,
  manifest: OfflineSeedsManifest | null,
): boolean {
  const markerPath = path.join(targetDir, TOOLCHAIN_READY_MARKER_FILE);
  if (!fs.existsSync(markerPath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as Partial<ToolchainReadyMarker>;
    if (
      parsed.schemaVersion !== OFFLINE_SEEDS_SCHEMA_VERSION ||
      parsed.kind !== seed.kind ||
      parsed.sha256?.toLowerCase() !== seed.sha256.toLowerCase()
    ) {
      return false;
    }
    if (seed.externalSymlinks?.length) {
      if (!manifest) return false;
      const resolvedRootDir = path.resolve(rootDir);
      const checkedVenvHomes = new Map<string, string>();
      for (const link of seed.externalSymlinks) {
        const depSeed = manifest.seeds[link.targetKind];
        if (!depSeed) return false;
        const expectedRelTarget = expectedExternalSymlinkTarget(seed, link, depSeed);
        const linkAbs = path.join(targetDir, ...link.linkPath.split('/'));
        const linkStat = fs.lstatSync(linkAbs);
        if (!linkStat.isSymbolicLink()) return false;
        if (fs.readlinkSync(linkAbs) !== expectedRelTarget) return false;
        if (!fs.existsSync(linkAbs) || !fs.statSync(linkAbs).isFile()) return false;
        if (link.targetKind === ToolchainKind.Python) {
          const venvRootRel = inferVenvRootRelPath(link.linkPath);
          if (venvRootRel !== null && !checkedVenvHomes.has(venvRootRel)) {
            const depDir = path.join(
              resolvedRootDir,
              toolchainDirectoryName(depSeed.kind, depSeed.sha256),
            );
            checkedVenvHomes.set(
              venvRootRel,
              path.dirname(path.join(depDir, ...link.targetPath.split('/'))),
            );
          }
        }
      }
      for (const [venvRootRel, expectedHome] of checkedVenvHomes.entries()) {
        const pyvenvPath = venvRootRel
          ? path.join(targetDir, ...venvRootRel.split('/'), 'pyvenv.cfg')
          : path.join(targetDir, 'pyvenv.cfg');
        let cfgStat: fs.Stats | null = null;
        try {
          cfgStat = fs.lstatSync(pyvenvPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
        }
        if (!cfgStat) continue;
        if (!cfgStat.isFile()) return false;
        const raw = fs.readFileSync(pyvenvPath, 'utf8');
        const match = PYVENV_HOME_VALUE_RE.exec(raw);
        if (match) {
          const actualHome = match[1].trim();
          if (!actualHome || tryRealpathSync(actualHome) !== tryRealpathSync(expectedHome)) {
            return false;
          }
        }
      }
    }
    if (seed.entryExecutable) {
      const exePath = path.join(targetDir, ...seed.entryExecutable.split('/'));
      if (!fs.existsSync(exePath)) return false;
    }
    // The CUDA seed's entry is its manifest, which alone does not make the engine runnable.
    if (
      seed.kind === ToolchainKind.LlamaCpp &&
      manifest?.platform === 'win32' &&
      !fs
        .statSync(path.join(targetDir, 'bin', 'llama-server.exe'), { throwIfNoEntry: false })
        ?.isFile()
    )
      return false;
    return true;
  } catch {
    return false;
  }
}

async function assertDirectoryWritable(dirPath: string): Promise<void> {
  await fsp.mkdir(dirPath, { recursive: true });
  const probePath = path.join(
    dirPath,
    `.zhiyuan-write-probe-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  );
  await fsp.writeFile(probePath, 'ok', 'utf8');
  await fsp.rm(probePath, { force: true });
}

/**
 * Remove ONLY managed `<kind>-*` and `.staging-*` subdirectories under `rootDir`.
 * Never deletes unrelated user files if the user chose an existing shared folder.
 */
async function removeManagedSubdirs(
  rootDir: string,
  keepNames: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  if (!fs.existsSync(rootDir)) return [];
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (keepNames.has(entry.name) || !isManagedToolchainEntryName(entry.name)) continue;
    try {
      await fsp.rm(path.join(rootDir, entry.name), { recursive: true, force: true });
      removed.push(entry.name);
    } catch (error) {
      console.warn(`[ToolchainManager] skipped busy managed directory ${entry.name}:`, error);
    }
  }
  return removed;
}

export function resolveLocationPointerPath(defaultRootDir: string): string {
  return path.join(path.dirname(defaultRootDir), TOOLCHAINS_LOCATION_POINTER_FILE);
}

/**
 * Manages L2 content-addressed offline toolchains unpacked from read-only L1 seeds.
 * Never mutates files inside `seedsDir` so Velopack delta updates stay valid.
 */
export class ToolchainManager {
  private readonly seedsDir: string;
  private readonly defaultRootDir: string;
  private readonly isEnterprise: boolean;
  private readonly onPersistRootDir?: (nextRootDir: string | null) => void;
  private rootDir: string;
  private manifestCache: OfflineSeedsManifest | null | undefined;
  private readonly states = new Map<ToolchainKind, ToolchainEntryState>();
  private readonly inflight = new Map<ToolchainKind, Promise<string | null>>();
  private readonly activeStagingNames = new Set<string>();
  private relocating = false;
  private readonly listeners = new Set<SnapshotListener>();

  constructor(options: ToolchainManagerOptions = {}) {
    this.isEnterprise = options.isEnterprise ?? false;
    this.seedsDir = options.seedsDir ?? resolveOfflineSeedsDir();
    this.defaultRootDir =
      options.defaultRootDir ?? resolveDefaultToolchainsRoot({ isEnterprise: this.isEnterprise });
    this.onPersistRootDir = options.onPersistRootDir;

    const trimmedCustom = options.customRootDir?.trim() || '';
    this.rootDir = trimmedCustom
      ? resolveToolchainsRoot(trimmedCustom, {
          env: process.env,
          isEnterprise: this.isEnterprise,
        })
      : this.defaultRootDir;
    this.hydrateInitialState();
  }

  private readManifestSync(): OfflineSeedsManifest | null {
    if (this.manifestCache !== undefined) {
      return this.manifestCache;
    }
    const manifestPath = path.join(this.seedsDir, OFFLINE_SEEDS_MANIFEST_FILE);
    if (!fs.existsSync(manifestPath)) {
      this.manifestCache = null;
      return null;
    }
    try {
      const raw = fs.readFileSync(manifestPath, 'utf8');
      this.manifestCache = parseOfflineSeedsManifest(raw);
      return this.manifestCache;
    } catch {
      this.manifestCache = null;
      return null;
    }
  }

  private hydrateInitialState(): void {
    const manifest = this.readManifestSync();
    if (!manifest) return;
    for (const kind of ALL_TOOLCHAIN_KINDS) {
      const seed = manifest.seeds[kind];
      if (!seed) continue;
      const targetDir = path.join(this.rootDir, toolchainDirectoryName(kind, seed.sha256));
      const ready = isMarkerValidSync(targetDir, seed, this.rootDir, manifest);
      this.states.set(kind, {
        kind,
        status: ready ? ToolchainStatus.Ready : ToolchainStatus.Idle,
        version: seed.version,
        sha256: seed.sha256,
        directory: ready ? targetDir : null,
        errorMessage: null,
      });
    }
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        console.warn('[ToolchainManager] snapshot listener threw:', error);
      }
    }
  }

  private updateEntryState(kind: ToolchainKind, patch: Partial<ToolchainEntryState>): void {
    const current = this.states.get(kind) ?? {
      kind,
      status: ToolchainStatus.Idle,
      version: null,
      sha256: null,
      directory: null,
      errorMessage: null,
    };
    this.states.set(kind, { ...current, ...patch });
    this.emit();
  }

  private writeLocationPointer(customRoot: string | null): void {
    const pointerPath = resolveLocationPointerPath(this.defaultRootDir);
    try {
      if (!customRoot) {
        if (fs.existsSync(pointerPath)) fs.rmSync(pointerPath, { force: true });
        return;
      }
      fs.mkdirSync(path.dirname(pointerPath), { recursive: true });
      fs.writeFileSync(
        pointerPath,
        `${JSON.stringify({ rootDir: customRoot }, null, 2)}\n`,
        'utf8',
      );
    } catch (error) {
      console.warn('[ToolchainManager] could not update toolchains-location pointer:', error);
    }
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getRootDir(): string {
    return this.rootDir;
  }

  getDefaultRootDir(): string {
    return this.defaultRootDir;
  }

  hasOfflineSeeds(): boolean {
    const manifest = this.readManifestSync();
    return Boolean(manifest && Object.keys(manifest.seeds).length > 0);
  }

  getSnapshot(): ToolchainManagerSnapshot {
    const entries: Partial<Record<ToolchainKind, ToolchainEntryState>> = {};
    for (const [kind, state] of this.states.entries()) {
      entries[kind] = { ...state };
    }
    return {
      rootDir: this.rootDir,
      defaultRootDir: this.defaultRootDir,
      entries,
    };
  }

  getReadyToolchainDirSync(kind: ToolchainKind): string | null {
    const manifest = this.readManifestSync();
    const seed = manifest?.seeds[kind];
    if (!seed) return null;
    const targetDir = path.join(this.rootDir, toolchainDirectoryName(kind, seed.sha256));
    if (!isMarkerValidSync(targetDir, seed, this.rootDir, manifest)) {
      return null;
    }
    return targetDir;
  }

  async ensureToolchain(kind: ToolchainKind): Promise<string | null> {
    const manifest = this.readManifestSync();
    const seed = manifest?.seeds[kind];
    if (!seed) return null;

    const targetDir = path.join(this.rootDir, toolchainDirectoryName(kind, seed.sha256));
    if (isMarkerValidSync(targetDir, seed, this.rootDir, manifest)) {
      this.updateEntryState(kind, {
        status: ToolchainStatus.Ready,
        version: seed.version,
        sha256: seed.sha256,
        directory: targetDir,
        errorMessage: null,
      });
      return targetDir;
    }

    const existing = this.inflight.get(kind);
    if (existing) {
      return existing;
    }

    const promise = this.extractSeedIntoRoot(seed, this.rootDir, true, manifest).finally(() => {
      this.inflight.delete(kind);
    });
    this.inflight.set(kind, promise);
    return promise;
  }

  private async extractSeedIntoRoot(
    seed: OfflineSeedEntry,
    rootDir: string,
    emitState: boolean,
    manifest: OfflineSeedsManifest,
  ): Promise<string> {
    const targetDir = path.join(rootDir, toolchainDirectoryName(seed.kind, seed.sha256));
    if (isMarkerValidSync(targetDir, seed, rootDir, manifest)) {
      return targetDir;
    }

    const archivePath = path.join(this.seedsDir, seed.archiveFile);
    if (!fs.existsSync(archivePath)) {
      const error = new Error(
        `Offline toolchain seed archive is missing: ${seed.archiveFile} (${seed.kind})`,
      );
      if (emitState) {
        this.updateEntryState(seed.kind, {
          status: ToolchainStatus.Error,
          version: seed.version,
          sha256: seed.sha256,
          directory: null,
          errorMessage: error.message,
        });
      }
      throw error;
    }

    if (emitState) {
      this.updateEntryState(seed.kind, {
        status: ToolchainStatus.Extracting,
        version: seed.version,
        sha256: seed.sha256,
        directory: null,
        errorMessage: null,
      });
    }

    const stagingName = `${STAGING_PREFIX}${seed.kind}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    const stagingDir = path.join(rootDir, stagingName);
    this.activeStagingNames.add(stagingName);

    try {
      if (seed.externalSymlinks?.length) {
        assertDependencyGraphValid(seed.kind, manifest);
        const targetKinds = [...new Set(seed.externalSymlinks.map(link => link.targetKind))];
        const sameRoot = path.resolve(rootDir) === path.resolve(this.rootDir);
        for (const depKind of targetKinds) {
          const depSeed = manifest.seeds[depKind];
          if (!depSeed) {
            throw new Error(`Toolchain "${seed.kind}" requires missing sibling seed "${depKind}"`);
          }
          if (sameRoot) {
            await this.ensureToolchain(depKind);
          } else {
            await this.extractSeedIntoRoot(depSeed, rootDir, false, manifest);
          }
        }
      }

      await fsp.mkdir(rootDir, { recursive: true });
      await extractTarZstSafely(archivePath, stagingDir, {
        expectedSha256: seed.sha256,
      });
      await hydrateExternalSymlinks(stagingDir, rootDir, seed, manifest);

      if (seed.entryExecutable) {
        const expectedExe = path.join(stagingDir, ...seed.entryExecutable.split('/'));
        if (!fs.existsSync(expectedExe)) {
          throw new Error(
            `Extracted toolchain "${seed.kind}" is missing entry executable: ${seed.entryExecutable}`,
          );
        }
      }

      const marker: ToolchainReadyMarker = {
        schemaVersion: OFFLINE_SEEDS_SCHEMA_VERSION,
        kind: seed.kind,
        sha256: seed.sha256.toLowerCase(),
        version: seed.version,
        readyAt: Date.now(),
      };
      const markerPath = path.join(stagingDir, TOOLCHAIN_READY_MARKER_FILE);
      await fsp.rm(markerPath, { force: true });
      await fsp.writeFile(markerPath, `${JSON.stringify(marker, null, 2)}\n`, 'utf8');

      if (fs.existsSync(targetDir)) {
        if (isMarkerValidSync(targetDir, seed, rootDir, manifest)) {
          await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        } else {
          const staleDir = `${targetDir}.stale.${Date.now()}`;
          await renameWithRetry(targetDir, staleDir);
          try {
            await renameWithRetry(stagingDir, targetDir);
          } catch (error) {
            if (!fs.existsSync(targetDir)) await renameWithRetry(staleDir, targetDir);
            throw error;
          }
          await rmWithRetry(staleDir, { recursive: true, force: true }).catch(() => {});
        }
      } else {
        await renameWithRetry(stagingDir, targetDir);
      }

      console.log(
        `[ToolchainManager] unpacked offline seed ${seed.kind}@${seed.version} into ${targetDir}`,
      );
      if (emitState) {
        this.updateEntryState(seed.kind, {
          status: ToolchainStatus.Ready,
          version: seed.version,
          sha256: seed.sha256,
          directory: targetDir,
          errorMessage: null,
        });
      }
      return targetDir;
    } catch (error) {
      await rmWithRetry(stagingDir, { recursive: true, force: true }).catch(() => {});
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[ToolchainManager] failed to unpack ${seed.kind} (${seed.sha256}):`, error);
      if (emitState) {
        this.updateEntryState(seed.kind, {
          status: ToolchainStatus.Error,
          version: seed.version,
          sha256: seed.sha256,
          directory: null,
          errorMessage: message,
        });
      }
      throw error;
    } finally {
      this.activeStagingNames.delete(stagingName);
    }
  }

  async ensureAllToolchains(): Promise<Partial<Record<ToolchainKind, string>>> {
    const manifest = this.readManifestSync();
    if (!manifest) return {};
    const kinds = ALL_TOOLCHAIN_KINDS.filter(kind => Boolean(manifest.seeds[kind]));
    const resolved: Partial<Record<ToolchainKind, string>> = {};
    await Promise.all(
      kinds.map(async kind => {
        try {
          const dir = await this.ensureToolchain(kind);
          if (dir) resolved[kind] = dir;
        } catch {
          // Error is logged and recorded in entry state.
        }
      }),
    );
    return resolved;
  }

  async gcStaleToolchains(): Promise<string[]> {
    const manifest = this.readManifestSync();
    if (!manifest || !fs.existsSync(this.rootDir)) return [];

    const keepNames = new Set<string>(this.activeStagingNames);
    for (const kind of ALL_TOOLCHAIN_KINDS) {
      const seed = manifest.seeds[kind];
      if (seed) {
        keepNames.add(toolchainDirectoryName(kind, seed.sha256));
      }
    }
    return removeManagedSubdirs(this.rootDir, keepNames);
  }

  /**
   * Atomically relocate L2 toolchains to a user-chosen path (e.g. `D:\\ZhiYuan\\toolchains`).
   * Extracts and verifies every seed into `targetRoot` BEFORE switching `this.rootDir`,
   * rejects nested parent/child overlaps, and removes only managed subdirs from `previousRoot`.
   */
  async relocateRootDir(nextRootDir: string | null): Promise<ToolchainManagerSnapshot> {
    if (this.relocating || this.inflight.size > 0) {
      throw new Error('Cannot relocate toolchains while extraction or relocation is in progress.');
    }
    const trimmed = nextRootDir?.trim() || '';
    const targetRoot = trimmed
      ? resolveToolchainsRoot(trimmed, { isEnterprise: this.isEnterprise })
      : this.defaultRootDir;
    const previousRoot = this.rootDir;
    if (path.resolve(targetRoot) === path.resolve(previousRoot)) {
      return this.getSnapshot();
    }
    if (pathsOverlap(previousRoot, targetRoot)) {
      throw new Error(
        'New toolchains directory cannot be nested inside or contain the current root.',
      );
    }

    this.relocating = true;
    try {
      await assertDirectoryWritable(targetRoot);

      // Extract strictly into targetRoot BEFORE mutating this.rootDir so active readers stay intact
      // and any failure leaves previousRoot 100% untouched.
      const manifest = this.readManifestSync();
      if (manifest) {
        const seeds = ALL_TOOLCHAIN_KINDS.map(kind => manifest.seeds[kind]).filter(
          (entry): entry is OfflineSeedEntry => Boolean(entry),
        );
        for (const seed of seeds) {
          await this.extractSeedIntoRoot(seed, targetRoot, false, manifest);
        }
      }

      this.rootDir = targetRoot;
      this.states.clear();
      this.hydrateInitialState();
      this.onPersistRootDir?.(trimmed ? targetRoot : null);
      this.writeLocationPointer(trimmed ? targetRoot : null);
      this.emit();

      // Remove ONLY managed subdirectories from previousRoot (never wipe unrelated user files).
      await removeManagedSubdirs(previousRoot);
      return this.getSnapshot();
    } finally {
      this.relocating = false;
    }
  }
}

let activeManager: ToolchainManager | null = null;

function getToolchainManager(): ToolchainManager {
  activeManager ??= new ToolchainManager();
  return activeManager;
}

export function setToolchainManagerForBootstrap(manager: ToolchainManager | null): void {
  activeManager = manager;
}

/** Join startup extraction, or retry a failed deployment when the user requests the runtime. */
export async function ensureManagedToolchain(kind: ToolchainKind): Promise<void> {
  const manager = activeManager;
  if (manager && !manager.getReadyToolchainDirSync(kind)) await manager.ensureToolchain(kind);
}

export function getReadyManagedToolchainDirSync(kind: ToolchainKind): string | null {
  try {
    return getToolchainManager().getReadyToolchainDirSync(kind);
  } catch {
    return null;
  }
}
