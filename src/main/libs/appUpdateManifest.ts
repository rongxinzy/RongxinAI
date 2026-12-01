import { valid } from 'semver';

import type { AppUpdateDesyncInfo, AppUpdateInfo } from '../../shared/appUpdate/constants';

export const DOWNLOAD_HOST = 'downloads.rongxzyai.com';
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

export type UpdateTarget = { platform: string; arch: string; variant: string };

export const AppUpdateReleaseChannel = {
  Stable: 'stable',
  Beta: 'beta',
} as const;
export type AppUpdateReleaseChannel =
  (typeof AppUpdateReleaseChannel)[keyof typeof AppUpdateReleaseChannel];

export type UpdatePayload = {
  channel?: unknown;
  version?: unknown;
  publishedAt?: unknown;
  minimumSupportedVersion?: unknown;
  mandatory?: unknown;
  artifact?: {
    platform?: unknown;
    arch?: unknown;
    variant?: unknown;
    url?: unknown;
    size?: unknown;
    sha256?: unknown;
    desync?: {
      format?: unknown;
      indexUrl?: unknown;
      indexSize?: unknown;
      indexSha256?: unknown;
      chunkStores?: unknown;
      unpackedSize?: unknown;
    };
  };
};

export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

function validateAllowedDownloadUrl(raw: unknown, requiredPrefix: string): string {
  if (typeof raw !== 'string') {
    throw new Error('Update artifact URL is not allowed');
  }
  const parsed = new URL(raw);
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== DOWNLOAD_HOST ||
    !parsed.pathname.startsWith(requiredPrefix)
  ) {
    throw new Error('Update artifact URL is not allowed');
  }
  return parsed.toString();
}

function parseDesyncInfo(
  raw: NonNullable<UpdatePayload['artifact']>['desync'],
): AppUpdateDesyncInfo {
  if (
    !raw ||
    raw.format !== 'caidx' ||
    typeof raw.indexUrl !== 'string' ||
    typeof raw.indexSize !== 'number' ||
    !Number.isSafeInteger(raw.indexSize) ||
    raw.indexSize <= 0 ||
    !isSha256Hex(raw.indexSha256) ||
    !Array.isArray(raw.chunkStores) ||
    raw.chunkStores.length === 0 ||
    typeof raw.unpackedSize !== 'number' ||
    !Number.isSafeInteger(raw.unpackedSize) ||
    raw.unpackedSize <= 0
  ) {
    throw new Error('Update manifest is missing desync integrity metadata');
  }
  const indexUrl = validateAllowedDownloadUrl(raw.indexUrl, '/releases/');
  if (!new URL(indexUrl).pathname.toLowerCase().endsWith('.caidx')) {
    throw new Error('Update manifest desync index URL must point to a .caidx file');
  }
  const chunkStores = raw.chunkStores.map(store => {
    const validated = validateAllowedDownloadUrl(store, '/chunks/');
    return validated.endsWith('/') ? validated : `${validated}/`;
  });
  return {
    format: 'caidx',
    indexUrl,
    indexSize: raw.indexSize,
    indexSha256: raw.indexSha256,
    chunkStores,
    unpackedSize: raw.unpackedSize,
  };
}

export function toUpdateInfo(
  payload: UpdatePayload,
  target: UpdateTarget,
  autoUpdateEnabled: boolean,
  expectedChannel: AppUpdateReleaseChannel = AppUpdateReleaseChannel.Stable,
): AppUpdateInfo {
  const artifact = payload.artifact;
  if (
    payload.channel !== expectedChannel ||
    typeof payload.version !== 'string' ||
    !valid(payload.version) ||
    !artifact ||
    artifact.platform !== target.platform ||
    artifact.arch !== target.arch ||
    artifact.variant !== target.variant ||
    typeof artifact.url !== 'string' ||
    typeof artifact.size !== 'number' ||
    !Number.isSafeInteger(artifact.size) ||
    artifact.size <= 0 ||
    !isSha256Hex(artifact.sha256)
  ) {
    throw new Error('Update manifest is missing required artifact metadata');
  }
  const downloadUrl = validateAllowedDownloadUrl(artifact.url, '/releases/');
  const desync = parseDesyncInfo(artifact.desync);
  const minimumSupportedVersion =
    typeof payload.minimumSupportedVersion === 'string' && valid(payload.minimumSupportedVersion)
      ? payload.minimumSupportedVersion
      : null;
  return {
    latestVersion: payload.version,
    url: downloadUrl,
    expectedSize: artifact.size,
    expectedSha256: artifact.sha256,
    desync,
    manualDownloadOnly: !autoUpdateEnabled,
    mandatory: payload.mandatory === true,
    minimumSupportedVersion,
  };
}
