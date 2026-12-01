import {
  Box,
  File,
  FileCode2,
  FileQuestion,
  FileSpreadsheet,
  FileText,
  GitBranch,
  Globe,
  Image,
  Palette,
  type LucideIcon,
} from 'lucide-react';

import type { ArtifactType } from '@/types/artifact';

export interface ArtifactTypeMeta {
  icon: LucideIcon;
  labelKey: string;
}

export const ARTIFACT_TYPE_META: Record<ArtifactType, ArtifactTypeMeta> = {
  html: { icon: Globe, labelKey: 'artifactTypeHtml' },
  svg: { icon: Palette, labelKey: 'artifactTypeSvg' },
  image: { icon: Image, labelKey: 'artifactTypeImage' },
  mermaid: { icon: GitBranch, labelKey: 'artifactTypeMermaid' },
  code: { icon: FileCode2, labelKey: 'artifactCode' },
  markdown: { icon: FileText, labelKey: 'artifactTypeMarkdown' },
  text: { icon: File, labelKey: 'artifactTypeText' },
  document: { icon: FileSpreadsheet, labelKey: 'artifactTypeDocument' },
  model: { icon: Box, labelKey: 'artifactTypeModel' },
  unsupported: { icon: FileQuestion, labelKey: 'artifactTypeUnsupported' },
};

export function getArtifactTypeMeta(type: ArtifactType): ArtifactTypeMeta {
  return ARTIFACT_TYPE_META[type] ?? ARTIFACT_TYPE_META.text;
}
