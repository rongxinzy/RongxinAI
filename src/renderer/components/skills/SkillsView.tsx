import React from 'react';

import { i18nService } from '../../services/i18n';
import PageHeader from '../PageHeader';
import SkillsManager from './SkillsManager';

interface SkillsViewProps {
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  onCreateSkillByChat?: () => void;
  onTrySkill?: (skillId: string) => void;
  updateBadge?: React.ReactNode;
  readOnly?: boolean;
}

const SkillsView: React.FC<SkillsViewProps> = ({
  isSidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  onCreateSkillByChat,
  onTrySkill,
  updateBadge,
  readOnly,
}) => {
  return (
    <div data-page-canvas className="flex h-full flex-1 flex-col bg-background">
      <PageHeader
        title={i18nService.t('skills')}
        divider
        isSidebarCollapsed={isSidebarCollapsed}
        onToggleSidebar={onToggleSidebar}
        onNewChat={onNewChat}
        updateBadge={updateBadge}
      />

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <SkillsManager
          readOnly={readOnly}
          onCreateByChat={onCreateSkillByChat}
          onTrySkill={onTrySkill}
        />
      </div>
    </div>
  );
};

export default SkillsView;
