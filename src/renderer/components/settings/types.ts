import type { InferenceEdition } from '../../../shared/inferenceEdition';

type CanonicalTabType = 'general' | 'models' | 'memory' | 'companion' | 'channels' | 'about';

type LegacyTabType =
  | 'model'
  | 'aisphere'
  | 'coworkMemory'
  | 'im'
  | 'email'
  | 'appearance'
  | 'shortcuts'
  | 'usage'
  | 'privacy'
  | 'advanced';

export type TabType = CanonicalTabType;
export type EnterpriseTabType = `extension:${string}`;
export type SettingsTabType = TabType | LegacyTabType | EnterpriseTabType;

export const toEnterpriseTab = (pageId: string): EnterpriseTabType => `extension:${pageId}`;
export const isEnterpriseTab = (tab: SettingsTabType): tab is EnterpriseTabType =>
  tab.startsWith('extension:');
export const fromEnterpriseTab = (tab: EnterpriseTabType): string => tab.slice('extension:'.length);

export type SettingsOpenOptions = {
  initialTab?: SettingsTabType;
  initialProvider?: string;
  notice?: string;
  noticeI18nKey?: string;
  noticeExtra?: string;
};

export interface SettingsEnterpriseConfig {
  ui?: Record<string, 'hide' | 'disable' | 'readonly'>;
  disableUpdate?: boolean;
}

export interface SettingsPageProps extends SettingsOpenOptions {
  onAskAi: (prompt: string) => void;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  onOpenLocalModels?: () => void;
  enterpriseConfig?: SettingsEnterpriseConfig | null;
  managedModelsOnly?: boolean;
  inferenceEdition?: InferenceEdition;
}
