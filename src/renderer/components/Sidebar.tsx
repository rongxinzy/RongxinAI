import { AgentId } from '@shared/agent';
import { Button } from '@shared/components/ui/button';
import { cn } from '@shared/lib/utils';
import { MotionConfig } from 'motion/react';
import { PanelLeftClose, Settings, Star } from 'lucide-react';
import { DestructiveConfirmDialog } from '@shared/components/ui/destructive-confirm-dialog';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';

import { getBranding } from '../../shared/branding';
import { agentService } from '../services/agent';
import { coworkService } from '../services/cowork';
import { openGitHubRepository } from '../services/githubStarPrompt';
import { requestScheduledTaskCreate } from './scheduledTasks/createRequest';
import type { WorkspaceSidebarNode } from './agentSidebar/types';
import { i18nService } from '../services/i18n';
import { RootState, store } from '../store';
import { selectCoworkSessions, selectCurrentSessionId } from '../store/selectors/coworkSelectors';
import {
  clearLoadingSessionId,
  setCurrentSession,
  setLoadingSessionId,
} from '../store/slices/coworkSlice';
import { WorkMode } from '../store/workMode/constants';
import type { CoworkSessionSummary } from '../types/cowork';
import CoworkSearchModal from './cowork/CoworkSearchModal';
import { workspaceService } from '../services/workspace';
import { ShellIconButton } from './shell/ShellIconButton';
import { BatchSelectionCheckbox } from './agentSidebar/BatchSelectionCheckbox';
import { toggleBatchSelection, toggleVisibleBatchSelection } from './agentSidebar/batchSelection';
import MyAgentSidebarTree from './agentSidebar/MyAgentSidebarTree';
import LoginButton from './LoginButton';
import type { PrefetchableFeatureView } from './featureViewPrefetch';
import { SidebarNavigationControls, type SidebarActiveView } from './SidebarNavigationControls';

interface SidebarProps {
  onShowSettings: () => void;
  activeView: SidebarActiveView;
  onShowSkills: () => void;
  onShowCowork: () => void;
  onShowScheduledTasks: () => void;
  onShowMcp: () => void;
  onShowLocalInference: () => void;
  onShowExpert: () => void;
  onNewChat: () => void;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  updateEntry?: React.ReactNode;
  hideLogin?: boolean;
  showGitHubStarEntry?: boolean;
  managedModelsOnly?: boolean;
  inferenceEdition?: import('../../shared/inferenceEdition').InferenceEdition;
  /** Warms the lazily loaded chunk for a view on hover/focus intent. */
  onPrefetchView?: (view: PrefetchableFeatureView) => void;
  searchOpen?: boolean;
  onSearchOpenChange?: (open: boolean) => void;
}

const DEFAULT_SIDEBAR_WIDTH = 260;
const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 420;
const SIDEBAR_COLLAPSE_TRANSITION_MS = 200;
const Sidebar: React.FC<SidebarProps> = ({
  onShowSettings,
  activeView,
  onShowCowork,
  onShowScheduledTasks,
  onShowLocalInference,
  onShowExpert,
  onNewChat,
  isCollapsed,
  onToggleCollapse,
  updateEntry,
  hideLogin,
  showGitHubStarEntry = false,
  managedModelsOnly = false,
  inferenceEdition,
  onPrefetchView,
  searchOpen,
  onSearchOpenChange,
}) => {
  const branding = getBranding();
  const usesStandaloneMark = branding.appId === 'zhiyuan';
  const dispatch = useDispatch();
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  const sessions = useSelector(selectCoworkSessions);
  const currentSessionId = useSelector(selectCurrentSessionId);
  const [internalSearchActive, setInternalSearchActive] = useState(false);
  const searchActive = searchOpen ?? internalSearchActive;
  const setSearchActive = useCallback(
    (open: boolean) => {
      if (onSearchOpenChange) {
        onSearchOpenChange(open);
      } else {
        setInternalSearchActive(open);
      }
    },
    [onSearchOpenChange],
  );
  const [isBatchMode, setIsBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [recentlyDeletedSessionIds, setRecentlyDeletedSessionIds] = useState<string[]>([]);
  const [showBatchDeleteConfirm, setShowBatchDeleteConfirm] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [isResizing, setIsResizing] = useState(false);
  const [agentScrollEdges, setAgentScrollEdges] = useState({ top: false, bottom: false });

  const isResizingRef = useRef(false);
  const resizeStartXRef = useRef(0);
  const resizeStartWidthRef = useRef(DEFAULT_SIDEBAR_WIDTH);
  const pendingResizeWidthRef = useRef(DEFAULT_SIDEBAR_WIDTH);
  const resizeRafRef = useRef<number | null>(null);
  const agentScrollContainerRef = useRef<HTMLDivElement>(null);
  // 保存侧边栏树中所有可见 session ID（跨所有 Agent 聚合），
  // 供批量模式"全选"使用，避免因 Redux sessions 被限定到单个 Agent 而导致全选范围错误
  const workVisibleSessionIdsRef = useRef<string[]>([]);
  const visibleSessionIds = workVisibleSessionIdsRef.current;
  const isMac = window.electron.platform === 'darwin';

  useEffect(() => {
    const handleSearch = () => {
      setSearchActive(true);
    };
    window.addEventListener('cowork:shortcut:search', handleSearch);
    return () => {
      window.removeEventListener('cowork:shortcut:search', handleSearch);
    };
  }, []);

  useEffect(() => {
    if (!isCollapsed) return;
    setSearchActive(false);
    setIsBatchMode(false);
    setSelectedIds(new Set());
    setShowBatchDeleteConfirm(false);
  }, [isCollapsed]);

  const handleSelectSession = useCallback(
    async (session: CoworkSessionSummary) => {
      const agentId = session.agentId?.trim() || AgentId.Main;
      flushSync(() => {
        dispatch(setLoadingSessionId(session.id));
      });

      // If the target session is actively streaming in the background, restore its
      // event-derived live snapshot immediately so the user sees the active stream
      // without waiting for the DB round-trip.
      const streamingSnapshot = store.getState().cowork.streamingSessions[session.id];
      if (streamingSnapshot) {
        dispatch(setCurrentSession(streamingSnapshot));
      }

      // Chat sessions are not scoped to agents — skip loadSessions
      // to avoid replacing the full sessions list with a filtered subset.
      try {
        if (session.mode !== 'chat') {
          if (agentId !== currentAgentId) {
            agentService.switchAgent(agentId);
            await coworkService.loadSessions(agentId);
          }
        }
        onShowCowork();
        const loadedSession = await coworkService.loadSession(session.id);
        return loadedSession !== null;
      } finally {
        dispatch(clearLoadingSessionId(session.id));
      }
    },
    [currentAgentId, dispatch, onShowCowork],
  );

  const handleEnterBatchMode = useCallback((sessionId: string) => {
    setIsBatchMode(true);
    setSelectedIds(new Set([sessionId]));
  }, []);

  const handleExitBatchMode = useCallback(() => {
    setIsBatchMode(false);
    setSelectedIds(new Set());
    setShowBatchDeleteConfirm(false);
  }, []);

  const updateAgentScrollEdges = useCallback((element: HTMLDivElement | null) => {
    if (!element) {
      setAgentScrollEdges(previousEdges =>
        previousEdges.top || previousEdges.bottom ? { top: false, bottom: false } : previousEdges,
      );
      return;
    }

    const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
    const nextEdges = {
      top: element.scrollTop > 1,
      bottom: maxScrollTop - element.scrollTop > 1,
    };

    setAgentScrollEdges(previousEdges => {
      if (previousEdges.top === nextEdges.top && previousEdges.bottom === nextEdges.bottom) {
        return previousEdges;
      }
      return nextEdges;
    });
  }, []);

  const handleAgentScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      updateAgentScrollEdges(event.currentTarget);
    },
    [updateAgentScrollEdges],
  );

  const handleToggleSelection = useCallback((sessionId: string) => {
    setSelectedIds(prev => toggleBatchSelection(prev, sessionId));
  }, []);

  const handleVisibleSessionsChange = useCallback((ids: string[]) => {
    // The work tree stays mounted in chat mode. Its asynchronous preview loads
    // must update only the work selection scope, never the chat scope.
    workVisibleSessionIdsRef.current = ids;
  }, []);

  const handleDismissSearch = useCallback(() => {
    setSearchActive(false);
  }, []);

  const handleCreateScheduledTask = useCallback(
    (workspace: WorkspaceSidebarNode) => {
      requestScheduledTaskCreate({ workspaceId: workspace.id });
      onShowScheduledTasks();
    },
    [onShowScheduledTasks],
  );

  const handleSelectAll = useCallback(() => {
    setSelectedIds(prev => toggleVisibleBatchSelection(prev, workVisibleSessionIdsRef.current));
  }, []);

  const handleBatchDeleteClick = useCallback(() => {
    if (selectedIds.size === 0) return;
    setShowBatchDeleteConfirm(true);
  }, [selectedIds.size]);

  const handleBatchDelete = useCallback(async () => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    const deleted = await coworkService.deleteSessions(ids);
    if (!deleted) return;
    setRecentlyDeletedSessionIds(ids);
    handleExitBatchMode();
  }, [selectedIds, handleExitBatchMode]);

  const handleResizeStart = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (isCollapsed) return;
      event.preventDefault();
      isResizingRef.current = true;
      setIsResizing(true);
      resizeStartXRef.current = event.clientX;
      resizeStartWidthRef.current = sidebarWidth;
      pendingResizeWidthRef.current = sidebarWidth;
      document.body.classList.add('select-none');

      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (!isResizingRef.current) return;
        const nextWidth = resizeStartWidthRef.current + moveEvent.clientX - resizeStartXRef.current;
        if (nextWidth < MIN_SIDEBAR_WIDTH) {
          isResizingRef.current = false;
          setIsResizing(false);
          document.body.classList.remove('select-none');
          document.removeEventListener('mousemove', handleMouseMove);
          document.removeEventListener('mouseup', handleMouseUp);
          onToggleCollapse();
          return;
        }
        pendingResizeWidthRef.current = Math.min(MAX_SIDEBAR_WIDTH, nextWidth);
        if (resizeRafRef.current !== null) return;
        resizeRafRef.current = requestAnimationFrame(() => {
          resizeRafRef.current = null;
          if (isResizingRef.current) setSidebarWidth(pendingResizeWidthRef.current);
        });
      };

      const handleMouseUp = () => {
        if (resizeRafRef.current !== null) {
          cancelAnimationFrame(resizeRafRef.current);
          resizeRafRef.current = null;
        }
        setSidebarWidth(pendingResizeWidthRef.current);
        isResizingRef.current = false;
        setIsResizing(false);
        document.body.classList.remove('select-none');
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    },
    [isCollapsed, onToggleCollapse, sidebarWidth],
  );

  useEffect(() => {
    return () => {
      if (resizeRafRef.current !== null) cancelAnimationFrame(resizeRafRef.current);
      document.body.classList.remove('select-none');
    };
  }, []);

  useEffect(() => {
    const element = agentScrollContainerRef.current;
    if (!element) return;

    updateAgentScrollEdges(element);

    const resizeObserver = new ResizeObserver(() => updateAgentScrollEdges(element));
    resizeObserver.observe(element);
    if (element.firstElementChild) {
      resizeObserver.observe(element.firstElementChild);
    }

    return () => {
      resizeObserver.disconnect();
    };
  }, [updateAgentScrollEdges]);

  return (
    <MotionConfig reducedMotion="user">
      <aside
        className="theme-shell-sidebar relative shrink-0 overflow-hidden"
        data-active-view={activeView}
        style={{ width: isCollapsed ? 0 : sidebarWidth }}
      >
        <div
          inert={isCollapsed}
          className={`flex h-full flex-col transition-opacity ease-out ${
            isCollapsed ? 'pointer-events-none opacity-0' : 'opacity-100'
          }`}
          style={{
            width: sidebarWidth,
            transitionDuration: `${SIDEBAR_COLLAPSE_TRANSITION_MS}ms`,
          }}
        >
          <div className="shrink-0">
            <div className="theme-sidebar-header draggable sidebar-header-drag mx-2 mt-2 flex items-center justify-between">
              <div
                className={cn('theme-shell-brand flex items-center gap-2', isMac && 'pl-[68px]')}
              >
                <img
                  src={`${branding.appId}-logo-light.svg`}
                  alt={usesStandaloneMark ? '' : branding.shortName}
                  className="theme-shell-brand-mark logo-light w-auto select-none"
                />
                <img
                  src={`${branding.appId}-logo-dark.svg`}
                  alt={usesStandaloneMark ? '' : branding.shortName}
                  className="theme-shell-brand-mark logo-dark w-auto select-none"
                />
                {usesStandaloneMark ? <span>{branding.shortName}</span> : null}
              </div>
              <ShellIconButton
                onClick={onToggleCollapse}
                label={i18nService.t(isCollapsed ? 'expand' : 'collapse')}
              >
                <PanelLeftClose className="size-4" strokeWidth={1.75} aria-hidden="true" />
              </ShellIconButton>
            </div>
            <SidebarNavigationControls
              activeView={activeView}
              onNewChat={onNewChat}
              onShowExpert={onShowExpert}
              onShowLocalInference={onShowLocalInference}
              onShowScheduledTasks={onShowScheduledTasks}
              onSearch={() => setSearchActive(true)}
              searchLabel={i18nService.t('search')}
              managedModelsOnly={managedModelsOnly}
              inferenceEdition={inferenceEdition}
              onPrefetchView={onPrefetchView}
            />
          </div>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={agentScrollContainerRef}
              className="theme-sidebar-scroll scrollbar-hidden min-h-0 flex-1 overflow-y-auto"
              onScroll={handleAgentScroll}
            >
              <MyAgentSidebarTree
                isBatchMode={isBatchMode}
                selectedIds={selectedIds}
                recentlyDeletedSessionIds={recentlyDeletedSessionIds}
                onShowCowork={onShowCowork}
                onToggleSelection={handleToggleSelection}
                onEnterBatchMode={handleEnterBatchMode}
                onVisibleSessionsChange={handleVisibleSessionsChange}
                onDismissSearch={handleDismissSearch}
                onCreateScheduledTask={handleCreateScheduledTask}
                workMode={WorkMode.Work}
              />
            </div>
            <div
              className={cn(
                'theme-sidebar-fade theme-sidebar-fade-top pointer-events-none absolute inset-x-0 top-8 z-10',
                agentScrollEdges.top ? 'opacity-100' : 'opacity-0',
              )}
            />
            <div
              className={`theme-sidebar-fade theme-sidebar-fade-bottom pointer-events-none absolute inset-x-0 bottom-0 z-10 ${
                agentScrollEdges.bottom ? 'opacity-100' : 'opacity-0'
              }`}
            />
          </div>
          {!isCollapsed && (
            <div
              className="theme-sidebar-resize non-draggable absolute top-0 right-0 h-full w-1 cursor-col-resize"
              data-resizing={isResizing || undefined}
              onMouseDown={handleResizeStart}
            />
          )}
          {isBatchMode ? (
            <div className="theme-sidebar-footer">
              <div className="flex items-center justify-between gap-2 px-2.5 py-0.5">
                <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground select-none">
                  <BatchSelectionCheckbox
                    checked={
                      visibleSessionIds.length > 0 &&
                      visibleSessionIds.every(id => selectedIds.has(id))
                    }
                    onToggleSelection={handleSelectAll}
                  />
                  <span>{i18nService.t('batchSelectAll')}</span>
                </label>
                <div className="flex items-center gap-1.5">
                  <Button type="button" variant="ghost" size="sm" onClick={handleExitBatchMode}>
                    {i18nService.t('batchCancel')}
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={handleBatchDeleteClick}
                    disabled={selectedIds.size === 0}
                  >
                    {selectedIds.size > 0
                      ? `${i18nService.t('batchDelete')} (${selectedIds.size})`
                      : i18nService.t('batchDelete')}
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="theme-sidebar-footer space-y-1">
              {updateEntry}
              {showGitHubStarEntry && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    void openGitHubRepository();
                  }}
                  className="theme-action-row w-full justify-start gap-2.5"
                >
                  <Star
                    data-icon="inline-start"
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span className="truncate">{i18nService.t('githubStarSidebarEntry')}</span>
                </Button>
              )}
              {!hideLogin ? (
                <LoginButton
                  settingsActive={activeView === 'settings'}
                  onShowSettings={() => {
                    onPrefetchView?.('settings');
                    onShowSettings();
                  }}
                />
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    onPrefetchView?.('settings');
                    onShowSettings();
                  }}
                  data-active={activeView === 'settings' || undefined}
                  aria-current={activeView === 'settings' ? 'page' : undefined}
                  className="theme-action-row w-full justify-start gap-2.5"
                >
                  <Settings
                    data-icon="inline-start"
                    className="size-4"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>{i18nService.t('settings')}</span>
                </Button>
              )}
            </div>
          )}
          <DestructiveConfirmDialog
            open={showBatchDeleteConfirm}
            title={i18nService.t('batchDeleteConfirmTitle')}
            description={i18nService
              .t('batchDeleteConfirmMessage')
              .replace('{count}', String(selectedIds.size))}
            cancelLabel={i18nService.t('cancel')}
            confirmLabel={`${i18nService.t('batchDelete')} (${selectedIds.size})`}
            onCancel={() => setShowBatchDeleteConfirm(false)}
            onConfirm={handleBatchDelete}
          />
        </div>
      </aside>
      <CoworkSearchModal
        isOpen={searchActive}
        onClose={() => setSearchActive(false)}
        sessions={sessions}
        currentSessionId={currentSessionId}
        onSelectSession={handleSelectSession}
        workMode={WorkMode.Work}
        onNewChat={() => {
          void workspaceService.clearWorkspaceSelection();
          onNewChat();
        }}
      />
    </MotionConfig>
  );
};

export default Sidebar;
