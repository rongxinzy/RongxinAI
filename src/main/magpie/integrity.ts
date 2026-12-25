import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

export const MAGPIE_VERSION = 'zhiyuan-f074996d93b8-work-caller-v3';

// Maps cacheKey -> null (verified ok) or failed os-signature diagnostics.
const signatureCheckCache = new Map<string, MagpieVerifyDiagnostics | null>();

export interface VerifyMagpieBinaryOptions {
  verifySignature?: (file: string, platform: NodeJS.Platform, signal: AbortSignal) => Promise<void>;
}

type MagpieVerifyFailureStage = 'platform' | 'binary-missing' | 'os-signature';

export interface MagpieVerifyDiagnostics {
  stage: MagpieVerifyFailureStage;
  binaryPath?: string;
  actualSizeBytes?: number;
  mtimeIso?: string;
  error: string;
  degradedLaunch: boolean;
}

export class MagpieVerificationError extends Error {
  readonly diagnostics: MagpieVerifyDiagnostics;

  constructor(
    message: string,
    diagnostics: MagpieVerifyDiagnostics,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'MagpieVerificationError';
    this.diagnostics = diagnostics;
  }
}

export interface MagpieBinaryResolution {
  binaryPath: string;
  verified: boolean;
  diagnostics?: MagpieVerifyDiagnostics;
}

function compactDiagnostics(diagnostics: MagpieVerifyDiagnostics): MagpieVerifyDiagnostics {
  const result: MagpieVerifyDiagnostics = {
    stage: diagnostics.stage,
    error: diagnostics.error,
    degradedLaunch: diagnostics.degradedLaunch,
  };
  if (diagnostics.binaryPath !== undefined) result.binaryPath = diagnostics.binaryPath;
  if (diagnostics.actualSizeBytes !== undefined)
    result.actualSizeBytes = diagnostics.actualSizeBytes;
  if (diagnostics.mtimeIso !== undefined) result.mtimeIso = diagnostics.mtimeIso;
  return result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface RegularFileFound {
  ok: true;
  size: number;
  mtimeIso: string;
}

interface RegularFileMissing {
  ok: false;
  error: string;
  cause?: unknown;
}

async function inspectRegularFile(file: string): Promise<RegularFileFound | RegularFileMissing> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) {
      return { ok: false, error: 'Model service binary is not a regular file' };
    }
    return { ok: true, size: stat.size, mtimeIso: stat.mtime.toISOString() };
  } catch (error) {
    return { ok: false, error: errorMessage(error), cause: error };
  }
}

function isRegularFileFound(info: RegularFileFound | RegularFileMissing): info is RegularFileFound {
  return info.ok;
}

function resolveMagpieBinaryPath(root: string): string {
  const target = `${process.platform}-${process.arch}`;
  if (!/^(linux|darwin|win32)-(x64|arm64)$/.test(target)) {
    throw new MagpieVerificationError(
      'Unsupported model service platform',
      compactDiagnostics({
        stage: 'platform',
        error: `Unsupported model service platform: ${target}`,
        degradedLaunch: false,
      }),
    );
  }
  return path.join(root, target, process.platform === 'win32' ? 'magpie.exe' : 'magpie');
}

function expectedSigningFormat(platform: NodeJS.Platform): string | undefined {
  if (platform === 'win32') return 'authenticode';
  if (platform === 'darwin') return 'codesign';
  return undefined;
}

async function defaultVerifyOsSignature(
  file: string,
  platform: NodeJS.Platform,
  signal: AbortSignal,
): Promise<void> {
  if (platform === 'darwin') {
    await new Promise<void>((resolve, reject) => {
      execFile(
        '/usr/bin/codesign',
        ['--verify', '--strict', file],
        { timeout: 5_000, signal },
        error => {
          if (!error) return resolve();
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'ENOENT') {
            console.warn('[Magpie] codesign tool unavailable; skipping OS code signature check.');
            return resolve();
          }
          reject(new Error(`Model service macOS code signature check failed: ${error.message}`));
        },
      );
    });
    return;
  }
  if (platform === 'win32') {
    await new Promise<void>((resolve, reject) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '$s = Get-AuthenticodeSignature -LiteralPath $env:ZHIYUAN_MAGPIE_BIN; if ($null -eq $s -or $s.Status -ne "Valid" -or $null -eq $s.TimeStamperCertificate) { Write-Error "InvalidAuthenticode:$($s.Status)"; exit 1 }',
        ],
        {
          windowsHide: true,
          // Cold PowerShell startup and certificate-chain checks can exceed five seconds.
          timeout: 30_000,
          signal,
          env: { ...process.env, ZHIYUAN_MAGPIE_BIN: file },
        },
        (error, _stdout, stderr) => {
          if (!error) return resolve();
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'ENOENT' || code === 'EACCES') {
            console.warn(
              '[Magpie] PowerShell Authenticode check unavailable; skipping OS code signature check.',
            );
            return resolve();
          }
          const detail = stderr?.trim() || error.message;
          const processError = error as typeof error & { killed?: boolean; signal?: string };
          const diagnostics = `code=${String(code)}, signal=${processError.signal ?? 'none'}, killed=${processError.killed === true}`;
          reject(
            new Error(
              `Model service Authenticode signature verification failed (${diagnostics}): ${detail}`,
            ),
          );
        },
      );
    });
  }
}

export async function verifyMagpieBinary(
  root: string,
  signal: AbortSignal,
  options?: VerifyMagpieBinaryOptions,
): Promise<string> {
  signal.throwIfAborted();
  const binaryPath = resolveMagpieBinaryPath(root);

  const fileInfo = await inspectRegularFile(binaryPath);
  if (!isRegularFileFound(fileInfo)) {
    throw new MagpieVerificationError(
      fileInfo.error,
      compactDiagnostics({
        stage: 'binary-missing',
        binaryPath,
        error: fileInfo.error,
        degradedLaunch: false,
      }),
      fileInfo.cause !== undefined ? { cause: fileInfo.cause } : undefined,
    );
  }

  if (!expectedSigningFormat(process.platform)) return binaryPath;

  const cacheKey = `${process.platform}:${binaryPath}:${fileInfo.size}:${fileInfo.mtimeIso}`;
  if (signatureCheckCache.has(cacheKey)) {
    const cachedError = signatureCheckCache.get(cacheKey);
    if (!cachedError) return binaryPath;
    throw new MagpieVerificationError(cachedError.error, { ...cachedError });
  }

  const verifySignature = options?.verifySignature ?? defaultVerifyOsSignature;
  try {
    await verifySignature(binaryPath, process.platform, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    const diagnostics = compactDiagnostics({
      stage: 'os-signature',
      binaryPath,
      actualSizeBytes: fileInfo.size,
      mtimeIso: fileInfo.mtimeIso,
      error: errorMessage(error),
      degradedLaunch: false,
    });
    // Cache failure per (size, mtime) so unsigned local builds do not repeatedly
    // cold-start PowerShell/codesign on every restart while the binary is unchanged.
    signatureCheckCache.set(cacheKey, diagnostics);
    throw new MagpieVerificationError(diagnostics.error, { ...diagnostics }, { cause: error });
  }
  signatureCheckCache.set(cacheKey, null);
  return binaryPath;
}

export async function resolveMagpieBinaryForLaunch(
  root: string,
  signal: AbortSignal,
  options?: VerifyMagpieBinaryOptions,
): Promise<MagpieBinaryResolution> {
  try {
    const binaryPath = await verifyMagpieBinary(root, signal, options);
    return { binaryPath, verified: true };
  } catch (error) {
    if (signal.aborted) throw error;
    // OS signature failures are diagnostic-only on launch (unsigned local builds or
    // cold Authenticode timeouts degrade with warning logs); missing binaries fail closed.
    if (
      error instanceof MagpieVerificationError &&
      error.diagnostics.stage === 'os-signature' &&
      error.diagnostics.binaryPath
    ) {
      return {
        binaryPath: error.diagnostics.binaryPath,
        verified: false,
        diagnostics: compactDiagnostics({
          ...error.diagnostics,
          degradedLaunch: true,
        }),
      };
    }
    throw error;
  }
}
