import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VelopackAsset } from 'velopack';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

interface StagedVerificationOk {
  ok: true;
  filePath: string;
  sha256: string;
}

interface StagedVerificationFailure {
  ok: false;
  reason: 'invalid_manifest' | 'missing' | 'mismatch';
  filePath?: string;
  message: string;
}

export type StagedVerificationResult = StagedVerificationOk | StagedVerificationFailure;

export function isStagedVerificationOk(
  result: StagedVerificationResult,
): result is StagedVerificationOk {
  return result.ok;
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
  });
}

export function resolveCandidatePackagesDirs(
  platform: NodeJS.Platform,
  packageId: string,
  explicitPackagesDir?: string,
): string[] {
  if (explicitPackagesDir) return [explicitPackagesDir];
  const safeId = path.basename(packageId.trim());
  const validId = safeId && safeId !== '.' && safeId !== '..' ? safeId : null;
  if (platform === 'win32') {
    const dirs = [path.resolve(path.dirname(process.execPath), '..', 'packages')];
    if (validId) {
      const localAppData =
        process.env.LOCALAPPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Local');
      dirs.push(path.join(localAppData, 'velopack', validId, 'packages'));
    }
    return dirs;
  }
  if (platform === 'darwin' && validId) {
    return [
      path.join(os.homedir(), 'Library', 'Caches', 'velopack', validId, 'packages'),
      path.join(os.tmpdir(), 'velopack', validId, 'packages'),
    ];
  }
  return [];
}

export async function verifyStagedPackageFile(
  asset: VelopackAsset,
  packagesDirs: string[],
): Promise<StagedVerificationResult> {
  const expectedSha256 = asset.SHA256.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(expectedSha256)) {
    return {
      ok: false,
      reason: 'invalid_manifest',
      message: 'Update manifest is missing a valid SHA-256 checksum.',
    };
  }
  const safeFileName = path.basename(asset.FileName.trim());
  if (!safeFileName || safeFileName === '.' || safeFileName === '..') {
    return {
      ok: false,
      reason: 'invalid_manifest',
      message: 'Update manifest has an invalid package filename.',
    };
  }

  for (const dir of packagesDirs) {
    const resolvedDir = path.resolve(dir);
    const candidate = path.resolve(resolvedDir, safeFileName);
    const relative = path.relative(resolvedDir, candidate);
    if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
    try {
      const stat = await fs.promises.stat(candidate);
      if (!stat.isFile()) continue;
    } catch {
      continue;
    }
    const actualSha256 = await computeFileSha256(candidate);
    if (actualSha256 === expectedSha256) {
      return { ok: true, filePath: candidate, sha256: actualSha256 };
    }
    return {
      ok: false,
      reason: 'mismatch',
      filePath: candidate,
      message: `Update package checksum mismatch for ${safeFileName}.`,
    };
  }

  return {
    ok: false,
    reason: 'missing',
    message: `Staged update package not found: ${safeFileName}.`,
  };
}

export function sameRelease(a: VelopackAsset, b: VelopackAsset): boolean {
  return (
    a.Version === b.Version &&
    a.PackageId === b.PackageId &&
    a.SHA256.trim().toLowerCase() === b.SHA256.trim().toLowerCase()
  );
}

export function matchesPendingAsset(pending: VelopackAsset, target: VelopackAsset): boolean {
  if (pending.Version !== target.Version || pending.PackageId !== target.PackageId) {
    return false;
  }
  const pendingHash = pending.SHA256.trim().toLowerCase();
  const targetHash = target.SHA256.trim().toLowerCase();
  return pendingHash === '' || pendingHash === targetHash;
}
