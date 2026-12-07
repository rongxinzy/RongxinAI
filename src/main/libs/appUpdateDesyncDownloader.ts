/**
 * Directory-level incremental update downloader powered by `desync` (`.caidx`).
 *
 * Uses a persistent `<userData>/update-cache/chunks` directory as `--cache`.
 * Pausing or interrupting a download preserves every already-fetched verified
 * chunk on disk so resuming or restarting only fetches the remaining missing chunks.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { app, net, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

import type { AppUpdateDownloadProgress, AppUpdateInfo } from '../../shared/appUpdate/constants';

export interface DesyncDownloadResult {
  /** Root directory containing the extracted new application payload. */
  stagingDir: string;
  /** Path to the verified `.caidx` index file on disk. */
  indexPath: string;
  /** Verified lowercase hex SHA-256 of `indexPath`. */
  indexSha256: string;
}

export interface DesyncDownloadHandle {
  promise: Promise<DesyncDownloadResult>;
  pause: () => void;
  cancel: () => void;
}

export interface AppUpdateDownloader {
  startDownload(
    info: AppUpdateInfo,
    onProgress: (progress: AppUpdateDownloadProgress) => void,
  ): DesyncDownloadHandle;
  cleanupAfterSuccess(): Promise<void>;
}

export class DownloadInterruptedError extends Error {
  readonly reason: 'paused' | 'cancelled';

  constructor(reason: 'paused' | 'cancelled') {
    super(reason === 'paused' ? 'Update download paused' : 'Update download cancelled');
    this.name = 'DownloadInterruptedError';
    this.reason = reason;
  }
}

function resolveDesyncBinaryPath(): string {
  const override = process.env.ZHIYUAN_DESYNC_BIN?.trim();
  if (override) return override;
  const binaryName = process.platform === 'win32' ? 'desync.exe' : 'desync';
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'updater', binaryName);
  }
  return path.join(
    app.getAppPath(),
    'resources',
    'updater',
    `${process.platform}-${process.arch}`,
    binaryName,
  );
}

/** Resolves the current application installation directory for the atomic swap. */
export function resolveCurrentInstallDir(
  execPath = process.execPath,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (!execPath) return null;
  if (platform === 'win32') {
    return path.dirname(execPath);
  }
  if (platform === 'darwin') {
    let cursor = path.dirname(execPath);
    while (cursor && cursor !== path.dirname(cursor)) {
      if (cursor.endsWith('.app')) return cursor;
      cursor = path.dirname(cursor);
    }
    return null;
  }
  return null;
}

export async function sha256FileHex(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

function sanitizeVersionDirName(version: string): string {
  return version.replace(/[^A-Za-z0-9._+-]/g, '_');
}

/** Parses percentage tokens such as `42.5%` or `42%` emitted by desync progress output. */
function parseDesyncProgressPercent(text: string): number | null {
  const matches = text.match(/(\d+(?:\.\d+)?)%/g);
  if (!matches || matches.length === 0) return null;
  const last = matches[matches.length - 1];
  const value = Number.parseFloat(last.slice(0, -1));
  if (!Number.isFinite(value) || value < 0 || value > 100) return null;
  return value / 100;
}

export class DesyncUpdateDownloader implements AppUpdateDownloader {
  private readonly concurrency: number;
  private readonly binaryPathResolver: () => string;

  constructor(options?: { concurrency?: number; binaryPathResolver?: () => string }) {
    this.concurrency = options?.concurrency ?? 6;
    this.binaryPathResolver = options?.binaryPathResolver ?? resolveDesyncBinaryPath;
  }

  startDownload(
    info: AppUpdateInfo,
    onProgress: (progress: AppUpdateDownloadProgress) => void,
  ): DesyncDownloadHandle {
    const abortController = new AbortController();
    let child: ChildProcess | null = null;
    let interruptReason: 'paused' | 'cancelled' | null = null;

    const userData = app.getPath('userData');
    const versionDir = path.join(
      userData,
      'update-staging',
      sanitizeVersionDirName(info.latestVersion),
    );
    const indexPath = path.join(versionDir, 'app.caidx');
    const stagingAppDir = path.join(versionDir, 'app');
    const chunkCacheDir = path.join(userData, 'update-cache', 'chunks');

    const terminateChild = () => {
      if (!child || child.killed) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // Process already exited.
      }
    };

    const pause = () => {
      if (interruptReason) return;
      interruptReason = 'paused';
      abortController.abort();
      terminateChild();
    };

    const cancel = () => {
      if (interruptReason === 'cancelled') return;
      interruptReason = 'cancelled';
      abortController.abort();
      terminateChild();
      void fs.promises
        .rm(versionDir, { recursive: true, force: true })
        .catch((): undefined => undefined);
    };

    const promise = (async (): Promise<DesyncDownloadResult> => {
      const desyncBin = this.binaryPathResolver();
      if (!fs.existsSync(desyncBin)) {
        throw new Error(`desync binary not found at ${desyncBin}`);
      }

      await fs.promises.mkdir(versionDir, { recursive: true });
      await fs.promises.mkdir(chunkCacheDir, { recursive: true });

      // 1. Download (or reuse verified) `.caidx` index file.
      await this.ensureVerifiedIndex(info, indexPath, abortController.signal);
      if (interruptReason) throw new DownloadInterruptedError(interruptReason);

      // 2. Prepare clean extraction target directory while preserving `--cache`
      //    so every previously fetched chunk is reused on resume.
      await fs.promises.rm(stagingAppDir, { recursive: true, force: true });
      await fs.promises.mkdir(stagingAppDir, { recursive: true });

      // 3. Build `desync untar` arguments.
      const args: string[] = [
        'untar',
        '--index',
        '-n',
        String(this.concurrency),
        '--cache',
        chunkCacheDir,
      ];
      for (const store of info.desync.chunkStores) {
        args.push('-s', store);
      }
      args.push(indexPath, stagingAppDir);

      // 4. Spawn desync and stream monotonic progress.
      const totalBytes = info.desync.unpackedSize;
      const startedAt = Date.now();
      let maxFraction = 0;
      let lastReportAt = 0;

      // Resolve system proxy for desync chunk downloads
      let proxyEnv: Record<string, string> = {};
      if (session?.defaultSession?.resolveProxy) {
        try {
          const testUrl = info.desync.chunkStores[0] || info.desync.indexUrl;
          const proxyRule = await session.defaultSession.resolveProxy(testUrl);
          if (proxyRule && proxyRule !== 'DIRECT') {
            const match = proxyRule.match(/(?:PROXY|HTTPS|HTTP)\s+([^;]+)/i);
            if (match) {
              const proxyHostPort = match[1].trim();
              const proxyUrl = proxyHostPort.startsWith('http')
                ? proxyHostPort
                : `http://${proxyHostPort}`;
              proxyEnv = {
                HTTP_PROXY: proxyUrl,
                HTTPS_PROXY: proxyUrl,
                http_proxy: proxyUrl,
                https_proxy: proxyUrl,
              };
            }
          }
        } catch {
          // ignore proxy resolution failures
        }
      }

      await new Promise<void>((resolve, reject) => {
        const proc = spawn(desyncBin, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          env: { ...process.env, ...proxyEnv },
        });
        child = proc;

        let stderrTail = '';
        const handleOutput = (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          stderrTail = `${stderrTail}${text}`.slice(-4096);
          const parsed = parseDesyncProgressPercent(text);
          if (parsed === null) return;
          if (parsed > maxFraction) maxFraction = parsed;
          const now = Date.now();
          if (now - lastReportAt < 200) return;
          lastReportAt = now;
          const clamped = Math.min(maxFraction, 0.99);
          const received = Math.round(clamped * totalBytes);
          const elapsedSec = Math.max((now - startedAt) / 1000, 0.1);
          onProgress({
            received,
            total: totalBytes,
            percent: clamped,
            speed: Math.round(received / elapsedSec),
          });
        };

        proc.stdout?.on('data', handleOutput);
        proc.stderr?.on('data', handleOutput);

        proc.once('error', error => {
          child = null;
          if (interruptReason) reject(new DownloadInterruptedError(interruptReason));
          else reject(error);
        });

        proc.once('close', (code, signal) => {
          child = null;
          if (interruptReason) {
            reject(new DownloadInterruptedError(interruptReason));
            return;
          }
          if (code === 0) {
            resolve();
            return;
          }
          const detail =
            stderrTail.trim() || `exit code ${code ?? 'null'} (signal ${signal ?? 'none'})`;
          reject(new Error(`desync untar failed: ${detail}`));
        });
      });

      if (interruptReason) throw new DownloadInterruptedError(interruptReason);

      return {
        stagingDir: stagingAppDir,
        indexPath,
        indexSha256: info.desync.indexSha256,
      };
    })();

    return { promise, pause, cancel };
  }

  async cleanupAfterSuccess(): Promise<void> {
    const userData = app.getPath('userData');
    await Promise.all([
      fs.promises
        .rm(path.join(userData, 'update-cache', 'chunks'), { recursive: true, force: true })
        .catch((): undefined => undefined),
      fs.promises
        .rm(path.join(userData, 'update-staging'), { recursive: true, force: true })
        .catch((): undefined => undefined),
    ]);
  }

  private async ensureVerifiedIndex(
    info: AppUpdateInfo,
    indexPath: string,
    signal: AbortSignal,
  ): Promise<void> {
    const existingStat = await fs.promises.stat(indexPath).catch((): null => null);
    if (existingStat?.isFile() && existingStat.size === info.desync.indexSize) {
      const existingHash = await sha256FileHex(indexPath).catch((): null => null);
      if (existingHash === info.desync.indexSha256) return;
    }

    const fetchFn = typeof net?.fetch === 'function' ? net.fetch : globalThis.fetch;
    const response = await fetchFn(info.desync.indexUrl, {
      signal,
    });
    if (!response.ok) {
      throw new Error(`Failed to download desync index: HTTP ${response.status}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length !== info.desync.indexSize) {
      throw new Error(
        `Desync index size mismatch: expected ${info.desync.indexSize}, got ${buffer.length}`,
      );
    }
    const actualHash = crypto.createHash('sha256').update(buffer).digest('hex');
    if (actualHash !== info.desync.indexSha256) {
      throw new Error('Desync index SHA-256 does not match the signed manifest');
    }
    const tmpPath = `${indexPath}.tmp`;
    await fs.promises.writeFile(tmpPath, buffer);
    await fs.promises.rename(tmpPath, indexPath);
  }
}
