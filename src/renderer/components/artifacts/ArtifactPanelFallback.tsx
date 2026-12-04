import { Skeleton } from '@shared/components/ui/skeleton';
import { cn } from '@shared/lib/utils';
import { useSelector } from 'react-redux';

import { ArtifactLayoutMode, selectPanelWidth } from '@/store/slices/artifactSlice';

import { clampArtifactPanelWidth } from './artifactPanelResize';

interface ArtifactPanelFallbackProps {
  layoutMode: ArtifactLayoutMode;
  minPanelWidth: number;
  maxPanelWidth: number;
}

/**
 * Suspense fallback for the lazily loaded artifact panel frame. Matches
 * the real frame's layout (workspace full-width, otherwise the clamped
 * stored width) so opening the panel does not snap the chat layout while
 * the chunk loads.
 */
export const ArtifactPanelFallback: React.FC<ArtifactPanelFallbackProps> = ({
  layoutMode,
  minPanelWidth,
  maxPanelWidth,
}) => {
  const storedWidth = useSelector(selectPanelWidth);
  const isWorkspace = layoutMode === ArtifactLayoutMode.Workspace;
  const width = isWorkspace
    ? '100%'
    : clampArtifactPanelWidth(storedWidth, minPanelWidth, maxPanelWidth);
  return (
    <Skeleton
      className={cn('h-full rounded-none', isWorkspace ? 'flex-1' : 'shrink-0')}
      style={{ width }}
    />
  );
};
