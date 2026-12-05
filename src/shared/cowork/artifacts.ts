export type CoworkArtifactType =
  | 'html'
  | 'svg'
  | 'image'
  | 'mermaid'
  | 'code'
  | 'markdown'
  | 'text'
  | 'document'
  | 'model'
  | 'unsupported';

export const CoworkArtifactSource = {
  CodeBlock: 'codeblock',
  Tool: 'tool',
} as const;

export type CoworkArtifactSource = (typeof CoworkArtifactSource)[keyof typeof CoworkArtifactSource];

export const CoworkArtifactRole = {
  Intermediate: 'intermediate',
  Deliverable: 'deliverable',
} as const;

export type CoworkArtifactRole = (typeof CoworkArtifactRole)[keyof typeof CoworkArtifactRole];

export const ArtifactStageAction = {
  Present: 'present',
  Add: 'add',
  Remove: 'remove',
  Collapse: 'collapse',
} as const;

export type ArtifactStageAction = (typeof ArtifactStageAction)[keyof typeof ArtifactStageAction];

export type ArtifactStageEvent =
  | {
      scopeId: string;
      action: typeof ArtifactStageAction.Present;
      activePath?: string;
      activeArtifactId?: string;
    }
  | {
      scopeId: string;
      action: typeof ArtifactStageAction.Remove;
      filePaths: string[];
    }
  | {
      scopeId: string;
      action: typeof ArtifactStageAction.Collapse;
    };

export interface CoworkPersistedArtifact {
  id: string;
  messageId: string;
  /** Producing tool call, when known — anchors the preview card. */
  toolCallId?: string | null;
  /** Workbench run that produced the artifact, when known. */
  runId?: string | null;
  type: CoworkArtifactType;
  title: string;
  content: string;
  language?: string;
  fileName?: string;
  filePath?: string;
  source: CoworkArtifactSource;
  role: CoworkArtifactRole;
  declared: boolean;
  createdAt: number;
  /** SHA-256 hex digest of file content at staging time, when computed. */
  contentSha256?: string;
  /** Previous artifact id when re-staged at the same path or title. */
  parentArtifactId?: string;
}
