import { Button } from '@shared/components/ui/button';
import { cn } from '@shared/lib/utils';
import { Target, X } from 'lucide-react';
import React from 'react';

import { i18nService } from '../../../services/i18n';

const GoalModeChip: React.FC<{ onRemove: () => void; compact?: boolean }> = ({
  onRemove,
  compact = false,
}) => (
  <span
    className={cn(
      'group/chip inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-foreground transition-colors duration-120 hover:bg-accent',
      compact && 'px-1',
    )}
    title={i18nService.t('goalMode')}
  >
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      onClick={onRemove}
      aria-label={i18nService.t('clearGoalMode')}
      title={i18nService.t('clearGoalMode')}
      className="theme-page-cowork-prompt-input-button-1 group/goal relative ml-0.5"
    >
      <Target
        className="size-4 text-muted-foreground transition-[color,opacity] duration-120 group-hover/chip:text-foreground group-hover/goal:opacity-0"
        strokeWidth={1.75}
      />
      <X
        className="absolute size-4 text-foreground opacity-0 transition-opacity duration-120 group-hover/goal:opacity-100"
        strokeWidth={1.75}
      />
    </Button>
    {!compact && <span className="max-w-24 truncate">{i18nService.t('goalMode')}</span>}
  </span>
);

export default GoalModeChip;
