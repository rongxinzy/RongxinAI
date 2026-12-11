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
  type OfflineSeedsManifest,
  type ToolchainEntryState,
  type ToolchainManagerSnapshot,
  type ToolchainReadyMarker,
} from './constants';
import { extractTarZstSafely } from './tarZst';
import {
  resolveDefaultToolchainsRoot,
  resolveOfflineSeedsDir,
  resolveToolchainsRoot,
} from '../paths/appPaths';

export interface ToolchainManagerOptions {
  seedsDir?: string;
  defaultRootDir?: string;
  customRootDir?: string | null;
  onPersistRootDir?: (nextRootDir: string | null) => void;
}

type SnapshotListener = (snapshot: ToolchainManagerSnapshot) => void;

const STAGING_PREFIX = '.staging-';

function isToolchainKind(value: string): value is ToolchainKind {
  return (ALL_TOOLCHAIN_KINDS as readonly string[]).includes(value);
}

function isOfflineSeedEntry(value: unknown): value is OfflineSeedEntry {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.kind === 'string' &&
    isToolchainKind(record.kind) &&
    typeof record.archiveFile === 'string' &&
    record.archiveFile.length > 0 &&
    typeof record.sha256 === 'string' &&
    /^[a-f0-9]{64}$/i.test(record.sha256) &&
    typeof record.version === 'string'
  );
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

function isMarkerValidSync(targetDir: string, seed: OfflineSeedEntry): boolean {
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
    if (seed.entryExecutable) {
      const exePath = path.join(targetDir, ...seed.entryExecutable.split('/'));
      if (!fs.existsSync(exePath)) return false;
    }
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
 * Manages L2 content-addressed offline toolchains unpacked from read-only L1 seeds.
 * Never mutates files inside `seedsDir` so Velopack delta updates stay valid.
 */
export class ToolchainManager {
  private readonly seedsDir: string;
  private readonly defaultRootDir: string;
  private readonly onPersistRootDir?: (nextRootDir: string | null) => void;
  private rootDir: string;
  private manifestCache: OfflineSeedsManifest | null | undefined;
  private readonly states = new Map<ToolchainKind, ToolchainEntryState>();
  private readonly inflight = new Map<ToolchainKind, Promise<string | null>>();
  private readonly listeners = new Set<SnapshotListener>();

  constructor(options: ToolchainManagerOptions = {}) {
    this.seedsDir = options.seedsDir ?? resolveOfflineSeedsDir();
    this.defaultRootDir = options.defaultRootDir ?? resolveDefaultToolchainsRoot();
    this.onPersistRootDir = options.onPersistRootDir;
    this.rootDir = resolveToolchainsRoot(options.customRootDir, {
      env: process.env,
    });
    if (!options.customRootDir) {
      this.rootDir = this.defaultRootDir;
    }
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
      const ready = isMarkerValidSync(targetDir, seed);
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

  /**
   * Synchronous fast-path for callers that already expect an unpacked toolchain directory.
   * Returns `null` if no seed exists or if the toolchain has not finished extracting yet.
   */
  getReadyToolchainDirSync(kind: ToolchainKind): string | null {
    const manifest = this.readManifestSync();
    const seed = manifest?.seeds[kind];
    if (!seed) return null;
    const targetDir = path.join(this.rootDir, toolchainDirectoryName(kind, seed.sha256));
    if (!isMarkerValidSync(targetDir, seed)) {
      return null;
    }
    return targetDir;
  }

  /**
   * Ensure a single toolchain seed is unpacked into L2 and return its directory.
   * Safe to call concurrently; deduplicates in-flight extractions per kind.
   */
  async ensureToolchain(kind: ToolchainKind): Promise<string | null> {
    const manifest = this.readManifestSync();
    const seed = manifest?.seeds[kind];
    if (!seed) return null;

    const targetDir = path.join(this.rootDir, toolchainDirectoryName(kind, seed.sha256));
    if (isMarkerValidSync(targetDir, seed)) {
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

    const promise = this.extractSeed(seed, targetDir).finally(() => {
      this.inflight.delete(kind);
    });
    this.inflight.set(kind, promise);
    return promise;
  }

  private async extractSeed(seed: OfflineSeedEntry, targetDir: string): Promise<string> {
    const archivePath = path.join(this.seedsDir, seed.archiveFile);
    if (!fs.existsSync(archivePath)) {
      const error = new Error(
        `Offline toolchain seed archive is missing: ${seed.archiveFile} (${seed.kind})`,
      );
      this.updateEntryState(seed.kind, {
        status: ToolchainStatus.Error,
        version: seed.version,
        sha256: seed.sha256,
        directory: null,
        errorMessage: error.message,
      });
      throw error;
    }

    this.updateEntryState(seed.kind, {
      status: ToolchainStatus.Extracting,
      version: seed.version,
      sha256: seed.sha256,
      directory: null,
      errorMessage: null,
    });

    await fsp.mkdir(this.rootDir, { recursive: true });
    const stagingDir = path.join(
      this.rootDir,
      `${STAGING_PREFIX}${seed.kind}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
    );

    try {
      await extractTarZstSafely(archivePath, stagingDir, {
        expectedSha256: seed.sha256,
      });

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
      await fsp.writeFile(
        path.join(stagingDir, TOOLCHAIN_READY_MARKER_FILE),
        `${JSON.stringify(marker, null, 2)}\n`,
        'utf8',
      );

      if (fs.existsSync(targetDir)) {
        // Another run or stale partial extraction left targetDir behind.
        if (isMarkerValidSync(targetDir, seed)) {
          await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        } else {
          const staleDir = `${targetDir}.stale.${Date.now()}`;
          await fsp.rename(targetDir, staleDir).catch(() => {});
          await fsp.rename(stagingDir, targetDir);
          await fsp.rm(staleDir, { recursive: true, force: true }).catch(() => {});
        }
      } else {
        await fsp.rename(stagingDir, targetDir);
      }

      console.log(
        `[ToolchainManager] unpacked offline seed ${seed.kind}@${seed.version} into ${targetDir}`,
      );
      this.updateEntryState(seed.kind, {
        status: ToolchainStatus.Ready,
        version: seed.version,
        sha256: seed.sha256,
        directory: targetDir,
        errorMessage: null,
      });
      return targetDir;
    } catch (error) {
      await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[ToolchainManager] failed to unpack ${seed.kind} (${seed.sha256}):`, error);
      this.updateEntryState(seed.kind, {
        status: ToolchainStatus.Error,
        version: seed.version,
        sha256: seed.sha256,
        directory: null,
        errorMessage: message,
      });
      throw error;
    }
  }

  /**
   * Warm up all available offline seeds in the background without blocking app window creation.
   * Individual failures are captured in state and logged rather than crashing app startup.
   */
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
          // Error is already logged and persisted in entry state.
        }
      }),
    );
    return resolved;
  }

  /**
   * Best-effort garbage collection of stale toolchain versions and orphaned staging folders.
   * Never throws if Windows AV or a residual child process still holds a handle.
   */
  async gcStaleToolchains(): Promise<string[]> {
    const manifest = this.readManifestSync();
    if (!manifest || !fs.existsSync(this.rootDir)) return [];

    const activeDirNames = new Set<string>();
    for (const kind of ALL_TOOLCHAIN_KINDS) {
      const seed = manifest.seeds[kind];
      if (seed) {
        activeDirNames.add(toolchainDirectoryName(kind, seed.sha256));
      }
    }

    const removed: string[] = [];
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(this.rootDir, { withFileTypes: true });
    } catch {
      return [];
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (activeDirNames.has(entry.name)) continue;
      const isManagedEntry =
        entry.name.startsWith(STAGING_PREFIX) ||
        ALL_TOOLCHAIN_KINDS.some(kind => entry.name.startsWith(`${kind}-`));
      if (!isManagedEntry) continue;

      const fullPath = path.join(this.rootDir, entry.name);
      try {
        await fsp.rm(fullPath, { recursive: true, force: true });
        removed.push(entry.name);
      } catch (error) {
        console.warn(`[ToolchainManager] skipped busy stale directory ${entry.name}:`, error);
      }
    }
    return removed;
  }

  /**
   * Relocate L2 toolchains to a user-chosen path (e.g. `D:\\ZhiYuan\\toolchains`), or reset to
   * default when `nextRootDir` is empty/null. Extracts fresh copies from read-only L1 seeds
   * before switching so a failure never leaves the user without working toolchains.
   */
  async relocateRootDir(nextRootDir: string | null): Promise<ToolchainManagerSnapshot> {
    if (this.inflight.size > 0) {
      throw new Error('Cannot relocate toolchains while extraction is in progress.');
    }
    const targetRoot = nextRootDir?.trim()
      ? resolveToolchainsRoot(nextRootDir)
      : this.defaultRootDir;
    const previousRoot = this.rootDir;
    if (path.resolve(targetRoot) === path.resolve(previousRoot)) {
      return this.getSnapshot();
    }

    await assertDirectoryWritable(targetRoot);

    this.rootDir = targetRoot;
    this.states.clear();
    this.hydrateInitialState();
    this.emit();

    try {
      await this.ensureAllToolchains();
      this.onPersistRootDir?.(nextRootDir?.trim() ? targetRoot : null);
      if (fs.existsSync(previousRoot)) {
        await fsp.rm(previousRoot, { recursive: true, force: true }).catch(error => {
          console.warn(
            `[ToolchainManager] old toolchains root ${previousRoot} could not be fully removed:`,
            error,
          );
        });
      }
      return this.getSnapshot();
    } catch (error) {
      // Roll back pointer on failure so existing toolchains stay usable.
      this.rootDir = previousRoot;
      this.states.clear();
      this.hydrateInitialState();
      this.emit();
      throw error;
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

/** Fast sync lookup used by existing runtime path resolvers (python, uv, skill-python, llamacpp). */
export function getReadyManagedToolchainDirSync(kind: ToolchainKind): string | null {
  try {
    return getToolchainManager().getReadyToolchainDirSync(kind);
  } catch {
    return null;
  }
}
