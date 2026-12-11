import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, test } from 'vitest';

import { extractTarZstSafely, packDeterministicTarZst } from './tarZst';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fsp.rm(dir, { recursive: true, force: true })));
});

describe('tarZst deterministic offline seed archive', () => {
  test('produces byte-for-byte identical archives despite different file mtimes', async () => {
    const srcA = await makeTempDir('zhiyuan-tarzst-a-');
    const srcB = await makeTempDir('zhiyuan-tarzst-b-');
    const outDir = await makeTempDir('zhiyuan-tarzst-out-');

    const files = [
      ['bin/run.sh', '#!/bin/sh\necho hi\n', 0o755],
      ['lib/nested/deep/module.py', 'print("ok")\n', 0o644],
      ['README.txt', 'hello deterministic world\n', 0o644],
    ] as const;

    for (const [rel, content, mode] of files) {
      for (const root of [srcA, srcB]) {
        const filePath = path.join(root, rel);
        await fsp.mkdir(path.dirname(filePath), { recursive: true });
        await fsp.writeFile(filePath, content, 'utf8');
        if (process.platform !== 'win32') {
          await fsp.chmod(filePath, mode);
        }
      }
      // Deliberately skew timestamps between srcA and srcB.
      await fsp.utimes(
        path.join(srcA, rel),
        new Date('2020-01-01T00:00:00Z'),
        new Date('2020-01-01T00:00:00Z'),
      );
      await fsp.utimes(
        path.join(srcB, rel),
        new Date('2026-12-11T12:00:00Z'),
        new Date('2026-12-11T12:00:00Z'),
      );
    }

    const archiveA = path.join(outDir, 'a.tar.zst');
    const archiveB = path.join(outDir, 'b.tar.zst');
    const resA = await packDeterministicTarZst(srcA, archiveA);
    const resB = await packDeterministicTarZst(srcB, archiveB);

    expect(resA.sha256).toBe(resB.sha256);
    expect(resA.archiveBytes).toBe(resB.archiveBytes);
    expect(resA.fileCount).toBe(3);
    expect(fs.readFileSync(archiveA).equals(fs.readFileSync(archiveB))).toBe(true);
  });

  test('round-trips long paths, Unicode filenames, executable bits, and internal symlinks', async () => {
    const src = await makeTempDir('zhiyuan-tarzst-rt-src-');
    const outDir = await makeTempDir('zhiyuan-tarzst-rt-out-');
    const dest = await makeTempDir('zhiyuan-tarzst-rt-dest-');

    const longRel = `layers/shared/${'very-long-segment-'.repeat(6)}测试/script.py`;
    const longFile = path.join(src, longRel);
    await fsp.mkdir(path.dirname(longFile), { recursive: true });
    await fsp.writeFile(longFile, 'print("你好")\n', 'utf8');

    const binFile = path.join(src, 'bin', 'tool');
    await fsp.mkdir(path.dirname(binFile), { recursive: true });
    await fsp.writeFile(binFile, '#!/bin/sh\nexit 0\n', 'utf8');
    if (process.platform !== 'win32') {
      await fsp.chmod(binFile, 0o755);
      await fsp.symlink('tool', path.join(src, 'bin', 'tool-link'));
    }

    const archive = path.join(outDir, 'seed.tar.zst');
    const packed = await packDeterministicTarZst(src, archive);
    const extracted = await extractTarZstSafely(archive, dest, {
      expectedSha256: packed.sha256,
    });

    expect(extracted.sha256).toBe(packed.sha256);
    expect(extracted.fileCount).toBe(2);
    expect(await fsp.readFile(path.join(dest, longRel), 'utf8')).toBe('print("你好")\n');

    if (process.platform !== 'win32') {
      const stat = await fsp.stat(path.join(dest, 'bin', 'tool'));
      expect((stat.mode & 0o111) !== 0).toBe(true);
      const linkTarget = await fsp.readlink(path.join(dest, 'bin', 'tool-link'));
      expect(linkTarget).toBe('tool');
    }
  });

  test('rejects SHA-256 mismatch during extraction', async () => {
    const src = await makeTempDir('zhiyuan-tarzst-hash-src-');
    const outDir = await makeTempDir('zhiyuan-tarzst-hash-out-');
    const dest = await makeTempDir('zhiyuan-tarzst-hash-dest-');

    await fsp.writeFile(path.join(src, 'a.txt'), 'payload', 'utf8');
    const archive = path.join(outDir, 'seed.tar.zst');
    await packDeterministicTarZst(src, archive);

    await expect(
      extractTarZstSafely(archive, dest, { expectedSha256: '0'.repeat(64) }),
    ).rejects.toThrow(/SHA-256 mismatch/);
  });

  test('rejects path traversal entries in malicious archives', async () => {
    const outDir = await makeTempDir('zhiyuan-tarzst-evil-out-');
    const dest = await makeTempDir('zhiyuan-tarzst-evil-dest-');

    // Hand-craft a minimal tar block with a `../escape.txt` entry.
    const header = Buffer.alloc(512);
    header.write('../escape.txt', 0, 'utf8');
    header.write('0000644\0', 100, 'ascii');
    header.write('0000000\0', 108, 'ascii');
    header.write('0000000\0', 116, 'ascii');
    header.write('00000000004\0', 124, 'ascii');
    header.write('00000000000\0', 136, 'ascii');
    header.fill(0x20, 148, 156);
    header.write('0', 156, 'ascii');
    header.write('ustar\0', 257, 'ascii');
    header.write('00', 263, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');

    const body = Buffer.alloc(512);
    body.write('evil', 0, 'utf8');
    const rawTar = Buffer.concat([header, body, Buffer.alloc(1024)]);
    const archive = path.join(outDir, 'evil.tar.zst');
    await fsp.writeFile(archive, zlib.zstdCompressSync(rawTar));

    await expect(extractTarZstSafely(archive, dest)).rejects.toThrow(/Unsafe archive path/);
    expect(fs.existsSync(path.join(path.dirname(dest), 'escape.txt'))).toBe(false);
  });

  test('rejects symlinks escaping the source directory during pack', async () => {
    if (process.platform === 'win32') return;
    const src = await makeTempDir('zhiyuan-tarzst-sym-src-');
    const outDir = await makeTempDir('zhiyuan-tarzst-sym-out-');
    await fsp.symlink('/etc/hosts', path.join(src, 'escape-link'));

    await expect(packDeterministicTarZst(src, path.join(outDir, 'bad.tar.zst'))).rejects.toThrow(
      /escapes destination root/,
    );
  });

  test('defeats multi-hop symlink-chain Tar-Slip attack and rejects missing/truncated archives cleanly', async () => {
    const outDir = await makeTempDir('zhiyuan-tarzst-sec-out-');
    const dest = await makeTempDir('zhiyuan-tarzst-sec-dest-');

    const makeHeader = (name: string, typeflag: string, size: number, linkname = ''): Buffer => {
      const h = Buffer.alloc(512);
      h.write(name, 0, 'utf8');
      h.write('0000755\0', 100, 'ascii');
      h.write('0000000\0', 108, 'ascii');
      h.write('0000000\0', 116, 'ascii');
      h.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
      h.write('00000000000\0', 136, 'ascii');
      h.fill(0x20, 148, 156);
      h.write(typeflag, 156, 'ascii');
      if (linkname) h.write(linkname, 157, 'utf8');
      h.write('ustar\0', 257, 'ascii');
      h.write('00', 263, 'ascii');
      let sum = 0;
      for (let i = 0; i < 512; i += 1) sum += h[i];
      h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
      return h;
    };

    const body = Buffer.alloc(512);
    body.write('pwned', 0, 'utf8');
    const slipTar = Buffer.concat([
      makeHeader('sub/', '5', 0),
      makeHeader('sub/up', '2', 0, '..'),
      makeHeader('sub/up/out', '2', 0, '..'),
      makeHeader('out/evil.txt', '0', 5),
      body,
      Buffer.alloc(1024),
    ]);
    const slipArchive = path.join(outDir, 'slip.tar.zst');
    await fsp.writeFile(slipArchive, zlib.zstdCompressSync(slipTar));
    await expect(extractTarZstSafely(slipArchive, dest)).rejects.toThrow();
    expect(fs.existsSync(path.join(path.dirname(dest), 'evil.txt'))).toBe(false);

    const truncatedTar = Buffer.concat([makeHeader('a.txt', '0', 5), body]);
    const truncatedArchive = path.join(outDir, 'truncated.tar.zst');
    await fsp.writeFile(truncatedArchive, zlib.zstdCompressSync(truncatedTar));
    await expect(extractTarZstSafely(truncatedArchive, dest)).rejects.toThrow(
      /Truncated tar archive/,
    );

    await expect(
      extractTarZstSafely(path.join(outDir, 'does-not-exist.tar.zst'), dest),
    ).rejects.toThrow();
  });

  test('dereferenceSymlinks materializes internal symlinks as regular files (Windows-safe)', async () => {
    if (process.platform === 'win32') return;
    const src = await makeTempDir('zhiyuan-tarzst-deref-src-');
    const outDir = await makeTempDir('zhiyuan-tarzst-deref-out-');
    const dest = await makeTempDir('zhiyuan-tarzst-deref-dest-');

    await fsp.writeFile(path.join(src, 'python3.exe'), 'py-bin', 'utf8');
    await fsp.symlink('python3.exe', path.join(src, 'python.exe'));

    const archive = path.join(outDir, 'deref.tar.zst');
    await packDeterministicTarZst(src, archive, { dereferenceSymlinks: true });
    await extractTarZstSafely(archive, dest);

    const linkStat = await fsp.lstat(path.join(dest, 'python.exe'));
    expect(linkStat.isSymbolicLink()).toBe(false);
    expect(linkStat.isFile()).toBe(true);
    expect(await fsp.readFile(path.join(dest, 'python.exe'), 'utf8')).toBe('py-bin');
  });
});
