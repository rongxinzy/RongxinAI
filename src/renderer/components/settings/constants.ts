import {
  Box,
  Brain,
  CircleHelp,
  MessageCircleMore,
  SlidersHorizontal,
  Smile,
  type LucideIcon,
} from 'lucide-react';

import type { SettingsTabType, TabType } from './types';

export interface SettingsTabMeta {
  labelKey: string;
  icon: LucideIcon;
}

export const SETTINGS_TAB_METAS: Record<TabType, SettingsTabMeta> = {
  general: { labelKey: 'general', icon: SlidersHorizontal },
  models: { labelKey: 'model', icon: Box },
  memory: { labelKey: 'coworkMemoryTitle', icon: Brain },
  companion: { labelKey: 'settingsTabCompanion', icon: Smile },
  channels: { labelKey: 'settingsTabChannels', icon: MessageCircleMore },
  about: { labelKey: 'about', icon: CircleHelp },
};

export interface SettingsNavGroupDef {
  /** i18n key for the group title; null renders an untitled group. */
  titleKey: string | null;
  tabs: TabType[];
}

/**
 * Flat 6-tab navigation order. Enterprise extension tabs are injected before
 * `about` by useSettingsTabs.
 */
export const SETTINGS_NAV_GROUPS: SettingsNavGroupDef[] = [
  { titleKey: null, tabs: ['general', 'models', 'memory', 'companion', 'channels', 'about'] },
];

/**
 * Wide canvases are reserved for two-column memory workspaces.
 * Every other settings page shares the compact reading column.
 */
const WIDE_SETTINGS_TABS: readonly SettingsTabType[] = ['memory', 'coworkMemory'];

export function settingsContentWidthClass(tab: SettingsTabType): string {
  if (WIDE_SETTINGS_TABS.includes(tab)) return 'max-w-5xl';
  return 'max-w-3xl';
}

export const SEND_SHORTCUT_OPTIONS = [
  { value: 'Enter', label: 'Enter', labelMac: 'Enter' },
  { value: 'Shift+Enter', label: 'Shift+Enter', labelMac: 'Shift+Enter' },
  { value: 'Ctrl+Enter', label: 'Ctrl+Enter', labelMac: 'Cmd+Enter' },
  { value: 'Alt+Enter', label: 'Alt+Enter', labelMac: 'Option+Enter' },
] as const;
