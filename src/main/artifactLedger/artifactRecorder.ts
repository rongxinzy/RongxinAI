/**
 * ArtifactRecorder: per-session run work tracker.
 *
 * Heuristic filesystem-diff artifact capture has been retired in favor of
 * explicit model-driven `artifact_stage` declarations. This recorder no longer
 * scans the workspace or guesses deliverables on write/edit; it tracks
 * non-internal file work count (`workVersion`) for session-summary obligation
 * and records explicitly reported outside-workspace files.
 */
import { stat } from 'fs/promises';

import {
  extractFilePath,
  normalizeToolName,
  WRITE_TOOL_NAMES,
} from '../../shared/cowork/artifactToolShapes';
import { getArtifactTypeByExtension } from '../../shared/cowork/artifactPreview';
import {
  ArtifactStageAction,
  CoworkArtifactRole,
  type CoworkPersistedArtifact,
} from '../../shared/cowork/artifacts';
import { isPathInside } from '../pathContainment';
import { ArtifactLedger, resolveArtifactInputPath } from './artifactLedger';
import { publishArtifactStage, publishArtifactUpsert } from './publisher';
import { isInternalWorkflowStatePath } from './summaryWork';

const EDIT_TOOL_NAME = normalizeToolName('edit');
// Filesystem timestamps can trail Date.now() when a file is created in the same run.
const OUTSIDE_ARTIFACT_MTIME_SKEW_MS = 1000;

function isWriteOrEditToolName(normalizedName: string): boolean {
  return WRITE_TOOL_NAMES.has(normalizedName) || normalizedName === EDIT_TOOL_NAME;
}

export interface ArtifactRecorderOptions {
  sessionId: string;
  workspaceRoot: string;
  ledger: ArtifactLedger;
}

interface ToolStartInfo {
  toolName: string;
  args: Record<string, unknown>;
}

export interface RecorderToolEndInput {
  toolCallId: string;
  toolName?: string;
  args?: unknown;
  result?: unknown;
  isError: boolean;
  resultMessageId: string;
}

export class ArtifactRecorder {
  private readonly sessionId: string;
  private readonly workspaceRoot: string;
  private readonly ledger: ArtifactLedger;
  private readonly toolStartInfo = new Map<string, ToolStartInfo>();

  private runId: string | null = null;
  private runStartedAt = 0;
  private workVersion = 0;
  private finalCapture: Promise<number> | null = null;
  private disposed = false;

  constructor(options: ArtifactRecorderOptions) {
    this.sessionId = options.sessionId;
    this.workspaceRoot = options.workspaceRoot;
    this.ledger = options.ledger;
  }

  /** New agent run: reset per-run work state. */
  onRunStart(runId: string | null): void {
    if (this.disposed) return;
    // Pi can start another loop while recovering the same Workbench run.
    if (runId !== null && this.runId === runId) return;
    this.runId = runId;
    this.runStartedAt = Date.now();
    this.workVersion = 0;
  }

  /** Tool execution begins: cache tool inputs so tool_execution_end has full context. */
  onToolStart(toolCallId: string, toolName: string, args: unknown): void {
    if (this.disposed) return;
    this.toolStartInfo.set(toolCallId, { toolName, args: asToolInput(args) });
  }

  /** Tool execution ends: count substantive write/edit file work without guessing artifacts. */
  onToolEnd(input: RecorderToolEndInput): void {
    if (this.disposed) return;
    const startInfo = this.toolStartInfo.get(input.toolCallId);
    this.toolStartInfo.delete(input.toolCallId);
    if (input.isError) return;
    const toolName = input.toolName ?? startInfo?.toolName ?? '';
    const normalized = normalizeToolName(toolName);
    if (!isWriteOrEditToolName(normalized)) return;
    const args = asToolInput(input.args ?? startInfo?.args);
    const rawPath = extractFilePath(args);
    if (!rawPath) return;
    const absolutePath = resolveArtifactInputPath(rawPath, this.workspaceRoot);
    if (!isInternalWorkflowStatePath(absolutePath, this.workspaceRoot)) {
      this.workVersion += 1;
    }
  }

  /** Record substantive work from an explicit artifact declaration. */
  recordDeclaredWork(filePath?: string): void {
    if (this.disposed) return;
    if (!filePath || !isInternalWorkflowStatePath(filePath, this.workspaceRoot)) {
      this.workVersion += 1;
    }
  }

  async reportFile(input: {
    filePath: string;
    title?: string;
    role?: CoworkArtifactRole;
    toolCallId: string;
    messageId: string;
  }): Promise<CoworkPersistedArtifact> {
    const absolutePath = resolveArtifactInputPath(input.filePath, this.workspaceRoot);
    const type = getArtifactTypeByExtension(absolutePath);
    if (!type || type === 'unsupported') {
      throw new Error(`Unsupported artifact file type: ${absolutePath}`);
    }
    const info = await stat(absolutePath).catch((): null => null);
    if (!info?.isFile()) throw new Error(`Artifact file does not exist: ${absolutePath}`);
    if (
      !isPathInside(absolutePath, this.workspaceRoot) &&
      info.mtimeMs + OUTSIDE_ARTIFACT_MTIME_SKEW_MS < this.runStartedAt
    ) {
      throw new Error(
        'Outside-workspace artifacts must be created or modified during the current run.',
      );
    }
    const artifact = this.ledger.annotate(this.sessionId, {
      filePath: absolutePath,
      title: input.title,
      kind: type,
      role: input.role ?? CoworkArtifactRole.Deliverable,
      messageId: input.messageId,
      toolCallId: input.toolCallId,
      runId: this.runId,
    });
    this.recordDeclaredWork(absolutePath);
    publishArtifactUpsert(this.sessionId, artifact);
    publishArtifactStage({
      scopeId: this.sessionId,
      action: ArtifactStageAction.Present,
      activePath: artifact.filePath,
      activeArtifactId: artifact.id,
    });
    return artifact;
  }

  /** Run settled: return the recorded work version without scanning the filesystem. */
  onRunSettled(_finalAnswerMessageId: string | null): Promise<number> {
    return Promise.resolve(this.workVersion);
  }

  get pendingFinalCapture(): Promise<number> | null {
    return this.finalCapture;
  }

  async settled(): Promise<void> {}

  async flushDiffs(): Promise<void> {}

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.toolStartInfo.clear();
  }

  hasRecordedFiles(): boolean {
    return this.workVersion > 0;
  }

  recordedWorkVersion(): number {
    return this.workVersion;
  }
}

function asToolInput(args: unknown): Record<string, unknown> {
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    return args as Record<string, unknown>;
  }
  return {};
}
