import os from 'node:os';
import path from 'node:path';

import { app } from 'electron';

import { OFFLINE_SEEDS_DIR_NAME, TOOLCHAINS_DIR_NAME } from '../toolchains/constants';

export interface AppPathsContext {
  isPackaged: boolean;
  isEnterprise: boolean;
  platform: NodeJS.Platform;
  resourcesPath: string;
  appPath: string;
  userDataPath: string;
  env: NodeJS.ProcessEnv;
  homeDir: string;
}

const STANDARD_LOCAL_DIR_NAME = 'ZhiYuanAgentData';
const STANDARD_DEV_LOCAL_DIR_NAME = 'ZhiYuanAgentDev';
const ENTERPRISE_LOCAL_DIR_NAME = 'ZhiYuanAgentEnterpriseData';
const ENTERPRISE_DEV_LOCAL_DIR_NAME = 'ZhiYuanAgentEnterpriseDev';

function getRuntimeContext(overrides?: Partial<AppPathsContext>): AppPathsContext {
  const isPackaged = overrides?.isPackaged ?? Boolean(app?.isPackaged);
  let appPath = overrides?.appPath;
  if (!appPath) {
    try {
      appPath = app.getAppPath();
    } catch {
      appPath = process.cwd();
    }
  }
  let userDataPath = overrides?.userDataPath;
  if (!userDataPath) {
    try {
      userDataPath = app.getPath('userData');
    } catch {
      userDataPath = path.join(os.tmpdir(), 'zhiyuan-agent-userdata');
    }
  }
  const resourcesPath =
    overrides?.resourcesPath ??
    (typeof process.resourcesPath === 'string' && process.resourcesPath
      ? process.resourcesPath
      : path.join(appPath, 'resources'));

  return {
    isPackaged,
    isEnterprise: overrides?.isEnterprise ?? false,
    platform: overrides?.platform ?? process.platform,
    resourcesPath,
    appPath,
    userDataPath,
    env: overrides?.env ?? process.env,
    homeDir: overrides?.homeDir ?? os.homedir(),
  };
}

/**
 * Resolve the immutable application resources directory (`current/resources` when packaged,
 * or `<repo>/resources` during local development).
 */
export function resolveAppResourcesDir(overrides?: Partial<AppPathsContext>): string {
  const ctx = getRuntimeContext(overrides);
  if (ctx.isPackaged) {
    return ctx.resourcesPath;
  }
  return path.resolve(ctx.appPath, 'resources');
}

/**
 * Resolve the read-only offline toolchain seeds directory inside the L1 app bundle.
 * Runtime code must NEVER modify or delete files under this directory (Velopack delta invariant).
 */
export function resolveOfflineSeedsDir(overrides?: Partial<AppPathsContext>): string {
  return path.join(resolveAppResourcesDir(overrides), OFFLINE_SEEDS_DIR_NAME);
}

/**
 * Velopack replaces the whole packId directory during Setup, including unknown children.
 * Keep mutable libraries and toolchains in a sibling directory.
 */
export function resolveWindowsDataRoot(overrides?: Partial<AppPathsContext>): string {
  const ctx = getRuntimeContext(overrides);
  const productDir = ctx.isEnterprise
    ? ctx.isPackaged
      ? ENTERPRISE_LOCAL_DIR_NAME
      : ENTERPRISE_DEV_LOCAL_DIR_NAME
    : ctx.isPackaged
      ? STANDARD_LOCAL_DIR_NAME
      : STANDARD_DEV_LOCAL_DIR_NAME;
  const localAppData = ctx.env.LOCALAPPDATA?.trim() || path.join(ctx.homeDir, 'AppData', 'Local');
  return path.join(localAppData, productDir);
}

export function resolveDefaultToolchainsRoot(overrides?: Partial<AppPathsContext>): string {
  const ctx = getRuntimeContext(overrides);
  const envOverride = ctx.env.ZHIYUAN_TOOLCHAINS_ROOT?.trim();
  if (envOverride) return path.resolve(envOverride);
  if (ctx.platform === 'win32') return path.join(resolveWindowsDataRoot(ctx), TOOLCHAINS_DIR_NAME);
  return path.join(ctx.userDataPath, TOOLCHAINS_DIR_NAME);
}

/**
 * Validate and resolve an optional user-configured toolchains root (e.g. `D:\\ZhiYuan\\toolchains`).
 * Falls back to the default root when empty or invalid.
 */
export function resolveToolchainsRoot(
  customRoot?: string | null,
  overrides?: Partial<AppPathsContext>,
): string {
  const trimmed = typeof customRoot === 'string' ? customRoot.trim() : '';
  if (!trimmed) {
    return resolveDefaultToolchainsRoot(overrides);
  }
  if (trimmed.includes('\0')) {
    throw new Error('Toolchains root path cannot contain null bytes.');
  }
  const resolved = path.resolve(trimmed);
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) {
    throw new Error('Toolchains root cannot be a filesystem drive root.');
  }
  return resolved;
}
