import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import { Spinner } from '@shared/components/ui/spinner';
import {
  AlertCircle,
  ArrowUpRight,
  Cable,
  Download,
  MessageCircle,
  MessageSquare,
  Pencil,
  Sparkles,
  Trash2,
} from 'lucide-react';
import React from 'react';

import { i18nService } from '../../services/i18n';
import type { Agent } from '../../types/agent';
import { ExpertAvatar } from './expertAvatars';
import { shouldShowPresetExpertProfession } from './presetExpertLabels';
import type { ExpertRosterItem, PresetExpertSummary } from './types';

interface ExpertProfileDeskProps {
  item: ExpertRosterItem | null;
  isInstalling: boolean;
  installError?: string;
  skillNameById: ReadonlyMap<string, string>;
  mcpNameById: ReadonlyMap<string, string>;
  onChatWithExpert?: (agentId: string) => void;
  onInstallPreset: (preset: PresetExpertSummary) => void | Promise<void>;
  onEditCustom: (agent: Agent) => void;
  onDeleteAgent: (agent: Agent) => void;
}

export const ExpertProfileDesk: React.FC<ExpertProfileDeskProps> = ({
  item,
  isInstalling,
  installError,
  skillNameById,
  mcpNameById,
  onChatWithExpert,
  onInstallPreset,
  onEditCustom,
  onDeleteAgent,
}) => {
  const isZh = i18nService.getLanguage() === 'zh';

  if (!item) {
    return (
      <section
        aria-label={i18nService.t('expertDetails')}
        className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-8 py-6"
      >
        <p className="text-sm text-muted-foreground">
          {i18nService.t('expertSelectFromRoster')}
        </p>
      </section>
    );
  }

  const isCustom = item.kind === 'custom';
  const activeAgent = isCustom ? item.agent : item.installedAgent;
  const preset = isCustom ? null : item.preset;

  const avatarName = isCustom ? item.agent.name : item.preset.name;
  const avatarIcon = isCustom ? item.agent.icon : undefined;

  const roleLabel = isCustom
    ? item.agent.identity?.trim() || ''
    : (() => {
        const profession = isZh ? item.preset.profession.zh : item.preset.profession.en;
        return shouldShowPresetExpertProfession(item.name, profession) ? profession.trim() : '';
      })();

  const statusBadge = isCustom
    ? i18nService.t('expertFilterCustom')
    : activeAgent
      ? i18nService.t('expertInstalled')
      : i18nService.t('expertFilterPreset');

  const description = isCustom
    ? item.agent.description || i18nService.t('expertCustomFallbackDescription')
    : isZh
      ? item.preset.displayDescription.zh
      : item.preset.displayDescription.en;

  const boundSkillIds = activeAgent?.skillIds ?? [];
  const boundMcpIds = activeAgent?.mcpIds ?? [];
  const systemPrompt = activeAgent?.systemPrompt?.trim() ?? '';
  const workflow = preset?.workflow ?? [];
  const presetTags = preset?.tags ?? [];
  const quickPrompts = preset?.quickPrompts ?? [];

  return (
    <section
      aria-label={i18nService.t('expertDetails')}
      className="min-h-0 flex-1 overflow-y-auto px-8 py-6"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col">
        {/* Editorial Header */}
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
          <div className="flex min-w-0 flex-1 items-start gap-3.5">
            <ExpertAvatar
              name={avatarName}
              label={item.name}
              icon={avatarIcon}
              className="size-12 shrink-0"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h2 className="truncate text-lg font-semibold text-foreground">{item.name}</h2>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {roleLabel && <span className="truncate">{roleLabel}</span>}
                {roleLabel && <span aria-hidden="true">·</span>}
                <Badge variant="secondary" className="font-normal">
                  {statusBadge}
                </Badge>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {isCustom && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onEditCustom(item.agent)}
                className="gap-1.5"
              >
                <Pencil className="size-4" strokeWidth={1.75} />
                {i18nService.t('editExpert')}
              </Button>
            )}

            {activeAgent && !activeAgent.isDefault && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => onDeleteAgent(activeAgent)}
                title={i18nService.t('deleteExpert')}
                aria-label={i18nService.t('deleteExpert')}
              >
                <Trash2 className="size-4" strokeWidth={1.75} />
              </Button>
            )}

            {activeAgent ? (
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={!onChatWithExpert}
                onClick={() => onChatWithExpert?.(activeAgent.id)}
                className="gap-1.5"
              >
                {isCustom ? (
                  <MessageCircle className="size-4" strokeWidth={1.75} />
                ) : (
                  <MessageSquare className="size-4" strokeWidth={1.75} />
                )}
                {i18nService.t('expertGoToConversation')}
              </Button>
            ) : preset ? (
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={isInstalling}
                onClick={() => void onInstallPreset(preset)}
                className="gap-1.5"
              >
                {isInstalling ? (
                  <Spinner className="size-4" />
                ) : (
                  <Download className="size-4" strokeWidth={1.75} />
                )}
                {isInstalling ? i18nService.t('expertInstalling') : i18nService.t('expertInstall')}
              </Button>
            ) : null}
          </div>
        </header>

        {installError && (
          <div
            role="alert"
            className="mt-4 flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-xs text-destructive"
          >
            <AlertCircle className="size-4 shrink-0" strokeWidth={1.75} />
            <span>{installError}</span>
          </div>
        )}

        {/* Bio / Work Scope */}
        <div className="border-b border-border py-5">
          <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
          {presetTags.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {presetTags.map(tag => {
                const label = isZh ? tag.zh : tag.en;
                return (
                  <Badge key={`${tag.en}-${tag.zh}`} variant="secondary" className="font-normal">
                    {label}
                  </Badge>
                );
              })}
            </div>
          )}
        </div>

        {/* Capabilities Assembly */}
        <div className="flex flex-col gap-3 border-b border-border py-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              {i18nService.t('expertCapabilitiesTitle')}
            </h3>
            <span className="text-xs tabular-nums text-muted-foreground">
              {i18nService
                .t('expertCapabilitiesCount')
                .replace('{skills}', String(boundSkillIds.length))
                .replace('{mcps}', String(boundMcpIds.length))}
            </span>
          </div>

          {boundSkillIds.length > 0 || boundMcpIds.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {boundSkillIds.map(skillId => (
                <Badge key={skillId} variant="outline" className="gap-1.5 font-normal">
                  <Sparkles className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span>{skillNameById.get(skillId) ?? skillId}</span>
                </Badge>
              ))}
              {boundMcpIds.map(mcpId => (
                <Badge key={mcpId} variant="secondary" className="gap-1.5 font-normal">
                  <Cable className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span>{mcpNameById.get(mcpId) ?? mcpId}</span>
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {isCustom
                ? i18nService.t('expertNoCapabilitiesCustom')
                : activeAgent
                  ? i18nService.t('expertNoCapabilitiesBuiltin')
                  : i18nService.t('expertNoCapabilitiesPreset')}
            </p>
          )}
        </div>

        {/* System Prompt Excerpt */}
        {systemPrompt && (
          <div className="flex flex-col gap-3 border-b border-border py-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">
                {i18nService.t('expertInstructionLabel')}
              </h3>
            </div>
            <blockquote className="max-h-56 overflow-y-auto rounded-lg border border-border bg-muted px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
              {systemPrompt}
            </blockquote>
          </div>
        )}

        {/* Preset Workflow Phases */}
        {preset && (
          <div className="flex flex-col gap-3 border-b border-border py-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">
                {i18nService.t('expertWorkflow')}
              </h3>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {workflow.length}
              </span>
            </div>
            {workflow.length > 0 ? (
              <ol className="flex flex-col gap-2.5">
                {workflow.map((step, index) => (
                  <li key={`${index}-${step}`} className="flex items-start gap-3 text-sm">
                    <span className="w-6 shrink-0 pt-0.5 font-mono text-xs tabular-nums text-muted-foreground">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span className="text-foreground">{step}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-xs text-muted-foreground">
                {i18nService.t('expertWorkflowUnavailable')}
              </p>
            )}
          </div>
        )}

        {/* Starter Prompts */}
        {quickPrompts.length > 0 && (
          <div className="flex flex-col gap-3 py-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">
                {i18nService.t('expertQuickStartTitle')}
              </h3>
              <span className="text-xs text-muted-foreground">
                {activeAgent
                  ? i18nService.t('expertGoToConversation')
                  : i18nService.t('expertInstall')}
              </span>
            </div>
            <div className="flex flex-col gap-2">
              {quickPrompts.map((prompt, index) => {
                const text = isZh ? prompt.zh : prompt.en;
                return (
                  <button
                    key={`${index}-${prompt.en}`}
                    type="button"
                    disabled={!activeAgent && isInstalling}
                    onClick={() => {
                      if (activeAgent) {
                        onChatWithExpert?.(activeAgent.id);
                      } else if (preset) {
                        void onInstallPreset(preset);
                      }
                    }}
                    className="flex min-h-10 w-full items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-left transition-colors duration-120 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    <span className="w-6 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span className="flex-1 text-sm text-foreground">{text}</span>
                    <ArrowUpRight
                      className="size-4 shrink-0 text-muted-foreground"
                      strokeWidth={1.75}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
