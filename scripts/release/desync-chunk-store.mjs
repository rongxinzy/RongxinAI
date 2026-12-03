import { spawnSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';

const CHUNK_ID = /^[0-9a-f]{64}$/;

export function listDesyncChunkIds(indexPath, desyncBin = process.env.DESYNC_BIN || 'desync') {
  const result = spawnSync(desyncBin, ['list-chunks', indexPath], {
    encoding: 'utf8',
    stdio: 'pipe',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Could not list desync chunks for ${indexPath}: ${result.stderr.trim()}`);
  }
  return result.stdout.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
}

export async function collectDesyncChunks(
  chunkStoreDir,
  indexPath,
  listChunkIds = listDesyncChunkIds,
) {
  const listedIds = await listChunkIds(indexPath);
  const requiredIds = new Set(Array.isArray(listedIds) ? listedIds : []);
  if (
    requiredIds.size === 0 ||
    (Array.isArray(listedIds) && listedIds.some(id => !CHUNK_ID.test(id)))
  ) {
    throw new Error(`Desync index has no valid chunks: ${indexPath}`);
  }
  const rootStat = await fsp.stat(chunkStoreDir).catch(() => null);
  if (!rootStat?.isDirectory()) throw new Error(`Missing desync chunk store: ${chunkStoreDir}`);

  const chunks = [];
  const byFilename = new Map();
  async function walk(directory) {
    const entries = await fsp.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.cacnk')) {
        const stat = await fsp.stat(full);
        if (stat.size === 0) throw new Error(`Empty desync chunk: ${full}`);
        const id = entry.name.slice(0, -'.cacnk'.length);
        if (!CHUNK_ID.test(id)) throw new Error(`Unexpected desync chunk filename: ${entry.name}`);
        if (byFilename.has(entry.name)) throw new Error(`Duplicate desync chunk: ${entry.name}`);
        const chunk = { full, key: `chunks/${id.slice(0, 4)}/${id}.cacnk` };
        byFilename.set(entry.name, chunk);
        chunks.push(chunk);
      }
    }
  }
  await walk(chunkStoreDir);
  for (const id of requiredIds) {
    if (!byFilename.has(`${id}.cacnk`)) {
      throw new Error(`Missing desync chunk ${id} for ${indexPath}`);
    }
  }
  return chunks;
}
