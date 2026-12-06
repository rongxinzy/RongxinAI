import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@shared/components/ui/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@shared/components/ui/tooltip';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import React from 'react';

import { CoworkPermissionMode } from '../../../shared/cowork/constants';
import { i18nService } from '../../services/i18n';
import { SelectorOptionContent } from './SelectorOptionContent';
import { PromptSelectorButton } from './PromptSelectorButton';

interface PermissionModeMenuProps {
  value: CoworkPermissionMode;
  onChange: (mode: CoworkPermissionMode) => void;
  disabled?: boolean;
  compact?: boolean;
}

const PERMISSION_MODE_LABEL_KEYS = {
  [CoworkPermissionMode.Ask]: 'permissionModeAsk',
  [CoworkPermissionMode.AllowAll]: 'permissionModeAllowAll',
} as const;

const PERMISSION_MODE_DESCRIPTION_KEYS = {
  [CoworkPermissionMode.Ask]: 'permissionModeAskDescription',
  [CoworkPermissionMode.AllowAll]: 'permissionModeAllowAllDescription',
} as const;

/**
 * Work-mode permission selector: 自动 vs 全部允许 (i18n permissionMode*).
 * Persisted via cowork config.
 */
const PermissionModeMenu: React.FC<PermissionModeMenuProps> = ({
  value,
  onChange,
  disabled = false,
  compact = false,
}) => {
  const TriggerIcon = value === CoworkPermissionMode.Ask ? ShieldCheck : ShieldAlert;
  const label = i18nService.t(PERMISSION_MODE_LABEL_KEYS[value]);
  const description = i18nService.t(PERMISSION_MODE_DESCRIPTION_KEYS[value]);

  return (
    <TooltipProvider delay={300}>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                nativeButton={true}
                disabled={disabled}
                render={
                  <PromptSelectorButton
                    disabled={disabled}
                    compact={compact}
                    label={label}
                    title={description}
                    className="shrink-0"
                    icon={<TriggerIcon className="size-4" />}
                  />
                }
              />
            }
          />
          <TooltipContent side="top">{description}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          side="bottom"
          align="start"
          sideOffset={4}
          className="theme-permission-menu w-56"
        >
          <DropdownMenuRadioGroup
            value={value}
            onValueChange={nextValue => onChange(nextValue as CoworkPermissionMode)}
            className="space-y-1"
          >
            {(
              [
                [CoworkPermissionMode.Ask, 'permissionModeAsk', 'permissionModeAskDescription'],
                [
                  CoworkPermissionMode.AllowAll,
                  'permissionModeAllowAll',
                  'permissionModeAllowAllDescription',
                ],
              ] as const
            ).map(([mode, labelKey, descriptionKey]) => (
              <DropdownMenuRadioItem
                key={mode}
                value={mode}
                className="theme-permission-option items-start"
              >
                <SelectorOptionContent
                  icon={
                    mode === CoworkPermissionMode.Ask ? (
                      <ShieldCheck className="size-4" />
                    ) : (
                      <ShieldAlert className="size-4" />
                    )
                  }
                  title={i18nService.t(labelKey)}
                  description={i18nService.t(descriptionKey)}
                />
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  );
};

export default PermissionModeMenu;
