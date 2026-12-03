import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  listRequiredReleaseTargets,
  resolveReleaseArtifactFormat,
  resolveReleasePlatforms,
} from './inference-edition-targets.mjs';

const DEFAULT_CHUNK_STORE = 'https://downloads.rongxzyai.com/chunks/';

const [outputPath, releaseVersion, commitSha, ...specs] = process.argv.slice(2);
if (!outputPath || !releaseVersion || !commitSha || specs.length === 0) {
  throw new Error(
    'usage: publish-update-manifest.mjs <output> <version> <commit> <file:platform:arch:variant>...',
  );
}

const keyId = process.env.UPDATE_MANIFEST_KEY_ID;
const privateKeyBase64 = process.env.UPDATE_MANIFEST_PRIVATE_KEY_BASE64;
if (!keyId || !privateKeyBase64) throw new Error('Update signing secrets are required');
const pipelineId = process.env.UPDATE_SOURCE_PIPELINE_ID ?? process.env.GITHUB_RUN_ID ?? 'local';
if (!/^(?:local|[1-9][0-9]*)$/.test(pipelineId)) {
  throw new Error(`Invalid update source pipeline ID: ${pipelineId}`);
}

const privateKey = crypto.createPrivateKey({
  key: Buffer.from(privateKeyBase64, 'base64'),
  format: 'der',
  type: 'pkcs8',
});

async function localArtifact(spec) {
  const [file, platform, arch, variant, kind = 'installer'] = spec.split(':');
  if (!file || !platform || !arch || !variant) {
    throw new Error(`Invalid artifact spec: ${spec}`);
  }

  const content = await fs.readFile(file);
  const extension = path.extname(file).toLowerCase();
  const format = resolveReleaseArtifactFormat(platform, variant, kind);
  if (extension !== format.extension || content.length === 0) {
    throw new Error(`Invalid ${platform} artifact: ${file}`);
  }

  const filename = path.basename(file);
  return {
    platform,
    arch,
    variant,
    kind,
    filename,
    size: content.length,
    sha256: crypto.createHash('sha256').update(content).digest('hex'),
    sha512: crypto.createHash('sha512').update(content).digest('base64'),
    unpackedSize: content.length,
  };
}

async function metadataArtifacts(metadataPath) {
  const metadata = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
  if (
    !metadata ||
    metadata.schemaVersion !== 1 ||
    metadata.releaseVersion !== releaseVersion ||
    !Array.isArray(metadata.artifacts)
  ) {
    throw new Error(`Invalid uploaded artifact metadata: ${metadataPath}`);
  }
  return metadata.artifacts.map(artifact => {
    const {
      platform,
      arch,
      variant,
      kind = 'installer',
      filename,
      key,
      size,
      sha256,
      sha512,
      unpackedSize,
    } = artifact ?? {};
    const format = resolveReleaseArtifactFormat(platform, variant, kind);
    const expectedKey = `releases/${releaseVersion}/${platform}-${arch}-${variant}/${filename}`;
    if (
      typeof arch !== 'string' ||
      typeof filename !== 'string' ||
      filename !== path.basename(filename) ||
      path.extname(filename).toLowerCase() !== format.extension ||
      key !== expectedKey ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      typeof sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      typeof sha512 !== 'string' ||
      !/^[A-Za-z0-9+/]{86}(?:==)?$/.test(sha512)
    ) {
      throw new Error(`Invalid uploaded artifact metadata entry: ${metadataPath}`);
    }
    if (kind === 'desync-index' && (!Number.isSafeInteger(unpackedSize) || unpackedSize <= 0)) {
      throw new Error(`Missing real unpackedSize for desync index: ${key}`);
    }
    return {
      platform,
      arch,
      variant,
      kind,
      filename,
      size,
      sha256,
      sha512,
      unpackedSize:
        Number.isSafeInteger(unpackedSize) && unpackedSize > 0 ? unpackedSize : size,
    };
  });
}

const metadataFlag = specs.indexOf('--metadata');
const localSpecs = metadataFlag === -1 ? specs : specs.slice(0, metadataFlag);
const metadataPaths = metadataFlag === -1 ? [] : specs.slice(metadataFlag + 1);
if (metadataFlag !== -1 && metadataPaths.length === 0) {
  throw new Error('Expected at least one metadata file after --metadata');
}

const artifacts = [
  ...(await Promise.all(localSpecs.map(localArtifact))),
  ...(await Promise.all(metadataPaths.map(metadataArtifacts))).flat(),
];
const installerArtifacts = artifacts.filter(({ kind = 'installer' }) => kind === 'installer');
const targets = new Set();
for (const { platform, arch, variant } of installerArtifacts) {
  const target = `${platform}:${arch}:${variant}`;
  if (targets.has(target)) throw new Error(`Duplicate release target: ${target}`);
  targets.add(target);
}
const requiredTargets = new Set(listRequiredReleaseTargets(resolveReleasePlatforms()));
const missingTargets = [...requiredTargets].filter(target => !targets.has(target));
const unexpectedTargets = [...targets].filter(target => !requiredTargets.has(target));
if (missingTargets.length > 0 || unexpectedTargets.length > 0) {
  throw new Error(
    `Release manifest must contain exactly the required targets; missing=${missingTargets.join(',') || 'none'} unexpected=${unexpectedTargets.join(',') || 'none'}`,
  );
}

const manifests = installerArtifacts.map(({ platform, arch, variant, filename, size, sha256, sha512 }) => {
  const format = resolveReleaseArtifactFormat(platform, variant);
  const target = `${platform}:${arch}:${variant}`;
  const desyncIndices = artifacts.filter(
    artifact =>
      `${artifact.platform}:${artifact.arch}:${artifact.variant}` === target &&
      artifact.kind === 'desync-index',
  );
  if (desyncIndices.length !== 1) {
    throw new Error(`Release target ${target} must contain exactly one desync-index (.caidx) artifact`);
  }
  const desyncIndex = desyncIndices[0];
  if (!Number.isSafeInteger(desyncIndex.unpackedSize) || desyncIndex.unpackedSize <= 0) {
    throw new Error(`Release target ${target} must contain real desync unpackedSize`);
  }
  const releaseChannel = process.env.UPDATE_RELEASE_CHANNEL === 'beta' ? 'beta' : 'stable';
  const payload = {
    channel: releaseChannel,
    version: releaseVersion,
    publishedAt: new Date().toISOString(),
    minimumSupportedVersion: '2026.7.1',
    mandatory: false,
    releaseNotes: {
      zh: { title: `知远智能体 ${releaseVersion}`, items: ['修复若干问题'] },
      en: { title: `ZhiYuan Agent ${releaseVersion}`, items: ['Bug fixes'] },
    },
    artifact: {
      platform,
      arch,
      variant,
      url: `https://downloads.rongxzyai.com/releases/${releaseVersion}/${platform}-${arch}-${variant}/${filename}`,
      size,
      sha256,
      sha512,
      contentType: format.contentType,
      desync: {
        format: 'caidx',
        indexUrl: `https://downloads.rongxzyai.com/releases/${releaseVersion}/${platform}-${arch}-${variant}/${desyncIndex.filename}`,
        indexSize: desyncIndex.size,
        indexSha256: desyncIndex.sha256,
        chunkStores: [DEFAULT_CHUNK_STORE],
        unpackedSize: desyncIndex.unpackedSize,
      },
    },
    source: {
      commitSha,
      pipelineId,
    },
  };
  const payloadBytes = Buffer.from(JSON.stringify(payload));
  return {
    schemaVersion: 1,
    keyId,
    algorithm: 'Ed25519',
    payload: payloadBytes.toString('base64url'),
    signature: crypto.sign(null, payloadBytes, privateKey).toString('base64url'),
  };
});

await fs.mkdir(path.dirname(outputPath), { recursive: true });
await fs.writeFile(outputPath, JSON.stringify({ schemaVersion: 1, manifests }));
