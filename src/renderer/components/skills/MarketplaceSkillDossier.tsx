import { Avatar, AvatarFallback, AvatarImage } from '@shared/components/ui/avatar';
import { Badge } from '@shared/components/ui/badge';
import { Button } from '@shared/components/ui/button';
import { Progress } from '@shared/components/ui/progress';
import { CheckCircle2, Download, ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';

import { i18nService } from '../../services/i18n';
import { resolveLocalizedText } from '../../services/skill';
import { getSkillInitial, resolveSkillIconUrl } from '../../services/skillIcon';
import type { MarketplaceSkill } from '../../types/skill';
import StaticMarkdownContent from '../markdown/StaticMarkdownContent';

interface MarketplaceSkillDossierProps {
  skill: MarketplaceSkill;
  readOnly?: boolean;
  isInstalling: boolean;
  installProgress: number;
  isInstalled: boolean;
  onInstall: (skill: MarketplaceSkill) => void;
}

export function MarketplaceSkillDossier({
  skill,
  readOnly,
  isInstalling,
  installProgress,
  isInstalled,
  onInstall,
}: MarketplaceSkillDossierProps) {
  const [skillContent, setSkillContent] = useState('');
  const [isLoadingContent, setIsLoadingContent] = useState(true);
  const [contentError, setContentError] = useState(false);

  useEffect(() => {
    let active = true;
    setSkillContent('');
    setIsLoadingContent(true);
    setContentError(false);

    const fetchContent = window.electron.skills.fetchMarketplaceContent;
    if (typeof fetchContent !== 'function') {
      setIsLoadingContent(false);
      setContentError(true);
      return () => {
        active = false;
      };
    }

    Promise.resolve()
      .then(() => fetchContent(skill.id))
      .then(result => {
        if (!active) return;
        if (result.success && result.content) {
          setSkillContent(result.content);
        } else {
          setContentError(true);
        }
        setIsLoadingContent(false);
      })
      .catch(() => {
        if (!active) return;
        setIsLoadingContent(false);
        setContentError(true);
      });

    return () => {
      active = false;
    };
  }, [skill.id]);

  const description = resolveLocalizedText(skill.description);
  const sourceSummary = [skill.source?.from, skill.source?.author].filter(Boolean).join(' · ');

  return (
    <article className="min-h-0 flex-1 overflow-y-auto px-6 py-6 lg:px-8" aria-label={skill.name}>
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
              {getSkillInitial(skill.name)}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-xl font-semibold text-foreground">{skill.name}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-mono">{skill.id}</span>
              {skill.version && (
                <>
                  <span>·</span>
                  <span className="font-mono">v{skill.version}</span>
                </>
              )}
              {sourceSummary && (
                <>
                  <span>·</span>
                  <span>{sourceSummary}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {isInstalled ? (
            <Badge variant="secondary" className="gap-1">
              <CheckCircle2 className="size-3.5 text-success" strokeWidth={1.75} />
              <span>{i18nService.t('skillAlreadyInstalled')}</span>
            </Badge>
          ) : !readOnly && skill.installSource ? (
            <Button
              type="button"
              variant="default"
              size="sm"
              className="gap-1.5"
              disabled={isInstalling}
              onClick={() => onInstall(skill)}
            >
              <Download className="size-4" strokeWidth={1.75} />
              {isInstalling
                ? `${i18nService.t('skillInstalling')} ${installProgress}%`
                : i18nService.t('skillInstallSkill')}
            </Button>
          ) : null}
        </div>
      </header>

      {isInstalling && (
        <div className="border-b border-border py-3">
          <Progress
            value={installProgress}
            aria-label={`${i18nService.t('skillInstalling')} ${installProgress}%`}
            className="w-full"
          />
        </div>
      )}

      <dl className="grid grid-cols-1 gap-4 border-b border-border py-4 sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{i18nService.t('skillDetailVersion')}</dt>
          <dd className="mt-0.5 truncate font-mono text-sm font-medium text-foreground">
            {skill.version ? `v${skill.version}` : '—'}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{i18nService.t('skillDetailSource')}</dt>
          <dd className="mt-0.5 truncate text-sm font-medium text-foreground">
            {sourceSummary || '—'}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">URL</dt>
          <dd className="mt-0.5 min-w-0">
            {skill.source?.url ? (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto max-w-full justify-start gap-1 px-0 text-left font-mono"
                onClick={() => void window.electron.shell.openExternal(skill.source.url)}
              >
                <span className="truncate">{skill.source.url}</span>
                <ExternalLink className="size-3.5 shrink-0" strokeWidth={1.75} />
              </Button>
            ) : (
              <span className="text-sm font-medium text-foreground">—</span>
            )}
          </dd>
        </div>
      </dl>

      {description && (
        <section className="flex flex-col gap-2 border-b border-border py-5">
          <div className="text-xs font-semibold text-muted-foreground">
            {i18nService.t('skillMetadataDescription')}
          </div>
          <p className="whitespace-pre-wrap break-words text-sm leading-6 text-foreground">
            {description}
          </p>
        </section>
      )}

      <section className="min-w-0 py-5">
        <div className="mb-3 flex items-center justify-between text-xs font-semibold text-muted-foreground">
          <span>SKILL.md</span>
          <span className="font-mono font-normal">UTF-8</span>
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
