import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { sha256FileStream } from '../libs/fileHasher';
export const MAGPIE_COMMIT = 'f074996d93b87b17ea682c4b5951d52794bb28cb';
export const MAGPIE_VERSION = 'zhiyuan-f074996d93b8-work-caller-v3';
export const MAGPIE_PATCH_SHA256 =
  'a679fc09d7961640570c78d65eb444fb2e352850453a062975eb0ddf6ef1f4c3';
export const MAGPIE_PATCHED_SOURCE_SHA256 =
  '311e0e3078447a782f6d95449131e49fc44195def5a1bda694bb4f69e43ac89c';
let hashing = false;
const verifiedSignedDigests = new Set<string>();

export interface VerifyMagpieBinaryOptions {
  verifySignature?: (file: string, platform: NodeJS.Platform, signal: AbortSignal) => Promise<void>;
}

export type MagpieVerifyFailureStage =
  | 'platform'
  | 'manifest'
  | 'binary-missing'
  | 'size'
  | 'hash-error'
  | 'sha256'
  | 'pe-signature'
  | 'os-signature';

export interface MagpieVerifyDiagnostics {
  stage: MagpieVerifyFailureStage;
  binaryPath?: string;
  manifestPath?: string;
  expectedSha256?: string;
  actualSha256?: string;
  expectedSizeBytes?: number;
  actualSizeBytes?: number;
  mtimeIso?: string;
  manifestVersion?: string;
  manifestCommit?: string;
  manifestBuildSha256?: string;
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
  if (diagnostics.manifestPath !== undefined) result.manifestPath = diagnostics.manifestPath;
  if (diagnostics.expectedSha256 !== undefined) result.expectedSha256 = diagnostics.expectedSha256;
  if (diagnostics.actualSha256 !== undefined) result.actualSha256 = diagnostics.actualSha256;
  if (diagnostics.expectedSizeBytes !== undefined)
    result.expectedSizeBytes = diagnostics.expectedSizeBytes;
  if (diagnostics.actualSizeBytes !== undefined)
    result.actualSizeBytes = diagnostics.actualSizeBytes;
  if (diagnostics.mtimeIso !== undefined) result.mtimeIso = diagnostics.mtimeIso;
  if (diagnostics.manifestVersion !== undefined)
    result.manifestVersion = diagnostics.manifestVersion;
  if (diagnostics.manifestCommit !== undefined) result.manifestCommit = diagnostics.manifestCommit;
  if (diagnostics.manifestBuildSha256 !== undefined)
    result.manifestBuildSha256 = diagnostics.manifestBuildSha256;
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

async function statRegularFile(file: string): Promise<{ size: number; mtimeIso: string } | null> {
  const info = await inspectRegularFile(file);
  return info.ok ? { size: info.size, mtimeIso: info.mtimeIso } : null;
}

export function resolveMagpieBinaryPaths(root: string): {
  dir: string;
  manifestPath: string;
  binaryPath: string;
  binaryName: string;
} {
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
  const dir = path.join(root, target);
  const binaryName = process.platform === 'win32' ? 'magpie.exe' : 'magpie';
  return {
    dir,
    manifestPath: path.join(dir, 'manifest.json'),
    binaryPath: path.join(dir, binaryName),
    binaryName,
  };
}

const WINDOWS_SECURITY_DIR_OFFSET_PE32 = 128;
const WINDOWS_SECURITY_DIR_OFFSET_PE32_PLUS = 144;

async function readRange(
  handle: fs.FileHandle,
  offset: number,
  length: number,
  fileSize: number,
): Promise<Buffer> {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + length > fileSize) {
    throw new Error('Truncated model service PE binary');
  }
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, offset);
  if (bytesRead < length) {
    throw new Error('Truncated model service PE binary');
  }
  return buffer;
}

/**
 * Verifies the Windows PE binary carries an aligned, structurally valid
 * Authenticode PKCS#7 WIN_CERTIFICATE table at EOF before trusting a signed seal.
 */
export async function assertPeHasAuthenticodeSignature(file: string): Promise<void> {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const dos = await readRange(handle, 0, 64, size);
    if (dos.toString('ascii', 0, 2) !== 'MZ') {
      throw new Error('Model service binary is not a Windows PE executable');
    }
    const peOffset = dos.readUInt32LE(60);
    if (peOffset < 64) {
      throw new Error('Invalid model service PE header offset');
    }
    const pe = await readRange(handle, peOffset, 24, size);
    if (pe.readUInt32LE(0) !== 0x4550) {
      throw new Error('Invalid model service PE signature');
    }
    const numberOfSections = pe.readUInt16LE(6);
    const optionalSize = pe.readUInt16LE(20);
    const optional = await readRange(handle, peOffset + 24, optionalSize, size);
    const magic = optionalSize >= 2 ? optional.readUInt16LE(0) : 0;
    const dirOffset =
      magic === 0x20b
        ? WINDOWS_SECURITY_DIR_OFFSET_PE32_PLUS
        : magic === 0x10b
          ? WINDOWS_SECURITY_DIR_OFFSET_PE32
          : -1;
    if (dirOffset < 0 || optionalSize < dirOffset + 8) {
      throw new Error('Model service binary is missing PE certificate directory');
    }
    const numberOfRvasAndSizes = optional.readUInt32LE(magic === 0x20b ? 108 : 92);
    if (numberOfRvasAndSizes < 5) {
      throw new Error('Model service binary is missing Authenticode certificate directory');
    }
    const headerEnd = peOffset + 24 + optionalSize + numberOfSections * 40;
    const certOffset = optional.readUInt32LE(dirOffset);
    const certBytes = optional.readUInt32LE(dirOffset + 4);
    if (
      certOffset === 0 ||
      certBytes < 8 ||
      certOffset < headerEnd ||
      certOffset % 8 !== 0 ||
      certOffset + certBytes > size
    ) {
      throw new Error('Model service binary is missing a valid Authenticode certificate table');
    }
    const certHeader = await readRange(handle, certOffset, 8, size);
    const length = certHeader.readUInt32LE(0);
    const revision = certHeader.readUInt16LE(4);
    const certType = certHeader.readUInt16LE(6);
    if (length < 8 || length > certBytes || revision !== 0x200 || certType !== 2) {
      throw new Error('Model service binary contains an invalid Authenticode certificate entry');
    }
  } finally {
    await handle.close();
  }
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
            console.warn(
              '[Magpie] codesign tool unavailable; falling back to SHA-256 verification.',
            );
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
              '[Magpie] PowerShell Authenticode check unavailable; continuing with PE certificate table + SHA-256 verification.',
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

async function hashMagpieBinary(file: string, signal: AbortSignal): Promise<string> {
  if (hashing) throw new Error('Runtime verification already running');
  signal.throwIfAborted();
  hashing = true;
  try {
    return await sha256FileStream(file, { signal });
  } finally {
    hashing = false;
  }
}

function expectedSigningFormat(platform: NodeJS.Platform): string | undefined {
  if (platform === 'win32') return 'authenticode';
  if (platform === 'darwin') return 'codesign';
  return undefined;
}

export async function verifyMagpieBinary(
  root: string,
  signal: AbortSignal,
  hasher = hashMagpieBinary,
  options?: VerifyMagpieBinaryOptions,
): Promise<string> {
  const { manifestPath, binaryPath, binaryName } = resolveMagpieBinaryPaths(root);

  const fail = async (
    stage: MagpieVerifyFailureStage,
    message: string,
    extra: Partial<MagpieVerifyDiagnostics> = {},
    cause?: unknown,
  ): Promise<never> => {
    let actualSizeBytes = extra.actualSizeBytes;
    let mtimeIso = extra.mtimeIso;
    if (actualSizeBytes === undefined && mtimeIso === undefined && stage !== 'binary-missing') {
      const stat = await statRegularFile(binaryPath);
      if (stat) {
        actualSizeBytes = stat.size;
        mtimeIso = stat.mtimeIso;
      }
    }
    throw new MagpieVerificationError(
      message,
      compactDiagnostics({
        stage,
        binaryPath,
        manifestPath,
        ...extra,
        actualSizeBytes,
        mtimeIso,
        error: message,
        degradedLaunch: false,
      }),
      cause !== undefined ? { cause } : undefined,
    );
  };

  let manifestRaw: string;
  try {
    const manifestStat = await fs.stat(manifestPath);
    if (manifestStat.size > 16_384) {
      await fail('manifest', 'Invalid model service manifest size');
    }
    manifestRaw = await fs.readFile(manifestPath, 'utf8');
  } catch (error) {
    if (error instanceof MagpieVerificationError) throw error;
    await fail('manifest', errorMessage(error), {}, error);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestRaw!);
  } catch (error) {
    await fail('manifest', errorMessage(error), {}, error);
  }

  const manifest = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const source =
    manifest.source && typeof manifest.source === 'object'
      ? (manifest.source as Record<string, unknown>)
      : undefined;
  const manifestMeta: Partial<MagpieVerifyDiagnostics> = {
    manifestVersion: typeof manifest.version === 'string' ? manifest.version : undefined,
    manifestCommit: typeof source?.commit === 'string' ? source.commit : undefined,
    expectedSha256: typeof manifest.sha256 === 'string' ? manifest.sha256 : undefined,
    expectedSizeBytes: typeof manifest.sizeBytes === 'number' ? manifest.sizeBytes : undefined,
    manifestBuildSha256:
      typeof manifest.buildSha256 === 'string' ? manifest.buildSha256 : undefined,
  };

  if (
    manifest.schemaVersion !== 1 ||
    manifest.platform !== process.platform ||
    manifest.arch !== process.arch ||
    manifest.binary !== binaryName ||
    source?.commit !== MAGPIE_COMMIT ||
    source?.patchSha256 !== MAGPIE_PATCH_SHA256 ||
    source?.treeSha256 !== MAGPIE_PATCHED_SOURCE_SHA256 ||
    manifest.version !== MAGPIE_VERSION ||
    typeof manifest.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(manifest.sha256)
  ) {
    await fail('manifest', 'Invalid model service manifest', manifestMeta);
  }

  if (manifest.sizeBytes !== undefined) {
    if (
      typeof manifest.sizeBytes !== 'number' ||
      !Number.isSafeInteger(manifest.sizeBytes) ||
      manifest.sizeBytes <= 0
    ) {
      await fail('manifest', 'Invalid model service manifest sizeBytes', manifestMeta);
    }
  }

  const signing = manifest.signing as Record<string, unknown> | undefined;
  if (signing !== undefined) {
    const format = expectedSigningFormat(process.platform);
    if (
      !format ||
      !signing ||
      typeof signing !== 'object' ||
      signing.platform !== process.platform ||
      signing.format !== format ||
      typeof manifest.buildSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(manifest.buildSha256) ||
      manifest.buildSha256 === manifest.sha256
    ) {
      await fail('manifest', 'Invalid model service signing seal', manifestMeta);
    }
  }

  const fileInfo = await inspectRegularFile(binaryPath);
  const fileMeta: Partial<MagpieVerifyDiagnostics> = isRegularFileFound(fileInfo)
    ? { ...manifestMeta, actualSizeBytes: fileInfo.size, mtimeIso: fileInfo.mtimeIso }
    : manifestMeta;

  if (hasher === hashMagpieBinary) {
    if (!isRegularFileFound(fileInfo)) {
      await fail('binary-missing', fileInfo.error, manifestMeta, fileInfo.cause);
    }
    if (
      manifest.sizeBytes !== undefined &&
      isRegularFileFound(fileInfo) &&
      fileInfo.size !== manifest.sizeBytes
    ) {
      await fail('size', 'Model service binary size check failed', fileMeta);
    }
  }

  let actualSha256: string;
  try {
    actualSha256 = await hasher(binaryPath, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    await fail('hash-error', errorMessage(error), fileMeta, error);
  }

  if (actualSha256! !== manifest.sha256) {
    await fail('sha256', 'Model service binary integrity check failed', {
      ...fileMeta,
      actualSha256: actualSha256!,
    });
  }

  if (signing !== undefined) {
    const cacheKey = `${process.platform}:${binaryPath}:${manifest.sha256}`;
    if (!verifiedSignedDigests.has(cacheKey)) {
      if (options?.verifySignature) {
        try {
          await options.verifySignature(binaryPath, process.platform, signal);
        } catch (error) {
          if (signal.aborted) throw error;
          await fail(
            'os-signature',
            errorMessage(error),
            { ...fileMeta, actualSha256: actualSha256! },
            error,
          );
        }
        verifiedSignedDigests.add(cacheKey);
      } else if (hasher === hashMagpieBinary) {
        if (process.platform === 'win32') {
          try {
            await assertPeHasAuthenticodeSignature(binaryPath);
          } catch (error) {
            if (signal.aborted) throw error;
            await fail(
              'pe-signature',
              errorMessage(error),
              { ...fileMeta, actualSha256: actualSha256! },
              error,
            );
          }
        }
        try {
          await defaultVerifyOsSignature(binaryPath, process.platform, signal);
        } catch (error) {
          if (signal.aborted) throw error;
          await fail(
            'os-signature',
            errorMessage(error),
            { ...fileMeta, actualSha256: actualSha256! },
            error,
          );
        }
        verifiedSignedDigests.add(cacheKey);
      }
    }
  }

  return binaryPath;
}

export async function resolveMagpieBinaryForLaunch(
  root: string,
  signal: AbortSignal,
  hasher = hashMagpieBinary,
  options?: VerifyMagpieBinaryOptions,
): Promise<MagpieBinaryResolution> {
  try {
    const binaryPath = await verifyMagpieBinary(root, signal, hasher, options);
    return { binaryPath, verified: true };
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof MagpieVerificationError && error.diagnostics.stage === 'platform') {
      throw error;
    }

    const { binaryPath, manifestPath } = resolveMagpieBinaryPaths(root);
    const fileInfo = await inspectRegularFile(binaryPath);
    if (!isRegularFileFound(fileInfo)) {
      if (
        error instanceof MagpieVerificationError &&
        error.diagnostics.stage === 'binary-missing'
      ) {
        throw error;
      }
      const base = error instanceof MagpieVerificationError ? error.diagnostics : undefined;
      const message = base
        ? `${fileInfo.error} (verification also failed at ${base.stage}: ${base.error})`
        : fileInfo.error;
      throw new MagpieVerificationError(
        message,
        compactDiagnostics({
          ...(base ?? {}),
          stage: 'binary-missing',
          binaryPath,
          manifestPath,
          error: message,
          degradedLaunch: false,
        }),
        { cause: error },
      );
    }

    const diagnostics =
      error instanceof MagpieVerificationError
        ? compactDiagnostics({
            ...error.diagnostics,
            binaryPath,
            manifestPath,
            actualSizeBytes: fileInfo.size,
            mtimeIso: fileInfo.mtimeIso,
            degradedLaunch: true,
          })
        : compactDiagnostics({
            stage: 'hash-error',
            binaryPath,
            manifestPath,
            actualSizeBytes: fileInfo.size,
            mtimeIso: fileInfo.mtimeIso,
            error: errorMessage(error),
            degradedLaunch: true,
          });

    return {
      binaryPath,
      verified: false,
      diagnostics,
    };
  }
}
