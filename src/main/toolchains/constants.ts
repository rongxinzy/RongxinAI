export const ToolchainKind = {
  Python: 'python',
  Uv: 'uv',
  SkillPython: 'skill-python',
  LlamaCpp: 'llamacpp',
} as const;

export type ToolchainKind = (typeof ToolchainKind)[keyof typeof ToolchainKind];

export const ALL_TOOLCHAIN_KINDS: readonly ToolchainKind[] = [
  ToolchainKind.Python,
  ToolchainKind.Uv,
  ToolchainKind.SkillPython,
  ToolchainKind.LlamaCpp,
];

export const ToolchainStatus = {
  Idle: 'idle',
  Extracting: 'extracting',
  Ready: 'ready',
  Error: 'error',
} as const;

export type ToolchainStatus = (typeof ToolchainStatus)[keyof typeof ToolchainStatus];

export const OFFLINE_SEEDS_SCHEMA_VERSION = 1;
export const OFFLINE_SEEDS_DIR_NAME = 'offline-seeds';
export const OFFLINE_SEEDS_MANIFEST_FILE = 'manifest.json';
export const TOOLCHAIN_READY_MARKER_FILE = '.ready.json';
export const TOOLCHAINS_DIR_NAME = 'toolchains';
export const TOOLCHAINS_ROOT_SETTING_KEY = 'toolchains.rootDir';
export const TOOLCHAIN_HASH_PREFIX_LENGTH = 16;

export interface OfflineSeedExternalSymlink {
  linkPath: string;
  targetKind: ToolchainKind;
  targetPath: string;
}

export interface OfflineSeedEntry {
  kind: ToolchainKind;
  archiveFile: string;
  sha256: string;
  archiveBytes: number;
  unpackedBytes: number;
  fileCount: number;
  version: string;
  /** Optional relative executable path checked after extraction to confirm health. */
  entryExecutable?: string;
  /** Optional controlled symlinks targeting sibling unpacked L2 toolchains (POSIX). */
  externalSymlinks?: OfflineSeedExternalSymlink[];
}

export interface OfflineSeedsManifest {
  schemaVersion: number;
  platform: string;
  arch: string;
  seeds: Partial<Record<ToolchainKind, OfflineSeedEntry>>;
}

export interface ToolchainReadyMarker {
  schemaVersion: number;
  kind: ToolchainKind;
  sha256: string;
  version: string;
  readyAt: number;
}

export interface ToolchainEntryState {
  kind: ToolchainKind;
  status: ToolchainStatus;
  version: string | null;
  sha256: string | null;
  directory: string | null;
  errorMessage: string | null;
}

export interface ToolchainManagerSnapshot {
  rootDir: string;
  defaultRootDir: string;
  entries: Partial<Record<ToolchainKind, ToolchainEntryState>>;
}
