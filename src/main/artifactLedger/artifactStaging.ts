/**
 * Shared artifact declaration and staging pipeline used by both `artifact_stage`
 * and `report_artifact` (`ArtifactRecorder.reportFile`).
 */
import { resolveCoworkArtifactType } from '../../shared/cowork/artifactPreview';
import {
  ArtifactStageAction,
  CoworkArtifactRole,
  CoworkArtifactSource,
  type CoworkArtifactRole as CoworkArtifactRoleValue,
  type CoworkPersistedArtifact,
} from '../../shared/cowork/artifacts';
import { sha256FileStream } from '../libs/fileHasher';
import { getArtifactFileName, type ArtifactLedger } from './artifactLedger';
import { publishArtifactStage, publishArtifactUpsert } from './publisher';

const ARTIFACT_HASH_MAX_BYTES = 64 * 1024 * 1024;
const ARTIFACT_HASH_TIMEOUT_MS = 5_000;

export type ArtifactHashFn = (filePath: string) => Promise<string | undefined>;

export async function defaultArtifactHash(filePath: string): Promise<string | undefined> {
  return sha256FileStream(filePath, {
    maxBytes: ARTIFACT_HASH_MAX_BYTES,
    timeoutMs: ARTIFACT_HASH_TIMEOUT_MS,
  }).catch((): undefined => undefined);
}

export interface StageArtifactFileInput {
  ledger: ArtifactLedger;
  sessionId: string;
  filePath: string;
  messageId: string;
  toolCallId?: string | null;
  runId?: string | null;
  /** Explicit id (used by multi-file `artifact_stage`); omitted uses `ledger.annotate` id. */
  id?: string;
  title?: string;
  kind?: string;
  role?: CoworkArtifactRoleValue;
  present?: boolean;
  onDeclaredWork?: (filePath: string) => void;
  hashFile?: ArtifactHashFn;
}

/**
 * Hash (best-effort off-thread), persist/merge with lineage in `ArtifactLedger`,
 * record declared work, and publish upsert (and optional stage present) events.
 */
export async function stageArtifactFile(
  input: StageArtifactFileInput,
): Promise<CoworkPersistedArtifact | null> {
  const hashFn = input.hashFile ?? defaultArtifactHash;
  const contentSha256 = await hashFn(input.filePath).catch((): undefined => undefined);
  const role = input.role ?? CoworkArtifactRole.Deliverable;

  const artifact = input.id
    ? input.ledger.recordFile(input.sessionId, {
        filePath: input.filePath,
        id: input.id,
        messageId: input.messageId,
        toolCallId: input.toolCallId ?? null,
        runId: input.runId ?? null,
        type: resolveCoworkArtifactType(input.filePath, input.kind) ?? 'unsupported',
        title: input.title?.trim() || getArtifactFileName(input.filePath),
        content: '',
        source: CoworkArtifactSource.Tool,
        role,
        declared: true,
        createdAt: Date.now(),
        contentSha256,
      })
    : input.ledger.annotate(input.sessionId, {
        filePath: input.filePath,
        title: input.title,
        kind: input.kind,
        role,
        messageId: input.messageId,
        toolCallId: input.toolCallId ?? null,
        runId: input.runId ?? null,
        contentSha256,
      });

  if (!artifact) return null;
  input.onDeclaredWork?.(input.filePath);
  publishArtifactUpsert(input.sessionId, artifact);
  if (input.present) {
    publishArtifactStage({
      scopeId: input.sessionId,
      action: ArtifactStageAction.Present,
      activePath: artifact.filePath,
      activeArtifactId: artifact.id,
    });
  }
  return artifact;
}
