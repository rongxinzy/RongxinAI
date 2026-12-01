'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { verifyPackagedMagpie } = require('../magpie-runtime.cjs');
const { verifyPackagedNodePty } = require('./verify-packaged-native-modules.cjs');
const {
  verifyWindowsCompressedChannelRuntime,
} = require('./verify-windows-packaged-components.cjs');

const retiredRuntimeSegment = ['open', 'claw'].join('');
const retiredMindSegment = ['cf', 'mind'].join('');
const RETIRED_RUNTIME_IN_PATH = new RegExp(
  `(?:^|[/\\\\])\\\\.${retiredRuntimeSegment}(?:[/\\\\]|$)|(?:^|[/\\\\])(?:${retiredRuntimeSegment}|${retiredMindSegment})(?:[/\\\\]|$)`,
  'i',
);

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function resolveTargetArch(context) {
  if (context?.arch === 3) return 'arm64';
  if (context?.arch === 0) return 'ia32';
  if (context?.arch === 1) return 'x64';
  throw new Error(`[PackagedRuntimeVerify] Unknown packaging arch: ${String(context?.arch)}`);
}

function packagedResourcesRoot(context) {
  if (context.electronPlatformName === 'darwin') {
    return path.join(
      context.appOutDir,
      `${context.packager.appInfo.productFilename}.app`,
      'Contents',
      'Resources',
    );
  }
  return path.join(context.appOutDir, 'resources');
}

function verifySha256(relativeLabel, filePath, expectedSha256) {
  if (!expectedSha256) return;
  if (!fs.existsSync(filePath)) {
    throw new Error(`[PackagedRuntimeVerify] Missing ${relativeLabel}: ${filePath}`);
  }
  const actual = sha256File(filePath);
  if (actual.toLowerCase() !== expectedSha256.trim().toLowerCase()) {
    throw new Error(
      `[PackagedRuntimeVerify] ${relativeLabel} SHA-256 mismatch (expected ${expectedSha256}, got ${actual})`,
    );
  }
}

function verifyPackagedChannelRuntime(context) {
  const projectRoot = context.packager.projectDir;
  const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  const config = packageJson.channelRuntime;
  const platform = context.electronPlatformName;
  const arch = resolveTargetArch(context);
  const targetId = `${platform === 'win32' ? 'win' : platform === 'darwin' ? 'mac' : 'linux'}-${arch}`;
  const binaryName = platform === 'win32' ? 'cc-connect-sidecar.exe' : 'cc-connect-sidecar';
  const expectedChecksum = config?.runtimeChecksums?.[targetId];
  const assetName = config?.runtimeAssets?.[targetId];
  if (!expectedChecksum || !assetName) {
    throw new Error(
      `[PackagedRuntimeVerify] package.json is missing channelRuntime pin for ${targetId}`,
    );
  }

  if (platform === 'win32') {
    verifyWindowsCompressedChannelRuntime(context, targetId, expectedChecksum, binaryName);
    return;
  }

  const runtimeDir = path.join(packagedResourcesRoot(context), 'channel-runtime');
  const binaryPath = path.join(runtimeDir, binaryName);
  const buildInfoPath = path.join(runtimeDir, 'runtime-build-info.json');
  verifySha256(`channel-runtime ${targetId}`, binaryPath, expectedChecksum);

  if (!fs.existsSync(buildInfoPath)) {
    throw new Error(
      `[PackagedRuntimeVerify] Missing channel-runtime runtime-build-info.json for ${targetId}`,
    );
  }
  const buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
  if (
    buildInfo?.schemaVersion !== 1 ||
    buildInfo?.repo !== config?.repo ||
    buildInfo?.version !== config?.version ||
    buildInfo?.sourceRevision !== config?.sourceRevision ||
    buildInfo?.target !== targetId ||
    buildInfo?.assetName !== assetName ||
    buildInfo?.checksum !== expectedChecksum
  ) {
    throw new Error(
      '[PackagedRuntimeVerify] Packaged channel runtime metadata does not match package.json channelRuntime pin.',
    );
  }
}

function verifyPackagedLlamaCppBundled(context) {
  const edition = (process.env.ZHIYUAN_UPDATE_VARIANT || 'lite').trim().toLowerCase();
  if (edition === 'lite') {
    const bundledRoot = path.join(packagedResourcesRoot(context), 'llamacpp-bundled');
    if (fs.existsSync(bundledRoot)) {
      throw new Error(
        '[PackagedRuntimeVerify] Lite edition must not include packaged llamacpp-bundled resources.',
      );
    }
    return;
  }

  if (context.electronPlatformName === 'win32') {
    const {
      verifyWindowsCompressedLlamaCppBundled,
    } = require('./verify-windows-packaged-components.cjs');
    verifyWindowsCompressedLlamaCppBundled(context);
    return;
  }

  const bundledRoot = path.join(packagedResourcesRoot(context), 'llamacpp-bundled');
  const manifestPath = path.join(bundledRoot, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `[PackagedRuntimeVerify] Missing packaged llama.cpp manifest for ${edition} edition.`,
    );
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const entries = [
    ['executable', 'sha256'],
    ['vulkanExecutable', 'vulkanSha256'],
    ['cpuFallbackExecutable', 'cpuFallbackSha256'],
  ];
  for (const [executableKey, shaKey] of entries) {
    const relative = manifest[executableKey];
    const expected = manifest[shaKey];
    if (typeof relative !== 'string' || !relative) continue;
    verifySha256(`llamacpp ${executableKey}`, path.join(bundledRoot, relative), expected);
  }
}

function walkPackagedTree(relativeDir, absoluteDir, onEntry) {
  for (const entry of fs.readdirSync(absoluteDir, { withFileTypes: true })) {
    const relativePath = path.join(relativeDir, entry.name);
    const absolutePath = path.join(absoluteDir, entry.name);
    onEntry(relativePath, absolutePath, entry);
    if (entry.isDirectory()) {
      walkPackagedTree(relativePath, absolutePath, onEntry);
    }
  }
}

function verifyNoRetiredRuntimeArtifacts(context) {
  const root = context.appOutDir;
  if (!fs.existsSync(root)) return;
  walkPackagedTree('', root, relativePath => {
    if (RETIRED_RUNTIME_IN_PATH.test(relativePath)) {
      throw new Error(
        `[PackagedRuntimeVerify] Packaged artifact contains retired runtime path: ${relativePath}`,
      );
    }
  });
}

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;

function verifyPackagedMemoryRuntime(context) {
  const platform = context.electronPlatformName;
  const isWin = platform === 'win32';
  const binaryName = isWin ? 'engram.exe' : 'engram';
  const wrongPlatformBinaryName = isWin ? 'engram' : 'engram.exe';
  const memoryDir = path.join(packagedResourcesRoot(context), 'memory');
  const binaryPath = path.join(memoryDir, binaryName);
  const wrongPlatformBinaryPath = path.join(memoryDir, wrongPlatformBinaryName);
  const buildInfoPath = path.join(memoryDir, 'runtime-build-info.json');

  if (fs.existsSync(wrongPlatformBinaryPath)) {
    throw new Error(
      `[PackagedRuntimeVerify] Packaged memory runtime contains wrong-platform binary: ${wrongPlatformBinaryPath}`,
    );
  }
  if (!fs.existsSync(binaryPath) || !fs.statSync(binaryPath).isFile()) {
    throw new Error(`[PackagedRuntimeVerify] Missing memory runtime binary: ${binaryPath}`);
  }
  if (fs.statSync(binaryPath).size === 0) {
    throw new Error(`[PackagedRuntimeVerify] Memory runtime binary is empty: ${binaryPath}`);
  }

  if (!fs.existsSync(buildInfoPath)) {
    throw new Error(
      `[PackagedRuntimeVerify] Missing memory runtime runtime-build-info.json: ${buildInfoPath}`,
    );
  }

  let buildInfo;
  try {
    buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
  } catch (error) {
    throw new Error(
      `[PackagedRuntimeVerify] Invalid memory runtime runtime-build-info.json: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }

  if (
    typeof buildInfo?.binarySha256 !== 'string' ||
    !SHA256_HEX_PATTERN.test(buildInfo.binarySha256)
  ) {
    throw new Error(
      '[PackagedRuntimeVerify] Memory runtime runtime-build-info.json is missing a valid binarySha256.',
    );
  }
  verifySha256(`memory runtime ${binaryName}`, binaryPath, buildInfo.binarySha256);

  if (context?.arch !== undefined) {
    const arch = resolveTargetArch(context);
    const expectedTargetId = `${platform === 'win32' ? 'win' : platform === 'darwin' ? 'mac' : 'linux'}-${arch}`;
    if (buildInfo.target && buildInfo.target !== expectedTargetId) {
      throw new Error(
        `[PackagedRuntimeVerify] Memory runtime target mismatch (expected ${expectedTargetId}, got ${buildInfo.target}).`,
      );
    }

    const projectRoot = context?.packager?.projectDir;
    const packageJsonPath = projectRoot ? path.join(projectRoot, 'package.json') : null;
    if (packageJsonPath && fs.existsSync(packageJsonPath)) {
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
      const config = packageJson?.engram;
      if (config) {
        const expectedAssetName = config.runtimeAssets?.[expectedTargetId];
        const expectedChecksum = config.runtimeChecksums?.[expectedTargetId];
        if (
          buildInfo.repo !== config.repo ||
          buildInfo.version !== config.version ||
          buildInfo.target !== expectedTargetId ||
          buildInfo.assetName !== expectedAssetName ||
          buildInfo.checksum !== expectedChecksum
        ) {
          throw new Error(
            '[PackagedRuntimeVerify] Packaged memory runtime metadata does not match package.json engram pin.',
          );
        }
      }
    }
  }
}

function verifyPackagedDeliverables(context) {
  verifyNoRetiredRuntimeArtifacts(context);
  verifyPackagedChannelRuntime(context);
  verifyPackagedMemoryRuntime(context);
  verifyPackagedMagpie(context);
  verifyPackagedLlamaCppBundled(context);
  verifyPackagedNodePty(context);
}

module.exports = {
  verifyPackagedDeliverables,
  verifyPackagedChannelRuntime,
  verifyPackagedMemoryRuntime,
  verifyPackagedLlamaCppBundled,
  verifyNoRetiredRuntimeArtifacts,
  packagedResourcesRoot,
  resolveTargetArch,
  sha256File,
};
