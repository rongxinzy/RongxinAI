import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

const TAR_BLOCK_SIZE = 512;
const ZERO_BLOCK = Buffer.alloc(TAR_BLOCK_SIZE);
const USTAR_MAGIC = 'ustar\0';
const USTAR_VERSION = '00';
const DEFAULT_ZSTD_LEVEL = 6;
const MAX_TAR_ENTRY_COUNT = 250_000;
const MAX_PAX_HEADER_BYTES = 64 * 1024;

export interface PackTarZstOptions {
  compressionLevel?: number;
  exclude?: (relativePosixPath: string, entryName: string) => boolean;
  /** Materialize internal symlinks as regular copies (recommended for Windows seeds to avoid EPERM). */
  dereferenceSymlinks?: boolean;
}

export interface PackTarZstResult {
  sha256: string;
  archiveBytes: number;
  unpackedBytes: number;
  fileCount: number;
}

export interface ExtractTarZstOptions {
  expectedSha256?: string;
  signal?: AbortSignal;
}

export interface ExtractTarZstResult {
  sha256: string;
  fileCount: number;
  unpackedBytes: number;
}

type TarEntryType = '0' | '2' | '5';

interface StagedEntry {
  relPosix: string;
  absPath: string;
  type: TarEntryType;
  size: number;
  mode: number;
  linkTarget: string;
}

function toPosixPath(value: string): string {
  return value.replaceAll('\\', '/');
}

function truncateUtf8(value: string, maxBytes: number): string {
  const buf = Buffer.from(value, 'utf8');
  if (buf.length <= maxBytes) return value;
  let end = maxBytes;
  // Walk back past any UTF-8 continuation byte (10xxxxxx) to avoid splitting a multi-byte char.
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString('utf8');
}

function writeOctal(target: Buffer, offset: number, length: number, value: number): void {
  const digits = Math.max(0, Math.floor(value)).toString(8);
  const padded = digits.padStart(length - 1, '0');
  if (padded.length > length - 1) {
    throw new Error(`Tar header octal overflow for value ${value} in ${length} bytes`);
  }
  target.write(`${padded}\0`, offset, length, 'ascii');
}

function encodePaxRecord(key: string, value: string): Buffer {
  const payload = ` ${key}=${value}\n`;
  let totalLength = Buffer.byteLength(payload, 'utf8') + 1;
  while (true) {
    const prefix = String(totalLength);
    const computed = Buffer.byteLength(prefix, 'ascii') + Buffer.byteLength(payload, 'utf8');
    if (computed === totalLength) {
      return Buffer.from(`${prefix}${payload}`, 'utf8');
    }
    totalLength = computed;
  }
}

function buildTarHeader(options: {
  name: string;
  mode: number;
  size: number;
  typeflag: string;
  linkname?: string;
}): Buffer {
  const header = Buffer.alloc(TAR_BLOCK_SIZE);
  Buffer.from(truncateUtf8(options.name, 99), 'utf8').copy(header, 0);
  writeOctal(header, 100, 8, options.mode & 0o7777);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, options.size);
  writeOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header.write(options.typeflag, 156, 1, 'ascii');
  if (options.linkname) {
    Buffer.from(truncateUtf8(options.linkname, 99), 'utf8').copy(header, 157);
  }
  header.write(USTAR_MAGIC, 257, 6, 'ascii');
  header.write(USTAR_VERSION, 263, 2, 'ascii');

  let checksum = 0;
  for (let index = 0; index < TAR_BLOCK_SIZE; index += 1) {
    checksum += header[index];
  }
  const checksumText = checksum.toString(8).padStart(6, '0');
  header.write(`${checksumText}\0 `, 148, 8, 'ascii');
  return header;
}

function needsPaxHeader(relPosix: string, linkTarget: string, size: number): boolean {
  const nonAscii = /[^\x20-\x7e]/;
  return (
    Buffer.byteLength(relPosix, 'utf8') > 99 ||
    Buffer.byteLength(linkTarget, 'utf8') > 99 ||
    nonAscii.test(relPosix) ||
    nonAscii.test(linkTarget) ||
    size > 0o77777777777
  );
}

function buildPaxBlocks(relPosix: string, linkTarget: string, size: number): Buffer {
  const records: Buffer[] = [encodePaxRecord('path', relPosix)];
  if (linkTarget) {
    records.push(encodePaxRecord('linkpath', linkTarget));
  }
  if (size > 0o77777777777) {
    records.push(encodePaxRecord('size', String(size)));
  }
  const paxBody = Buffer.concat(records);
  const paxHeader = buildTarHeader({
    name: 'PaxHeaders/entry',
    mode: 0o644,
    size: paxBody.length,
    typeflag: 'x',
  });
  const paddingLength = (TAR_BLOCK_SIZE - (paxBody.length % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
  return paddingLength > 0
    ? Buffer.concat([paxHeader, paxBody, Buffer.alloc(paddingLength)])
    : Buffer.concat([paxHeader, paxBody]);
}

function normalizePosixTarPath(rawPath: string): string {
  const unified = toPosixPath(rawPath).replace(/^\.\//, '').replace(/\/+$/, '');
  if (!unified || unified === '.') return '';
  if (unified.startsWith('/') || /^[a-zA-Z]:/.test(unified) || unified.includes('\0')) {
    throw new Error(`Unsafe archive path rejected: ${rawPath}`);
  }
  const segments = unified.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new Error(`Unsafe archive path segment rejected: ${rawPath}`);
    }
  }
  return segments.join('/');
}

function assertPathWithinRoot(rootDir: string, candidatePath: string): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Archive entry escapes destination root: ${candidatePath}`);
  }
}

/**
 * Verify that no ancestor directory between `realRoot` and `targetPath` is a symlink,
 * defeating symlink-chain Tar-Slip attacks.
 */
async function assertNoSymlinkInAncestors(realRoot: string, targetPath: string): Promise<void> {
  const rel = path.relative(realRoot, path.resolve(targetPath));
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Archive entry escapes destination root: ${targetPath}`);
  }
  const parts = rel.split(path.sep).filter(Boolean);
  let cursor = realRoot;
  // Walk all parent components (exclude leaf itself, which the caller handles).
  for (let i = 0; i < parts.length - 1; i += 1) {
    cursor = path.join(cursor, parts[i]);
    try {
      const stat = await fsp.lstat(cursor);
      if (stat.isSymbolicLink()) {
        throw new Error(`Archive entry traverses symlink ancestor: ${cursor}`);
      }
      if (!stat.isDirectory()) {
        throw new Error(`Archive entry parent is not a directory: ${cursor}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        break;
      }
      throw error;
    }
  }
}

async function ensureSafeParentDir(realRoot: string, destination: string): Promise<void> {
  await assertNoSymlinkInAncestors(realRoot, destination);
  const parentDir = path.dirname(destination);
  await fsp.mkdir(parentDir, { recursive: true });
  const realParent = await fsp.realpath(parentDir);
  assertPathWithinRoot(realRoot, realParent);
}

async function unlinkIfSymlink(targetPath: string): Promise<void> {
  try {
    const stat = await fsp.lstat(targetPath);
    if (stat.isSymbolicLink()) {
      await fsp.unlink(targetPath);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}

async function collectDeterministicEntries(
  sourceRoot: string,
  options: PackTarZstOptions,
): Promise<StagedEntry[]> {
  const realRoot = await fsp.realpath(path.resolve(sourceRoot));
  const entries: StagedEntry[] = [];

  const visit = async (currentDir: string, relPrefix: string): Promise<void> => {
    const dirents = await fsp.readdir(currentDir, { withFileTypes: true });
    dirents.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

    for (const dirent of dirents) {
      const relPosix = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
      if (options.exclude?.(relPosix, dirent.name)) {
        continue;
      }

      const absPath = path.join(currentDir, dirent.name);
      const stat = await fsp.lstat(absPath);

      if (stat.isDirectory()) {
        entries.push({
          relPosix,
          absPath,
          type: '5',
          size: 0,
          mode: 0o755,
          linkTarget: '',
        });
        await visit(absPath, relPosix);
        continue;
      }

      if (stat.isSymbolicLink()) {
        const rawTarget = await fsp.readlink(absPath);
        const resolvedTarget = path.resolve(path.dirname(absPath), rawTarget);
        assertPathWithinRoot(realRoot, resolvedTarget);
        const realTarget = await fsp.realpath(resolvedTarget);
        assertPathWithinRoot(realRoot, realTarget);

        if (options.dereferenceSymlinks) {
          const targetStat = await fsp.stat(realTarget);
          if (targetStat.isDirectory()) {
            entries.push({
              relPosix,
              absPath: realTarget,
              type: '5',
              size: 0,
              mode: 0o755,
              linkTarget: '',
            });
            await visit(realTarget, relPosix);
          } else if (targetStat.isFile()) {
            entries.push({
              relPosix,
              absPath: realTarget,
              type: '0',
              size: targetStat.size,
              mode: (targetStat.mode & 0o111) !== 0 ? 0o755 : 0o644,
              linkTarget: '',
            });
          }
          continue;
        }

        const normalizedLink = path.isAbsolute(rawTarget)
          ? toPosixPath(path.relative(path.dirname(absPath), realTarget))
          : toPosixPath(rawTarget);
        entries.push({
          relPosix,
          absPath,
          type: '2',
          size: 0,
          mode: 0o777,
          linkTarget: normalizedLink,
        });
        continue;
      }

      if (stat.isFile()) {
        entries.push({
          relPosix,
          absPath,
          type: '0',
          size: stat.size,
          mode: (stat.mode & 0o111) !== 0 ? 0o755 : 0o644,
          linkTarget: '',
        });
      }
    }
  };

  await visit(realRoot, '');
  return entries;
}

async function writeBuffer(stream: NodeJS.WritableStream, chunk: Buffer): Promise<void> {
  if (!stream.write(chunk)) {
    await new Promise<void>((resolve, reject) => {
      const onDrain = (): void => {
        cleanup();
        resolve();
      };
      const onError = (error: Error): void => {
        cleanup();
        reject(error);
      };
      const cleanup = (): void => {
        stream.off('drain', onDrain);
        stream.off('error', onError);
      };
      stream.once('drain', onDrain);
      stream.once('error', onError);
    });
  }
}

/**
 * Pack a directory into a reproducible `.tar.zst` archive using Node 24's built-in libzstd.
 */
export async function packDeterministicTarZst(
  sourceDir: string,
  outputFile: string,
  options: PackTarZstOptions = {},
): Promise<PackTarZstResult> {
  const entries = await collectDeterministicEntries(sourceDir, options);
  await fsp.mkdir(path.dirname(outputFile), { recursive: true });

  const tempOutput = `${outputFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const level = options.compressionLevel ?? DEFAULT_ZSTD_LEVEL;
  const compressor = zlib.createZstdCompress({
    params: {
      [zlib.constants.ZSTD_c_compressionLevel]: level,
      [zlib.constants.ZSTD_c_checksumFlag]: 1,
    },
  });
  const hash = crypto.createHash('sha256');
  let archiveBytes = 0;

  const hasher = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      archiveBytes += chunk.length;
      callback(null, chunk);
    },
  });

  const fileOut = fs.createWriteStream(tempOutput);
  const sinkDone = pipeline(compressor, hasher, fileOut);

  let unpackedBytes = 0;
  let fileCount = 0;

  try {
    for (const entry of entries) {
      const headerPath = entry.type === '5' ? `${entry.relPosix}/` : entry.relPosix;
      if (needsPaxHeader(headerPath, entry.linkTarget, entry.size)) {
        await writeBuffer(compressor, buildPaxBlocks(headerPath, entry.linkTarget, entry.size));
      }

      const header = buildTarHeader({
        name: headerPath,
        mode: entry.mode,
        size: entry.size > 0o77777777777 ? 0 : entry.size,
        typeflag: entry.type,
        linkname: entry.linkTarget,
      });
      await writeBuffer(compressor, header);

      if (entry.type === '0') {
        fileCount += 1;
        unpackedBytes += entry.size;
        let streamedBytes = 0;
        if (entry.size > 0) {
          for await (const chunk of fs.createReadStream(entry.absPath)) {
            const buf = chunk as Buffer;
            streamedBytes += buf.length;
            await writeBuffer(compressor, buf);
          }
          if (streamedBytes !== entry.size) {
            throw new Error(
              `File size changed during archive packing (${entry.relPosix}: expected ${entry.size}, read ${streamedBytes})`,
            );
          }
          const remainder = entry.size % TAR_BLOCK_SIZE;
          if (remainder > 0) {
            await writeBuffer(compressor, Buffer.alloc(TAR_BLOCK_SIZE - remainder));
          }
        }
      }
    }

    await writeBuffer(compressor, ZERO_BLOCK);
    await writeBuffer(compressor, ZERO_BLOCK);
    compressor.end();
    await sinkDone;

    await fsp.rename(tempOutput, outputFile);
    return {
      sha256: hash.digest('hex'),
      archiveBytes,
      unpackedBytes,
      fileCount,
    };
  } catch (error) {
    compressor.destroy(error instanceof Error ? error : new Error(String(error)));
    await sinkDone.catch(() => {});
    await fsp.rm(tempOutput, { force: true }).catch(() => {});
    throw error;
  }
}

function parseOctalField(buffer: Buffer, offset: number, length: number): number {
  const raw = buffer
    .subarray(offset, offset + length)
    .toString('ascii')
    .replace(/\0.*$/, '')
    .trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) {
    throw new Error(`Invalid tar octal field: ${raw}`);
  }
  return Number.parseInt(raw, 8);
}

function parsePaxRecords(payload: Buffer): Record<string, string> {
  const result: Record<string, string> = {};
  let offset = 0;
  while (offset < payload.length) {
    const spaceIndex = payload.indexOf(0x20, offset);
    if (spaceIndex === -1) {
      throw new Error('Malformed PAX record: missing length delimiter');
    }
    const lengthText = payload.subarray(offset, spaceIndex).toString('ascii');
    if (!/^\d+$/.test(lengthText)) {
      throw new Error(`Malformed PAX record length: ${lengthText}`);
    }
    const recordLength = Number.parseInt(lengthText, 10);
    const recordEnd = offset + recordLength;
    if (recordLength <= 0 || recordEnd > payload.length || recordEnd <= spaceIndex + 1) {
      throw new Error(`PAX record length out of bounds: ${recordLength}`);
    }
    const body = payload.subarray(spaceIndex + 1, recordEnd - 1).toString('utf8');
    const equalIndex = body.indexOf('=');
    if (equalIndex > 0) {
      result[body.slice(0, equalIndex)] = body.slice(equalIndex + 1);
    }
    offset = recordEnd;
  }
  return result;
}

function isZeroBlock(block: Buffer): boolean {
  for (let index = 0; index < block.length; index += 1) {
    if (block[index] !== 0) return false;
  }
  return true;
}

function verifyHeaderChecksum(header: Buffer): void {
  const expected = parseOctalField(header, 148, 8);
  let actual = 0;
  for (let index = 0; index < TAR_BLOCK_SIZE; index += 1) {
    actual += index >= 148 && index < 156 ? 0x20 : header[index];
  }
  if (actual !== expected) {
    throw new Error(`Tar header checksum mismatch (expected ${expected}, got ${actual})`);
  }
}

class AsyncByteQueue {
  private readonly chunks: Buffer[] = [];
  private offset = 0;
  private totalBuffered = 0;

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.totalBuffered += chunk.length;
  }

  get available(): number {
    return this.totalBuffered;
  }

  readExact(length: number): Buffer {
    if (length === 0) return Buffer.alloc(0);
    if (this.totalBuffered < length) {
      throw new Error(
        `Unexpected end of tar stream (needed ${length}, have ${this.totalBuffered})`,
      );
    }
    const out = Buffer.allocUnsafe(length);
    let written = 0;
    while (written < length) {
      const head = this.chunks[0];
      const remainingInHead = head.length - this.offset;
      const take = Math.min(remainingInHead, length - written);
      head.copy(out, written, this.offset, this.offset + take);
      written += take;
      this.offset += take;
      this.totalBuffered -= take;
      if (this.offset === head.length) {
        this.chunks.shift();
        this.offset = 0;
      }
    }
    return out;
  }
}

/**
 * Safely extract a `.tar.zst` archive into `targetDir` with streaming SHA-256 verification,
 * proper stream error propagation, and realpath / ancestor-symlink Tar-Slip defenses.
 */
export async function extractTarZstSafely(
  archivePath: string,
  targetDir: string,
  options: ExtractTarZstOptions = {},
): Promise<ExtractTarZstResult> {
  const resolvedTarget = path.resolve(targetDir);
  await fsp.mkdir(resolvedTarget, { recursive: true });
  const realRoot = await fsp.realpath(resolvedTarget);

  const hash = crypto.createHash('sha256');
  const fileStream = fs.createReadStream(archivePath);
  const decompressor = zlib.createZstdDecompress();

  const hasher = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (options.signal?.aborted) {
        callback(new Error('Extraction aborted'));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    },
  });

  // Forward upstream stream errors into decompressor so file I/O or abort errors never crash Node.
  const forwardError = (err: Error): void => {
    if (!decompressor.destroyed) {
      decompressor.destroy(err);
    }
  };
  fileStream.on('error', forwardError);
  hasher.on('error', forwardError);
  fileStream.pipe(hasher).pipe(decompressor);

  const queue = new AsyncByteQueue();
  const iterator = decompressor[Symbol.asyncIterator]();

  const ensureBytes = async (needed: number): Promise<boolean> => {
    while (queue.available < needed) {
      const next = await iterator.next();
      if (next.done) return false;
      queue.push(next.value as Buffer);
    }
    return true;
  };

  let pendingPax: Record<string, string> | null = null;
  let fileCount = 0;
  let unpackedBytes = 0;
  let entryCount = 0;
  let sawEndOfArchive = false;

  try {
    while (await ensureBytes(TAR_BLOCK_SIZE)) {
      if (options.signal?.aborted) {
        throw new Error('Extraction aborted');
      }
      const header = queue.readExact(TAR_BLOCK_SIZE);
      if (isZeroBlock(header)) {
        sawEndOfArchive = true;
        while (!(await iterator.next()).done) {
          // drain trailing bytes so fileStream finishes SHA-256 hashing
        }
        break;
      }

      verifyHeaderChecksum(header);
      entryCount += 1;
      if (entryCount > MAX_TAR_ENTRY_COUNT) {
        throw new Error(`Archive exceeds maximum entry count (${MAX_TAR_ENTRY_COUNT})`);
      }

      const typeflag = String.fromCharCode(header[156] || 0x30);
      const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
      const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
      const rawLinkName = header.subarray(157, 257).toString('utf8').replace(/\0.*$/, '');
      const headerSize = parseOctalField(header, 124, 12);
      const mode = parseOctalField(header, 100, 8);

      if (typeflag === 'x') {
        if (headerSize > MAX_PAX_HEADER_BYTES) {
          throw new Error(`PAX header exceeds maximum allowed size (${headerSize} bytes)`);
        }
        const paddedSize = Math.ceil(headerSize / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
        if (!(await ensureBytes(paddedSize))) {
          throw new Error('Truncated PAX extended header in archive');
        }
        const rawPax = queue.readExact(paddedSize).subarray(0, headerSize);
        pendingPax = parsePaxRecords(rawPax);
        continue;
      }

      const fullRawName = pendingPax?.path ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
      const linkTarget = pendingPax?.linkpath ?? rawLinkName;
      const entrySize = pendingPax?.size ? Number.parseInt(pendingPax.size, 10) : headerSize;
      pendingPax = null;

      if (!Number.isFinite(entrySize) || entrySize < 0) {
        throw new Error(`Invalid tar entry size for ${fullRawName}`);
      }

      const normalizedPath = normalizePosixTarPath(fullRawName);
      const paddedSize = Math.ceil(entrySize / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;

      if (!normalizedPath) {
        if (paddedSize > 0) {
          if (!(await ensureBytes(paddedSize))) {
            throw new Error('Truncated tar entry payload');
          }
          queue.readExact(paddedSize);
        }
        continue;
      }

      const destination = path.join(realRoot, ...normalizedPath.split('/'));
      assertPathWithinRoot(realRoot, destination);

      if (typeflag === '5') {
        await ensureSafeParentDir(realRoot, destination);
        await unlinkIfSymlink(destination);
        await fsp.mkdir(destination, { recursive: true });
        continue;
      }

      if (typeflag === '2') {
        if (path.isAbsolute(linkTarget) || /^[a-zA-Z]:/.test(linkTarget)) {
          throw new Error(`Absolute symlink target rejected: ${linkTarget}`);
        }
        await ensureSafeParentDir(realRoot, destination);
        const resolvedLinkTarget = path.resolve(path.dirname(destination), linkTarget);
        assertPathWithinRoot(realRoot, resolvedLinkTarget);
        // Reject parent traversals in symlink targets that resolve to an ancestor of destination
        // or traverse existing symlinks (prevents multi-hop Tar-Slip symlink chains).
        await assertNoSymlinkInAncestors(realRoot, resolvedLinkTarget);
        try {
          const existingTargetStat = await fsp.lstat(resolvedLinkTarget);
          if (existingTargetStat.isSymbolicLink() || existingTargetStat.isDirectory()) {
            throw new Error(`Directory or chained symlink target rejected: ${linkTarget}`);
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw err;
          }
        }
        await fsp.rm(destination, { force: true }).catch(() => {});
        await fsp.symlink(linkTarget, destination);
        continue;
      }

      if (typeflag === '0' || typeflag === '\0') {
        await ensureSafeParentDir(realRoot, destination);
        await unlinkIfSymlink(destination);
        const out = fs.createWriteStream(destination, {
          mode: process.platform === 'win32' ? 0o666 : mode || 0o644,
        });
        let remaining = entrySize;
        try {
          while (remaining > 0) {
            const chunkSize = Math.min(remaining, 64 * 1024);
            if (!(await ensureBytes(chunkSize))) {
              throw new Error(`Truncated file data for ${normalizedPath}`);
            }
            await writeBuffer(out, queue.readExact(chunkSize));
            remaining -= chunkSize;
          }
          await new Promise<void>((resolve, reject) => {
            // On Windows the directory rename can fail until the file handle is closed.
            out.once('close', resolve);
            out.once('error', reject);
            out.end();
          });
        } catch (writeError) {
          out.destroy();
          throw writeError;
        }

        const padding = paddedSize - entrySize;
        if (padding > 0) {
          if (!(await ensureBytes(padding))) {
            throw new Error(`Truncated tar block padding for ${normalizedPath}`);
          }
          queue.readExact(padding);
        }

        if (process.platform !== 'win32' && mode) {
          await fsp.chmod(destination, mode & 0o777);
        }
        fileCount += 1;
        unpackedBytes += entrySize;
        continue;
      }

      throw new Error(`Unsupported tar entry type "${typeflag}" for ${normalizedPath}`);
    }

    if (!sawEndOfArchive) {
      throw new Error('Truncated tar archive: missing end-of-archive zero blocks');
    }

    const actualSha256 = hash.digest('hex');
    if (options.expectedSha256 && actualSha256 !== options.expectedSha256.toLowerCase()) {
      throw new Error(
        `Archive SHA-256 mismatch (expected ${options.expectedSha256}, got ${actualSha256})`,
      );
    }

    return {
      sha256: actualSha256,
      fileCount,
      unpackedBytes,
    };
  } catch (error) {
    fileStream.destroy();
    hasher.destroy();
    decompressor.destroy();
    throw error;
  }
}
