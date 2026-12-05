import { Button } from '@shared/components/ui/button';
import { FluidTabs, FluidTabsSize } from '@shared/components/ui/fluid-tabs';
import { Tabs, TabsContent } from '@shared/components/ui/tabs';
import { cn } from '@shared/lib/utils';
import React, { useEffect, useState } from 'react';

import { i18nService } from '../../services/i18n';
import { ArtifactPanelAnimatedToggleIcon } from '../icons/ArtifactPanelAnimatedToggleIcon';
import PageHeader from '../PageHeader';
import {
  CoworkSessionView,
  isCoworkSessionView,
  type CoworkSessionView as CoworkSessionViewType,
} from './constants';
import { CoworkSessionTitleLoadingSkeleton } from './CoworkSessionLoadingState';

const WorkbenchTaskTrajectory = React.lazy(() =>
  import('./WorkbenchTaskTrajectory').then(module => ({
    default: module.WorkbenchTaskTrajectory,
  })),
);

interface CoworkSessionLayoutProps {
  mode?: 'home' | 'session';
  divider?: boolean;
  title: string;
  sessionId?: string;
  isSessionSwitching: boolean;
  isSidebarCollapsed?: boolean;
  isArtifactPanelOpen: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  onToggleArtifactPanel: () => void;
  updateBadge?: React.ReactNode;
  runIndicator?: React.ReactNode;
  children: React.ReactNode;
}

const panelTransitionClassName = cn(
  'absolute inset-0 flex min-h-0 flex-col overflow-hidden transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none',
  'data-starting-style:opacity-0 data-ending-style:opacity-0',
  'data-[activation-direction=right]:data-starting-style:translate-x-7',
  'data-[activation-direction=right]:data-ending-style:-translate-x-7',
  'data-[activation-direction=left]:data-starting-style:-translate-x-7',
  'data-[activation-direction=left]:data-ending-style:translate-x-7',
);

export function CoworkSessionLayout({
  mode = 'session',
  divider,
  title,
  sessionId,
  isSessionSwitching,
  isSidebarCollapsed,
  isArtifactPanelOpen,
  onToggleSidebar,
  onNewChat,
  onToggleArtifactPanel,
  updateBadge,
  runIndicator,
  children,
}: CoworkSessionLayoutProps) {
  const [activeView, setActiveView] = useState<CoworkSessionViewType>(
    CoworkSessionView.Conversation,
  );
  const isHome = mode === 'home';

  useEffect(() => {
    if (isHome && activeView !== CoworkSessionView.Conversation) {
      setActiveView(CoworkSessionView.Conversation);
    }
  }, [activeView, isHome]);

  const effectiveView = isHome ? CoworkSessionView.Conversation : activeView;
  const isConversationView = effectiveView === CoworkSessionView.Conversation;

  return (
    <Tabs
      value={effectiveView}
      onValueChange={value => {
        if (!isHome && isCoworkSessionView(value)) setActiveView(value);
      }}
      className="relative h-full min-h-0 flex-1 gap-0 overflow-hidden bg-background"
    >
      {/* 2026/09/18 lixiang  产物侧栏展开/收起还原到页头（窗口控件左侧） */}
      <PageHeader
        divider={divider ?? !isHome}
        overlay={isHome}
        title={!isHome && isSessionSwitching ? undefined : title}
        leftContent={
          !isHome && isSessionSwitching ? <CoworkSessionTitleLoadingSkeleton /> : undefined
        }
        isSidebarCollapsed={isSidebarCollapsed}
        onToggleSidebar={onToggleSidebar}
        onNewChat={onNewChat}
        updateBadge={updateBadge}
        actions={
          isHome ? undefined : (
            <div className="flex items-center gap-2">
              <FluidTabs
                aria-label={title || i18nService.t('coworkConversationTab')}
                size={FluidTabsSize.Small}
                value={effectiveView}
                disabled={isSessionSwitching}
                onValueChange={value => {
                  if (isCoworkSessionView(value)) setActiveView(value);
                }}
                items={[
                  {
                    value: CoworkSessionView.Conversation,
                    label: i18nService.t('coworkConversationTab'),
                  },
                  {
                    value: CoworkSessionView.Trace,
                    label: i18nService.t('coworkTraceTab'),
                  },
                ]}
              />
              {runIndicator}
              <Button
                variant="ghost"
                size="icon"
                onClick={onToggleArtifactPanel}
                aria-label={i18nService.t('artifactPanelToggle')}
                aria-hidden={!isConversationView}
                tabIndex={isConversationView ? 0 : -1}
                disabled={isSessionSwitching || !isConversationView}
                className={cn(!isConversationView && 'invisible')}
              >
                <ArtifactPanelAnimatedToggleIcon
                  open={!isSessionSwitching && isArtifactPanelOpen}
                />
              </Button>
            </div>
          )
        }
      />

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <TabsContent
          value={CoworkSessionView.Conversation}
          aria-label={i18nService.t('coworkConversationTab')}
          keepMounted
          className={panelTransitionClassName}
        >
          {children}
        </TabsContent>
        <TabsContent
          value={CoworkSessionView.Trace}
          aria-label={i18nService.t('coworkTraceTab')}
          keepMounted
          className={panelTransitionClassName}
        >
          {isHome ? null : (
            <React.Suspense fallback={null}>
              <WorkbenchTaskTrajectory
                sessionId={sessionId}
                active={effectiveView === CoworkSessionView.Trace}
                loadingOverride={isSessionSwitching}
                onBackToConversation={() => setActiveView(CoworkSessionView.Conversation)}
              />
            </React.Suspense>
          )}
        </TabsContent>
      </div>
    </Tabs>
  );
}
