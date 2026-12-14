import fs from 'fs';
import path from 'path';

import type { LlamaCppModel } from '../../shared/llamacpp';
import { ggufSupportsThinkingToggle } from './ggufMetadata';
import { isPathInside } from '../pathContainment';
import { LOCAL_GGUF_CATALOG_LIMIT } from './llamacppModelCatalogLimits';

export { isPathInside };

const MMPROJ_FILE_PATTERN = /(?:^|[._-])mmproj(?:[._-]|$)/i;
const SPLIT_GGUF_SHARD_PATTERN = /^(.*?)-(\d{5})-of-(\d{5})\.gguf$/i;

export function scanLocalGgufModels(modelsDir: string): LlamaCppModel[] {
  const root = path.resolve(modelsDir);
  const nameCounts = new Map<string, number>();
  return walkGgufFiles(root).flatMap<LlamaCppModel>(filePath => {
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!stat?.isFile()) return [];
    const shardPaths = collectSplitGgufShardPaths(filePath);
    const totalSize = shardPaths.reduce((sum, shardPath) => {
      const shardStat =
        shardPath === filePath ? stat : fs.statSync(shardPath, { throwIfNoEntry: false });
      return sum + (shardStat?.isFile() ? shardStat.size : 0);
    }, 0);
    const companionMmproj = findCompanionMmproj(filePath);
    const baseName = resolveInstalledModelName(root, filePath);
    const count = nameCounts.get(baseName) ?? 0;
    nameCounts.set(baseName, count + 1);
    const name = count === 0 ? baseName : `${baseName}/${path.basename(filePath, '.gguf')}`;
    return [
      {
        name,
        id: name,
        model: name,
        path: filePath,
        ...(companionMmproj
          ? { mmprojPath: companionMmproj.path, mmprojSizeBytes: companionMmproj.sizeBytes }
          : {}),
        ...(shardPaths.length > 1 ? { shardPaths } : {}),
        modified_at: stat.mtime.toISOString(),
        size: totalSize,
        supportsThinkingToggle: ggufSupportsThinkingToggle(filePath),
        source: filePath.includes(`${path.sep}modelscope${path.sep}`) ? 'modelscope' : 'local',
        status: 'unloaded',
        details: {
          format: 'gguf',
          quantization_level: inferQuantizationFromFilename(path.basename(filePath)),
        },
      },
    ];
  });
}

/**
 * Returns all shard paths belonging to a split-GGUF model (including primaryPath),
 * or `[primaryPath]` for a single-file GGUF.
 */
export function collectSplitGgufShardPaths(primaryPath: string): string[] {
  const resolved = path.resolve(primaryPath);
  const fileName = path.basename(resolved);
  const match = fileName.match(SPLIT_GGUF_SHARD_PATTERN);
  if (!match) return [resolved];

  const [, prefix, , totalPart] = match;
  const dir = path.dirname(resolved);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [resolved];
  }
  const normalizedPrefix = prefix.toLowerCase();
  const shards = entries
    .filter(entry => {
      if (!entry.isFile()) return false;
      const candidateMatch = entry.name.match(SPLIT_GGUF_SHARD_PATTERN);
      return (
        candidateMatch !== null &&
        candidateMatch[1].toLowerCase() === normalizedPrefix &&
        candidateMatch[3] === totalPart
      );
    })
    .map(entry => path.join(dir, entry.name))
    .sort((left, right) => left.localeCompare(right));
  return shards.length > 0 ? shards : [resolved];
}

/**
 * Finds a companion mmproj GGUF in the same directory as `modelPath`,
 * preferring f16/bf16 when multiple projectors are present.
 */
export function findCompanionMmproj(
  modelPath: string,
): { path: string; sizeBytes: number } | undefined {
  const dir = path.dirname(path.resolve(modelPath));
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const candidates = entries
    .filter(
      entry =>
        entry.isFile() &&
        entry.name.toLowerCase().endsWith('.gguf') &&
        MMPROJ_FILE_PATTERN.test(entry.name),
    )
    .map(entry => path.join(dir, entry.name))
    .sort((left, right) => left.localeCompare(right));
  if (candidates.length === 0) return undefined;
  const chosen =
    candidates.find(candidate =>
      /(?:^|[._-])(?:bf16|f16)(?:[._-]|$)/i.test(path.basename(candidate)),
    ) ?? candidates[0];
  const stat = fs.statSync(chosen, { throwIfNoEntry: false });
  if (!stat?.isFile()) return undefined;
  return { path: chosen, sizeBytes: stat.size };
}

/**
 * Returns every sibling file that should be removed when deleting `modelPath`:
 * all split-GGUF shards plus companion mmproj file(s) when no other model GGUF
 * remains in the same directory.
 */
export function collectModelDeleteFilePaths(modelPath: string): string[] {
  const resolved = path.resolve(modelPath);
  const shardPaths = collectSplitGgufShardPaths(resolved);
  const shardSet = new Set(shardPaths.map(item => path.resolve(item)));
  const dir = path.dirname(resolved);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return shardPaths;
  }

  const mmprojPaths: string[] = [];
  let hasOtherModelGguf = false;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.gguf')) continue;
    const candidate = path.resolve(dir, entry.name);
    if (shardSet.has(candidate)) continue;
    if (MMPROJ_FILE_PATTERN.test(entry.name)) {
      mmprojPaths.push(candidate);
    } else {
      hasOtherModelGguf = true;
    }
  }
  return hasOtherModelGguf ? shardPaths : [...shardPaths, ...mmprojPaths];
}

export function resolveInstalledModelName(modelsDir: string, modelPath: string): string {
  const root = path.resolve(modelsDir);
  const target = path.resolve(modelPath);
  const relative = path.relative(root, target);
  const parent = path.dirname(relative);
  if (!parent || parent === '.') return path.basename(target, '.gguf');
  return path.basename(parent);
}

function walkGgufFiles(dir: string): string[] {
  const files: string[] = [];
  const ancestors = new Set<string>();
  let entries = 0;
  function visit(directory: string): void {
    let realDirectory: string;
    let names: fs.Dirent[];
    try {
      realDirectory = fs.realpathSync(directory);
      if (ancestors.has(realDirectory)) return;
      names = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    entries += names.length;
    if (
      entries > LOCAL_GGUF_CATALOG_LIMIT.Entries ||
      ancestors.size >= LOCAL_GGUF_CATALOG_LIMIT.DirectoryDepth
    )
      throw new Error('Local model directory scan limit exceeded.');

    ancestors.add(realDirectory);
    for (const name of names) {
      const candidate = path.join(directory, name.name);
      let target: fs.Dirent | fs.Stats | undefined = name;
      if (name.isSymbolicLink()) {
        try {
          target = fs.statSync(candidate, { throwIfNoEntry: false });
        } catch {
          continue;
        }
      }
      if (target?.isDirectory()) {
        visit(candidate);
      } else if (
        target?.isFile() &&
        name.name.toLowerCase().endsWith('.gguf') &&
        !MMPROJ_FILE_PATTERN.test(name.name)
      ) {
        // Register a split model under its first file only.
        const shard = name.name.match(/-(\d{5})-of-\d{5}\.gguf$/i);
        if (shard && shard[1] !== '00001') continue;
        if (files.length >= LOCAL_GGUF_CATALOG_LIMIT.Models)
          throw new Error('Local model catalog limit exceeded.');
        files.push(candidate);
      }
    }
    ancestors.delete(realDirectory);
  }
  visit(dir);
  return files;
}

function inferQuantizationFromFilename(fileName: string): string | undefined {
  return fileName
    .toUpperCase()
    .match(/\b(Q[2-8](?:_[A-Z0-9]+){0,3}|F16|F32|BF16|IQ[1-4]_[A-Z0-9_]+)\b/)?.[1];
}
