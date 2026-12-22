import { expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '/app', getPath: () => '/tmp' },
}));

import { isMagpieServiceEnabled } from './magpieRuntime';

test('enables Magpie by default on fresh non-organization installs when unset', () => {
  expect(isMagpieServiceEnabled(undefined, false)).toBe(true);
});

test('honors explicit false for magpie_service_enabled', () => {
  expect(isMagpieServiceEnabled(false, false)).toBe(false);
  expect(isMagpieServiceEnabled(false, true)).toBe(false);
});

test('honors explicit true for magpie_service_enabled', () => {
  expect(isMagpieServiceEnabled(true, false)).toBe(true);
  expect(isMagpieServiceEnabled(true, true)).toBe(true);
});

test('keeps Magpie disabled by default on fresh organization installs when unset', () => {
  expect(isMagpieServiceEnabled(undefined, true)).toBe(false);
});
