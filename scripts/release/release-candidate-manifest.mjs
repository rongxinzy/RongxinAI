import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import {
  candidateTargetFromReleaseTarget,
  listRequiredReleaseTargets,
} from './inference-edition-targets.mjs';

function toCandidateEnumName(platform, arch, variant) {
  const platformPart = platform === 'win32' ? 'Windows' : 'Mac';
  const archPart = arch === 'arm64' ? 'Arm64' : 'X64';
  const variantPart = variant
    .split('-')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
  return `${platformPart}${archPart}${variantPart}`;
}

/** @type {Record<string, string>} */
export const CandidateTarget = {};

/** @type {Map<string, string[]>} */
const REQUIRED_KINDS = new Map();

for (const releaseTarget of listRequiredReleaseTargets()) {
  const [platform, arch, variant] = releaseTarget.split(':');
  const candidateTarget = candidateTargetFromReleaseTarget(releaseTarget);
  CandidateTarget[toCandidateEnumName(platform, arch, variant)] = candidateTarget;
  REQUIRED_KINDS.set(candidateTarget, ['installer', 'desync-index']);
}

function validateReleaseVersion(value) {
  if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/.test(value)) {
    throw new Error(`Invalid release version: ${value}`);
  }
  return value;
}

function validateCommit(value) {
  if (!/^[0-9a-f]{40}$/.test(value)) throw new Error(`Invalid source commit: ${value}`);
  return value;
}

function validateRunId(value) {
  if (!/^[1-9][0-9]*$/.test(String(value))) throw new Error(`Invalid candidate run ID: ${value}`);
  return String(value);
}

function validateFilename(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 240 ||
    value === '.' ||
    value === '..' ||
    /[\\/\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new Error(`Unsafe candidate filename: ${value}`);
  }
  return value;
}

function validateRelativePath(value) {
  if (
    typeof value !== 'string' ||
    !value.startsWith('payload/') ||
    path.posix.isAbsolute(value) ||
    value.split('/').includes('..') ||
    value.includes('\\')
  ) {
    throw new Error(`Unsafe candidate artifact path: ${value}`);
  }
  return value;
}

function parseSpec(spec) {
  const parts = spec.split(':');
  if (parts.length < 5) throw new Error(`Invalid candidate artifact spec: ${spec}`);
  const kind = parts.pop();
  const variant = parts.pop();
  const arch = parts.pop();
  const platform = parts.pop();
  const filePath = parts.join(':');
  const target = `${platform}-${arch}-${variant}`;
  if (!filePath || !REQUIRED_KINDS.has(target) || !REQUIRED_KINDS.get(target).includes(kind)) {
    throw new Error(`Invalid candidate artifact spec: ${spec}`);
  }
  return { filePath, platform, arch, variant, target, kind };
}

const fileDigestCache = new Map();

async function hashFileBoth(filePath) {
  const sha256 = crypto.createHash('sha256');
  const sha512 = crypto.createHash('sha512');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => {
      sha256.update(chunk);
      sha512.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return {
    sha256: sha256.digest('hex'),
    sha512: sha512.digest('base64'),
  };
}

async function describeFile(filePath) {
  const resolved = path.resolve(filePath);
  const stat = await fsp.stat(resolved);
  if (!stat.isFile() || stat.size === 0) throw new Error(`Candidate artifact is missing or empty: ${filePath}`);
  const cacheKey = `${resolved}:${stat.size}:${stat.mtimeMs}`;
  const cached = fileDigestCache.get(cacheKey);
  if (cached) return cached;
  const { sha256, sha512 } = await hashFileBoth(resolved);
  const result = {
    size: stat.size,
    sha256,
    sha512,
  };
  fileDigestCache.set(cacheKey, result);
  return result;
}

function validateIdentity(manifest, expectedVersion, expectedCommit, expectedRunId) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || manifest.schemaVersion !== 1) {
    throw new Error('Invalid release candidate manifest');
  }
  if (manifest.releaseVersion !== expectedVersion) {
    throw new Error(`Candidate version mismatch: ${manifest.releaseVersion}`);
  }
  if (manifest.sourceCommit !== expectedCommit) {
    throw new Error('Candidate source commit mismatch');
  }
  if (String(manifest.candidateRunId) !== expectedRunId) {
    throw new Error('Candidate run ID mismatch');
  }
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) {
    throw new Error('Candidate manifest has no artifacts');
  }
}

export async function createCandidateManifest({
  releaseVersion,
  sourceCommit,
  candidateRunId,
  outputDirectory,
  manifestName,
  specs,
}) {
  validateReleaseVersion(releaseVersion);
  validateCommit(sourceCommit);
  validateRunId(candidateRunId);
  if (!Array.isArray(specs) || specs.length === 0) throw new Error('Candidate artifact specs are required');

  const artifacts = [];
  const copiedTargets = new Set();
  for (const spec of specs) {
    const { filePath, platform, arch, variant, target, kind } = parseSpec(spec);
    const { size, sha256, sha512 } = await describeFile(filePath);
    let unpackedSize;
    if (kind === 'desync-index') {
      let metadata;
      try {
        metadata = JSON.parse(await fsp.readFile(`${filePath}.json`, 'utf8'));
      } catch {
        throw new Error(`Missing or invalid desync metadata for ${filePath}`);
      }
      if (
        metadata.format !== 'caidx' ||
        metadata.indexFilename !== path.basename(filePath) ||
        metadata.indexSize !== size ||
        metadata.indexSha256 !== sha256 ||
        !Number.isSafeInteger(metadata.unpackedSize) ||
        metadata.unpackedSize <= 0
      ) {
        throw new Error(`Desync metadata does not match ${filePath}`);
      }
      unpackedSize = metadata.unpackedSize;
    }
    const filename = path.basename(filePath);
    validateFilename(filename);
    const relativePath = `payload/${target}/${filename}`;
    validateRelativePath(relativePath);
    if (!copiedTargets.has(relativePath)) {
      await fsp.mkdir(path.join(outputDirectory, 'payload', target), { recursive: true });
      await fsp.copyFile(filePath, path.join(outputDirectory, relativePath));
      copiedTargets.add(relativePath);
    }
    artifacts.push({
      platform,
      arch,
      variant,
      kind,
      filename,
      relativePath,
      size,
      sha256,
      sha512,
      ...(unpackedSize === undefined ? {} : { unpackedSize }),
    });
  }

  const manifest = {
    schemaVersion: 1,
    releaseVersion,
    sourceCommit,
    candidateRunId,
    artifacts,
  };
  await verifyCandidateManifests({
    releaseVersion,
    sourceCommit,
    candidateRunId,
    manifests: [manifest],
    payloadRoots: [],
    requireComplete: false,
  });
  await fsp.mkdir(outputDirectory, { recursive: true });
  await fsp.writeFile(path.join(outputDirectory, manifestName), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export async function verifyCandidateManifests({
  releaseVersion,
  sourceCommit,
  candidateRunId,
  manifests,
  payloadRoots = [],
  requireComplete = true,
}) {
  validateReleaseVersion(releaseVersion);
  validateCommit(sourceCommit);
  const expectedRunId = validateRunId(candidateRunId);
  if (!Array.isArray(manifests) || manifests.length === 0) throw new Error('Candidate manifests are required');
  if (payloadRoots.length !== 0 && payloadRoots.length !== manifests.length) {
    throw new Error('Each candidate manifest must have one payload root');
  }

  const identities = new Set();
  for (const [manifestIndex, manifest] of manifests.entries()) {
    validateIdentity(manifest, releaseVersion, sourceCommit, expectedRunId);
    for (const artifact of manifest.artifacts) {
      const target = `${artifact.platform}-${artifact.arch}-${artifact.variant}`;
      const requiredKinds = REQUIRED_KINDS.get(target);
      const identity = `${target}:${artifact.kind}`;
      if (!requiredKinds?.includes(artifact.kind) || identities.has(identity)) {
        throw new Error(`Unexpected or duplicate candidate artifact: ${identity}`);
      }
      identities.add(identity);
      validateFilename(artifact.filename);
      validateRelativePath(artifact.relativePath);
      if (
        path.posix.dirname(artifact.relativePath) !== `payload/${target}` ||
        path.posix.basename(artifact.relativePath) !== artifact.filename
      ) {
        throw new Error(`Candidate filename does not match its path: ${artifact.relativePath}`);
      }
      if (
        artifact.kind === 'desync-index' &&
        (!Number.isSafeInteger(artifact.unpackedSize) || artifact.unpackedSize <= 0)
      ) {
        throw new Error(`Desync index is missing its real unpacked size: ${target}`);
      }
      if (
        !Number.isSafeInteger(artifact.size) ||
        artifact.size <= 0 ||
        !/^[0-9a-f]{64}$/.test(artifact.sha256) ||
        !/^[A-Za-z0-9+/]{86}==$/.test(artifact.sha512)
      ) {
        throw new Error(`Candidate artifact integrity is invalid: ${identity}`);
      }
      if (payloadRoots.length > 0) {
        const filePath = path.join(payloadRoots[manifestIndex], ...artifact.relativePath.split('/'));
        const actual = await describeFile(filePath);
        if (
          actual.size !== artifact.size ||
          actual.sha256 !== artifact.sha256 ||
          actual.sha512 !== artifact.sha512
        ) {
          throw new Error(`Candidate artifact bytes do not match the manifest: ${identity}`);
        }
      }
    }
  }

  if (requireComplete) {
    const required = [...REQUIRED_KINDS].flatMap(([target, kinds]) => kinds.map(kind => `${target}:${kind}`));
    const missing = required.filter(identity => !identities.has(identity));
    if (missing.length > 0) throw new Error(`Candidate is incomplete: ${missing.join(', ')}`);
    if (identities.size !== required.length) throw new Error('Candidate contains unexpected artifacts');
  }
}
