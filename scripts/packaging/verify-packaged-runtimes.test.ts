import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  resolveTargetArch,
  verifyNoRetiredRuntimeArtifacts,
  verifyPackagedChannelRuntime,
  verifyPackagedLlamaCppBundled,
  verifyPackagedMemoryRuntime,
} from './verify-packaged-runtimes.cjs';

const temporaryDirectories: string[] = [];

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiyuan-packaged-runtime-'));
  temporaryDirectories.push(root);
  return root;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  delete process.env.ZHIYUAN_UPDATE_VARIANT;
});

function writeChannelRuntimeFixture(options: {
  projectRoot: string;
  appOutDir: string;
  sidecarBytes: Buffer;
  checksumOverride?: string;
  includeBuildInfo?: boolean;
  pinTargetId?: string;
}) {
  const {
    projectRoot,
    appOutDir,
    sidecarBytes,
    checksumOverride,
    includeBuildInfo = true,
    pinTargetId = 'linux-x64',
  } = options;
  const actualChecksum = crypto.createHash('sha256').update(sidecarBytes).digest('hex');
  const checksum = checksumOverride ?? actualChecksum;

  fs.mkdirSync(path.join(appOutDir, 'resources', 'channel-runtime'), { recursive: true });
  fs.writeFileSync(
    path.join(appOutDir, 'resources', 'channel-runtime', 'cc-connect-sidecar'),
    sidecarBytes,
  );

  if (includeBuildInfo) {
    fs.writeFileSync(
      path.join(appOutDir, 'resources', 'channel-runtime', 'runtime-build-info.json'),
      `${JSON.stringify({
        schemaVersion: 1,
        repo: 'rongxinzy/pi-connect',
        version: 'zhiyuan-sidecar-v4',
        sourceRevision: 'ecf720f875e31b3df3464d820e6c485775719abe',
        target: pinTargetId,
        assetName: 'sidecar-linux-x64.tgz',
        checksum,
      })}\n`,
    );
  }

  const runtimeAssets: Record<string, string> = {};
  const runtimeChecksums: Record<string, string> = {};
  if (pinTargetId) {
    runtimeAssets[pinTargetId] = 'sidecar-linux-x64.tgz';
    runtimeChecksums[pinTargetId] = checksum;
  }

  fs.writeFileSync(
    path.join(projectRoot, 'package.json'),
    `${JSON.stringify({
      channelRuntime: {
        repo: 'rongxinzy/pi-connect',
        version: 'zhiyuan-sidecar-v4',
        sourceRevision: 'ecf720f875e31b3df3464d820e6c485775719abe',
        runtimeAssets,
        runtimeChecksums,
      },
    })}\n`,
  );

  return { actualChecksum, checksum };
}

function linuxPackagingContext(projectRoot: string, appOutDir: string) {
  return {
    appOutDir,
    arch: 1,
    electronPlatformName: 'linux',
    packager: {
      projectDir: projectRoot,
      appInfo: { productFilename: 'ZhiYuan' },
    },
  };
}

function windowsPackagingContext(projectRoot: string, appOutDir: string) {
  return {
    appOutDir,
    arch: 1,
    electronPlatformName: 'win32',
    packager: {
      projectDir: projectRoot,
      appInfo: { productFilename: 'ZhiYuan' },
    },
  };
}

function writeMemoryRuntimeFixture(options: {
  projectRoot: string;
  appOutDir: string;
  platform?: 'win32' | 'linux' | 'darwin';
  binaryBytes?: Buffer;
  binarySha256Override?: string;
  includeBuildInfo?: boolean;
  includePackagePin?: boolean;
  targetOverride?: string;
  writeWrongPlatformBinary?: boolean;
}) {
  const {
    projectRoot,
    appOutDir,
    platform = 'win32',
    binaryBytes = Buffer.from('verified engram binary'),
    binarySha256Override,
    includeBuildInfo = true,
    includePackagePin = true,
    targetOverride,
    writeWrongPlatformBinary = false,
  } = options;
  const isWin = platform === 'win32';
  const binaryName = isWin ? 'engram.exe' : 'engram';
  const wrongBinaryName = isWin ? 'engram' : 'engram.exe';
  const targetId =
    targetOverride ?? (isWin ? 'win-x64' : platform === 'darwin' ? 'mac-x64' : 'linux-x64');
  const assetName = isWin
    ? 'engram_v3.6.0-zhiyuan.2_windows_amd64.zip'
    : 'engram_v3.6.0-zhiyuan.2_linux_amd64.tar.gz';
  const archiveChecksum = 'a'.repeat(64);
  const actualBinarySha256 = crypto.createHash('sha256').update(binaryBytes).digest('hex');
  const binarySha256 = binarySha256Override ?? actualBinarySha256;

  const memoryDir = path.join(appOutDir, 'resources', 'memory');
  fs.mkdirSync(memoryDir, { recursive: true });
  fs.writeFileSync(path.join(memoryDir, binaryName), binaryBytes);

  if (writeWrongPlatformBinary) {
    fs.writeFileSync(path.join(memoryDir, wrongBinaryName), Buffer.from('wrong platform'));
  }

  if (includeBuildInfo) {
    fs.writeFileSync(
      path.join(memoryDir, 'runtime-build-info.json'),
      `${JSON.stringify({
        target: targetId,
        version: 'v3.6.0-zhiyuan.2',
        repo: 'rongxinzy/engram',
        assetName,
        checksum: archiveChecksum,
        binarySha256,
      })}\n`,
    );
  }

  if (includePackagePin) {
    const pinTarget = isWin ? 'win-x64' : platform === 'darwin' ? 'mac-x64' : 'linux-x64';
    fs.writeFileSync(
      path.join(projectRoot, 'package.json'),
      `${JSON.stringify({
        engram: {
          version: 'v3.6.0-zhiyuan.2',
          repo: 'rongxinzy/engram',
          runtimeAssets: { [pinTarget]: assetName },
          runtimeChecksums: { [pinTarget]: archiveChecksum },
        },
      })}\n`,
    );
  }

  return { actualBinarySha256, binarySha256 };
}

describe('verifyPackagedRuntimes', () => {
  test('rejects retired runtime paths inside packaged app output', () => {
    const appOutDir = tempRoot();
    const retiredRuntimeDir = ['open', 'claw'].join('');
    fs.mkdirSync(path.join(appOutDir, 'resources', retiredRuntimeDir), { recursive: true });
    const context = {
      appOutDir,
      electronPlatformName: 'linux',
      packager: { projectDir: appOutDir },
    };
    expect(() => verifyNoRetiredRuntimeArtifacts(context)).toThrow('retired runtime path');
  });

  test('resolveTargetArch throws for unknown electron-builder arch', () => {
    expect(() => resolveTargetArch({ arch: 99 })).toThrow('Unknown packaging arch');
    expect(() => resolveTargetArch({})).toThrow('Unknown packaging arch');
  });

  test('verifies packaged channel sidecar sha256 against package.json pin', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    const sidecarBytes = Buffer.from('pinned sidecar');
    writeChannelRuntimeFixture({ projectRoot, appOutDir, sidecarBytes });

    expect(() =>
      verifyPackagedChannelRuntime(linuxPackagingContext(projectRoot, appOutDir)),
    ).not.toThrow();
  });

  test('rejects channel sidecar when sha256 does not match package.json pin', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    const sidecarBytes = Buffer.from('pinned sidecar');
    const { actualChecksum } = writeChannelRuntimeFixture({ projectRoot, appOutDir, sidecarBytes });
    const wrongPin = `${actualChecksum.slice(0, -1)}0`;
    fs.writeFileSync(
      path.join(projectRoot, 'package.json'),
      `${JSON.stringify({
        channelRuntime: {
          repo: 'rongxinzy/pi-connect',
          version: 'zhiyuan-sidecar-v4',
          sourceRevision: 'ecf720f875e31b3df3464d820e6c485775719abe',
          runtimeAssets: { 'linux-x64': 'sidecar-linux-x64.tgz' },
          runtimeChecksums: { 'linux-x64': wrongPin },
        },
      })}\n`,
    );

    expect(() =>
      verifyPackagedChannelRuntime(linuxPackagingContext(projectRoot, appOutDir)),
    ).toThrow('SHA-256 mismatch');
  });

  test('rejects packaged channel runtime when package.json pin is missing', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    writeChannelRuntimeFixture({
      projectRoot,
      appOutDir,
      sidecarBytes: Buffer.from('pinned sidecar'),
      pinTargetId: '',
    });
    fs.writeFileSync(
      path.join(projectRoot, 'package.json'),
      `${JSON.stringify({
        channelRuntime: {
          repo: 'rongxinzy/pi-connect',
          version: 'zhiyuan-sidecar-v4',
          sourceRevision: 'ecf720f875e31b3df3464d820e6c485775719abe',
          runtimeAssets: {},
          runtimeChecksums: {},
        },
      })}\n`,
    );

    expect(() =>
      verifyPackagedChannelRuntime(linuxPackagingContext(projectRoot, appOutDir)),
    ).toThrow('missing channelRuntime pin');
  });

  test('rejects non-lite packaging when runtime-build-info.json is missing', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    writeChannelRuntimeFixture({
      projectRoot,
      appOutDir,
      sidecarBytes: Buffer.from('pinned sidecar'),
      includeBuildInfo: false,
    });

    expect(() =>
      verifyPackagedChannelRuntime(linuxPackagingContext(projectRoot, appOutDir)),
    ).toThrow('runtime-build-info.json');
  });

  test('rejects lite edition when llamacpp-bundled is present in packaged resources', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    fs.mkdirSync(path.join(appOutDir, 'resources', 'llamacpp-bundled'), { recursive: true });
    process.env.ZHIYUAN_UPDATE_VARIANT = 'lite';

    expect(() =>
      verifyPackagedLlamaCppBundled(linuxPackagingContext(projectRoot, appOutDir)),
    ).toThrow('Lite edition must not include packaged llamacpp-bundled');
  });

  test('verifies packaged Windows memory runtime binary and binarySha256', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    writeMemoryRuntimeFixture({ projectRoot, appOutDir, platform: 'win32' });

    expect(() =>
      verifyPackagedMemoryRuntime(windowsPackagingContext(projectRoot, appOutDir)),
    ).not.toThrow();
  });

  test('verifies packaged POSIX memory runtime binary and binarySha256', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    writeMemoryRuntimeFixture({
      projectRoot,
      appOutDir,
      platform: 'linux',
      includeBuildInfo: true,
    });

    expect(() =>
      verifyPackagedMemoryRuntime(linuxPackagingContext(projectRoot, appOutDir)),
    ).not.toThrow();
  });

  test('rejects packaged memory runtime when runtime-build-info.json is missing', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    writeMemoryRuntimeFixture({
      projectRoot,
      appOutDir,
      platform: 'linux',
      includeBuildInfo: false,
    });

    expect(() =>
      verifyPackagedMemoryRuntime(linuxPackagingContext(projectRoot, appOutDir)),
    ).toThrow('runtime-build-info.json');
  });

  test('rejects packaged memory runtime when binary is missing', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    fs.mkdirSync(path.join(appOutDir, 'resources', 'memory'), { recursive: true });

    expect(() =>
      verifyPackagedMemoryRuntime(windowsPackagingContext(projectRoot, appOutDir)),
    ).toThrow('Missing memory runtime binary');
  });

  test('rejects packaged memory runtime when binary is empty', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    writeMemoryRuntimeFixture({
      projectRoot,
      appOutDir,
      platform: 'win32',
      binaryBytes: Buffer.alloc(0),
    });

    expect(() =>
      verifyPackagedMemoryRuntime(windowsPackagingContext(projectRoot, appOutDir)),
    ).toThrow('Memory runtime binary is empty');
  });

  test('rejects packaged memory runtime when binarySha256 does not match binary', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    const { actualBinarySha256 } = writeMemoryRuntimeFixture({
      projectRoot,
      appOutDir,
      platform: 'win32',
    });
    const wrongHash = `${actualBinarySha256.slice(0, -1)}${actualBinarySha256.endsWith('0') ? '1' : '0'}`;
    writeMemoryRuntimeFixture({
      projectRoot,
      appOutDir,
      platform: 'win32',
      binarySha256Override: wrongHash,
    });

    expect(() =>
      verifyPackagedMemoryRuntime(windowsPackagingContext(projectRoot, appOutDir)),
    ).toThrow('SHA-256 mismatch');
  });

  test('rejects packaged memory runtime when runtime-build-info.json lacks valid binarySha256', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    writeMemoryRuntimeFixture({
      projectRoot,
      appOutDir,
      platform: 'win32',
      binarySha256Override: 'not-a-sha256',
    });

    expect(() =>
      verifyPackagedMemoryRuntime(windowsPackagingContext(projectRoot, appOutDir)),
    ).toThrow('missing a valid binarySha256');
  });

  test('rejects wrong-platform memory runtime binary in packaged resources', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    writeMemoryRuntimeFixture({
      projectRoot,
      appOutDir,
      platform: 'win32',
      writeWrongPlatformBinary: true,
    });

    expect(() =>
      verifyPackagedMemoryRuntime(windowsPackagingContext(projectRoot, appOutDir)),
    ).toThrow('wrong-platform binary');
  });

  test('rejects packaged memory runtime when build info target mismatches packaging target', () => {
    const projectRoot = tempRoot();
    const appOutDir = path.join(projectRoot, 'out');
    writeMemoryRuntimeFixture({
      projectRoot,
      appOutDir,
      platform: 'win32',
      targetOverride: 'linux-x64',
    });

    expect(() =>
      verifyPackagedMemoryRuntime(windowsPackagingContext(projectRoot, appOutDir)),
    ).toThrow('target mismatch');
  });
});
