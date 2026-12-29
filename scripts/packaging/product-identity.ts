import { zhiyuanBranding } from '../../src/shared/branding/defaultBranding';

export const PackagingEdition = {
  Lite: 'lite',
  Cpu: 'cpu',
  Cuda: 'cuda',
} as const;

export type PackagingEdition = (typeof PackagingEdition)[keyof typeof PackagingEdition];

export const PackagingPlatform = {
  Win32: 'win32',
  Darwin: 'darwin',
} as const;

export type PackagingPlatform = (typeof PackagingPlatform)[keyof typeof PackagingPlatform];

export const PackagingArch = {
  X64: 'x64',
  Arm64: 'arm64',
} as const;

export type PackagingArch = (typeof PackagingArch)[keyof typeof PackagingArch];

export const ReleaseChannel = {
  Stable: 'stable',
  Beta: 'beta',
  RehearsalBeta: 'rehearsal-beta',
  RehearsalStable: 'rehearsal-stable',
} as const;

export type ReleaseChannel = (typeof ReleaseChannel)[keyof typeof ReleaseChannel];

export interface ProductIdentity {
  packId: string;
  appId: string;
  /** Pure ASCII executable basename (without `.exe` on Windows) to avoid Win32 non-ASCII bugs. */
  executableName: string;
  /** Human-readable display name used in shortcuts, window title, and OS Add/Remove Programs. */
  displayName: string;
  userDataDirName: string;
  protocolScheme: string;
  enterprise: boolean;
}

export const STANDARD_PRODUCT_IDENTITY: ProductIdentity = {
  packId: 'QinyaoAgent',
  appId: zhiyuanBranding.appUserModelId,
  executableName: 'ZhiYuan',
  displayName: zhiyuanBranding.productName,
  userDataDirName: 'ZhiYuanAgent',
  protocolScheme: 'zhiyuan',
  enterprise: false,
};

export const ENTERPRISE_PRODUCT_IDENTITY: ProductIdentity = {
  packId: 'QinyaoAgentEnterprise',
  appId: 'com.qinyaoagent.enterprise',
  executableName: 'ZhiYuanEnterprise',
  displayName: `${zhiyuanBranding.productName}企业版`,
  userDataDirName: 'ZhiYuanAgentEnterprise',
  protocolScheme: 'zhiyuan',
  enterprise: true,
};

export const WINDOWS_COMPANY_NAME = '陕西科控技术产业研究院';

export const VELOPACK_FEED_BASE_URL = 'https://updates.rongxzyai.com/v2/velopack';

export function resolveProductIdentity(enterprise: boolean): ProductIdentity {
  return enterprise ? ENTERPRISE_PRODUCT_IDENTITY : STANDARD_PRODUCT_IDENTITY;
}

export function resolveMainExecutableFileName(
  identity: ProductIdentity,
  platform: PackagingPlatform,
): string {
  return platform === PackagingPlatform.Win32
    ? `${identity.executableName}.exe`
    : identity.executableName;
}

/**
 * Deterministic Velopack channel name separating platform, arch, inference edition, and channel.
 * Example: `win-x64-lite-stable`, `osx-arm64-lite-beta`, `win-x64-cpu-stable`.
 */
export function resolveVelopackChannel(options: {
  platform: PackagingPlatform;
  arch: PackagingArch;
  edition: PackagingEdition;
  releaseChannel: ReleaseChannel;
}): string {
  const osToken = options.platform === PackagingPlatform.Win32 ? 'win' : 'osx';
  return `${osToken}-${options.arch}-${options.edition}-${options.releaseChannel}`;
}

export function resolveVelopackFeedUrl(
  options: {
    platform: PackagingPlatform;
    arch: PackagingArch;
    edition: PackagingEdition;
    releaseChannel: ReleaseChannel;
  },
  baseUrl: string = VELOPACK_FEED_BASE_URL,
): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return `${cleanBase}/${resolveVelopackChannel(options)}`;
}
