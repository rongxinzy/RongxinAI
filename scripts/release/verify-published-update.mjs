import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  artifactIdentity,
  loadTrustedReleaseKey,
  verifyEnvelope,
} from './update-manifest-lib.mjs';
import { fetchOneByteRange } from './published-update-smoke-lib.mjs';

const args = process.argv.slice(2);
let channel = 'stable';
let argIndex = 0;
if (args[0] === '--channel') {
  channel = args[1];
  argIndex = 2;
}
const [expectedVersion, ...targets] = args.slice(argIndex);
if (!expectedVersion || targets.length === 0) {
  throw new Error(
    'usage: verify-published-update.mjs [--channel stable|beta] <version> <platform:arch:variant>...',
  );
}
if (channel !== 'stable' && channel !== 'beta') {
  throw new Error(`Unsupported update channel: ${channel}`);
}

const trustedKey = loadTrustedReleaseKey();
for (const target of targets) {
  const [platform, arch, variant] = target.split(':');
  if (!platform || !arch || !variant) throw new Error(`Invalid update target: ${target}`);

  const endpoint = new URL('https://updates.rongxzyai.com/v1/updates/latest');
  endpoint.searchParams.set('channel', channel);
  endpoint.searchParams.set('platform', platform);
  endpoint.searchParams.set('arch', arch);
  endpoint.searchParams.set('variant', variant);

  const manifestResponse = await fetch(endpoint, {
    headers: { accept: 'application/json', 'cache-control': 'no-cache' },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!manifestResponse.ok) {
    throw new Error(`${target} manifest returned HTTP ${manifestResponse.status}`);
  }

  const payload = verifyEnvelope(await manifestResponse.json(), trustedKey);
  if (payload.version !== expectedVersion) {
    throw new Error(
      `${target} returned version ${payload.version}; expected ${expectedVersion}`,
    );
  }
  const identity = artifactIdentity(payload);
  if (identity.target !== target) {
    throw new Error(`${target} returned artifact metadata for ${identity.target}`);
  }

  // 1. Verify manual installer artifact.
  const headResponse = await fetch(payload.artifact.url, {
    method: 'HEAD',
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!headResponse.ok) {
    throw new Error(`${target} artifact HEAD returned HTTP ${headResponse.status}`);
  }
  if (Number(headResponse.headers.get('content-length')) !== payload.artifact.size) {
    throw new Error(`${target} artifact size does not match the signed manifest`);
  }

  const rangeResponse = await fetchOneByteRange({ url: payload.artifact.url });
  await rangeResponse.body?.cancel();
  if (
    rangeResponse.status !== 206 ||
    rangeResponse.headers.get('content-range') !== `bytes 0-0/${payload.artifact.size}`
  ) {
    throw new Error(`${target} artifact did not satisfy the one-byte range smoke test`);
  }

  // 2. Verify desync `.caidx` index download and SHA-256.
  const { desync } = payload.artifact;
  const indexResponse = await fetch(desync.indexUrl, {
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!indexResponse.ok) {
    throw new Error(`${target} desync index returned HTTP ${indexResponse.status}`);
  }
  const indexBytes = Buffer.from(await indexResponse.arrayBuffer());
  if (indexBytes.length !== desync.indexSize) {
    throw new Error(`${target} desync index size mismatch`);
  }
  const actualIndexHash = crypto.createHash('sha256').update(indexBytes).digest('hex');
  if (actualIndexHash !== desync.indexSha256) {
    throw new Error(`${target} desync index SHA-256 does not match the signed manifest`);
  }

  // 3. Spot-check first and last chunk in R2 when `desync` CLI is available.
  const desyncBin = process.env.DESYNC_BIN || 'desync';
  const tempIndex = path.join(os.tmpdir(), `verify-${expectedVersion}-${platform}-${arch}-${variant}.caidx`);
  await fsp.writeFile(tempIndex, indexBytes);
  try {
    const listed = spawnSync(desyncBin, ['list-chunks', tempIndex], { encoding: 'utf8' });
    if (!listed.error && listed.status === 0) {
      const chunkIds = listed.stdout
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
      const sample = chunkIds.length > 1 ? [chunkIds[0], chunkIds[chunkIds.length - 1]] : chunkIds;
      for (const chunkId of sample) {
        const chunkUrl = new URL(`${chunkId.slice(0, 4)}/${chunkId}.cacnk`, desync.chunkStores[0]);
        const chunkHead = await fetch(chunkUrl, {
          method: 'HEAD',
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });
        if (!chunkHead.ok) {
          throw new Error(`${target} desync chunk ${chunkId} returned HTTP ${chunkHead.status}`);
        }
      }
    }
  } finally {
    await fsp.rm(tempIndex, { force: true }).catch(() => undefined);
  }

  console.log(`[UpdateRelease] ${target} passed signed manifest and desync smoke tests`);
}
