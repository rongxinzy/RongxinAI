import { Button } from '@shared/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { cn } from '@shared/lib/utils';
import {
  Ellipsis,
  Folder,
  FolderOpen,
  MessageCirclePlus,
  Pin,
  PinOff,
  Settings2,
  Trash2,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';

import { i18nService } from '../../services/i18n';
import { isScratchWorkspacePath } from '../../utils/path';
import AgentTaskRow from './AgentTaskRow';
import ExpandAgentTasksRow from './ExpandAgentTasksRow';
import type { AgentSidebarTaskNode, WorkspaceSidebarNode } from './types';

interface WorkspaceTreeNodeProps {
  workspace: WorkspaceSidebarNode;
  isBatchMode: boolean;
  selectedIds: Set<string>;
  /** 当前选中的工作区（右侧应对齐到该项目） */
  isActiveWorkspace?: boolean;
  onToggleExpanded: (workspaceId: string) => void;
  /** 点击项目名称：切换当前工作区并定位右侧 */
  onSelectWorkspace?: (workspace: WorkspaceSidebarNode) => void;
  onCreateTask: (workspace: WorkspaceSidebarNode) => void;
  onEditWorkspace?: (workspace: WorkspaceSidebarNode) => void;
  onOpenInExplorer?: (workspace: WorkspaceSidebarNode) => void;
  onRemoveWorkspace?: (workspace: WorkspaceSidebarNode) => void;
  onToggleWorkspacePin?: (workspace: WorkspaceSidebarNode, pinned: boolean) => Promise<void>;
  onRetryLoadTasks: (workspaceId: string) => void;
  onLoadMoreTasks: (workspaceId: string) => void;
  onCollapseTasks: (workspaceId: string) => void;
  onSelectTask: (task: AgentSidebarTaskNode) => void;
  onDeleteTask: (task: AgentSidebarTaskNode) => Promise<void>;
  onToggleTaskPin: (task: AgentSidebarTaskNode, pinned: boolean) => Promise<void>;
  onRenameTask: (task: AgentSidebarTaskNode, title: string) => Promise<void>;
  onToggleSelection: (sessionId: string) => void;
  onEnterBatchMode: (task: AgentSidebarTaskNode) => void;
  showCreateTask?: boolean;
}

const TASKS_TRANSITION_MS = 200;

const WorkspaceTreeNode: React.FC<WorkspaceTreeNodeProps> = ({
  workspace,
  isBatchMode,
  selectedIds,
  isActiveWorkspace = false,
  onToggleExpanded,
  onSelectWorkspace,
  onCreateTask,
  onEditWorkspace,
  onOpenInExplorer,
  onRemoveWorkspace,
  onToggleWorkspacePin,
  onRetryLoadTasks,
  onLoadMoreTasks,
  onCollapseTasks,
  onSelectTask,
  onDeleteTask,
  onToggleTaskPin,
  onRenameTask,
  onToggleSelection,
  onEnterBatchMode,
  showCreateTask = true,
}) => {
  const [shouldRenderTasks, setShouldRenderTasks] = useState(workspace.isExpanded);
  const [isTaskGroupVisible, setIsTaskGroupVisible] = useState(workspace.isExpanded);
  const [menuOpen, setMenuOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const previousExpandedRef = useRef(workspace.isExpanded);
  const canRemove =
    typeof onRemoveWorkspace === 'function' && !isScratchWorkspacePath(workspace.path);
  const canEdit = typeof onEditWorkspace === 'function' && !isScratchWorkspacePath(workspace.path);
  const canOpenInExplorer =
    typeof onOpenInExplorer === 'function' && !isScratchWorkspacePath(workspace.path);
  const canManage = canRemove || canEdit || canOpenInExplorer;

  useEffect(() => {
    let frame = 0;
    let timeout = 0;
    const wasExpanded = previousExpandedRef.current;
    previousExpandedRef.current = workspace.isExpanded;
    if (wasExpanded === workspace.isExpanded) return;
    if (workspace.isExpanded) {
      setShouldRenderTasks(true);
      setIsTaskGroupVisible(false);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setIsTaskGroupVisible(true));
      });
    } else {
      setIsTaskGroupVisible(false);
      timeout = window.setTimeout(() => setShouldRenderTasks(false), TASKS_TRANSITION_MS);
    }
    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (timeout) window.clearTimeout(timeout);
    };
  }, [workspace.isExpanded]);

  return (
    <div
      className="space-y-0.5"
      role="treeitem"
      aria-label={workspace.name}
      aria-level={1}
      aria-expanded={workspace.isExpanded}
      aria-current={isActiveWorkspace ? 'true' : undefined}
    >
      <div
        ref={rowRef}
        data-slot="workspace-tree-row"
        data-active={isActiveWorkspace || undefined}
        className="theme-sidebar-workspace group sticky top-0 z-20 flex w-full items-center"
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="navigation"
                className="theme-sidebar-workspace-main min-w-0 flex-1 justify-start gap-2.5"
                onClick={() => {
                  // 2026/09/21 lixiang  有定位回调时切换右侧项目；当前项目再点则折叠/展开
                  if (onSelectWorkspace) {
                    onSelectWorkspace(workspace);
                    return;
                  }
                  onToggleExpanded(workspace.id);
                }}
              >
                <span className="flex size-4 shrink-0 items-center justify-center">
                  {workspace.isExpanded ? (
                    <FolderOpen className="size-4" strokeWidth={1.75} />
                  ) : (
                    <Folder className="size-4" strokeWidth={1.75} />
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
              </Button>
            }
          />
          <TooltipContent variant="card" anchor={rowRef} side="right" sideOffset={8}>
            <span className="min-w-0 wrap-anywhere">{workspace.path}</span>
          </TooltipContent>
        </Tooltip>
        <div className="flex h-8 shrink-0 items-center gap-0.5 pr-1">
          {showCreateTask && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onCreateTask(workspace)}
              className="theme-sidebar-row-action pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto"
              aria-label={i18nService.t('myAgentSidebarNewTask')}
            >
              <MessageCirclePlus className="size-4" strokeWidth={1.75} />
            </Button>
          )}
          {canManage && (
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    className={cn(
                      'theme-sidebar-row-action pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto',
                      menuOpen && 'pointer-events-auto',
                    )}
                    aria-label={i18nService.t('workspaceActions')}
                  >
                    <Ellipsis className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="min-w-[180px]">
                {canEdit && (
                  <DropdownMenuItem onClick={() => onEditWorkspace?.(workspace)}>
                    <Settings2 className="size-4" strokeWidth={1.75} />
                    {i18nService.t('editProject')}
                  </DropdownMenuItem>
                )}
                {canOpenInExplorer && (
                  <DropdownMenuItem onClick={() => onOpenInExplorer?.(workspace)}>
                    <FolderOpen className="size-4" strokeWidth={1.75} />
                    {i18nService.t('openInFileExplorer')}
                  </DropdownMenuItem>
                )}
                {onToggleWorkspacePin && (
                  <DropdownMenuItem
                    onClick={() => void onToggleWorkspacePin(workspace, !workspace.pinned)}
                  >
                    {workspace.pinned ? (
                      <PinOff className="size-4" strokeWidth={1.75} />
                    ) : (
                      <Pin className="size-4" strokeWidth={1.75} />
                    )}
                    {i18nService.t(workspace.pinned ? 'unpinProject' : 'pinProject')}
                  </DropdownMenuItem>
                )}
                {canRemove && (
                  <>
                    {(canEdit || canOpenInExplorer || Boolean(onToggleWorkspacePin)) && (
                      <DropdownMenuSeparator />
                    )}
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => onRemoveWorkspace?.(workspace)}
                    >
                      <Trash2 className="size-4" strokeWidth={1.75} />
                      {i18nService.t('removeProject')}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {shouldRenderTasks && (
        <div
          className={`grid w-full min-w-0 max-w-full transition-[grid-template-rows,opacity] duration-200 ease-out ${isTaskGroupVisible ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
        >
          <div
            className={`min-h-0 min-w-0 max-w-full ${isTaskGroupVisible ? '' : 'pointer-events-none overflow-hidden'}`}
            role="group"
            aria-hidden={!workspace.isExpanded}
          >
            <div className="min-w-0 max-w-full space-y-0.5">
              {workspace.hasLoadError && workspace.tasks.length === 0 && (
                <Button
                  variant="ghost"
                  onClick={() => onRetryLoadTasks(workspace.id)}
                  className="theme-page-workspace-tree-node-button-2 flex w-full justify-start pl-9"
                >
                  {i18nService.t('myAgentSidebarLoadFailed')}
                </Button>
              )}
              {workspace.isLoadingTasks && workspace.tasks.length === 0 && (
                <div className="flex h-8 w-full items-center pl-9 pr-2.5 text-sm text-muted-foreground">
                  {i18nService.t('loading')}
                </div>
              )}
              {!workspace.isLoadingTasks &&
                !workspace.hasLoadError &&
                workspace.tasks.length === 0 && (
                  <div className="flex h-8 w-full items-center pl-9 pr-2.5 text-sm text-muted-foreground">
                    {i18nService.t('myAgentSidebarNoTasks')}
                  </div>
                )}
              {workspace.tasks.map(task => (
                <AgentTaskRow
                  key={task.id}
                  task={task}
                  isBatchMode={isBatchMode}
                  isSelected={isBatchMode ? selectedIds.has(task.id) : task.isSelected}
                  showBatchOption
                  onSelect={() => onSelectTask(task)}
                  onDelete={() => onDeleteTask(task)}
                  onTogglePin={pinned => onToggleTaskPin(task, pinned)}
                  onRename={title => onRenameTask(task, title)}
                  onToggleSelection={() => onToggleSelection(task.id)}
                  onEnterBatchMode={() => onEnterBatchMode(task)}
                />
              ))}
              {workspace.canExpandTasks && (
                <ExpandAgentTasksRow
                  isLoading={workspace.isLoadingTasks}
                  label={i18nService.t('myAgentSidebarExpandMore')}
                  onClick={() => onLoadMoreTasks(workspace.id)}
                />
              )}
              {workspace.canCollapseTasks && (
                <ExpandAgentTasksRow
                  isLoading={false}
                  label={i18nService.t('myAgentSidebarCollapse')}
                  onClick={() => onCollapseTasks(workspace.id)}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default WorkspaceTreeNode;
