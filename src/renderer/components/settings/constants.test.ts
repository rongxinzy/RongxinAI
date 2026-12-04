import { expect, test } from 'vitest';

import { SETTINGS_NAV_GROUPS, settingsContentWidthClass } from './constants';
import { normalizeSettingsTab } from './settingsRoutes';

test('wide canvases are limited to memory', () => {
  expect(settingsContentWidthClass('memory')).toBe('max-w-5xl');
  expect(settingsContentWidthClass('coworkMemory')).toBe('max-w-5xl');
  for (const tab of ['general', 'models', 'companion', 'channels', 'about'] as const) {
    expect(settingsContentWidthClass(tab), tab).toBe('max-w-3xl');
  }
});

test('settings sidebar exposes 6 streamlined tabs and normalizes legacy routes', () => {
  const flatTabs = SETTINGS_NAV_GROUPS.flatMap(group => group.tabs);
  expect(flatTabs).toEqual(['general', 'models', 'memory', 'companion', 'channels', 'about']);

  expect(normalizeSettingsTab('appearance')).toBe('general');
  expect(normalizeSettingsTab('shortcuts')).toBe('general');
  expect(normalizeSettingsTab('privacy')).toBe('general');
  expect(normalizeSettingsTab('advanced')).toBe('general');
  expect(normalizeSettingsTab('usage')).toBe('models');
  expect(normalizeSettingsTab('model')).toBe('models');
  expect(normalizeSettingsTab('coworkMemory')).toBe('memory');
  expect(normalizeSettingsTab('im')).toBe('channels');
  expect(normalizeSettingsTab('email')).toBe('channels');
  expect(normalizeSettingsTab('extension:org')).toBe('extension:org');
});
