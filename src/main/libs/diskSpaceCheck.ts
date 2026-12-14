import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_DISK_MIN_HEADROOM_BYTES = 2 * 1024 ** 3;
export const DEFAULT_DISK_HEADROOM_RATIO = 0.05;

export type StatfsImpl = (targetPath: fs.PathLike) => Promise<Pick<fs.StatsFs, 'bavail' | 'bsize'>>;

export const DiskSpaceTargetKind = {
  MODELS: 'models',
  RUNTIME: 'runtime',
} as const;

export type DiskSpaceTargetKind = (typeof DiskSpaceTargetKind)[keyof typeof DiskSpaceTargetKind];

export type DiskSpaceCheckOptions = {
  minHeadroomBytes?: number;
  headroomRatio?: number;
  statfsImpl?: StatfsImpl;
  targetKind?: DiskSpaceTargetKind;
};

export class InsufficientDiskSpaceError extends Error {
  readonly code = 'ENOSPC';
  readonly requiredBytes: number;
  readonly availableBytes: number;
  readonly targetDir: string;

  constructor(input: {
    requiredBytes: number;
    availableBytes: number;
    targetDir: string;
    targetKind?: DiskSpaceTargetKind;
    message?: string;
    cause?: unknown;
  }) {
    const requiredBytes = Math.max(0, Math.ceil(input.requiredBytes));
    const availableBytes = Math.max(0, Math.floor(input.availableBytes));
    const targetDir = path.resolve(input.targetDir);
    const remediation = formatDiskSpaceRemediation(input.targetKind);
    const message =
      input.message ??
      (requiredBytes > 0
        ? `Insufficient disk space in "${targetDir}": requires ${formatDiskBytes(requiredBytes)} (including safety headroom), but only ${formatDiskBytes(availableBytes)} is available. ${remediation}`
        : `Insufficient disk space in "${targetDir}": only ${formatDiskBytes(availableBytes)} is available. ${remediation}`);
    super(message, input.cause !== undefined ? { cause: input.cause } : undefined);
    this.name = 'InsufficientDiskSpaceError';
    this.requiredBytes = requiredBytes;
    this.availableBytes = availableBytes;
    this.targetDir = targetDir;
  }
}

export function isEnospcError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth += 1) {
    if ((current as NodeJS.ErrnoException).code === 'ENOSPC') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export async function getAvailableDiskSpaceBytes(
  targetDir: string,
  statfsImpl: StatfsImpl = fs.promises.statfs,
): Promise<number | undefined> {
  const ancestor = await findNearestExistingAncestor(targetDir);
  if (!ancestor) return undefined;
  try {
    const stats = await statfsImpl(ancestor);
    const availableBytes = Number(stats.bavail) * Number(stats.bsize);
    return Number.isFinite(availableBytes) && availableBytes >= 0 ? availableBytes : undefined;
  } catch (error) {
    console.warn('[DiskSpaceCheck] Failed to inspect available disk space:', ancestor, error);
    return undefined;
  }
}

export async function assertSufficientDiskSpace(
  targetDir: string,
  requiredBytes: number,
  options: DiskSpaceCheckOptions = {},
): Promise<void> {
  if (!Number.isFinite(requiredBytes) || requiredBytes <= 0) return;
  const minHeadroomBytes = options.minHeadroomBytes ?? DEFAULT_DISK_MIN_HEADROOM_BYTES;
  const headroomRatio = options.headroomRatio ?? DEFAULT_DISK_HEADROOM_RATIO;
  const headroomBytes = Math.max(minHeadroomBytes, Math.ceil(requiredBytes * headroomRatio));
  const totalRequiredBytes = Math.ceil(requiredBytes) + headroomBytes;

  const availableBytes = await getAvailableDiskSpaceBytes(targetDir, options.statfsImpl);
  if (availableBytes === undefined) return;
  if (availableBytes < totalRequiredBytes) {
    throw new InsufficientDiskSpaceError({
      requiredBytes: totalRequiredBytes,
      availableBytes,
      targetDir,
      targetKind: options.targetKind,
    });
  }
}

async function findNearestExistingAncestor(targetDir: string): Promise<string | null> {
  let current = path.resolve(targetDir);
  while (true) {
    try {
      const stat = await fs.promises.stat(current);
      return stat.isDirectory() ? current : path.dirname(current);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        console.warn('[DiskSpaceCheck] Failed to stat ancestor directory:', current, error);
        return null;
      }
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

function formatDiskSpaceRemediation(targetKind?: DiskSpaceTargetKind): string {
  if (targetKind === DiskSpaceTargetKind.MODELS) {
    return 'Free up disk space or choose a different models folder in settings.';
  }
  if (targetKind === DiskSpaceTargetKind.RUNTIME) {
    return 'Free up disk space on the drive hosting the local inference runtime and try again.';
  }
  return 'Free up disk space and try again.';
}

function formatDiskBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}
