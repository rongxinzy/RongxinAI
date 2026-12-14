import { Field, FieldGroup, FieldLabel } from '@shared/components/ui/field';
import { FluidTabs } from '@shared/components/ui/fluid-tabs';
import { ChevronRight } from 'lucide-react';

import type { AppConfig } from '../../../config';
import { i18nService, type LanguageType } from '../../../services/i18n';
import { SettingsToggleRow } from '../../common/SettingsToggleRow';
import ShortcutsSettingsPanel from '../shortcuts/ShortcutsSettingsPanel';
import { GeneralLanguageField } from './GeneralLanguageField';

type Appearance = 'light' | 'dark' | 'system';
type ShortcutsSettings = NonNullable<AppConfig['shortcuts']>;

const APPEARANCES: readonly Appearance[] = ['light', 'dark', 'system'];

interface GeneralSettingsPanelProps {
  language: LanguageType;
  onLanguageChange: (nextLanguage: LanguageType) => void;
  appearance: Appearance;
  onAppearanceChange: (next: Appearance) => void;
  autoLaunch: boolean;
  onAutoLaunchChange: (next: boolean) => void;
  preventSleep: boolean;
  onPreventSleepChange: (next: boolean) => void;
  shortcuts: ShortcutsSettings;
  onShortcutChange: (key: keyof ShortcutsSettings, value: string) => void;
  useSystemProxy: boolean;
  useSystemProxySaving: boolean;
  onUseSystemProxyChange: (next: boolean) => void;
}

export default function GeneralSettingsPanel({
  language,
  onLanguageChange,
  appearance,
  onAppearanceChange,
  autoLaunch,
  onAutoLaunchChange,
  preventSleep,
  onPreventSleepChange,
  shortcuts,
  onShortcutChange,
  useSystemProxy,
  useSystemProxySaving,
  onUseSystemProxyChange,
}: GeneralSettingsPanelProps) {
  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4">
        <h2 className="text-base font-semibold text-foreground">
          {i18nService.t('settingsSectionBasic')}
        </h2>
        <FieldGroup className="gap-4">
          <GeneralLanguageField value={language} onValueChange={onLanguageChange} />
          <Field orientation="horizontal" className="items-center justify-between gap-4">
            <FieldLabel>{i18nService.t('appearanceMode')}</FieldLabel>
            <FluidTabs<Appearance>
              className="theme-appearance-mode-tabs"
              aria-label={i18nService.t('appearanceMode')}
              value={appearance}
              onValueChange={onAppearanceChange}
              items={APPEARANCES.map(value => ({ value, label: i18nService.t(value) }))}
            />
          </Field>
        </FieldGroup>
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-base font-semibold text-foreground">
          {i18nService.t('settingsSectionStartup')}
        </h2>
        <FieldGroup className="gap-4">
          <SettingsToggleRow
            label={i18nService.t('autoLaunch')}
            description={i18nService.t('autoLaunchDescription')}
            checked={autoLaunch}
            onCheckedChange={onAutoLaunchChange}
          />

          <SettingsToggleRow
            label={i18nService.t('preventSleep')}
            description={i18nService.t('preventSleepDescription')}
            checked={preventSleep}
            onCheckedChange={onPreventSleepChange}
          />
        </FieldGroup>
      </section>

      <section className="flex flex-col gap-3">
        <details className="group rounded-xl border border-border bg-card">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium text-foreground select-none [&::-webkit-details-marker]:hidden">
            <span>{i18nService.t('shortcuts')}</span>
            <ChevronRight
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
            />
          </summary>
          <div className="border-t border-border px-4 py-4">
            <ShortcutsSettingsPanel shortcuts={shortcuts} onShortcutChange={onShortcutChange} />
          </div>
        </details>

        <details className="group rounded-xl border border-border bg-card">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium text-foreground select-none [&::-webkit-details-marker]:hidden">
            <span>{i18nService.t('useSystemProxy')}</span>
            <ChevronRight
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
            />
          </summary>
          <div className="border-t border-border px-4 py-4">
            <SettingsToggleRow
              label={i18nService.t('useSystemProxy')}
              description={i18nService.t('useSystemProxyDescription')}
              checked={useSystemProxy}
              disabled={useSystemProxySaving}
              onCheckedChange={onUseSystemProxyChange}
            />
          </div>
        </details>
      </section>
    </div>
  );
}
