import path from 'path';

import { describe, expect, test } from 'vitest';

import { isPathInside } from './pathContainment';

describe('isPathInside', () => {
  const root = path.resolve('/tmp/zy-containment-root');

  test('root contains itself (inclusive), nested targets, and children prefixed with ..', () => {
    expect(isPathInside(root, root)).toBe(true);
    expect(isPathInside(path.join(root, 'a', 'b.txt'), root)).toBe(true);
    expect(isPathInside(path.join(root, '..foo'), root)).toBe(true);
    expect(isPathInside(path.join(root, '..foo', 'bar.txt'), root)).toBe(true);
  });

  test('rejects siblings, parents, and traversal', () => {
    expect(isPathInside(path.resolve('/tmp/zy-containment-root-2', 'x'), root)).toBe(false);
    expect(isPathInside(path.dirname(root), root)).toBe(false);
    expect(isPathInside(path.join(root, '..', 'escape.txt'), root)).toBe(false);
  });

  test('win32 containment predicate allows ..foo and rejects .., ..\\escape, cross-drive, and cross-UNC', () => {
    const isWin32Inside = (target: string, base: string) => {
      const relative = path.win32.relative(path.win32.resolve(base), path.win32.resolve(target));
      return (
        relative === '' ||
        (relative !== '..' &&
          !relative.startsWith(`..${path.win32.sep}`) &&
          !path.win32.isAbsolute(relative))
      );
    };

    expect(isWin32Inside('C:\\zy\\root\\..foo', 'C:\\zy\\root')).toBe(true);
    expect(isWin32Inside('D:\\child', 'D:\\')).toBe(true);
    expect(isWin32Inside('C:\\zy', 'C:\\zy\\root')).toBe(false);
    expect(isWin32Inside('C:\\zy\\escape.txt', 'C:\\zy\\root')).toBe(false);
    expect(isWin32Inside('D:\\zy\\evil.dll', 'C:\\zy\\root')).toBe(false);
    expect(isWin32Inside('\\\\server2\\share\\evil.dll', '\\\\server1\\share\\root')).toBe(false);
  });
});
