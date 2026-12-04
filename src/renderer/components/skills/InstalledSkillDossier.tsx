import { Avatar, AvatarFallback, AvatarImage } from '@shared/components/ui/avatar';
import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import { Switch } from '@shared/components/ui/switch';
import { isCoreSkill } from '@shared/skills/constants';
import { MessageCircle, ShieldCheck, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { i18nService } from '../../services/i18n';
import { skillService } from '../../services/skill';
import { getSkillInitial, resolveSkillIconUrl } from '../../services/skillIcon';
import type { Skill } from '../../types/skill';
import StaticMarkdownContent from '../markdown/StaticMarkdownContent';
import { getSkillCategory, SkillCategoryTranslationKey } from './constants';

interface InstalledSkillDossierProps {
  skill: Skill;
  displayName: string;
  readOnly?: boolean;
  onToggle: (skillId: string) => void;
  onTrySkill?: (skillId: string) => void;
  onRequestDelete: (skill: Skill) => void;
}

const METADATA_LABEL_KEYS: Record<string, string> = {
  name: 'skillMetadataName',
  description: 'skillMetadataDescription',
  author: 'skillMetadataAuthor',
  license: 'skillMetadataLicense',
};

const SKILL_CONTENT_CHUNK_SIZE = 7000;
const SKILL_CONTENT_CHUNK_DELAY_MS = 16;

function getMetadataLabel(key: string): string {
  const translationKey = METADATA_LABEL_KEYS[key.toLowerCase()];
  return translationKey ? i18nService.t(translationKey) : key;
}

function getExtraMetadataEntries(skill: Skill): Array<[string, string]> {
  const excluded = new Set(['name', 'description', 'author', 'license', 'skillmd']);
  return Object.entries(skill.metadataFields ?? {}).filter(
    ([key, value]) => !excluded.has(key.toLowerCase()) && Boolean(value?.trim()),
  );
}

export function InstalledSkillDossier({
  skill,
  displayName,
  readOnly,
  onToggle,
  onTrySkill,
  onRequestDelete,
}: InstalledSkillDossierProps) {
  const [skillContent, setSkillContent] = useState(skill.prompt || '');
  const [isLoadingContent, setIsLoadingContent] = useState(!skill.prompt);
  const [contentError, setContentError] = useState(false);

  useEffect(() => {
    let active = true;
    const inlineContent = skill.prompt?.trim() || '';
    setSkillContent(inlineContent.slice(0, SKILL_CONTENT_CHUNK_SIZE));
    setContentError(false);
    setIsLoadingContent(!inlineContent);

    if (inlineContent) {
      let offset = Math.min(SKILL_CONTENT_CHUNK_SIZE, inlineContent.length);
      const appendInlineChunk = () => {
        if (!active || offset >= inlineContent.length) return;
        const nextOffset = Math.min(offset + SKILL_CONTENT_CHUNK_SIZE, inlineContent.length);
        setSkillContent(current => current + inlineContent.slice(offset, nextOffset));
        offset = nextOffset;
        if (offset < inlineContent.length) {
          window.setTimeout(appendInlineChunk, SKILL_CONTENT_CHUNK_DELAY_MS);
        }
      };
      if (offset < inlineContent.length) {
        window.setTimeout(appendInlineChunk, SKILL_CONTENT_CHUNK_DELAY_MS);
      }
      return () => {
        active = false;
      };
    }

    const loadContent = async () => {
      try {
        const result = await window.electron.skills.getContent(skill.id);
        if (!active) return;
        if (result.success) {
          const content = result.content || '';
          setSkillContent(content.slice(0, SKILL_CONTENT_CHUNK_SIZE));
          let offset = SKILL_CONTENT_CHUNK_SIZE;
          const appendChunk = () => {
            if (!active || offset >= content.length) return;
            const nextOffset = Math.min(offset + SKILL_CONTENT_CHUNK_SIZE, content.length);
            setSkillContent(current => current + content.slice(offset, nextOffset));
            offset = nextOffset;
            if (offset < content.length) {
              window.setTimeout(appendChunk, SKILL_CONTENT_CHUNK_DELAY_MS);
            }
          };
          if (content.length > SKILL_CONTENT_CHUNK_SIZE) {
            window.setTimeout(appendChunk, SKILL_CONTENT_CHUNK_DELAY_MS);
          }
        } else {
          setContentError(true);
        }
      } catch {
        if (active) setContentError(true);
      } finally {
        if (active) setIsLoadingContent(false);
      }
    };

    void loadContent();
    return () => {
      active = false;
    };
  }, [skill.id, skill.prompt]);

  const description =
    skill.displayDescription ||
    skillService.getLocalizedSkillDescription(skill.id, skill.name, skill.description);
  const category = getSkillCategory(skill.id);
  const categoryLabel = i18nService.t(SkillCategoryTranslationKey[category]);
  const extraMetadata = getExtraMetadataEntries(skill);
  const coreLocked = isCoreSkill(skill.id);

  return (
    <article className="min-h-0 flex-1 overflow-y-auto px-6 py-6 lg:px-8" aria-label={displayName}>
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <Avatar className="size-10 shrink-0 rounded-lg bg-sidebar-accent text-foreground">
            {skill.iconUrl && (
              <AvatarImage
                src={resolveSkillIconUrl(skill.iconUrl)}
                alt=""
                className="object-contain p-1"
              />
            )}
            <AvatarFallback className="rounded-lg bg-sidebar-accent text-sm font-medium text-foreground">
              {getSkillInitial(displayName)}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-xl font-semibold text-foreground">{displayName}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{categoryLabel}</span>
              {skill.version && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">v{skill.version}</span>
                </>
              )}
              {(skill.isBuiltIn || skill.isOfficial) && (
                <>
                  <span aria-hidden="true">·</span>
                  <Badge variant="secondary" className="gap-1">
                    <ShieldCheck className="size-3.5 text-success" strokeWidth={1.75} />
                    <span>
                      {skill.isBuiltIn
                        ? i18nService.t('skillInstalled')
                        : i18nService.t('skillOfficialBadge')}
                    </span>
                  </Badge>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Switch
            checked={skill.enabled}
            disabled={readOnly || coreLocked}
            title={coreLocked ? i18nService.t('skillCoreAlwaysOn') : undefined}
            aria-label={
              skill.enabled ? i18nService.t('skillBatchDisable') : i18nService.t('skillBatchEnable')
            }
            onCheckedChange={() => onToggle(skill.id)}
          />
          {onTrySkill && (
            <Button
              type="button"
              variant="default"
              size="sm"
              className="gap-1.5"
              onClick={() => onTrySkill(skill.id)}
            >
              <MessageCircle className="size-4" strokeWidth={1.75} />
              {i18nService.t('skillUseNow')}
            </Button>
          )}
          {!readOnly && !skill.isBuiltIn && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={i18nService.t('skillUninstall')}
              title={i18nService.t('skillUninstall')}
              onClick={() => onRequestDelete(skill)}
            >
              <Trash2 className="size-4" strokeWidth={1.75} />
            </Button>
          )}
        </div>
      </header>

      <dl className="grid grid-cols-1 gap-4 border-b border-border py-4 sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{i18nService.t('skillFilter')}</dt>
          <dd className="mt-0.5 truncate text-sm font-medium text-foreground">{categoryLabel}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">
            {i18nService.t('skillMetadataAuthor')}
            {skill.displayLicense ? ` / ${i18nService.t('skillMetadataLicense')}` : ''}
          </dt>
          <dd className="mt-0.5 truncate text-sm font-medium text-foreground">
            {[skill.displayAuthor, skill.displayLicense].filter(Boolean).join(' · ') || '—'}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{i18nService.t('skillInstallLocation')}</dt>
          <dd
            className="mt-0.5 truncate font-mono text-xs text-muted-foreground"
            title={skill.skillPath}
          >
            {skill.skillPath || '—'}
          </dd>
        </div>
      </dl>

      {(description || extraMetadata.length > 0) && (
        <section className="flex flex-col gap-3 border-b border-border py-5">
          <div className="text-xs font-semibold text-muted-foreground">
            {i18nService.t('skillMetadataDescription')}
          </div>
          {description && (
            <p className="whitespace-pre-wrap break-words text-sm leading-6 text-foreground">
              {description}
            </p>
          )}
          {extraMetadata.length > 0 && (
            <dl className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
              {extraMetadata.map(([key, value]) => (
                <div key={key} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{getMetadataLabel(key)}</dt>
                  <dd className="mt-0.5 break-words text-sm text-foreground">{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      )}

      <section className="min-w-0 py-5">
        <div className="mb-3 flex items-center justify-between text-xs font-semibold text-muted-foreground">
          <span>{i18nService.t('skillGuideTitle')}</span>
        </div>
        {isLoadingContent ? (
          <div className="py-4 text-sm text-muted-foreground">{i18nService.t('loading')}</div>
        ) : contentError || !skillContent ? (
          <p className="py-4 text-sm text-muted-foreground">
            {i18nService.t('skillContentUnavailable')}
          </p>
        ) : (
          <div className="min-w-0">
            <StaticMarkdownContent content={skillContent} />
          </div>
        )}
      </section>
    </article>
  );
}
