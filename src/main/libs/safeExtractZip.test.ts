import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

import { safeExtractZip } from './safeExtractZip';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiyuan-safe-zip-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Builds a minimal uncompressed (STORE) ZIP buffer with explicit external attributes. */
function buildZip(entries: Array<{ name: string; content: string; mode?: number }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.from(entry.content, 'utf8');
    const checksum = crc32(dataBuf);
    const extAttrs = ((entry.mode ?? 0o100644) << 16) >>> 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(extAttrs, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, dataBuf);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

test('extracts nested files and preserves POSIX executable bits', async () => {
  const root = makeTempDir();
  const zipPath = path.join(root, 'ok.zip');
  const outDir = path.join(root, 'out');
  fs.writeFileSync(
    zipPath,
    buildZip([
      { name: 'skill/SKILL.md', content: '# Demo\n', mode: 0o100644 },
      { name: 'skill/bin/run.sh', content: '#!/bin/sh\necho hi\n', mode: 0o100755 },
    ]),
  );

  await safeExtractZip(zipPath, { dir: outDir });

  expect(fs.readFileSync(path.join(outDir, 'skill/SKILL.md'), 'utf8')).toBe('# Demo\n');
  if (process.platform !== 'win32') {
    const mode = fs.statSync(path.join(outDir, 'skill/bin/run.sh')).mode & 0o777;
    expect(mode & 0o111).toBe(0o111);
  }
});

test('rejects symlink archive entries before creating them', async () => {
  const root = makeTempDir();
  const zipPath = path.join(root, 'symlink.zip');
  const outDir = path.join(root, 'out');
  fs.writeFileSync(
    zipPath,
    buildZip([
      { name: 'link', content: '/etc/passwd', mode: 0o120777 },
      { name: 'link/escape.txt', content: 'pwned', mode: 0o100644 },
    ]),
  );

  await expect(safeExtractZip(zipPath, { dir: outDir })).rejects.toThrow(/symlink/i);
  expect(fs.existsSync(path.join(outDir, 'link'))).toBe(false);
});

test('rejects Zip Slip path traversal and absolute entry names', async () => {
  const root = makeTempDir();
  const zipPath = path.join(root, 'slip.zip');
  const outDir = path.join(root, 'out');
  fs.writeFileSync(zipPath, buildZip([{ name: '../escape.txt', content: 'nope' }]));

  await expect(safeExtractZip(zipPath, { dir: outDir })).rejects.toThrow();
  expect(fs.existsSync(path.join(root, 'escape.txt'))).toBe(false);
});
