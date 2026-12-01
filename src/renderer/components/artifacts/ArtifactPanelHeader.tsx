import { Button } from '@shared/components/ui/button';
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
  const title = artifact.fileName || artifact.title;
  const canCopy = Boolean(artifact.content) && artifact.type !== 'unsupported';
  const showSegmentedTabs = availableTabs.length > 1;
  const isWorkspace = layoutMode === ArtifactLayoutMode.Workspace;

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

        {artifact.filePath && artifact.type !== 'unsupported' && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onRefresh}
            className="theme-action-icon-muted"
            title={t('artifactRefresh')}
            aria-label={t('artifactRefresh')}
          >
            <RefreshCw className="size-4" />
          </Button>
        )}

        {hasLocalFilePreview && BROWSER_OPENABLE_TYPES.has(artifact.type) && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onOpenInBrowser}
            className="theme-action-icon-muted"
            title={t('artifactOpenInBrowser')}
            aria-label={t('artifactOpenInBrowser')}
          >
            <Globe className="size-4" />
          </Button>
        )}

        {hasLocalFilePreview && !BROWSER_OPENABLE_TYPES.has(artifact.type) && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onOpenWithApp}
            className="theme-action-icon-muted"
            title={t('artifactOpenWithApp')}
            aria-label={t('artifactOpenWithApp')}
          >
            <ExternalLink className="size-4" />
          </Button>
        )}

        {artifact.filePath && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onRevealInFolder}
            className="theme-action-icon-muted"
            title={t('artifactOpenFolder')}
            aria-label={t('artifactOpenFolder')}
          >
            <Folder className="size-4" />
          </Button>
        )}

        <Button
          variant="ghost"
          size="icon"
          onClick={onToggleWorkspace}
          className="theme-action-icon-muted"
          title={t(isWorkspace ? 'artifactExitFullWindow' : 'artifactEnterFullWindow')}
          aria-label={t(isWorkspace ? 'artifactExitFullWindow' : 'artifactEnterFullWindow')}
        >
          {isWorkspace ? <Shrink className="size-4" /> : <Expand className="size-4" />}
        </Button>

        {document.fullscreenEnabled && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleFullscreen}
            className="theme-action-icon-muted"
            title={t(isFullscreen ? 'artifactExitFullscreen' : 'artifactEnterFullscreen')}
            aria-label={t(isFullscreen ? 'artifactExitFullscreen' : 'artifactEnterFullscreen')}
          >
            {isFullscreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </Button>
        )}

        <Button
          ref={toggleBtnRef}
          variant="ghost"
          size="icon"
          onClick={onToggleFileList}
          aria-pressed={showFileList}
          className={cn(
            'theme-action-icon-muted',
            showFileList && 'bg-sidebar-accent text-foreground',
          )}
          title={t('artifactFileList')}
          aria-label={t('artifactFileList')}
        >
          <Files className="size-4" />
        </Button>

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
