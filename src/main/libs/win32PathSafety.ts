export const WIN32_SAFE_MAX_PATH_LENGTH = 240;

const WIN32_RESERVED_DEVICE_PATTERN = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const WIN32_UNSAFE_SEGMENT_CHARS = /[<>:"/\\|?*\x00-\x1f]/;

/**
 * Returns true if the segment matches a Windows reserved device name
 * (CON, PRN, AUX, NUL, COM1-COM9, LPT1-LPT9), with or without extension
 * or trailing spaces before the dot.
 */
export function isWin32ReservedDeviceName(segment: string): boolean {
  const stem = (segment.split('.')[0] ?? '').replace(/ +$/u, '');
  return WIN32_RESERVED_DEVICE_PATTERN.test(stem);
}

/**
 * Checks whether a single path segment is safe across POSIX and Windows:
 * non-empty, not `.` or `..`, no control/illegal chars, no trailing dot or space,
 * and not a Windows reserved device name.
 */
export function isSafePathSegment(segment: string): boolean {
  if (!segment || segment === '.' || segment === '..') return false;
  if (WIN32_UNSAFE_SEGMENT_CHARS.test(segment)) return false;
  if (/[. ]$/u.test(segment)) return false;
  if (isWin32ReservedDeviceName(segment)) return false;
  return true;
}

/**
 * Sanitizes a single path segment so it is valid on Windows and POSIX filesystems.
 */
export function sanitizeWin32PathSegment(value: string, fallback = 'model'): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\x00-\x1f]/gu, '_')
    .replace(/[. ]+$/gu, '')
    .replace(/^\.+$/u, '');
  if (!cleaned) return fallback;
  return isWin32ReservedDeviceName(cleaned) ? `_${cleaned}` : cleaned;
}

/**
 * Enforces a conservative Win32 MAX_PATH budget so deeply nested model or runtime
 * paths fail clearly before hitting opaque Windows filesystem errors.
 */
export function assertSafeWin32PathLength(
  targetPath: string,
  options: { platform?: NodeJS.Platform; maxLength?: number } = {},
): void {
  const platform = options.platform ?? process.platform;
  const maxLength = options.maxLength ?? WIN32_SAFE_MAX_PATH_LENGTH;
  if (platform === 'win32' && targetPath.length > maxLength) {
    throw new Error(
      `Target path exceeds the Windows safe path length limit (${targetPath.length} > ${maxLength} characters): "${targetPath}". Choose a shorter models folder in settings.`,
    );
  }
}
