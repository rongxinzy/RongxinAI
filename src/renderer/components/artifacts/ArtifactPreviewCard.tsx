import { Attachment, Attachments } from '@shared/components/ai-elements/attachments';
import { Button } from '@shared/components/ui/button';
import { Spinner } from '@shared/components/ui/spinner';
import { resolveArtifactPath } from '@shared/cowork/artifactPath';
import { cn } from '@shared/lib/utils';
import { FolderOpen } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import {
  ArtifactFileAvailability,
  probeArtifactFileAvailability,
} from '@/services/artifactAvailability';
import { i18nService } from '@/services/i18n';
import { showAppErrorToast } from '@/services/toastNotification';
import { selectCurrentSession } from '@/store/selectors/coworkSelectors';
import {
  closePanel,
  selectArtifact,
  selectIsPanelOpen,
  selectSelectedArtifact,
} from '@/store/slices/artifactSlice';
import type { Artifact } from '@/types/artifact';

import { getArtifactTypeMeta } from './artifactTypeMeta';

const t = (key: string) => i18nService.t(key);

interface ArtifactPreviewCardProps {
  artifact: Artifact;
  disabled?: boolean;
}

const ArtifactPreviewCard: React.FC<ArtifactPreviewCardProps> = ({
  artifact,
  disabled = false,
}) => {
  const dispatch = useDispatch();
  const isPanelOpen = useSelector(selectIsPanelOpen);
  const selectedArtifact = useSelector(selectSelectedArtifact);
  const currentSession = useSelector(selectCurrentSession);
  const cwd = currentSession?.id === artifact.sessionId ? currentSession.cwd : undefined;
  const [checking, setChecking] = useState(false);
  const busy = checking;

  // An availability answer belongs to one card identity inside one session. Any
  // change to that identity — or unmounting the card — invalidates the pending
  // probe, so a late answer cannot select an artifact the user has already left.
  const probeGenerationRef = useRef(0);
  useEffect(() => {
    probeGenerationRef.current += 1;
  }, [artifact.id, artifact.filePath, artifact.sessionId, currentSession?.id]);
  useEffect(
    () => () => {
      probeGenerationRef.current += 1;
    },
    [],
  );

  // 2026/09/20 lixiang  右侧预览面板 toggle：同文件已打开则关闭，否则打开/切换（issue #805）
  const handleOpenPreview = async () => {
    if (disabled || busy) return;
    if (isPanelOpen && selectedArtifact?.id === artifact.id) {
      dispatch(closePanel());
      return;
    }
    probeGenerationRef.current += 1;
    const probeGeneration = probeGenerationRef.current;
    setChecking(true);
    try {
      const state = await probeArtifactFileAvailability(artifact, cwd);
      if (probeGeneration !== probeGenerationRef.current) return;
      if (state === ArtifactFileAvailability.Missing) {
        showAppErrorToast(t('fileNotFound'));
        return;
      }
      dispatch(selectArtifact(artifact.id));
    } finally {
      setChecking(false);
    }
  };

  // The folder action is a sibling button so keyboard navigation has no nested controls.
  const handleOpenLocalFolder = async (event: React.MouseEvent | React.KeyboardEvent) => {
    const path = artifact.filePath?.trim();
    if (!path) return;
    event.preventDefault();
    event.stopPropagation();
    probeGenerationRef.current += 1;
    const probeGeneration = probeGenerationRef.current;
    try {
      const state = await probeArtifactFileAvailability(artifact, cwd);
      if (probeGeneration !== probeGenerationRef.current) return;
      if (state === ArtifactFileAvailability.Missing) {
        showAppErrorToast(t('fileNotFound'));
        return;
      }
      const result = await window.electron.shell.showItemInFolder(resolveArtifactPath(path, cwd));
      if (!result?.success) {
        console.error('[Artifact] Failed to show item in folder:', path, result?.error);
      }
    } catch (error) {
      console.error('[Artifact] Failed to show item in folder:', path, error);
    }
  };

  const title = artifact.fileName || artifact.title;
  const localPath = artifact.filePath?.trim() || '';
  const isSelected = isPanelOpen && selectedArtifact?.id === artifact.id;
  const { icon: TypeIcon, labelKey } = getArtifactTypeMeta(artifact.type);
  const typeLabel = t(labelKey);

  return (
    <Attachments variant="inline" className="max-w-full">
      <Attachment
        data-active={isSelected ? 'true' : undefined}
        className={cn(
          'h-auto min-h-13 max-w-full gap-2.5 rounded-xl border px-3 py-2 transition-colors duration-120',
          isSelected
            ? 'bg-sidebar-accent border-input text-foreground'
            : 'bg-card border-border hover:bg-accent hover:border-input',
        )}
        data={{
          type: 'source-document',
          id: artifact.id,
          sourceId: artifact.id,
          title,
          filename: title,
          mediaType: 'application/octet-stream',
        }}
      >
        <button
          type="button"
          disabled={disabled || busy}
          onClick={handleOpenPreview}
          aria-busy={busy}
          aria-pressed={isSelected}
          aria-label={`${title} ${t(isSelected ? 'artifactViewing' : 'artifactOpen')}`}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
        >
          <span
            aria-hidden="true"
            className={cn(
              'flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors duration-120',
              isSelected
                ? 'bg-background/80 text-foreground'
                : 'bg-accent/60 text-muted-foreground',
            )}
          >
            {busy ? <Spinner aria-label={t('artifactOpen')} /> : <TypeIcon className="size-4" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-foreground">{title}</span>
            <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="truncate">{typeLabel}</span>
              {isSelected ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="shrink-0 font-medium text-foreground">
                    {t('artifactViewing')}
                  </span>
                </>
              ) : null}
            </span>
          </span>
        </button>
        {localPath && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={disabled || busy}
            onClick={handleOpenLocalFolder}
            className="theme-action-icon-muted shrink-0"
            title={t('artifactOpenFolder')}
            aria-label={t('artifactOpenFolder')}
          >
            <FolderOpen className="size-4" />
          </Button>
        )}
      </Attachment>
    </Attachments>
  );
};

export default ArtifactPreviewCard;
