import type { ToolAnnotations, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';

import type { ArtifactRecorder } from './artifactRecorder';

const PiArtifactReportToolName = 'report_artifact';

const Parameters = Type.Object({
  path: Type.String({ description: 'Absolute or workspace-relative path of the generated file.' }),
  title: Type.Optional(Type.String({ description: 'Optional user-facing artifact title.' })),
  role: Type.Optional(
    Type.Union([Type.Literal('deliverable'), Type.Literal('intermediate')], {
      description: 'Defaults to deliverable for user-facing documents and visuals.',
    }),
  ),
});

const Output = Type.Object({
  path: Type.String(),
  type: Type.Optional(Type.String()),
  title: Type.Optional(Type.String()),
  role: Type.Optional(Type.String()),
  error: Type.Optional(Type.String()),
});
type Output = Static<typeof Output>;

type Result = {
  content: Array<{ type: 'text'; text: string }>;
  details: Output;
  structuredContent: Output;
  isError?: boolean;
};

const Annotations: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: false,
};

export interface PiArtifactReportToolOptions {
  getRecorder: () => ArtifactRecorder | null;
  getMessageId: (toolCallId: string) => string;
}

export function buildPiArtifactReportTool(
  options: PiArtifactReportToolOptions,
): ToolDefinition<typeof Parameters, Output> {
  return {
    name: PiArtifactReportToolName,
    label: 'Report Artifact',
    description:
      'Report an existing file generated or updated in this session as a user-visible artifact, especially outside the workspace where artifact_stage cannot be used. Prefer artifact_stage for workspace files. The file must exist and have a supported artifact extension.',
    promptSnippet:
      'Report generated file deliverables with report_artifact before the final response.',
    parameters: Parameters,
    outputSchema: Output,
    annotations: Annotations,
    execute: async (toolCallId, params): Promise<Result> => {
      const recorder = options.getRecorder();
      if (!recorder) {
        const details = { path: params.path, error: 'Artifact recording is unavailable.' };
        return {
          content: [{ type: 'text', text: details.error }],
          details,
          structuredContent: details,
          isError: true,
        };
      }
      try {
        const artifact = await recorder.reportFile({
          filePath: params.path,
          title: params.title,
          role: params.role,
          toolCallId,
          messageId: options.getMessageId(toolCallId),
        });
        const details = {
          path: artifact.filePath ?? params.path,
          type: artifact.type,
          title: artifact.title,
          role: artifact.role,
        };
        return {
          content: [{ type: 'text', text: `Artifact reported: ${details.path}` }],
          details,
          structuredContent: details,
        };
      } catch (error) {
        const details = {
          path: params.path,
          error: error instanceof Error ? error.message : String(error),
        };
        return {
          content: [{ type: 'text', text: details.error }],
          details,
          structuredContent: details,
          isError: true,
        };
      }
    },
  };
}
