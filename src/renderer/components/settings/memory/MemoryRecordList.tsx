import { memo, useSyncExternalStore } from 'react';
import { BookOpen, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';

import { Button } from '@shared/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@shared/components/ui/empty';
import { Skeleton } from '@shared/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import {
  MemoryDeliveryStatus,
  MemoryScope,
  type ManagedMemoryRecord,
  parseMemoryTimestamp,
} from '../../../../shared/memory';
import { i18nService } from '../../../services/i18n';
import type { ManagedMemoryTab } from './constants';
import { hasDistinctMemoryTitle } from './memoryViewModel';

interface MemoryCandidateStripProps {
  candidates: ManagedMemoryRecord[];
  sessionTitles: ReadonlyMap<string, string>;
  busy: boolean;
  onConfirm: (record: ManagedMemoryRecord) => void;
  onDismiss: (record: ManagedMemoryRecord) => void;
}

interface MemoryRecordListProps {
  scope: ManagedMemoryTab;
  records: ManagedMemoryRecord[];
  totalInScope: number;
  sessionTitles: ReadonlyMap<string, string>;
  loading: boolean;
  busy: boolean;
  onCreate: () => void;
  onEdit: (record: ManagedMemoryRecord) => void;
  onForget: (record: ManagedMemoryRecord) => void;
  onClearSearch: () => void;
}

const subscribeLanguage = (listener: () => void) => i18nService.subscribe(listener);
const getLanguage = () => i18nService.getLanguage();
const dateFormatters = new Map<string, Intl.DateTimeFormat>();

export const MemoryCandidateStrip = memo(function MemoryCandidateStrip(
  props: MemoryCandidateStripProps,
) {
  useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
  const { candidates, sessionTitles, busy, onConfirm, onDismiss } = props;
  if (candidates.length === 0) return null;

  return (
    <section
      aria-label={i18nService.t('managedMemoryCandidatesHeading')}
      className="overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="flex items-center gap-2 border-b border-border px-5 py-3.5">
        <Sparkles aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <h3 className="text-sm font-medium text-foreground">
          {i18nService.t('managedMemoryCandidatesHeading')}
        </h3>
      </div>
      <div className="divide-y divide-border">
        {candidates.map(record => {
          const showTitle = hasDistinctMemoryTitle(record);
          const sourceCaption = getSourceConversationCaption(record, sessionTitles);
          const confirmDisabled = busy || record.deliveryStatus === MemoryDeliveryStatus.Pending;
          return (
            <div
              key={record.id}
              className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
            >
              <div className="min-w-0 flex-1 space-y-1">
                {showTitle ? (
                  <>
                    <p className="text-sm font-medium text-foreground">{record.title}</p>
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
                      {record.content}
                    </p>
                  </>
                ) : (
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                    {record.content}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pt-0.5 text-xs text-muted-foreground">
                  <span>
                    {record.scope === MemoryScope.Project
                      ? i18nService.t('managedMemoryScopeProject')
                      : i18nService.t('managedMemoryScopePersonal')}
                  </span>
                  {sourceCaption && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{sourceCaption}</span>
                    </>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onDismiss(record)}
                  disabled={busy}
                >
                  {i18nService.t('managedMemoryDismiss')}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => onConfirm(record)}
                  disabled={confirmDisabled}
                >
                  {i18nService.t('managedMemoryConfirm')}
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
});

export const MemoryRecordList = memo(function MemoryRecordList(props: MemoryRecordListProps) {
  useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
  const {
    scope,
    records,
    totalInScope,
    sessionTitles,
    loading,
    busy,
    onCreate,
    onEdit,
    onForget,
    onClearSearch,
  } = props;

  if (loading) {
    return (
      <div
        className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
        aria-label={i18nService.t('loading')}
      >
        <div className="space-y-2 px-5 py-4">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/3" />
        </div>
        <div className="space-y-2 px-5 py-4">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-3 w-1/4" />
        </div>
        <div className="space-y-2 px-5 py-4">
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-3 w-1/3" />
        </div>
      </div>
    );
  }

  if (totalInScope === 0) {
    return (
      <Empty className="rounded-xl border border-border bg-card py-12">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BookOpen />
          </EmptyMedia>
          <EmptyTitle>{i18nService.t('managedMemoryEmptyTitle')}</EmptyTitle>
          <EmptyDescription>
            {scope === MemoryScope.Project
              ? i18nService.t('managedMemoryEmptyProjectDescription')
              : i18nService.t('managedMemoryEmptyDescription')}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button type="button" variant="outline" size="sm" onClick={onCreate} disabled={busy}>
            <Plus data-icon="inline-start" />
            {i18nService.t('managedMemoryCreate')}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  if (records.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-10">
        <p className="text-sm text-muted-foreground">
          {i18nService.t('managedMemorySearchEmptyDescription')}
        </p>
        <Button type="button" size="sm" variant="outline" onClick={onClearSearch}>
          {i18nService.t('managedMemoryFilterClear')}
        </Button>
      </div>
    );
  }

  return (
    <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
      {records.map(record => {
        const showTitle = hasDistinctMemoryTitle(record);
        const sourceCaption = getSourceConversationCaption(record, sessionTitles);
        const editDisabled = busy || record.deliveryStatus === MemoryDeliveryStatus.Pending;
        return (
          <div
            key={record.id}
            className="group flex items-start justify-between gap-4 px-5 py-4 transition-colors hover:bg-accent"
          >
            <div className="min-w-0 flex-1 space-y-1">
              {showTitle ? (
                <>
                  <p className="text-sm font-medium text-foreground">{record.title}</p>
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
                    {record.content}
                  </p>
                </>
              ) : (
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                  {record.content}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pt-0.5 text-xs text-muted-foreground tabular-nums">
                {sourceCaption && (
                  <>
                    <span className="truncate">{sourceCaption}</span>
                    <span aria-hidden="true">·</span>
                  </>
                )}
                <span>{formatDate(record.updatedAt)}</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => onEdit(record)}
                      aria-label={i18nService.t('edit')}
                      disabled={editDisabled}
                    />
                  }
                >
                  <Pencil />
                </TooltipTrigger>
                <TooltipContent>{i18nService.t('edit')}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => onForget(record)}
                      aria-label={i18nService.t('managedMemoryForgetAction')}
                      disabled={busy}
                    />
                  }
                >
                  <Trash2 />
                </TooltipTrigger>
                <TooltipContent>{i18nService.t('managedMemoryForgetAction')}</TooltipContent>
              </Tooltip>
            </div>
          </div>
        );
      })}
    </div>
  );
});

function getSourceConversationCaption(
  record: ManagedMemoryRecord,
  sessionTitles: ReadonlyMap<string, string>,
): string | null {
  const sourceSessionId = record.promotionSourceSessionId || record.sessionId;
  const sessionTitle = sourceSessionId ? sessionTitles.get(sourceSessionId)?.trim() : '';
  if (!sessionTitle) return null;
  return i18nService.t('managedMemorySourceConversation').replace('{name}', sessionTitle);
}

function formatDate(value: string): string {
  const timestamp = parseMemoryTimestamp(value);
  if (Number.isNaN(timestamp)) return value;
  const locale = i18nService.getLanguage() === 'zh' ? 'zh-CN' : 'en-US';
  let formatter = dateFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
    dateFormatters.set(locale, formatter);
  }
  return formatter.format(new Date(timestamp));
}
