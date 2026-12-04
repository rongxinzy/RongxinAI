import { Button } from '@shared/components/ui/button';
import {
  ChartColumn,
  FileText,
  Globe,
  GraduationCap,
  Presentation,
  Smartphone,
  Telescope,
  type LucideIcon,
} from 'lucide-react';
import React from 'react';

import type { LocalizedQuickAction } from '../../types/quickAction';

interface QuickActionBarProps {
  actions: LocalizedQuickAction[];
  onActionSelect: (actionId: string) => void;
}

// 图标映射
const iconMap: Record<string, LucideIcon> = {
  Presentation,
  Globe,
  Smartphone,
  ChartColumn,
  GraduationCap,
  Telescope,
  FileText,
};

const QuickActionBar: React.FC<QuickActionBarProps> = ({ actions, onActionSelect }) => {
  if (actions.length === 0) {
    return null;
  }

  return (
    // Balanced 2x3 / 3x2 grid aligned to the composer width so 6 actions never
    // wrap into a 5+1 lonely tail pill on wide screens.
    <div className="mx-auto w-full max-w-[44rem]">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        {actions.map(action => {
          const IconComponent = iconMap[action.icon];

          return (
            <Button
              key={action.id}
              type="button"
              variant="outline"
              onClick={() => onActionSelect(action.id)}
              className="theme-page-quick-action-bar-button-1 flex items-center justify-center whitespace-nowrap"
            >
              {IconComponent && <IconComponent className="size-4" strokeWidth={1.75} />}
              <span>{action.label}</span>
            </Button>
          );
        })}
      </div>
    </div>
  );
};

export default QuickActionBar;
