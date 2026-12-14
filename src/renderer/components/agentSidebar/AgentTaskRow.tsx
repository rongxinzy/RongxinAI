import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { Button } from '@shared/components/ui/button';
import { DestructiveConfirmDialog } from '@shared/components/ui/destructive-confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/components/ui/dropdown-menu';
import { Input } from '@shared/components/ui/input';
import { Spinner } from '@shared/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { cn } from '@shared/lib/utils';
import { Ellipsis, ListChecks, Loader, Pencil, Pin, Share, Trash2 } from 'lucide-react';
import React, { useEffect, useId, useRef, useState } from 'react';

import { i18nService } from '../../services/i18n';
import type { RootState } from '../../store';
import { selectHasPendingPermissionForSession } from '../../store/selectors/coworkSelectors';
import { useSelector } from 'react-redux';
import { BatchSelectionCheckbox } from './BatchSelectionCheckbox';
import { AgentSidebarIndicator } from './constants';
import OverflowingSessionTitle from './OverflowingSessionTitle';
import { formatAgentTaskRelativeTime } from './time';
import type { AgentSidebarTaskNode } from './types';

interface AgentTaskRowProps {
  task: AgentSidebarTaskNode;
  isBatchMode: boolean;
  isSelected: boolean;
  isNested?: boolean;
  showBatchOption?: boolean;
  onSelect: () => void;
  onDelete: () => Promise<void>;
  onShare?: () => Promise<void>;
  onTogglePin: (pinned: boolean) => Promise<void>;
  onRename: (title: string) => Promise<void>;
  onToggleSelection: () => void;
  onEnterBatchMode: () => void;
}

const AgentTaskRow: React.FC<AgentTaskRowProps> = ({
  task,
  isBatchMode,
  isSelected,
  isNested = true,
  showBatchOption = false,
  onSelect,
  onDelete,
  onShare,
  onTogglePin,
  onRename,
  onToggleSelection,
  onEnterBatchMode,
}) => {
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(task.title);
  const [menuOpen, setMenuOpen] = useState(false);
  const [titleTooltip] = useState(TooltipPrimitive.createHandle);
  const titleTriggerId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isRenaming) setRenameValue(task.title);
  }, [isRenaming, task.title]);

  useEffect(() => {
    if (!isRenaming) return;
    requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  }, [isRenaming]);

  const handleRowClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (isRenaming) return;
    titleTooltip.close();
    if (event.detail > 0) {
      // Release pointer-triggered focus so :focus-within does not keep hover actions
      // and timestamps permanently visible over the selected row's title.
      event.currentTarget.blur();
    }
    if (isBatchMode) {
      onToggleSelection();
      return;
    }
    onSelect();
  };

  const handleRenameSave = async () => {
    const nextTitle = renameValue.trim();
    setIsRenaming(false);
    if (nextTitle && nextTitle !== task.title) await onRename(nextTitle);
  };

  const handleRenameCancel = () => {
    setRenameValue(task.title);
    setIsRenaming(false);
  };

  const isRunning = task.indicator === AgentSidebarIndicator.Running;
  const indicatorLabel = i18nService.t(
    isRunning ? 'myAgentSidebarRunning' : 'myAgentSidebarUnreadResult',
  );
  const relativeTime = formatAgentTaskRelativeTime(task.updatedAt || task.createdAt);
  const pinLabel = task.pinned
    ? i18nService.t('coworkUnpinSession')
    : i18nService.t('coworkPinSession');
  const hasPendingPermission = useSelector((state: RootState) =>
    selectHasPendingPermissionForSession(state, task.id),
  );
  const showIndicator =
    !isBatchMode &&
    !isRenaming &&
    !hasPendingPermission &&
    task.indicator !== AgentSidebarIndicator.None;
  const showRelativeTime = !isRunning && !hasPendingPermission;

  return (
    <div
      ref={rowRef}
      className={`theme-surface-agent-row sidebar-session-row group relative ${
        isNested ? 'pl-6.5 w-full' : 'pl-0 w-full'
      } flex items-center ${
        isSelected ? 'theme-surface-agent-selected' : 'theme-surface-agent-idle'
      }`}
    >
      {isBatchMode && (
        <BatchSelectionCheckbox checked={isSelected} onToggleSelection={onToggleSelection} />
      )}

      {isRenaming ? (
        <Input
          ref={renameInputRef}
          type="text"
          value={renameValue}
          onChange={e => setRenameValue(e.target.value)}
          onClick={e => e.stopPropagation()}
          onBlur={() => void handleRenameSave()}
          onKeyDown={e => {
            if (e.key === 'Enter') void handleRenameSave();
            if (e.key === 'Escape') handleRenameCancel();
          }}
          className="theme-page-agent-task-row-input-1 min-w-0 flex-1"
        />
      ) : (
        <Tooltip handle={titleTooltip}>
          <Button
            type="button"
            variant="ghost"
            size="navigation"
            className="theme-sidebar-task-main min-w-0 flex-1 justify-start"
            role="treeitem"
            aria-level={isNested ? 2 : 1}
            aria-selected={isSelected}
            aria-description={showIndicator ? indicatorLabel : undefined}
            onClick={handleRowClick}
            onFocus={event => {
              if (event.currentTarget.matches(':focus-visible')) titleTooltip.open(titleTriggerId);
            }}
            onBlur={() => titleTooltip.close()}
          >
            <OverflowingSessionTitle title={task.title} triggerId={titleTriggerId} />
            {hasPendingPermission && (
              <span className="theme-sidebar-approval shrink-0">
                {i18nService.t('workbenchTaskStatusWaitingApproval')}
              </span>
            )}
          </Button>
          <TooltipContent variant="card" anchor={rowRef} side="right" sideOffset={8}>
            <span className="min-w-0 wrap-anywhere">{task.title}</span>
          </TooltipContent>
        </Tooltip>
      )}

      {!isBatchMode && !isRenaming && hasPendingPermission && (
        <span
          className={cn(
            'theme-sidebar-approval inline-flex size-6 shrink-0 items-center justify-center transition-opacity group-hover:pointer-events-none group-hover:opacity-0',
            menuOpen && 'pointer-events-none opacity-0',
          )}
          title={i18nService.t('workbenchTaskStatusWaitingApproval')}
        >
          <Loader className="size-3 animate-spin" />
        </span>
      )}
      {!isBatchMode && !isRenaming && showRelativeTime && (
        <span
          className={cn(
            'theme-sidebar-caption theme-sidebar-time pointer-events-none shrink-0 items-center pr-1 whitespace-nowrap tabular-nums',
            menuOpen ? 'flex opacity-100' : 'hidden group-hover:flex group-focus-within:flex',
          )}
          title={relativeTime.full}
        >
          {relativeTime.compact}
        </span>
      )}
      {showIndicator && (
        <span
          className="inline-flex size-6 shrink-0 items-center justify-center"
          title={indicatorLabel}
          aria-hidden="true"
        >
          {isRunning ? <Spinner /> : <span className="theme-sidebar-unread-dot" />}
        </span>
      )}
      {!isBatchMode && !isRenaming && (
        <span
          aria-hidden
          className={cn(
            'w-14 shrink-0',
            menuOpen ? 'block' : 'hidden group-hover:block group-focus-within:block',
          )}
        />
      )}
      {!isBatchMode && !isRenaming && (
        <div className="absolute right-1 top-1/2 flex h-6 w-[52px] -translate-y-1/2 items-center justify-end">
          <div className="absolute right-0 flex items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={event => {
                      event.stopPropagation();
                      event.currentTarget.blur();
                      void onTogglePin(!task.pinned);
                    }}
                    className={cn(
                      'theme-sidebar-row-action pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto',
                      task.pinned && 'theme-page-agent-task-row-button-variant-2',
                    )}
                    aria-label={pinLabel}
                  >
                    <Pin
                      className={cn('size-3.5', task.pinned && 'fill-current')}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </Button>
                }
              />
              <TooltipContent>{pinLabel}</TooltipContent>
            </Tooltip>
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className={cn(
                      'theme-sidebar-row-action pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto',
                      menuOpen && 'pointer-events-auto opacity-100',
                    )}
                    aria-label={i18nService.t('coworkSessionActions')}
                  >
                    <Ellipsis className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </Button>
                }
              ></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[168px]">
                {showBatchOption && (
                  <DropdownMenuItem onClick={() => onEnterBatchMode()}>
                    <ListChecks className="size-[15px]" strokeWidth={1.65} />{' '}
                    {i18nService.t('batchOperations')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => setIsRenaming(true)}>
                  <Pencil className="size-[15px]" strokeWidth={1.65} />{' '}
                  {i18nService.t('renameConversation')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void onTogglePin(!task.pinned)}>
                  <Pin className="size-[15px]" strokeWidth={1.65} /> {pinLabel}
                </DropdownMenuItem>
                <DropdownMenuItem className="hidden" onClick={() => void onShare?.()}>
                  <Share className="size-[15px]" strokeWidth={1.65} />{' '}
                  {i18nService.t('coworkShareSession')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => setShowConfirmDelete(true)}>
                  <Trash2 className="size-[15px]" strokeWidth={1.65} />{' '}
                  {i18nService.t('deleteSession')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      )}

      <DestructiveConfirmDialog
        open={showConfirmDelete}
        title={i18nService.t('deleteTaskConfirmTitle')}
        description={i18nService.t('deleteTaskConfirmMessage')}
        cancelLabel={i18nService.t('cancel')}
        confirmLabel={i18nService.t('deleteSession')}
        onCancel={() => setShowConfirmDelete(false)}
        onConfirm={() => {
          setShowConfirmDelete(false);
          void onDelete();
        }}
      />
    </div>
  );
};

export default AgentTaskRow;
