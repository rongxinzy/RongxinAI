import path from 'node:path';

import { DB_FILENAME } from './appConstants';
import { isPathInside } from './pathContainment';

const SENSITIVE_PATH_PATTERNS = [
  '/.ssh/',
  '/.ssh',
  '/.gnupg/',
  '/.gnupg',
  '/.aws/',
  '/.aws',
  '/.env',
  '/.git/',
  '/.git',
  'node_modules',
  DB_FILENAME.toLowerCase(),
  'zhiyuan.sqlite',
  '/etc/passwd',
  '/etc/shadow',
  '/private/etc',
  '/dev/',
  '/proc/',
  '/sys/',
  'windows/system32',
  'windows/syswow64',
];

const DANGEROUS_EXEC_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.com',
  '.scr',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.ps1',
  '.ps1xml',
  '.ps2',
  '.ps2xml',
  '.psc1',
  '.psc2',
  '.msh',
  '.msh1',
  '.msh2',
  '.mshxml',
  '.msh1xml',
  '.msh2xml',
  '.scf',
  '.lnk',
  '.inf',
  '.reg',
]);

export function isPathInsideRoot(target: string, root: string): boolean {
  return isPathInside(target, root);
}

export function isSensitivePath(targetPath: string): boolean {
  const posixPath = path.resolve(targetPath).replace(/\\/g, '/').toLowerCase();
  for (const pattern of SENSITIVE_PATH_PATTERNS) {
    if (posixPath.includes(pattern)) {
      return true;
    }
  }
  return false;
}

/**
 * 校验路径是否允许被渲染进程通过 ShellIpc.PathExists 进行存在性探测。
 *
 * 规则：
 * 1. 路径必须是非空字符串，长度不超过 1024，不含 null byte 或不可见换行符。
 * 2. 严禁命中敏感路径（凭据、系统敏感配置等）。
 * 3. 必须位于受信任的根目录列表之一（例如活跃工作区、应用工作区、UserData、Documents、Downloads 等）。
 */
export function isAllowedShellProbePath(candidatePath: string, allowedRoots: string[]): boolean {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) {
    return false;
  }
  if (candidatePath.length > 1024 || candidatePath.includes('\0') || /[\r\n]/.test(candidatePath)) {
    return false;
  }

  const resolved = path.resolve(candidatePath);
  if (isSensitivePath(resolved)) {
    return false;
  }

  if (!allowedRoots || allowedRoots.length === 0) {
    return false;
  }

  return allowedRoots.some(root => isPathInsideRoot(resolved, root));
}

/**
 * 校验路径是否允许被 ShellIpc.OpenPath 直接打开。
 * 对危险可执行脚本进行拦截，避免通过点击链接触发意外执行。
 */
export function isAllowedShellOpenPath(filePath: string): { allowed: boolean; reason?: string } {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return { allowed: false, reason: 'Invalid file path' };
  }
  if (filePath.length > 1024 || filePath.includes('\0') || /[\r\n]/.test(filePath)) {
    return { allowed: false, reason: 'Path contains illegal characters' };
  }

  const resolved = path.resolve(filePath);
  if (isSensitivePath(resolved)) {
    return { allowed: false, reason: 'Access to sensitive system paths is blocked' };
  }

  const ext = path.extname(resolved).toLowerCase();
  if (DANGEROUS_EXEC_EXTENSIONS.has(ext)) {
    return {
      allowed: false,
      reason: `Opening executable files with extension '${ext}' is blocked for security`,
    };
  }

  return { allowed: true };
}

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const MAX_EXTERNAL_URL_LENGTH = 4096;

/**
 * 校验外部链接是否允许交给 shell.openExternal 打开。
 * 仅放行 http/https/mailto，拦截 file:/smb:/ms-msdt:/javascript: 等危险协议。
 */
export function isAllowedExternalUrl(rawUrl: string): { allowed: boolean; reason?: string } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { allowed: false, reason: 'Invalid external URL' };
  }
  if (rawUrl.length > MAX_EXTERNAL_URL_LENGTH || /[\0\r\n]/.test(rawUrl)) {
    return { allowed: false, reason: 'External URL contains illegal characters' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: 'Malformed external URL' };
  }

  if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
    return {
      allowed: false,
      reason: `Opening external URLs with protocol '${parsed.protocol}' is blocked for security`,
    };
  }

  return { allowed: true };
}
