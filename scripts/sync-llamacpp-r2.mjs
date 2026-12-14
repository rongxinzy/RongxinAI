#!/usr/bin/env node
/**
 * Mirror pinned CUDA llama.cpp release assets from ggml-org/llama.cpp to Cloudflare R2
 * (https://rongxinai.krli.org/llamacpp) with SHA-256 verification, immutable
 * per-tag objects, and manifest.previous.json rollback backups.
 *
 * Usage:
 *   node scripts/sync-llamacpp-r2.mjs [--tag b12977] [--dry-run] [--write-local] [--bucket <r2-bucket>]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PUBLIC_BASE_URL = 'https://rongxinai.krli.org/llamacpp';
const DEFAULT_R2_PREFIX = 'llamacpp';

export const CUDA_BACKEND_SPECS = [
  {
    backend: 'win-x64-cuda-12',
    platform: 'win32',
    arch: 'x64',
    cudaMajor: '12',
    assetPattern: /^llama-[^-]+-bin-win-cuda-12\.\d+-x64\.zip$/,
    companionPattern: /^cudart-llama(?:-[^-]+)?-bin-win-cuda-12\.\d+-x64\.zip$/,
  },
  {
    backend: 'win-x64-cuda-13',
    platform: 'win32',
    arch: 'x64',
    cudaMajor: '13',
    assetPattern: /^llama-[^-]+-bin-win-cuda-13\.\d+-x64\.zip$/,
    companionPattern: /^cudart-llama(?:-[^-]+)?-bin-win-cuda-13\.\d+-x64\.zip$/,
  },
  {
    backend: 'linux-x64-cuda-12',
    platform: 'linux',
    arch: 'x64',
    cudaMajor: '12',
    assetPattern: /^llama-[^-]+-bin-ubuntu-cuda-12\.\d+-x64\.tar\.gz$/,
    companionPattern: /^cudart-llama(?:-[^-]+)?-bin-ubuntu-cuda-12\.\d+-x64\.tar\.gz$/,
  },
  {
    backend: 'linux-x64-cuda-13',
    platform: 'linux',
    arch: 'x64',
    cudaMajor: '13',
    assetPattern: /^llama-[^-]+-bin-ubuntu-cuda-13\.\d+-x64\.tar\.gz$/,
    companionPattern: /^cudart-llama(?:-[^-]+)?-bin-ubuntu-cuda-13\.\d+-x64\.tar\.gz$/,
  },
];

export function parseArgs(argv) {
  const args = {
    tag: '',
    dryRun: false,
    writeLocal: false,
    bucket: (process.env.R2_BUCKET || '').trim(),
    publicBaseUrl: (process.env.LLAMACPP_PUBLIC_BASE_URL || DEFAULT_PUBLIC_BASE_URL).replace(
      /\/$/,
      '',
    ),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dry-run') args.dryRun = true;
    else if (token === '--write-local') args.writeLocal = true;
    else if (token === '--tag' && argv[i + 1]) args.tag = argv[++i].trim();
    else if (token === '--bucket' && argv[i + 1]) args.bucket = argv[++i].trim();
    else if (token === '--public-base-url' && argv[i + 1]) {
      args.publicBaseUrl = argv[++i].trim().replace(/\/$/, '');
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

export function readPackageConfig(rootDir = ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const repo = (pkg.llamacpp?.runtimeRepo || 'ggml-org/llama.cpp')
    .replace(/^https:\/\/github\.com\//, '')
    .replace(/\.git$/, '');
  const tag = pkg.llamacpp?.runtimeReleaseTag?.trim();
  if (!tag) throw new Error('Missing llamacpp.runtimeReleaseTag in package.json');
  return { pkg, repo, tag };
}

function extractSha256(digest) {
  if (typeof digest !== 'string') return null;
  const match = /^(?:sha256:)?([a-f0-9]{64})$/i.exec(digest.trim());
  return match ? match[1].toLowerCase() : null;
}

export function buildReleasePlan(release, input) {
  const tag = input.tag;
  const publicBaseUrl = input.publicBaseUrl.replace(/\/$/, '');
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const generatedAt = input.generatedAt || new Date().toISOString();

  const backends = [];
  const uploads = [];
  const checksums = {};

  for (const spec of CUDA_BACKEND_SPECS) {
    const mainAsset = assets.find(asset => spec.assetPattern.test(asset.name));
    if (!mainAsset) {
      throw new Error(
        `Release ${tag} is missing required CUDA asset matching ${spec.assetPattern}`,
      );
    }
    const companionAsset = assets.find(asset => spec.companionPattern.test(asset.name));
    if (!companionAsset) {
      throw new Error(
        `Release ${tag} is missing required CUDA companion asset matching ${spec.companionPattern}`,
      );
    }

    const mainSha = extractSha256(mainAsset.digest);
    const companionSha = extractSha256(companionAsset.digest);
    if (!mainSha) throw new Error(`Missing SHA-256 digest on GitHub asset ${mainAsset.name}`);
    if (!companionSha) {
      throw new Error(`Missing SHA-256 digest on GitHub asset ${companionAsset.name}`);
    }

    backends.push({
      version: tag,
      backend: spec.backend,
      platform: spec.platform,
      arch: spec.arch,
      accelerator: 'cuda',
      cudaMajor: spec.cudaMajor,
      archive: {
        assetName: mainAsset.name,
        size: mainAsset.size,
        sha256: mainSha,
      },
      companions: [
        {
          assetName: companionAsset.name,
          size: companionAsset.size,
          sha256: companionSha,
        },
      ],
    });

    for (const [asset, sha256] of [
      [mainAsset, mainSha],
      [companionAsset, companionSha],
    ]) {
      checksums[asset.name] = sha256;
      uploads.push({
        assetName: asset.name,
        downloadUrl: asset.browser_download_url,
        r2Key: `${DEFAULT_R2_PREFIX}/${tag}/${asset.name}`,
        size: asset.size,
        sha256,
      });
    }
  }

  const manifest = {
    schemaVersion: 1,
    defaultVersion: tag,
    releaseBaseUrl: `${publicBaseUrl}/${tag}`,
    generatedAt,
    backends,
  };

  const bundleChecksums = {
    version: tag,
    repository: input.repo,
    sha256: checksums,
  };

  return { tag, manifest, bundleChecksums, uploads };
}

async function fetchGitHubRelease(repo, tag) {
  const url = `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ZhiYuanAgent/sync-llamacpp-r2',
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new Error(`GitHub API ${url} returned HTTP ${response.status} ${response.statusText}`);
  }
  return await response.json();
}

function runAws(args, options = {}) {
  const result = spawnSync('aws', args, {
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(`aws ${args.join(' ')} failed with exit code ${result.status}`);
  }
  return result;
}

function r2ObjectExists(bucket, key) {
  const head = runAws(['s3api', 'head-object', '--bucket', bucket, '--key', key], {
    capture: true,
    allowFailure: true,
  });
  return head.status === 0;
}

async function downloadAndVerify(url, outputPath, expectedSha256) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'ZhiYuanAgent/sync-llamacpp-r2' },
    signal: AbortSignal.timeout(600_000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed for ${url}: HTTP ${response.status}`);
  }
  const hash = crypto.createHash('sha256');
  const writer = fs.createWriteStream(outputPath);
  for await (const chunk of response.body) {
    const buffer = Buffer.from(chunk);
    hash.update(buffer);
    writer.write(buffer);
  }
  await new Promise((resolve, reject) => writer.end(err => (err ? reject(err) : resolve())));
  const actual = hash.digest('hex');
  if (actual !== expectedSha256) {
    fs.rmSync(outputPath, { force: true });
    throw new Error(
      `SHA-256 mismatch for ${path.basename(outputPath)}: expected ${expectedSha256}, got ${actual}`,
    );
  }
}

function writeLocalPinFiles(plan, rootDir = ROOT) {
  const manifestPath = path.join(rootDir, 'resources', 'llamacpp-backends', 'manifest.json');
  const checksumsPath = path.join(
    rootDir,
    'resources',
    'llamacpp-backends',
    'bundle-checksums.json',
  );
  fs.writeFileSync(manifestPath, `${JSON.stringify(plan.manifest, null, 2)}\n`, 'utf8');
  fs.writeFileSync(checksumsPath, `${JSON.stringify(plan.bundleChecksums, null, 2)}\n`, 'utf8');

  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.llamacpp.runtimeReleaseTag = plan.tag;
  pkg.llamacpp.runtimeAssets = Object.fromEntries(
    plan.manifest.backends.map(entry => [
      entry.backend,
      entry.archive.assetName.replace(plan.tag, '{tag}'),
    ]),
  );
  pkg.llamacpp.runtimeCompanionAssets = Object.fromEntries(
    plan.manifest.backends.map(entry => [
      entry.backend,
      entry.companions.map(comp => comp.assetName.replace(plan.tag, '{tag}')),
    ]),
  );
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
}

async function uploadPlanToR2(plan, bucket) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-llamacpp-r2-'));
  try {
    for (const item of plan.uploads) {
      if (r2ObjectExists(bucket, item.r2Key)) {
        console.log(`[sync-llamacpp-r2] Immutable object already present, skipping: ${item.r2Key}`);
        continue;
      }
      const localPath = path.join(tempDir, item.assetName);
      console.log(
        `[sync-llamacpp-r2] Downloading & verifying ${item.assetName} (${item.size} bytes)`,
      );
      await downloadAndVerify(item.downloadUrl, localPath, item.sha256);
      runAws([
        's3api',
        'put-object',
        '--bucket',
        bucket,
        '--key',
        item.r2Key,
        '--body',
        localPath,
        '--cache-control',
        'public, max-age=31536000, immutable',
        '--if-none-match',
        '*',
      ]);
      fs.rmSync(localPath, { force: true });
    }

    const manifestPath = path.join(tempDir, 'manifest.json');
    fs.writeFileSync(manifestPath, `${JSON.stringify(plan.manifest, null, 2)}\n`, 'utf8');
    const tagManifestKey = `${DEFAULT_R2_PREFIX}/${plan.tag}/manifest.json`;
    if (!r2ObjectExists(bucket, tagManifestKey)) {
      runAws([
        's3api',
        'put-object',
        '--bucket',
        bucket,
        '--key',
        tagManifestKey,
        '--body',
        manifestPath,
        '--content-type',
        'application/json',
        '--cache-control',
        'public, max-age=31536000, immutable',
        '--if-none-match',
        '*',
      ]);
    }

    const rootManifestKey = `${DEFAULT_R2_PREFIX}/manifest.json`;
    const previousBackupPath = path.join(tempDir, 'manifest.previous.json');
    if (r2ObjectExists(bucket, rootManifestKey)) {
      runAws([
        's3api',
        'get-object',
        '--bucket',
        bucket,
        '--key',
        rootManifestKey,
        previousBackupPath,
      ]);
      runAws([
        's3api',
        'put-object',
        '--bucket',
        bucket,
        '--key',
        `${DEFAULT_R2_PREFIX}/manifest.previous.json`,
        '--body',
        previousBackupPath,
        '--content-type',
        'application/json',
        '--cache-control',
        'no-store',
      ]);
    }
    runAws([
      's3api',
      'put-object',
      '--bucket',
      bucket,
      '--key',
      rootManifestKey,
      '--body',
      manifestPath,
      '--content-type',
      'application/json',
      '--cache-control',
      'no-store',
    ]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { repo, tag: defaultTag } = readPackageConfig();
  const tag = args.tag || defaultTag;
  const release = await fetchGitHubRelease(repo, tag);
  const plan = buildReleasePlan(release, {
    tag,
    repo,
    publicBaseUrl: args.publicBaseUrl,
  });

  if (args.writeLocal) {
    writeLocalPinFiles(plan);
    console.log(`[sync-llamacpp-r2] Updated local pin files for ${tag}.`);
  }

  if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          mode: 'dry-run',
          bucket: args.bucket || null,
          tag: plan.tag,
          releasePublishedAt: release.published_at,
          uploads: plan.uploads.map(({ assetName, r2Key, size, sha256 }) => ({
            assetName,
            r2Key,
            size,
            sha256,
          })),
          manifestKeys: [
            `${DEFAULT_R2_PREFIX}/${plan.tag}/manifest.json`,
            `${DEFAULT_R2_PREFIX}/manifest.previous.json`,
            `${DEFAULT_R2_PREFIX}/manifest.json`,
          ],
          manifest: plan.manifest,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (!args.bucket) {
    throw new Error('Missing R2 bucket name: pass --bucket or set R2_BUCKET.');
  }
  await uploadPlanToR2(plan, args.bucket);
  console.log(
    `[sync-llamacpp-r2] Published ${tag} (${plan.uploads.length} assets) to R2 bucket ${args.bucket}.`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`[sync-llamacpp-r2] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
