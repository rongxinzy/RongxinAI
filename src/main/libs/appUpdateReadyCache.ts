/**
 * Reads the ready-update cache written after a verified desync directory extraction.
 *
 * Works identically on Windows and macOS because both platforms stage the
 * unpacked application directory under `<userData>/update-staging/<version>/app`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { gt } from 'semver';

import type { AppUpdateInfo } from '../../shared/appUpdate/constants';
import { isDesyncAutoUpdateEnabled } from './appUpdateBuildFlavor';
import {
  type AppUpdateReleaseChannel,
  isSha256Hex,
  toUpdateInfo,
  type UpdateTarget,
} from './appUpdateManifest';
import { verifyAndDecodeUpdateManifest } from './appUpdateSignedManifest';

export type ReadyUpdateCache = {
  envelope: unknown;
  stagingDir: string;
  indexPath: string;
  indexSha256: string;
};

export type RestoredReadyUpdate = ReadyUpdateCache & {
  info: AppUpdateInfo;
};

/** Returns null for anything that is not a complete, newer, on-disk staged update. */
export function readReadyUpdateCache(options: {
  cached: unknown;
  target: UpdateTarget | null;
  channel: AppUpdateReleaseChannel;
  currentVersion: string;
}): RestoredReadyUpdate | null {
  try {
    const ready = options.cached as Partial<ReadyUpdateCache> | null;
    if (
      !ready ||
      typeof ready !== 'object' ||
      typeof ready.stagingDir !== 'string' ||
      typeof ready.indexPath !== 'string' ||
      !isSha256Hex(ready.indexSha256) ||
      !ready.envelope ||
      typeof ready.envelope !== 'object' ||
      !options.target
    ) {
      return null;
    }
    const info = toUpdateInfo(
      verifyAndDecodeUpdateManifest(ready.envelope),
      options.target,
      isDesyncAutoUpdateEnabled(options.target.platform),
      options.channel,
    );
    if (info.manualDownloadOnly) return null;
    if (ready.indexSha256 !== info.desync.indexSha256) return null;
    const resolvedStaging = path.resolve(ready.stagingDir);
    const resolvedIndex = path.resolve(ready.indexPath);
    const stagingStat = fs.statSync(resolvedStaging);
    const indexStat = fs.statSync(resolvedIndex);
    if (
      !stagingStat.isDirectory() ||
      !indexStat.isFile() ||
      indexStat.size !== info.desync.indexSize
    ) {
      return null;
    }
    if (!gt(info.latestVersion, options.currentVersion)) return null;
    return {
      envelope: ready.envelope,
      stagingDir: resolvedStaging,
      indexPath: resolvedIndex,
      indexSha256: ready.indexSha256,
      info,
    };
  } catch {
    return null;
  }
}
