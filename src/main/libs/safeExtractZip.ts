import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';

const MAX_ZIP_ENTRIES = 50_000;
const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_SYMLINK_TYPE = 0o120000;
const UNIX_PERMS_MASK = 0o777;

export interface SafeExtractZipOptions {
  dir: string;
}

function assertSafeEntryPath(rawFileName: string, rootDir: string): string {
  if (!rawFileName || rawFileName.includes('\0')) {
    throw new Error(`Unsafe ZIP entry name: ${JSON.stringify(rawFileName)}`);
  }
  const normalized = rawFileName.replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`ZIP entry must be relative: ${rawFileName}`);
  }
  const segments = normalized.split('/');
  if (segments.some(segment => segment === '..')) {
    throw new Error(`ZIP entry escapes destination directory: ${rawFileName}`);
  }
  const resolved = path.resolve(rootDir, normalized);
  const rel = path.relative(rootDir, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`ZIP entry escapes destination directory: ${rawFileName}`);
  }
  return resolved;
}

function isSymlinkEntry(entry: yauzl.Entry): boolean {
  const mode = entry.externalFileAttributes >>> 16;
  return (mode & UNIX_FILE_TYPE_MASK) === UNIX_SYMLINK_TYPE;
}

async function assertWithinRealRoot(dirPath: string, realRootDir: string): Promise<void> {
  const realDir = await fs.promises.realpath(dirPath);
  const rel = path.relative(realRootDir, realDir);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`ZIP extraction path resolves outside destination directory: ${dirPath}`);
  }
}

function openZip(zipPath: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(
      zipPath,
      { lazyEntries: true, autoClose: false, validateEntrySizes: true },
      (err, zipFile) => {
        if (err || !zipFile) {
          reject(err ?? new Error(`Failed to open ZIP archive: ${zipPath}`));
          return;
        }
        resolve(zipFile);
      },
    );
  });
}

function openEntryReadStream(
  zipFile: yauzl.ZipFile,
  entry: yauzl.Entry,
): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => {
    zipFile.openReadStream(entry, (err, stream) => {
      if (err || !stream) {
        reject(err ?? new Error(`Failed to read ZIP entry: ${entry.fileName}`));
        return;
      }
      resolve(stream);
    });
  });
}

/**
 * Extracts a ZIP archive into `options.dir` while rejecting symlinks and
 * path-traversal entries (GHSA-jmr9-qjv8-65gv / GHSA-7pqw-9j4j-h8q3).
 */
export async function safeExtractZip(
  zipPath: string,
  options: SafeExtractZipOptions,
): Promise<void> {
  const targetDir = path.resolve(options.dir);
  await fs.promises.mkdir(targetDir, { recursive: true });
  const realRootDir = await fs.promises.realpath(targetDir);

  const zipFile = await openZip(zipPath);
  let entryCount = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error instanceof Error ? error : new Error(String(error)));
      };

      zipFile.once('error', fail);
      zipFile.once('end', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      zipFile.on('entry', (entry: yauzl.Entry) => {
        if (settled) return;
        void (async () => {
          entryCount += 1;
          if (entryCount > MAX_ZIP_ENTRIES) {
            throw new Error(`ZIP archive exceeds maximum entry count (${MAX_ZIP_ENTRIES})`);
          }
          if (isSymlinkEntry(entry)) {
            throw new Error(`ZIP symlink entries are not allowed: ${entry.fileName}`);
          }

          const destinationPath = assertSafeEntryPath(entry.fileName, realRootDir);
          const isDirectory = entry.fileName.endsWith('/') || entry.fileName.endsWith('\\');

          if (isDirectory) {
            await fs.promises.mkdir(destinationPath, { recursive: true });
            await assertWithinRealRoot(destinationPath, realRootDir);
          } else {
            const parentDir = path.dirname(destinationPath);
            await fs.promises.mkdir(parentDir, { recursive: true });
            await assertWithinRealRoot(parentDir, realRootDir);

            const readStream = await openEntryReadStream(zipFile, entry);
            const writeStream = fs.createWriteStream(destinationPath);
            await pipeline(readStream, writeStream);

            if (process.platform !== 'win32') {
              const unixMode = (entry.externalFileAttributes >>> 16) & UNIX_PERMS_MASK;
              if (unixMode !== 0) {
                await fs.promises.chmod(destinationPath, unixMode);
              }
            }
          }

          if (!settled) zipFile.readEntry();
        })().catch(fail);
      });

      zipFile.readEntry();
    });
  } finally {
    try {
      zipFile.close();
    } catch {
      // Ignore close errors when archive failed mid-read.
    }
  }
}
