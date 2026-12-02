import { Button } from '@shared/components/ui/button';
import React from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { i18nService } from '@/services/i18n';
import { selectArtifact, selectSelectedArtifact } from '@/store/slices/artifactSlice';
import type { Artifact } from '@/types/artifact';

import { getArtifactTypeMeta } from './artifactTypeMeta';

interface ArtifactBadgeProps {
  artifact: Artifact;
}

const ArtifactBadge: React.FC<ArtifactBadgeProps> = ({ artifact }) => {
  const dispatch = useDispatch();
  const selected = useSelector(selectSelectedArtifact);
  const isSelected = selected?.id === artifact.id;
  const { icon: TypeIcon } = getArtifactTypeMeta(artifact.type);

  const handleClick = () => {
    dispatch(selectArtifact(artifact.id));
  };

  return (
    <Button
      variant="outline"
      onClick={handleClick}
      aria-label={`${artifact.title} ${i18nService.t('artifactView')}`}
      aria-pressed={isSelected}
      className={`theme-page-artifact-badge-button-variant-3 inline-flex items-center cursor-pointer ${
        isSelected
          ? 'theme-page-artifact-badge-button-variant-1'
          : 'theme-page-artifact-badge-button-variant-2'
      }`}
    >
      <TypeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="max-w-[200px] truncate">{artifact.title}</span>
    </Button>
  );
};

export default ArtifactBadge;
