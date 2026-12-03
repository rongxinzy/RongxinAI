import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

import { collectDesyncChunks } from './desync-chunk-store.mjs';

const temporaryDirectories: string[] = [];
const chunkId = 'a'.repeat(64);

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'desync-chunks-'));
  temporaryDirectories.push(root);
  const store = path.join(root, 'store');
  const index = path.join(root, 'app.caidx');
  await fs.writeFile(index, 'index');
  return { store, index };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true })),
  );
});

test('collects every required chunk with its immutable R2 key', async () => {
  const { store, index } = await fixture();
  const chunk = path.join(store, 'ab', `${chunkId}.cacnk`);
  await fs.mkdir(path.dirname(chunk), { recursive: true });
  await fs.writeFile(chunk, 'chunk');

  await expect(collectDesyncChunks(store, index, async () => [chunkId])).resolves.toEqual([
    { full: chunk, key: `chunks/aaaa/${chunkId}.cacnk` },
  ]);
});

test('rejects an incomplete chunk store before upload', async () => {
  const { store, index } = await fixture();
  await fs.mkdir(store, { recursive: true });
  await expect(collectDesyncChunks(store, index, async () => [chunkId])).rejects.toThrow(
    `Missing desync chunk ${chunkId}`,
  );
});

test('rejects duplicate or unindexed chunk identities', async () => {
  const { store, index } = await fixture();
  const first = path.join(store, 'ab', `${chunkId}.cacnk`);
  const second = path.join(store, 'cd', `${chunkId}.cacnk`);
  await fs.mkdir(path.dirname(first), { recursive: true });
  await fs.mkdir(path.dirname(second), { recursive: true });
  await fs.writeFile(first, 'first');
  await fs.writeFile(second, 'second');
  await expect(collectDesyncChunks(store, index, async () => [chunkId])).rejects.toThrow(
    'Duplicate desync chunk',
  );
  await expect(collectDesyncChunks(store, index, async () => [])).rejects.toThrow(
    'no valid chunks',
  );
});
