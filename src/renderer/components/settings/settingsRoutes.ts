import type { SettingsTabType } from './types';

export type CanonicalSettingsTab =
  | 'general'
  | 'models'
  | 'memory'
  | 'companion'
  | 'channels'
  | 'about';

const LEGACY_TAB_MAP: Record<string, CanonicalSettingsTab> = {
  model: 'models',
  aisphere: 'models',
  usage: 'models',
  coworkMemory: 'memory',
  im: 'channels',
  email: 'channels',
  appearance: 'general',
  shortcuts: 'general',
  privacy: 'general',
  advanced: 'general',
};

export function normalizeSettingsTab(
  tab?: SettingsTabType,
  fallback: CanonicalSettingsTab = 'general',
): SettingsTabType {
  if (!tab) return fallback;
  if (tab.startsWith('extension:')) return tab;
  return LEGACY_TAB_MAP[tab] ?? tab;
}
