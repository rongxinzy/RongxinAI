import { Button } from '@shared/components/ui/button';
import {
  CalendarClock,
  CloudSun,
  Lightbulb,
  Newspaper,
  Plus,
  SlidersHorizontal,
  TrendingUp,
  X,
} from 'lucide-react';
import React from 'react';

import { i18nService } from '../../services/i18n';

// ── Template types ──

export interface TaskTemplateValues {
  name: string;
  description: string;
  schedule: { kind: 'cron'; expr: string };
  promptText: string;
}

export interface TaskTemplate {
  id: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  nameKey: string;
  descKey: string;
  scheduleLabelKey: string;
  promptTextKey: string;
  schedule: { kind: 'cron'; expr: string };
}

export const TASK_TEMPLATES: TaskTemplate[] = [
  {
    id: 'finance-news',
    icon: TrendingUp,
    nameKey: 'taskTemplateFinanceNewsName',
    descKey: 'taskTemplateFinanceNewsDesc',
    scheduleLabelKey: 'taskTemplateFinanceNewsSchedule',
    promptTextKey: 'taskTemplateFinanceNewsPrompt',
    schedule: { kind: 'cron', expr: '0 9 * * *' },
  },
  {
    id: 'weather',
    icon: CloudSun,
    nameKey: 'taskTemplateWeatherName',
    descKey: 'taskTemplateWeatherDesc',
    scheduleLabelKey: 'taskTemplateWeatherSchedule',
    promptTextKey: 'taskTemplateWeatherPrompt',
    schedule: { kind: 'cron', expr: '0 7 * * *' },
  },
  {
    id: 'news-briefing',
    icon: Newspaper,
    nameKey: 'taskTemplateNewsBriefingName',
    descKey: 'taskTemplateNewsBriefingDesc',
    scheduleLabelKey: 'taskTemplateNewsBriefingSchedule',
    promptTextKey: 'taskTemplateNewsBriefingPrompt',
    schedule: { kind: 'cron', expr: '0 8 * * *' },
  },
  {
    id: 'knowledge-push',
    icon: Lightbulb,
    nameKey: 'taskTemplateKnowledgePushName',
    descKey: 'taskTemplateKnowledgePushDesc',
    scheduleLabelKey: 'taskTemplateKnowledgePushSchedule',
    promptTextKey: 'taskTemplateKnowledgePushPrompt',
    schedule: { kind: 'cron', expr: '0 12 * * *' },
  },
];

// ── Props ──

interface TaskTemplateGalleryProps {
  onSelectTemplate: (values: TaskTemplateValues) => void;
  onCustom: () => void;
  onClose?: () => void;
}

const TaskTemplateGallery: React.FC<TaskTemplateGalleryProps> = ({
  onSelectTemplate,
  onCustom,
  onClose,
}) => {
  return (
    <section
      aria-label={i18nService.t('taskTemplateSectionTitle')}
      className="shrink-0 border-b border-border bg-surface px-4 py-3"
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-xs font-semibold text-foreground">
            {i18nService.t('taskTemplateSectionTitle')}
          </span>
          <span className="hidden truncate text-xs text-muted-foreground sm:inline">
            {i18nService.t('taskTemplateSectionDesc')}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button type="button" variant="outline" size="xs" onClick={onCustom} className="gap-1.5">
            <SlidersHorizontal className="size-3.5" strokeWidth={1.75} />
            <span>{i18nService.t('taskTemplateCustomName')}</span>
          </Button>
          {onClose && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={onClose}
              aria-label={i18nService.t('close')}
            >
              <X className="size-4" strokeWidth={1.75} />
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        {TASK_TEMPLATES.map(tpl => (
          <button
            key={tpl.id}
            type="button"
            onClick={() =>
              onSelectTemplate({
                name: i18nService.t(tpl.nameKey as Parameters<typeof i18nService.t>[0]),
                description: i18nService.t(tpl.descKey as Parameters<typeof i18nService.t>[0]),
                schedule: tpl.schedule,
                promptText: i18nService.t(tpl.promptTextKey as Parameters<typeof i18nService.t>[0]),
              })
            }
            className="group flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:border-border-input hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="flex items-center gap-2">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface text-muted-foreground group-hover:text-foreground">
                <tpl.icon className="size-4" strokeWidth={1.75} />
              </span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {i18nService.t(tpl.nameKey as Parameters<typeof i18nService.t>[0])}
              </span>
              <Plus
                className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
                strokeWidth={1.75}
              />
            </div>

            <p className="line-clamp-2 text-xs text-muted-foreground">
              {i18nService.t(tpl.descKey as Parameters<typeof i18nService.t>[0])}
            </p>

            <div className="mt-auto flex items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
              <span className="inline-flex min-w-0 items-center gap-1 truncate">
                <CalendarClock className="size-3.5 shrink-0" strokeWidth={1.75} />
                <span className="truncate">
                  {i18nService.t(tpl.scheduleLabelKey as Parameters<typeof i18nService.t>[0])}
                </span>
              </span>
              <span className="shrink-0 font-mono tabular-nums">{tpl.schedule.expr}</span>
            </div>
          </button>
        ))}
      </div>
    </section>
  );
};

export default TaskTemplateGallery;
