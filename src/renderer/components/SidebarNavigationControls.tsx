import { useSelector } from 'react-redux';

import { i18nService } from '../services/i18n';
import { workspaceService } from '../services/workspace';
import { shouldShowLocalInferenceNavigation } from '../services/managedModelUiPolicy';
import type { RootState } from '../store';
import { selectHasActiveActivityRun } from '../store/selectors/activitySelectors';
import type { PrefetchableFeatureView } from './featureViewPrefetch';
import { SidebarNavigationView, type SidebarNavigationEntry } from './shell/SidebarNavigationView';

export type SidebarActiveView =
  | 'cowork'
  | 'settings'
  | 'skills'
  | 'scheduledTasks'
  | 'activity'
  | 'mcp'
  | 'localInference'
  | 'expert';

interface SidebarNavigationControlsProps {
  activeView: SidebarActiveView;
  onNewChat: () => void;
  onShowExpert: () => void;
  onShowLocalInference: () => void;
  onShowScheduledTasks: () => void;
  onShowActivity: () => void;
  onSearch?: () => void;
  searchLabel?: string;
  managedModelsOnly?: boolean;
  inferenceEdition?: import('../../shared/inferenceEdition').InferenceEdition;
  /** Warms the lazily loaded chunk for a view on hover/focus intent. */
  onPrefetchView?: (view: PrefetchableFeatureView) => void;
}

export const SidebarNavigationControls = ({
  activeView,
  onNewChat,
  onShowExpert,
  onShowLocalInference,
  onShowScheduledTasks,
  onShowActivity,
  onSearch,
  searchLabel,
  managedModelsOnly = false,
  inferenceEdition,
  onPrefetchView,
}: SidebarNavigationControlsProps) => {
  const hasActiveActivityRun = useSelector((state: RootState) => selectHasActiveActivityRun(state));
  const handleNewConversation = () => {
    void workspaceService.clearWorkspaceSelection();
    onNewChat();
  };
  const entries: SidebarNavigationEntry[] = [];
  const addView = (
    id: SidebarNavigationEntry['icon'] & SidebarActiveView,
    label: string,
    onClick: () => void,
    prefetch?: PrefetchableFeatureView,
  ) => {
    entries.push({
      id,
      icon: id,
      label,
      onClick,
      active: activeView === id,
      currentPage: activeView === id,
      onIntent: prefetch ? () => onPrefetchView?.(prefetch) : undefined,
      ...(id === 'activity'
        ? { running: hasActiveActivityRun, testId: 'sidebar-view-activity' }
        : {}),
    });
  };
  if (shouldShowLocalInferenceNavigation(false, managedModelsOnly, inferenceEdition)) {
    addView(
      'localInference',
      i18nService.t('localInferenceTitle'),
      onShowLocalInference,
      'localInference',
    );
  }
  addView(
    'scheduledTasks',
    i18nService.t('scheduledTasks'),
    onShowScheduledTasks,
    'scheduledTasks',
  );
  addView('activity', i18nService.t('activityTitle'), onShowActivity, 'activity');
  addView('expert', i18nService.t('expert'), onShowExpert, 'expert');
  return (
    <SidebarNavigationView
      newConversation={{
        id: 'conversation',
        icon: 'conversation',
        label: i18nService.t('newTask'),
        active: activeView === 'cowork',
        onClick: handleNewConversation,
        testId: 'sidebar-new-conversation',
      }}
      entries={entries}
      search={
        onSearch ? { label: searchLabel ?? i18nService.t('search'), onClick: onSearch } : undefined
      }
    />
  );
};
