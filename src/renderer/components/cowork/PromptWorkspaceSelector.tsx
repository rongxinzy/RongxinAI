import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { Folder } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@shared/lib/utils';

import FolderSelectorPopover from './FolderSelectorPopover';
import { PromptSelectorButton } from './PromptSelectorButton';

type PromptWorkspaceSelectorProps = Omit<
  ComponentProps<typeof FolderSelectorPopover>,
  'children' | 'side' | 'align'
> & {
  label: string;
  compact: boolean;
  warning: boolean;
  disabled: boolean;
};

export function PromptWorkspaceSelector({
  label,
  compact,
  warning,
  disabled,
  ...popoverProps
}: PromptWorkspaceSelectorProps) {
  return (
    <Tooltip>
      <FolderSelectorPopover {...popoverProps} side="bottom" align="start">
        <TooltipTrigger
          render={
            <PromptSelectorButton
              label={label}
              icon={<Folder className="size-4" strokeWidth={1.75} />}
              compact={compact}
              disabled={disabled}
              aria-invalid={warning || undefined}
              className={cn(warning && 'theme-prompt-folder-warning')}
            />
          }
        />
      </FolderSelectorPopover>
      <TooltipContent>
        <span className="min-w-0 wrap-anywhere">{label}</span>
      </TooltipContent>
    </Tooltip>
  );
}
