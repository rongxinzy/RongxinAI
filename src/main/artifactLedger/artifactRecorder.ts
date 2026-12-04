/**
 * ArtifactRecorder: per-session run work tracker.
 *
 * Heuristic filesystem-diff artifact capture has been retired in favor of
 * explicit model-driven `artifact_stage` declarations. This recorder no longer
 * scans the workspace or guesses deliverables on write/edit; it only tracks
 * non-internal file work count (`workVersion`) for session-summary obligation.
 */
import {
  extractFilePath,
  normalizeToolName,
  WRITE_TOOL_NAMES,
} from '../../shared/cowork/artifactToolShapes';
import { ArtifactLedger, resolveArtifactInputPath } from './artifactLedger';
import { isInternalWorkflowStatePath } from './summaryWork';

const EDIT_TOOL_NAME = normalizeToolName('edit');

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
  private readonly workspaceRoot: string;
  private readonly toolStartInfo = new Map<string, ToolStartInfo>();

  private runId: string | null = null;
  private workVersion = 0;
  private finalCapture: Promise<number> | null = null;
  private disposed = false;

  constructor(options: ArtifactRecorderOptions) {
    this.workspaceRoot = options.workspaceRoot;
  }

  /** New agent run: reset per-run work state. */
  onRunStart(runId: string | null): void {
    if (this.disposed) return;
    // Pi can start another loop while recovering the same Workbench run.
    if (runId !== null && this.runId === runId) return;
    this.runId = runId;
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

  /** Record substantive work from an explicit `artifact_stage` declaration. */
  recordDeclaredWork(filePath?: string): void {
    if (this.disposed) return;
    if (!filePath || !isInternalWorkflowStatePath(filePath, this.workspaceRoot)) {
      this.workVersion += 1;
    }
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
