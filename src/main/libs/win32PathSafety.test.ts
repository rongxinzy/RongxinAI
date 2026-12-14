import { describe, expect, test } from 'vitest';

import {
  assertSafeWin32PathLength,
  isSafePathSegment,
  isWin32ReservedDeviceName,
  sanitizeWin32PathSegment,
  WIN32_SAFE_MAX_PATH_LENGTH,
} from './win32PathSafety';

describe('win32PathSafety', () => {
  test.each([
    'CON',
    'con',
    'CON.gguf',
    'PRN.txt',
    'AUX .gguf',
    'NUL',
    'COM1',
    'COM9.bin',
    'LPT1',
    'LPT9.gguf',
  ])('detects Windows reserved device name %j', name => {
    expect(isWin32ReservedDeviceName(name)).toBe(true);
    expect(isSafePathSegment(name)).toBe(false);
  });

  test.each(['CONSOLE.gguf', 'aux-model.gguf', 'COM0.gguf', 'LPT0', 'Qwen3-8B-Q4_K_M.gguf'])(
    'allows non-reserved filename %j',
    name => {
      expect(isWin32ReservedDeviceName(name)).toBe(false);
      expect(isSafePathSegment(name)).toBe(true);
    },
  );

  test.each(['', '.', '..', 'model.', 'model ', 'bad:name', 'a/b', 'a\\b'])(
    'rejects unsafe path segment %j',
    segment => {
      expect(isSafePathSegment(segment)).toBe(false);
    },
  );

  test('sanitizeWin32PathSegment neutralizes reserved names, trailing dots/spaces, and illegal chars', () => {
    expect(sanitizeWin32PathSegment('CON.gguf')).toBe('_CON.gguf');
    expect(sanitizeWin32PathSegment('NUL')).toBe('_NUL');
    expect(sanitizeWin32PathSegment('model.gguf...  ')).toBe('model.gguf');
    expect(sanitizeWin32PathSegment('..')).toBe('model');
    expect(sanitizeWin32PathSegment('a:b*c?.gguf')).toBe('a_b_c_.gguf');
  });

  test('assertSafeWin32PathLength rejects paths exceeding 240 chars on win32 only', () => {
    const longPath = `C:\\Users\\demo\\${'a'.repeat(WIN32_SAFE_MAX_PATH_LENGTH)}.gguf`;
    expect(() => assertSafeWin32PathLength(longPath, { platform: 'win32' })).toThrow(
      /Windows safe path length limit/,
    );
    expect(() => assertSafeWin32PathLength(longPath, { platform: 'darwin' })).not.toThrow();
    expect(() =>
      assertSafeWin32PathLength('C:\\models\\short.gguf', { platform: 'win32' }),
    ).not.toThrow();
  });
});
