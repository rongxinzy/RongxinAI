import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';

import { createAwsCliS3Storage, type S3StoragePort } from './r2-storage';
import {
  IMMUTABLE_CACHE_CONTROL,
  MUTABLE_CACHE_CONTROL,
  VELOPACK_R2_PREFIX,
  feedFileNameForChannel,
  latestFullVersion,
  parseVelopackFeed,
  resolveContentType,
} from './velopack-feed';

const DOWNLOADS_ORIGIN = 'https://downloads.rongxzyai.com';
const CHUNK_STORE_URL = `${DOWNLOADS_ORIGIN}/chunks/`;
const BRIDGE_CAIDX_PLACEHOLDER_SHA256 = '0'.repeat(64);
const PACKAGE_ID = 'ZhiYuanAgent';

export type LegacyBridgeChannel = 'stable' | 'beta';

export interface LegacyBridgeTarget {
  platform: 'win32' | 'darwin';
  arch: 'x64' | 'arm64';
  variant: string;
  velopackBase: 'win-x64-lite' | 'win-x64-cuda' | 'osx-arm64-lite' | 'osx-x64-lite';
  extension: 'exe' | 'pkg';
}

export const LEGACY_BRIDGE_TARGETS: readonly LegacyBridgeTarget[] = [
  {
    platform: 'win32',
    arch: 'x64',
    variant: 'lite',
    velopackBase: 'win-x64-lite',
    extension: 'exe',
  },
  {
    platform: 'win32',
    arch: 'x64',
    variant: 'cuda',
    velopackBase: 'win-x64-cuda',
    extension: 'exe',
  },
  {
    platform: 'darwin',
    arch: 'arm64',
    variant: 'cpu',
    velopackBase: 'osx-arm64-lite',
    extension: 'pkg',
  },
  {
    platform: 'darwin',
    arch: 'arm64',
    variant: 'lite',
    velopackBase: 'osx-arm64-lite',
    extension: 'pkg',
  },
  {
    platform: 'darwin',
    arch: 'arm64',
    variant: 'default',
    velopackBase: 'osx-arm64-lite',
    extension: 'pkg',
  },
  {
    platform: 'darwin',
    arch: 'x64',
    variant: 'cpu',
    velopackBase: 'osx-x64-lite',
    extension: 'pkg',
  },
  {
    platform: 'darwin',
    arch: 'x64',
    variant: 'lite',
    velopackBase: 'osx-x64-lite',
    extension: 'pkg',
  },
] as const;

export interface InstallerDigest {
  sourceKey: string;
  fileName: string;
  size: number;
  sha256: string;
}

export interface SignedLegacyManifest {
  schemaVersion: 1;
  keyId: string;
  algorithm: 'Ed25519';
  payload: string;
  signature: string;
}

export interface LegacyManifestCollection {
  schemaVersion: 1;
  manifests: SignedLegacyManifest[];
}

export interface LegacySigningKeyPair {
  keyId: string;
  privateKey: crypto.KeyObject;
  publicKey: crypto.KeyObject;
}

export function loadLegacySigningKeysFromEnv(): LegacySigningKeyPair {
  const keyId = process.env.UPDATE_MANIFEST_KEY_ID?.trim();
  const privateKeyBase64 = process.env.UPDATE_MANIFEST_PRIVATE_KEY_BASE64?.trim();
  const publicKeyBase64 = process.env.UPDATE_MANIFEST_PUBLIC_KEY_BASE64?.trim();
  if (!keyId || !privateKeyBase64 || !publicKeyBase64) {
    throw new Error(
      'UPDATE_MANIFEST_KEY_ID, UPDATE_MANIFEST_PRIVATE_KEY_BASE64, and UPDATE_MANIFEST_PUBLIC_KEY_BASE64 are required',
    );
  }
  return {
    keyId,
    privateKey: crypto.createPrivateKey({
      key: Buffer.from(privateKeyBase64, 'base64'),
      format: 'der',
      type: 'pkcs8',
    }),
    publicKey: crypto.createPublicKey({
      key: Buffer.from(publicKeyBase64, 'base64'),
      format: 'der',
      type: 'spki',
    }),
  };
}

export function resolveSetupFileName(
  velopackBase: LegacyBridgeTarget['velopackBase'],
  channel: LegacyBridgeChannel,
  extension: LegacyBridgeTarget['extension'],
): string {
  return `${PACKAGE_ID}-${velopackBase}-${channel}-Setup.${extension}`;
}

export function buildLegacyBridgeCollection(options: {
  channel: LegacyBridgeChannel;
  version: string;
  keys: LegacySigningKeyPair;
  digestsByBase: Record<string, InstallerDigest>;
  publishedAt?: string;
}): LegacyManifestCollection {
  if (!semver.valid(options.version)) {
    throw new Error(`Invalid SemVer version: "${options.version}"`);
  }
  const publishedAt = options.publishedAt ?? new Date().toISOString();

  const manifests: SignedLegacyManifest[] = LEGACY_BRIDGE_TARGETS.map(target => {
    const digest = options.digestsByBase[target.velopackBase];
    if (!digest || digest.size <= 0 || !/^[a-f0-9]{64}$/.test(digest.sha256)) {
      throw new Error(`Missing verified installer digest for ${target.velopackBase}`);
    }
    const targetSlug = `${target.platform}-${target.arch}-${target.variant}`;
    const releaseBase = `${DOWNLOADS_ORIGIN}/releases/${encodeURIComponent(options.version)}/${targetSlug}`;
    const payload = {
      channel: options.channel,
      version: options.version,
      publishedAt,
      mandatory: false,
      artifact: {
        platform: target.platform,
        arch: target.arch,
        variant: target.variant,
        url: `${releaseBase}/${encodeURIComponent(digest.fileName)}`,
        size: digest.size,
        sha256: digest.sha256,
        desync: {
          format: 'caidx',
          indexUrl: `${releaseBase}/bridge-manual-download.caidx`,
          indexSize: 1,
          indexSha256: BRIDGE_CAIDX_PLACEHOLDER_SHA256,
          chunkStores: [CHUNK_STORE_URL],
          unpackedSize: digest.size,
        },
      },
    };
    const payloadBytes = Buffer.from(JSON.stringify(payload), 'utf8');
    const signature = crypto.sign(null, payloadBytes, options.keys.privateKey);
    if (!crypto.verify(null, payloadBytes, options.keys.publicKey, signature)) {
      throw new Error(`Ed25519 self-verification failed for ${targetSlug}`);
    }
    return {
      schemaVersion: 1,
      keyId: options.keys.keyId,
      algorithm: 'Ed25519',
      payload: payloadBytes.toString('base64url'),
      signature: signature.toString('base64url'),
    };
  });

  return { schemaVersion: 1, manifests };
}

async function measurePublicInstaller(
  velopackBase: LegacyBridgeTarget['velopackBase'],
  channel: LegacyBridgeChannel,
  extension: LegacyBridgeTarget['extension'],
): Promise<InstallerDigest> {
  const fileName = resolveSetupFileName(velopackBase, channel, extension);
  const sourceKey = `${VELOPACK_R2_PREFIX}/${velopackBase}-${channel}/${fileName}`;
  const url = `${DOWNLOADS_ORIGIN}/${sourceKey}`;
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Failed to fetch Velopack installer ${url}: HTTP ${response.status}`);
  }
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of response.body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    hash.update(buf);
  }
  if (size <= 0) {
    throw new Error(`Empty installer body at ${url}`);
  }
  return { sourceKey, fileName, size, sha256: hash.digest('hex') };
}

export async function publishLegacyBridgeForChannel(
  storage: S3StoragePort,
  options: {
    bucket: string;
    channel: LegacyBridgeChannel;
    version?: string;
    keys: LegacySigningKeyPair;
    measureInstaller?: typeof measurePublicInstaller;
  },
): Promise<{ version: string; copiedInstallers: number; manifestCount: number }> {
  const measure = options.measureInstaller ?? measurePublicInstaller;
  let version = options.version?.trim() || '';
  if (!version) {
    const feedChannel = `win-x64-lite-${options.channel}`;
    const feedKey = `${VELOPACK_R2_PREFIX}/${feedChannel}/${feedFileNameForChannel(feedChannel)}`;
    const rawFeed = storage.getObject(options.bucket, feedKey);
    if (!rawFeed) {
      throw new Error(`Cannot auto-detect version: missing ${feedKey} in R2`);
    }
    const latest = latestFullVersion(parseVelopackFeed(rawFeed.toString('utf8')));
    if (!latest) throw new Error(`No Full release found in ${feedKey}`);
    version = latest;
  }

  const uniqueBases = new Map<
    LegacyBridgeTarget['velopackBase'],
    LegacyBridgeTarget['extension']
  >();
  for (const target of LEGACY_BRIDGE_TARGETS) {
    uniqueBases.set(target.velopackBase, target.extension);
  }

  const digestsByBase: Record<string, InstallerDigest> = {};
  for (const [base, ext] of uniqueBases) {
    digestsByBase[base] = await measure(base, options.channel, ext);
  }

  const collection = buildLegacyBridgeCollection({
    channel: options.channel,
    version,
    keys: options.keys,
    digestsByBase,
  });

  // 1. Copy Velopack Setup installers server-side into legacy /releases/<version>/<target>/ keys.
  let copiedInstallers = 0;
  for (const target of LEGACY_BRIDGE_TARGETS) {
    const digest = digestsByBase[target.velopackBase];
    const targetSlug = `${target.platform}-${target.arch}-${target.variant}`;
    const destKey = `releases/${version}/${targetSlug}/${digest.fileName}`;
    storage.copyObject(options.bucket, digest.sourceKey, destKey, {
      contentType: resolveContentType(digest.fileName),
      cacheControl: IMMUTABLE_CACHE_CONTROL,
    });
    copiedInstallers += 1;
  }

  // 2. Upload signed legacy manifest collection, then switch channel pointer last.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-bridge-'));
  try {
    const manifestPath = path.join(tmpDir, `${options.channel}.json`);
    fs.writeFileSync(manifestPath, `${JSON.stringify(collection, null, 2)}\n`, 'utf8');
    storage.putObject(
      options.bucket,
      `generations/${version}/legacy/${options.channel}.json`,
      manifestPath,
      {
        contentType: 'application/json',
        cacheControl: MUTABLE_CACHE_CONTROL,
      },
    );

    const pointerPath = path.join(tmpDir, `${options.channel}-pointer.json`);
    fs.writeFileSync(
      pointerPath,
      `${JSON.stringify({ schemaVersion: 1, generation: version }, null, 2)}\n`,
      'utf8',
    );
    storage.putObject(options.bucket, `channels/${options.channel}-pointer.json`, pointerPath, {
      contentType: 'application/json',
      cacheControl: MUTABLE_CACHE_CONTROL,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(
    `[LegacyBridge] published ${options.channel} v${version} (${collection.manifests.length} signed manifests, ${copiedInstallers} installers)`,
  );
  return { version, copiedInstallers, manifestCount: collection.manifests.length };
}

function readFlag(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  if (idx === -1 || idx + 1 >= argv.length) return undefined;
  return argv[idx + 1];
}

async function runCli(argv: string[]): Promise<void> {
  const bucket = readFlag(argv, '--bucket') || process.env.R2_BUCKET || 'zhiyuan-releases';
  const version = readFlag(argv, '--version') || undefined;
  const channelsRaw = readFlag(argv, '--channels') || 'stable,beta';
  const channels = channelsRaw
    .split(',')
    .map(item => item.trim())
    .filter((item): item is LegacyBridgeChannel => item === 'stable' || item === 'beta');
  if (channels.length === 0) {
    throw new Error('--channels must include stable and/or beta');
  }

  const keys = loadLegacySigningKeysFromEnv();
  const storage = createAwsCliS3Storage();
  for (const channel of channels) {
    await publishLegacyBridgeForChannel(storage, { bucket, channel, version, keys });
  }
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  await runCli(process.argv.slice(2));
}
