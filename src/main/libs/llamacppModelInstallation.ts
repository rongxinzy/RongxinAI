import { createHash } from 'node:crypto';
import fs from 'fs';
import path from 'path';

import type {
  LlamaCppInstallExtraFile,
  LlamaCppInstallModelInput,
  LlamaCppInstallProgress,
  LlamaCppModel,
} from '../../shared/llamacpp';
import { resolveGgufModelDownloadUrls } from '../../shared/llamacpp/modelDownloadUrls';
import { assertSufficientDiskSpace, DiskSpaceTargetKind } from './diskSpaceCheck';
import {
  collectSplitGgufShardPaths,
  findCompanionMmproj,
  resolveInstalledModelName,
  SPLIT_GGUF_SHARD_PATTERN,
} from './llamacppModelCatalog';
import type { MarketplaceService } from './marketplaceService';
import type { MarketplaceModelFile } from '../../shared/marketplace';
import { isRecord } from '../../shared/lib/isRecord';
import { downloadLocalModelFile, isVerifiedLocalModelFile } from './localModelDownload';
import { removeEmptyParentDirs } from './llamacppManager/fileUtils';
import { renameWithRetry, rmWithRetry } from './win32FsRetry';
import { assertSafeWin32PathLength, sanitizeWin32PathSegment } from './win32PathSafety';

type RequestOptions = { signal?: AbortSignal };

export function shardGroupKey(filePath: string): string | null {
  const match = filePath.match(SPLIT_GGUF_SHARD_PATTERN);
  return match ? match[1] : null;
}

/**
 * Collects the sibling parts of a split-GGUF variant. The primary file is
 * model.filePath; every other file sharing its shard-group key and total part
 * count must be downloaded too so the sharded model can be loaded.
 */
export function collectSplitVariantFiles(
  files: MarketplaceModelFile[] | undefined,
  primaryPath: string,
): LlamaCppInstallExtraFile[] {
  if (!files?.length) return [];
  const primaryMatch = primaryPath.match(SPLIT_GGUF_SHARD_PATTERN);
  if (!primaryMatch) return [];
  const primaryPrefix = primaryMatch[1].toLowerCase();
  const primaryTotal = primaryMatch[3];
  return files
    .filter(file => {
      if (file.path === primaryPath) return false;
      const match = file.path.match(SPLIT_GGUF_SHARD_PATTERN);
      return (
        match !== null && match[1].toLowerCase() === primaryPrefix && match[3] === primaryTotal
      );
    })
    .map(file => ({
      path: file.path,
      downloadUrl: file.downloadUrl,
      revision: file.revision,
      sha256: file.sha256,
      sizeBytes: file.sizeBytes,
    }));
}

export async function prefillInstallInputFromMarketplace(
  input: LlamaCppInstallModelInput,
  marketplaceService: Pick<MarketplaceService, 'resolveModel'>,
): Promise<LlamaCppInstallModelInput> {
  if (input.downloadUrl?.trim() && input.sha256?.trim()) {
    return input;
  }
  const model = await marketplaceService.resolveModel(input.modelId.trim()).catch((): null => null);
  const selectedFile =
    model?.files?.find(file => file.path === input.filePath?.trim()) ??
    model?.files?.find(file => file.isRecommended);
  if (
    model?.metadataStatus !== 'verified' ||
    !selectedFile?.path ||
    !isGgufPath(selectedFile.path) ||
    !selectedFile.sha256 ||
    !selectedFile.downloadUrl
  ) {
    throw new Error(
      'The cloud catalogue has not verified an installable GGUF file for this model.',
    );
  }
  const mmprojFile = model.files?.find(file => file.path === model.mmprojFilePath);
  return {
    ...input,
    filePath: selectedFile.path,
    downloadUrl: selectedFile.downloadUrl,
    revision: selectedFile.revision ?? model.runtime?.revision ?? input.revision,
    sha256: selectedFile.sha256,
    fileSizeBytes: selectedFile.sizeBytes,
    extraFiles: collectSplitVariantFiles(model.files, selectedFile.path),
    ...(mmprojFile?.path && mmprojFile.sha256 && mmprojFile.downloadUrl
      ? {
          mmprojFilePath: mmprojFile.path,
          mmprojDownloadUrl: mmprojFile.downloadUrl,
          mmprojSha256: mmprojFile.sha256,
          mmprojSizeBytes: mmprojFile.sizeBytes,
        }
      : {}),
  };
}

export async function installModelOnce(input: {
  request: LlamaCppInstallModelInput;
  safeModelDir: string;
  modelsDir: string;
  onProgress?: (progress: LlamaCppInstallProgress) => void;
  options?: RequestOptions;
}): Promise<LlamaCppModel> {
  const { request, safeModelDir, modelsDir, onProgress, options = {} } = input;
  const modelId = request.modelId.trim();
  const resolved = await resolveModelScopeInstallRequest(request);
  const targetPath = resolveModelScopeTargetPath(safeModelDir, resolved.filePath);
  const files: LlamaCppInstallExtraFile[] = [
    {
      path: resolved.filePath,
      downloadUrl: resolved.downloadUrl,
      sha256: request.sha256,
      sizeBytes: request.fileSizeBytes,
    },
    ...(request.extraFiles ?? []),
  ];
  for (const extra of request.extraFiles ?? []) {
    if (!extra.sha256?.trim()) {
      throw new Error(
        'The cloud catalogue did not provide a SHA-256 checksum for every split part of this model.',
      );
    }
  }
  if (request.mmprojFilePath?.trim()) {
    if (!request.mmprojSha256?.trim()) {
      throw new Error(
        'The cloud catalogue did not provide a SHA-256 checksum for the mmproj file.',
      );
    }
    files.push({
      path: request.mmprojFilePath.trim(),
      downloadUrl: request.mmprojDownloadUrl,
      sha256: request.mmprojSha256,
      sizeBytes: request.mmprojSizeBytes,
    });
  }

  const stagingRoot = path.join(modelsDir, '.staging');
  const stagingDir = buildInstallStagingDir(stagingRoot, modelId, files);
  const plan = files.map(file => ({
    file,
    finalDestination: resolveModelScopeTargetPath(safeModelDir, file.path),
    stagedDestination: resolveModelScopeTargetPath(stagingDir, file.path),
    urls: resolveGgufModelDownloadUrls({
      modelId,
      filePath: file.path,
      revision: file.revision ?? request.revision,
      downloadUrl: file.downloadUrl,
    }),
    alreadyFinal: false,
    alreadyStaged: false,
  }));

  const modelName = request.displayName ?? modelId;
  const completedBytesByFile = files.map(() => 0);
  const totalBytesByFile = files.map(file =>
    file.sizeBytes && file.sizeBytes > 0 ? file.sizeBytes : undefined,
  );
  let maxReportedPercent = 0;
  const computeAggregateProgress = () => {
    const completed = completedBytesByFile.reduce((sum, bytes) => sum + bytes, 0);
    const knownTotals = totalBytesByFile.reduce<number>((sum, bytes, index) => {
      if (bytes && bytes > 0) return sum + bytes;
      return sum + completedBytesByFile[index];
    }, 0);
    const allTotalsKnown = totalBytesByFile.every(bytes => bytes !== undefined && bytes > 0);
    const hasAnyTotal = totalBytesByFile.some(bytes => bytes !== undefined && bytes > 0);
    const total = hasAnyTotal ? Math.max(knownTotals, completed) : undefined;
    let percent: number | undefined;
    if (total && total > 0) {
      const rawPercent = Math.min(100, Math.round((completed / total) * 100));
      const boundedPercent = allTotalsKnown ? rawPercent : Math.min(99, rawPercent);
      maxReportedPercent = Math.max(maxReportedPercent, boundedPercent);
      percent = maxReportedPercent;
    }
    return { completed, total, percent };
  };

  try {
    let remainingDiskBytes = 0;
    for (let index = 0; index < plan.length; index += 1) {
      if (options.signal?.aborted) throw new Error('Install cancelled');
      const item = plan[index];
      if (
        await isVerifiedLocalModelFile(
          item.finalDestination,
          item.file.sha256,
          item.file.sizeBytes,
          options.signal,
        )
      ) {
        item.alreadyFinal = true;
        const stat = await fs.promises.stat(item.finalDestination).catch((): null => null);
        if (stat?.size) {
          completedBytesByFile[index] = stat.size;
          totalBytesByFile[index] = stat.size;
        }
        continue;
      }
      if (
        await isVerifiedLocalModelFile(
          item.stagedDestination,
          item.file.sha256,
          item.file.sizeBytes,
          options.signal,
        )
      ) {
        item.alreadyStaged = true;
        const stat = await fs.promises.stat(item.stagedDestination).catch((): null => null);
        if (stat?.size) {
          completedBytesByFile[index] = stat.size;
          totalBytesByFile[index] = stat.size;
        }
        continue;
      }
      if (totalBytesByFile[index] === undefined && plan.length > 1) {
        const probed = await probeRemoteFileSizeBytes(item.urls, options.signal);
        if (probed) totalBytesByFile[index] = probed;
      }
      const expectedBytes = totalBytesByFile[index] ?? 0;
      if (expectedBytes > 0) {
        const partialStat = await fs.promises
          .stat(`${item.stagedDestination}.download`)
          .catch((): null => null);
        const partialSize =
          partialStat?.isFile() && partialStat.size <= expectedBytes ? partialStat.size : 0;
        remainingDiskBytes += Math.max(0, expectedBytes - partialSize);
      }
    }

    if (remainingDiskBytes > 0) {
      await assertSufficientDiskSpace(modelsDir, remainingDiskBytes, {
        targetKind: DiskSpaceTargetKind.MODELS,
      });
    }

    for (let index = 0; index < plan.length; index += 1) {
      const item = plan[index];
      if (item.alreadyFinal || item.alreadyStaged) continue;
      await fs.promises.mkdir(path.dirname(item.stagedDestination), { recursive: true });
      const before = computeAggregateProgress();
      onProgress?.({
        phase: 'downloading',
        modelId,
        modelName,
        ...(before.total
          ? { completed: before.completed, total: before.total, percent: before.percent }
          : {}),
        targetPath: item.finalDestination,
      });
      await downloadLocalModelFile(
        item.urls,
        item.stagedDestination,
        (completed, total, speed) => {
          completedBytesByFile[index] = completed;
          if (total && total > 0) totalBytesByFile[index] = total;
          const aggregate = computeAggregateProgress();
          onProgress?.({
            phase: 'downloading-progress',
            modelId,
            modelName,
            completed: aggregate.completed,
            total: aggregate.total,
            speed,
            percent: aggregate.percent,
            targetPath: item.finalDestination,
          });
        },
        options.signal,
        item.file.sha256,
        item.file.sizeBytes,
        () => {
          const aggregate = computeAggregateProgress();
          onProgress?.({
            phase: 'detecting',
            modelId,
            modelName,
            completed: aggregate.completed,
            total: aggregate.total,
            percent: aggregate.percent,
            targetPath: item.finalDestination,
          });
        },
      );
      const verifiedStat = await fs.promises.stat(item.stagedDestination).catch((): null => null);
      if (verifiedStat?.size) {
        completedBytesByFile[index] = verifiedStat.size;
        totalBytesByFile[index] = verifiedStat.size;
      }
    }

    if (options.signal?.aborted) throw new Error('Install cancelled');

    const publishedPairs: Array<{ from: string; to: string }> = [];
    try {
      for (const item of plan) {
        if (item.alreadyFinal) continue;
        await fs.promises.mkdir(path.dirname(item.finalDestination), { recursive: true });
        await renameWithRetry(item.stagedDestination, item.finalDestination);
        publishedPairs.push({ from: item.stagedDestination, to: item.finalDestination });
      }
    } catch (publishError) {
      for (const pair of publishedPairs.reverse()) {
        await fs.promises.mkdir(path.dirname(pair.from), { recursive: true }).catch(() => {});
        await renameWithRetry(pair.to, pair.from).catch(() => {});
      }
      await removeEmptyParentDirs(safeModelDir, modelsDir).catch(() => {});
      throw publishError;
    }

    await rmWithRetry(stagingDir, { recursive: true, force: true }).catch(() => {});
    await removeEmptyParentDirs(stagingRoot, modelsDir).catch(() => {});
  } catch (error) {
    if (isInstallCancelledError(error, options.signal)) {
      await rmWithRetry(stagingDir, { recursive: true, force: true }).catch(() => {});
      await removeEmptyParentDirs(stagingRoot, modelsDir).catch(() => {});
    } else {
      await removeEmptyParentDirs(stagingDir, modelsDir).catch(() => {});
    }
    throw error;
  }

  onProgress?.({
    phase: 'done',
    modelId,
    modelName,
    percent: 100,
    targetPath,
  });
  return buildInstalledModelRecord(modelsDir, targetPath);
}

export async function refreshInstallInputFromMarketplace(
  input: LlamaCppInstallModelInput,
  marketplaceService: Pick<MarketplaceService, 'resolveModel'>,
): Promise<LlamaCppInstallModelInput | null> {
  const model = await marketplaceService.resolveModel(input.modelId.trim()).catch((): null => null);
  const selectedFile = model?.files?.find(file => file.isRecommended);
  if (
    model?.metadataStatus !== 'verified' ||
    !selectedFile?.path ||
    !isGgufPath(selectedFile.path) ||
    !selectedFile.sha256 ||
    !selectedFile.downloadUrl
  ) {
    return null;
  }
  const mmprojFile = model.files?.find(file => file.path === model.mmprojFilePath);
  return {
    ...input,
    filePath: selectedFile.path,
    downloadUrl: selectedFile.downloadUrl,
    revision: selectedFile.revision ?? model.runtime?.revision ?? input.revision,
    sha256: selectedFile.sha256,
    fileSizeBytes: selectedFile.sizeBytes,
    extraFiles: collectSplitVariantFiles(model.files, selectedFile.path),
    ...(mmprojFile?.path && mmprojFile.sha256 && mmprojFile.downloadUrl
      ? {
          mmprojFilePath: mmprojFile.path,
          mmprojDownloadUrl: mmprojFile.downloadUrl,
          mmprojSha256: mmprojFile.sha256,
          mmprojSizeBytes: mmprojFile.sizeBytes,
        }
      : {}),
  };
}

export function resolveManagedModelInstallDir(modelsDir: string, modelId: string): string {
  const dir = path.join(modelsDir, 'modelscope', ...modelId.split('/').map(sanitizePathSegment));
  assertSafeWin32PathLength(dir);
  return dir;
}

export function isModelDownloadNotFoundError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('Model download failed: HTTP 404');
}

export function isSameInstallRequest(
  previous: LlamaCppInstallModelInput,
  next: LlamaCppInstallModelInput,
): boolean {
  const extraPaths = (input: LlamaCppInstallModelInput): string =>
    (input.extraFiles ?? [])
      .map(file => file.path?.trim() ?? '')
      .sort()
      .join('|');
  return (
    (previous.filePath?.trim() ?? '') === (next.filePath?.trim() ?? '') &&
    (previous.mmprojFilePath?.trim() ?? '') === (next.mmprojFilePath?.trim() ?? '') &&
    (previous.downloadUrl?.trim() ?? '') === (next.downloadUrl?.trim() ?? '') &&
    (previous.mmprojDownloadUrl?.trim() ?? '') === (next.mmprojDownloadUrl?.trim() ?? '') &&
    (previous.revision?.trim() ?? '') === (next.revision?.trim() ?? '') &&
    (previous.sha256?.trim().toLowerCase() ?? '') === (next.sha256?.trim().toLowerCase() ?? '') &&
    (previous.mmprojSha256?.trim().toLowerCase() ?? '') ===
      (next.mmprojSha256?.trim().toLowerCase() ?? '') &&
    extraPaths(previous) === extraPaths(next)
  );
}

export async function resolveModelScopeInstallRequest(input: LlamaCppInstallModelInput): Promise<{
  filePath: string;
  downloadUrl?: string;
}> {
  const downloadUrl = input.downloadUrl?.trim();
  if (downloadUrl) {
    const filePath =
      input.filePath?.trim() ||
      new URL(downloadUrl).pathname.split('/').filter(Boolean).pop() ||
      'model.gguf';
    if (!isGgufPath(filePath)) {
      throw new Error('Only GGUF model files can be installed.');
    }
    if (!input.sha256?.trim() || !/^[a-f0-9]{64}$/i.test(input.sha256.trim())) {
      throw new Error('A verified SHA-256 checksum is required before installing a GGUF model.');
    }
    return { filePath, downloadUrl };
  }
  throw new Error('Install metadata must come from the verified cloud GGUF catalogue.');
}

export { buildModelScopeFileUrl } from '../../shared/llamacpp/modelDownloadUrls';

export function extractModelScopeFilePaths(payload: unknown): string[] {
  const records = extractRecords(payload);
  const paths = records
    .map(
      record =>
        readRecordString(record.Path) ||
        readRecordString(record.path) ||
        readRecordString(record.FilePath) ||
        readRecordString(record.filePath) ||
        readRecordString(record.Name) ||
        readRecordString(record.name),
    )
    .filter((value): value is string => Boolean(value));
  return [...new Set(paths)];
}

export function chooseModelScopeInstallFile(files: string[]): string | undefined {
  const ggufFiles = files.filter(file => isGgufPath(file) && !/^mmproj/i.test(path.basename(file)));
  if (ggufFiles.length === 0) return undefined;
  const preferred = ['q4_k_m', 'q5_k_m', 'q4_0', 'q8_0'];
  for (const quantization of preferred) {
    const match = ggufFiles.find(file => path.basename(file).toLowerCase().includes(quantization));
    if (match) return match;
  }
  return ggufFiles.sort((a, b) => a.localeCompare(b))[0];
}

export function chooseModelScopeMmprojFile(files: string[]): string | undefined {
  const mmprojFiles = files.filter(
    file => /^mmproj/i.test(path.basename(file)) && isGgufPath(file),
  );
  if (mmprojFiles.length === 0) return undefined;
  const preferred = mmprojFiles.find(file => /f16/i.test(path.basename(file)));
  return preferred ?? mmprojFiles.sort((a, b) => a.localeCompare(b))[0];
}

function extractRecords(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter(isRecord);
  if (!isRecord(payload)) return [];
  const records: Record<string, unknown>[] = [];
  const stack: unknown[] = [payload];
  while (stack.length > 0) {
    const item = stack.pop();
    if (Array.isArray(item)) {
      if (item.every(isRecord)) records.push(...item);
      item.forEach(child => stack.push(child));
      continue;
    }
    if (!isRecord(item)) continue;
    Object.values(item).forEach(child => {
      if (Array.isArray(child) || isRecord(child)) stack.push(child);
    });
  }
  return records;
}

function readRecordString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isGgufPath(value: string): boolean {
  const pathname = /^https?:\/\//i.test(value) ? new URL(value).pathname : value;
  return pathname.toLowerCase().endsWith('.gguf');
}

function buildInstallStagingDir(
  stagingRoot: string,
  modelId: string,
  files: readonly LlamaCppInstallExtraFile[],
): string {
  const digest = createHash('sha256')
    .update(
      JSON.stringify({
        modelId,
        files: files.map(file => ({
          path: file.path.trim(),
          sha256: file.sha256?.trim().toLowerCase() ?? '',
        })),
      }),
    )
    .digest('hex')
    .slice(0, 24);
  return path.join(stagingRoot, digest);
}

function isInstallCancelledError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!(error instanceof Error)) return false;
  return error.name === 'AbortError' || error.message === 'Install cancelled';
}

async function probeRemoteFileSizeBytes(
  urls: readonly string[],
  signal?: AbortSignal,
): Promise<number | undefined> {
  for (const url of urls) {
    if (signal?.aborted) return undefined;
    try {
      const response = await fetch(url, { method: 'HEAD', signal });
      if (!response.ok) continue;
      const header = response.headers.get('content-length');
      const parsed = header ? Number(header) : Number.NaN;
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    } catch {
      if (signal?.aborted) return undefined;
    }
  }
  return undefined;
}

function resolveModelScopeTargetPath(modelDir: string, filePath: string): string {
  const rawSegments = filePath.split(/[\\/]+/).filter(Boolean);
  if (rawSegments.some(segment => segment === '..')) {
    throw new Error(`Unsafe model file path: ${filePath}`);
  }
  const segments = rawSegments.map(sanitizePathSegment).filter(Boolean);
  const fileName = segments.pop() || 'model.gguf';
  const normalizedFileName = fileName.toLowerCase().endsWith('.gguf')
    ? fileName
    : `${fileName}.gguf`;
  const target = path.join(modelDir, ...segments, normalizedFileName);
  assertSafeWin32PathLength(target);
  return target;
}

async function buildInstalledModelRecord(
  modelsDir: string,
  targetPath: string,
): Promise<LlamaCppModel> {
  const modelName = resolveInstalledModelName(modelsDir, targetPath);
  const detectedShards = collectSplitGgufShardPaths(targetPath);
  const shardPaths = detectedShards.length > 0 ? detectedShards : [targetPath];
  let totalSize = 0;
  for (const shardPath of shardPaths) {
    const stat = await fs.promises.stat(shardPath);
    totalSize += stat.size;
  }
  const companionMmproj = findCompanionMmproj(targetPath);
  return {
    name: modelName,
    id: modelName,
    model: modelName,
    path: targetPath,
    ...(companionMmproj
      ? { mmprojPath: companionMmproj.path, mmprojSizeBytes: companionMmproj.sizeBytes }
      : {}),
    ...(shardPaths.length > 1 ? { shardPaths } : {}),
    size: totalSize,
    source: 'modelscope',
    status: 'unloaded',
    details: { format: 'gguf' },
  };
}

function sanitizePathSegment(value: string): string {
  return sanitizeWin32PathSegment(value, 'model');
}
