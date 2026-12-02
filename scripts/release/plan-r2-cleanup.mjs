import fs from 'node:fs/promises';
import path from 'node:path';

import { isPreviousReleaseProtected, RETENTION_MS } from './cleanup-retention.mjs';
import {
  loadTrustedReleaseKey,
  readAndVerifyCollection,
  referencedObjectKeys,
} from './update-manifest-lib.mjs';

/** Orphan desync chunks are kept for 7 days to protect in-flight releases and active downloads. */
export const CHUNK_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const [
  stablePath,
  previousPath,
  previousHeadPath,
  activeGeneration,
  previousGeneration,
  objectListPath,
  outputDirectory,
  activeChunksPath = '-',
] = process.argv.slice(2);
if (
  !stablePath ||
  !previousPath ||
  !previousHeadPath ||
  !activeGeneration ||
  !previousGeneration ||
  !objectListPath ||
  !outputDirectory
) {
  throw new Error(
    'usage: plan-r2-cleanup.mjs <stable> <previous-or-dash> <previous-head-or-dash> <active-generation-or-dash> <previous-generation-or-dash> <object-list> <output-dir> [active-chunks-file-or-dash]',
  );
}
for (const generation of [activeGeneration, previousGeneration]) {
  if (generation !== '-' && !/^[A-Za-z0-9._-]+$/.test(generation)) {
    throw new Error(`Invalid generation identifier: ${generation}`);
  }
}

const now = Date.now();
const cutoff = now - RETENTION_MS;
const chunkCutoff = now - CHUNK_GRACE_MS;
const trustedKey = loadTrustedReleaseKey();
const stableEntries = await readAndVerifyCollection(stablePath, trustedKey);
const referencedKeys = referencedObjectKeys(stableEntries);
const protectedGenerationPrefixes = new Set();
if (activeGeneration !== '-') {
  protectedGenerationPrefixes.add(`generations/${activeGeneration}/`);
}

if (previousPath !== '-' && previousHeadPath !== '-') {
  const previousHead = JSON.parse(await fs.readFile(previousHeadPath, 'utf8'));
  if (isPreviousReleaseProtected(previousHead, now)) {
    const previousEntries = await readAndVerifyCollection(previousPath, trustedKey);
    for (const key of referencedObjectKeys(previousEntries)) referencedKeys.add(key);
    if (previousGeneration !== '-') {
      protectedGenerationPrefixes.add(`generations/${previousGeneration}/`);
    }
  }
}

const activeChunkKeys = new Set();
const canSweepChunks = activeChunksPath !== '-';
if (canSweepChunks) {
  const raw = await fs.readFile(activeChunksPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    activeChunkKeys.add(trimmed.startsWith('chunks/') ? trimmed : `chunks/${trimmed.slice(0, 4)}/${trimmed}.cacnk`);
  }
}

const objectList = JSON.parse(await fs.readFile(objectListPath, 'utf8'));
const objects = Array.isArray(objectList.Contents) ? objectList.Contents : [];
const keysToDelete = objects
  .filter(object => {
    if (!object || typeof object.Key !== 'string') return false;
    const lastModified = Date.parse(object.LastModified);
    if (!Number.isFinite(lastModified)) return false;

    if (object.Key.startsWith('chunks/')) {
      if (!canSweepChunks) return false;
      if (activeChunkKeys.has(object.Key)) return false;
      return lastModified < chunkCutoff;
    }

    if (
      (!object.Key.startsWith('releases/') && !object.Key.startsWith('generations/')) ||
      referencedKeys.has(object.Key) ||
      [...protectedGenerationPrefixes].some(prefix => object.Key.startsWith(prefix))
    ) {
      return false;
    }
    return lastModified < cutoff;
  })
  .map(object => object.Key);

await fs.mkdir(outputDirectory, { recursive: true });
for (let index = 0; index < keysToDelete.length; index += 1000) {
  const batch = keysToDelete.slice(index, index + 1000);
  const batchPath = path.join(
    outputDirectory,
    `delete-${String(index / 1000 + 1).padStart(3, '0')}.json`,
  );
  await fs.writeFile(
    batchPath,
    JSON.stringify({ Objects: batch.map(Key => ({ Key })), Quiet: true }),
  );
}

console.log(
  `[UpdateRelease] planned deletion of ${keysToDelete.length} unreferenced objects (chunk mark-and-sweep=${canSweepChunks})`,
);
