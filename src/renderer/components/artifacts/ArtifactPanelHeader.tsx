import { Button } from '@shared/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/components/ui/dropdown-menu';
import { FluidTabs } from '@shared/components/ui/fluid-tabs';
import { cn } from '@shared/lib/utils';
import {
  ArrowLeft,
  Check,
  Copy,
  Expand,
  ExternalLink,
  Files,
  Folder,
  Globe,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  RefreshCw,
  Shrink,
  X,
} from 'lucide-react';
import React from 'react';

import { i18nService } from '@/services/i18n';
import { ArtifactLayoutMode, type ArtifactActiveTab } from '@/store/slices/artifactSlice';
import type { Artifact, ArtifactType } from '@/types/artifact';

import { getArtifactTypeMeta } from './artifactTypeMeta';

const t = (key: string) => i18nService.t(key);

const BROWSER_OPENABLE_TYPES = new Set<ArtifactType>(['html', 'svg', 'mermaid']);

interface ArtifactPanelHeaderProps {
  artifact: Artifact;
  availableTabs: ArtifactActiveTab[];
  displayedTab: ArtifactActiveTab;
  hasLocalFilePreview: boolean;
  layoutMode: ArtifactLayoutMode;
  isFullscreen: boolean;
  isMacTopLevel: boolean;
  showFileList: boolean;
  copied: boolean;
  toggleBtnRef: React.RefObject<HTMLButtonElement | null>;
  onBackToFiles: () => void;
  onChangeTab: (tab: ArtifactActiveTab) => void;
  onToggleWorkspace: () => void;
  onRefresh: () => void;
  onCopy: () => void;
  onOpenInBrowser: () => void;
  onOpenWithApp: () => void;
  onRevealInFolder: () => void;
  onToggleFullscreen: () => void;
  onToggleFileList: () => void;
  onClose: () => void;
}

export const ArtifactPanelHeader: React.FC<ArtifactPanelHeaderProps> = ({
  artifact,
  availableTabs,
  displayedTab,
  hasLocalFilePreview,
  layoutMode,
  isFullscreen,
  isMacTopLevel,
  showFileList,
  copied,
  toggleBtnRef,
  onBackToFiles,
  onChangeTab,
  onToggleWorkspace,
  onRefresh,
  onCopy,
  onOpenInBrowser,
  onOpenWithApp,
  onRevealInFolder,
  onToggleFullscreen,
  onToggleFileList,
  onClose,
}) => {
  const { icon: TypeIcon } = getArtifactTypeMeta(artifact.type);
  const [actionsOpen, setActionsOpen] = React.useState(false);
  const title = artifact.fileName || artifact.title;
  const canCopy = Boolean(artifact.content) && artifact.type !== 'unsupported';
  const showSegmentedTabs = availableTabs.length > 1;
  const isWorkspace = layoutMode === ArtifactLayoutMode.Workspace;
  const fullscreenContainer =
    isFullscreen && document.fullscreenElement instanceof HTMLElement
      ? document.fullscreenElement
      : undefined;
  React.useEffect(() => {
    setActionsOpen(false);
  }, [isFullscreen]);

  return (
    <div
      className={cn(
        'h-12 flex items-center gap-2 border-b border-border bg-background shrink-0',
        isMacTopLevel ? 'pl-20 pr-3' : 'px-3',
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <Button
          variant="ghost"
          size="icon"
          onClick={onBackToFiles}
          className="theme-action-icon-muted shrink-0"
          title={t('back')}
          aria-label={t('back')}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <TypeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span
          className="truncate text-sm font-medium text-foreground"
          title={artifact.filePath || title}
        >
          {title}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {showSegmentedTabs ? (
          <>
            <FluidTabs<ArtifactActiveTab>
              aria-label={t('artifactViewMode')}
              value={displayedTab}
              onValueChange={onChangeTab}
              items={availableTabs.map(value => ({
                value,
                label: t(value === 'preview' ? 'artifactPreview' : 'artifactCode'),
              }))}
            />
            <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-border" />
          </>
        ) : null}

        {canCopy && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onCopy}
            className="theme-action-icon-muted"
            title={t('artifactCopyCode')}
            aria-label={t('artifactCopyCode')}
          >
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          </Button>
        )}

        <Button
          ref={toggleBtnRef}
          variant="ghost"
          size="icon"
          onClick={onToggleFileList}
          aria-pressed={showFileList}
          data-active={showFileList ? 'true' : undefined}
          className="theme-action-icon-muted"
          title={t('artifactFileList')}
          aria-label={t('artifactFileList')}
        >
          <Files className="size-4" />
        </Button>

        <DropdownMenu open={actionsOpen} onOpenChange={setActionsOpen}>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                className="theme-action-icon-muted"
                title={t('coworkSessionActions')}
                aria-label={t('coworkSessionActions')}
              >
                <MoreHorizontal className="size-4" />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="min-w-44" container={fullscreenContainer}>
            {artifact.filePath && artifact.type !== 'unsupported' && (
              <DropdownMenuItem onClick={onRefresh}>
                <RefreshCw className="size-4" />
                <span>{t('artifactRefresh')}</span>
              </DropdownMenuItem>
            )}
            {hasLocalFilePreview && BROWSER_OPENABLE_TYPES.has(artifact.type) && (
              <DropdownMenuItem onClick={onOpenInBrowser}>
                <Globe className="size-4" />
                <span>{t('artifactOpenInBrowser')}</span>
              </DropdownMenuItem>
            )}
            {hasLocalFilePreview && !BROWSER_OPENABLE_TYPES.has(artifact.type) && (
              <DropdownMenuItem onClick={onOpenWithApp}>
                <ExternalLink className="size-4" />
                <span>{t('artifactOpenWithApp')}</span>
              </DropdownMenuItem>
            )}
            {artifact.filePath && (
              <DropdownMenuItem onClick={onRevealInFolder}>
                <Folder className="size-4" />
                <span>{t('artifactOpenFolder')}</span>
              </DropdownMenuItem>
            )}
            {(artifact.filePath || hasLocalFilePreview) && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={onToggleWorkspace}>
              {isWorkspace ? <Shrink className="size-4" /> : <Expand className="size-4" />}
              <span>{t(isWorkspace ? 'artifactExitFullWindow' : 'artifactEnterFullWindow')}</span>
            </DropdownMenuItem>
            {document.fullscreenEnabled && (
              <DropdownMenuItem
                onClick={() => {
                  setActionsOpen(false);
                  onToggleFullscreen();
                }}
              >
                {isFullscreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
                <span>
                  {t(isFullscreen ? 'artifactExitFullscreen' : 'artifactEnterFullscreen')}
                </span>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />

        <Button
          variant="ghost"
          size="icon"
          onClick={onClose}
          className="theme-action-icon-muted"
          title={t('close')}
          aria-label={t('close')}
        >
          <X className="size-4" />
        </Button>
      </div>
    </div>
  );
};
