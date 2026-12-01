#!/usr/bin/env node
/**
 * Builds a directory-level desync index (`.caidx`) and local zstd chunk store
 * from an unpacked Windows (`win-unpacked/`) or macOS (`*.app`) directory.
 *
 * Usage:
 *   node scripts/release/build-desync-bundle.mjs <source-dir> <output-index.caidx> <chunk-store-dir> [metadata-output.json]
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const CHUNK_SIZE_SPEC = process.env.DESYNC_CHUNK_SIZE || '128:512:2048';
const DESYNC_BIN = process.env.DESYNC_BIN || 'desync';

const [sourceDir, outputIndexPath, chunkStoreDir, metadataOutputPath] = process.argv.slice(2);
if (!sourceDir || !outputIndexPath || !chunkStoreDir) {
  throw new Error(
    'usage: build-desync-bundle.mjs <source-dir> <output-index.caidx> <chunk-store-dir> [metadata-output.json]',
  );
}

async function computeDirectoryBytes(dir) {
  let total = 0;
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      total += await computeDirectoryBytes(full);
    } else if (entry.isFile()) {
      const stat = await fsp.stat(full);
      total += stat.size;
    }
  }
  return total;
}

const sourceStat = await fsp.stat(sourceDir);
if (!sourceStat.isDirectory()) {
  throw new Error(`Source directory does not exist: ${sourceDir}`);
}

await fsp.mkdir(path.dirname(outputIndexPath), { recursive: true });
await fsp.mkdir(chunkStoreDir, { recursive: true });

const result = spawnSync(
  DESYNC_BIN,
  ['tar', '--index', '--chunk-size', CHUNK_SIZE_SPEC, '-s', chunkStoreDir, outputIndexPath, sourceDir],
  { stdio: 'inherit' },
);
if (result.error) throw result.error;
if (result.status !== 0) {
  throw new Error(`desync tar failed with exit code ${result.status}`);
}

const indexBytes = await fsp.readFile(outputIndexPath);
const indexSha256 = crypto.createHash('sha256').update(indexBytes).digest('hex');
const unpackedSize = await computeDirectoryBytes(sourceDir);

const metadata = {
  format: 'caidx',
  indexFilename: path.basename(outputIndexPath),
  indexSize: indexBytes.length,
  indexSha256,
  unpackedSize,
  chunkSizeSpec: CHUNK_SIZE_SPEC,
};

if (metadataOutputPath) {
  await fsp.mkdir(path.dirname(metadataOutputPath), { recursive: true });
  await fsp.writeFile(metadataOutputPath, `${JSON.stringify(metadata, null, 2)}\n`);
}

console.log(
  `[DesyncBundle] created ${outputIndexPath} (${indexBytes.length} bytes, unpacked ${unpackedSize} bytes, sha256=${indexSha256})`,
);
