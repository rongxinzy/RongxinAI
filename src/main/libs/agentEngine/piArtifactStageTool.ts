import { realpath } from 'node:fs/promises';
import path from 'path';

import type { ToolAnnotations, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';

import { resolveCoworkArtifactType } from '../../../shared/cowork/artifactPreview';
import {
  ArtifactStageAction,
  CoworkArtifactRole,
  CoworkArtifactSource,
  type CoworkPersistedArtifact,
} from '../../../shared/cowork/artifacts';
import {
  getArtifactFileName,
  normalizeArtifactKeyPath,
  type ArtifactLedger,
} from '../../artifactLedger/artifactLedger';
import { publishArtifactStage, publishArtifactUpsert } from '../../artifactLedger/publisher';
import { resolveWorkspaceFile } from './workspaceFile';

export const PiArtifactStageToolName = 'artifact_stage';

const PiArtifactStagePromptGuidelines: readonly string[] = [
  'Optional `artifact_stage` controls user-facing deliverables in the right-hand stage. Only `add` or `present` final deliverables (not intermediate scripts, temp files, or JSON specs); use `remove` to drop mistaken entries without deleting files on disk, and `collapse` to fold the panel.',
  'For generated files outside the workspace, call `report_artifact` directly instead of `artifact_stage`; its path must be absolute.',
];

const PiArtifactStageAnnotations: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: false,
  idempotentHint: true,
};

const PiArtifactStageParameters = Type.Object({
  action: Type.Union(
    [
      Type.Literal(ArtifactStageAction.Present),
      Type.Literal(ArtifactStageAction.Add),
      Type.Literal(ArtifactStageAction.Remove),
      Type.Literal(ArtifactStageAction.Collapse),
    ],
    {
      description:
        'Stage action: "present" registers files and expands the artifact panel, "add" registers files without expanding, "remove" hides files from the stage only (never deletes from disk), "collapse" folds the panel.',
    },
  ),
  paths: Type.Optional(
    Type.Array(Type.String({ minLength: 1 }), {
      description: 'Workspace-relative or in-workspace file paths.',
    }),
  ),
  activePath: Type.Optional(
    Type.String({
      description: 'Optional workspace file path to focus when action is "present".',
    }),
  ),
  reason: Type.Optional(
    Type.String({
      description: 'Optional short reason for this stage update.',
    }),
  ),
});

type PiArtifactStageInput = Static<typeof PiArtifactStageParameters>;

export interface PiArtifactStageToolOptions {
  sessionId: string;
  workspaceRoot: string;
  ledger: ArtifactLedger;
  getExecutionIdentity?: (toolCallId: string) => {
    messageId: string;
    runId: string | null;
  };
  onDeclaredWork?: (filePath: string) => void;
}

type ArtifactStageToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  details: Record<string, unknown>;
  isError?: boolean;
};

function failure(message: string, details: Record<string, unknown> = {}): ArtifactStageToolResult {
  return {
    content: [{ type: 'text', text: message }],
    details: { ok: false, ...details },
    isError: true,
  };
}

function isOutside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative.split(path.sep)[0] === '..' || path.isAbsolute(relative);
}

/**
 * Validate a path for non-destructive stage removal: must stay inside
 * `workspaceRoot` (and if present on disk, its realpath must also stay inside),
 * but the file does not need to still exist on disk.
 */
async function resolveWorkspacePathForRemove(
  workspaceRoot: string,
  reference: string,
): Promise<string | null> {
  const trimmed = reference.trim();
  if (!trimmed) return null;
  const root = path.resolve(workspaceRoot);
  let resolvedRoot = root;
  try {
    resolvedRoot = await realpath(root);
  } catch {
    // Workspace root may not exist yet in unit tests; fall back to lexical root.
  }

  let candidate: string;
  if (path.isAbsolute(trimmed)) {
    const normalized = path.normalize(trimmed);
    if (!isOutside(resolvedRoot, normalized)) {
      candidate = normalized;
    } else if (!isOutside(root, normalized)) {
      candidate = path.resolve(resolvedRoot, path.relative(root, normalized));
    } else {
      return null;
    }
  } else {
    candidate = path.resolve(resolvedRoot, trimmed);
    if (isOutside(resolvedRoot, candidate)) return null;
  }

  try {
    const realTarget = await realpath(candidate);
    if (isOutside(resolvedRoot, realTarget)) return null;
    return realTarget;
  } catch {
    return candidate;
  }
}

export function buildPiArtifactStageTool(options: PiArtifactStageToolOptions): ToolDefinition {
  const { sessionId, workspaceRoot, ledger, getExecutionIdentity, onDeclaredWork } = options;

  const recordDeliverables = (
    toolCallId: string,
    filePaths: string[],
  ): CoworkPersistedArtifact[] => {
    const identity = getExecutionIdentity?.(toolCallId) ?? {
      messageId: toolCallId,
      runId: null,
    };
    const recorded: CoworkPersistedArtifact[] = [];
    const seen = new Set<string>();
    const now = Date.now();

    for (let index = 0; index < filePaths.length; index += 1) {
      const filePath = filePaths[index];
      const key = normalizeArtifactKeyPath(filePath);
      if (seen.has(key)) continue;
      seen.add(key);

      const artifact = ledger.recordFile(sessionId, {
        filePath,
        id: `artifact-stage-${toolCallId}-${index}`,
        messageId: identity.messageId,
        toolCallId,
        runId: identity.runId,
        type: resolveCoworkArtifactType(filePath) ?? 'unsupported',
        title: getArtifactFileName(filePath),
        content: '',
        source: CoworkArtifactSource.Tool,
        role: CoworkArtifactRole.Deliverable,
        declared: true,
        createdAt: now,
      });
      if (artifact) {
        onDeclaredWork?.(filePath);
        publishArtifactUpsert(sessionId, artifact);
        recorded.push(artifact);
      }
    }
    return recorded;
  };

  return {
    name: PiArtifactStageToolName,
    label: 'Artifact Stage',
    description:
      'Manage user-facing deliverables in the artifact stage panel: present (register and expand), add (register silently), remove (hide from stage only without deleting files on disk), or collapse.',
    parameters: PiArtifactStageParameters,
    annotations: PiArtifactStageAnnotations,
    promptGuidelines: [...PiArtifactStagePromptGuidelines],
    execute: async (toolCallId: string, rawParams: unknown): Promise<ArtifactStageToolResult> => {
      const params = (rawParams ?? {}) as Partial<PiArtifactStageInput>;
      const action = params.action;
      const rawPaths = Array.isArray(params.paths) ? params.paths : [];
      const rawActivePath = typeof params.activePath === 'string' ? params.activePath.trim() : '';

      switch (action) {
        case ArtifactStageAction.Add: {
          if (rawPaths.length === 0) {
            return failure('artifact_stage(action="add") requires a non-empty paths array.', {
              action,
            });
          }
          const resolvedPaths: string[] = [];
          const invalidPaths: string[] = [];
          for (const rawPath of rawPaths) {
            const resolved = await resolveWorkspaceFile(workspaceRoot, rawPath);
            if (!resolved) {
              invalidPaths.push(rawPath);
            } else {
              resolvedPaths.push(resolved.filePath);
            }
          }
          if (invalidPaths.length > 0) {
            return failure(
              `Invalid or missing workspace file path(s): ${invalidPaths.join(', ')}`,
              { action, invalidPaths },
            );
          }

          const recorded = recordDeliverables(toolCallId, resolvedPaths);
          return {
            content: [
              {
                type: 'text',
                text: `Added ${recorded.length} deliverable(s) to the artifact stage without expanding the panel.`,
              },
            ],
            details: {
              ok: true,
              action,
              paths: recorded.map(item => item.filePath).filter(Boolean),
            },
          };
        }

        case ArtifactStageAction.Present: {
          const allRawPaths = [...rawPaths];
          if (rawActivePath) allRawPaths.push(rawActivePath);

          if (allRawPaths.length === 0) {
            if (ledger.list(sessionId).length === 0) {
              return failure(
                'artifact_stage(action="present") requires at least one path when no deliverables are staged.',
                { action },
              );
            }
            publishArtifactStage({
              scopeId: sessionId,
              action: ArtifactStageAction.Present,
            });
            return {
              content: [{ type: 'text', text: 'Requested expanding the artifact stage.' }],
              details: { ok: true, action },
            };
          }

          const resolvedPaths: string[] = [];
          const invalidPaths: string[] = [];
          let resolvedActivePath: string | undefined;

          for (const rawPath of rawPaths) {
            const resolved = await resolveWorkspaceFile(workspaceRoot, rawPath);
            if (!resolved) invalidPaths.push(rawPath);
            else resolvedPaths.push(resolved.filePath);
          }
          if (rawActivePath) {
            const resolved = await resolveWorkspaceFile(workspaceRoot, rawActivePath);
            if (!resolved) {
              invalidPaths.push(rawActivePath);
            } else {
              resolvedActivePath = resolved.filePath;
              resolvedPaths.push(resolved.filePath);
            }
          }

          if (invalidPaths.length > 0) {
            return failure(
              `Invalid or missing workspace file path(s): ${invalidPaths.join(', ')}`,
              { action, invalidPaths },
            );
          }

          const recorded = recordDeliverables(toolCallId, resolvedPaths);
          const targetKey = resolvedActivePath
            ? normalizeArtifactKeyPath(resolvedActivePath)
            : null;
          const focused =
            (targetKey
              ? recorded.find(
                  item => item.filePath && normalizeArtifactKeyPath(item.filePath) === targetKey,
                )
              : null) ?? recorded[0];

          publishArtifactStage({
            scopeId: sessionId,
            action: ArtifactStageAction.Present,
            activePath: focused?.filePath,
            activeArtifactId: focused?.id,
          });

          return {
            content: [
              {
                type: 'text',
                text: `Presented ${recorded.length} deliverable(s) in the artifact stage${focused?.fileName ? ` focused on ${focused.fileName}` : ''}.`,
              },
            ],
            details: {
              ok: true,
              action,
              paths: recorded.map(item => item.filePath).filter(Boolean),
              activePath: focused?.filePath,
            },
          };
        }

        case ArtifactStageAction.Remove: {
          if (rawPaths.length === 0) {
            return failure('artifact_stage(action="remove") requires a non-empty paths array.', {
              action,
            });
          }
          const resolvedPaths: string[] = [];
          const invalidPaths: string[] = [];
          for (const rawPath of rawPaths) {
            const resolved = await resolveWorkspacePathForRemove(workspaceRoot, rawPath);
            if (!resolved) invalidPaths.push(rawPath);
            else resolvedPaths.push(resolved);
          }
          if (invalidPaths.length > 0) {
            return failure(`Path(s) outside workspace rejected: ${invalidPaths.join(', ')}`, {
              action,
              invalidPaths,
            });
          }

          let removedCount = 0;
          for (const filePath of resolvedPaths) {
            if (ledger.removeFile(sessionId, filePath)) removedCount += 1;
          }
          publishArtifactStage({
            scopeId: sessionId,
            action: ArtifactStageAction.Remove,
            filePaths: resolvedPaths,
          });

          return {
            content: [
              {
                type: 'text',
                text: `Removed ${removedCount} entry/entries from the artifact stage display (files on disk were not modified).`,
              },
            ],
            details: {
              ok: true,
              action,
              paths: resolvedPaths,
              removedCount,
            },
          };
        }

        case ArtifactStageAction.Collapse: {
          publishArtifactStage({
            scopeId: sessionId,
            action: ArtifactStageAction.Collapse,
          });
          return {
            content: [{ type: 'text', text: 'Requested collapsing the artifact stage panel.' }],
            details: { ok: true, action },
          };
        }

        default:
          return failure(
            `Unsupported artifact_stage action: ${String(action)}. Expected present, add, remove, or collapse.`,
            { action },
          );
      }
    },
  };
}
