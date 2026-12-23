/**
 * Session-state types and prompt helpers for the Pi runtime adapter.
 *
 * These types describe the in-process Pi session the adapter drives. They
 * stay out of the adapter class so session creation, event mapping, and
 * gateway model resolution can share one shape.
 */

import { randomUUID } from 'node:crypto';
import { readCoworkImageBase64 } from '../../coworkImageAttachments';
import type { CoworkMessage } from '../../coworkStore';
import type { CoworkError } from '../../../common/coworkError';
import { CoworkMessageType } from '../../../shared/cowork/constants';
import type {
  CoworkPendingMessage,
  CoworkQueueDelivery,
} from '../../../shared/cowork/pendingMessageQueue';
import type { CoworkMessageExpertIdentity } from '../../../shared/cowork/sessionExperts';
import type { HarnessModelProfileInput } from '../../../shared/harness';
import type { WorkbenchApprovalMode } from '../../../shared/workbenchTask';
import type { ModelCapabilities } from '../../../shared/providers';
import type { ArtifactRecorder } from '../../artifactLedger/artifactRecorder';
import type {
  AgentSession,
  CreateAgentSessionOptions,
  createBashToolDefinition,
  createLocalBashOperations,
  createLocalPowerShellOperations,
  createPowerShellToolDefinition,
  formatSkillsForPrompt,
} from '@earendil-works/pi-coding-agent';
import type { Provider } from '@earendil-works/pi-ai';
import type {
  anthropicMessagesApi,
  createAssistantMessageEventStream,
  createProvider,
  isContextOverflow,
  openAICompletionsApi,
  openAIResponsesApi,
} from '@earendil-works/pi-ai/compat';
import { registerPiOverflowDetector } from './piBoundedCompaction';
import {
  buildPiBackgroundCompletionContext,
  type PiBackgroundCompletionResult,
} from './piBackgroundCompletion';
import { PiEventProjection } from './piEventProjection';
import {
  buildImageOmittedNotice,
  ImageInputVerdict,
  type ImageInputAttachmentRef,
} from './piImageInputFallback';
import { PiStreamAccumulator } from './piStreamAccumulator';
import type { PiTranslatorState } from './piTranslate/piTranslateUiMessageChunk';
import { PiThinkingLifecycle } from './piThinkingLifecycle';
import type { PiStartOptions } from './piRuntimeTypes';
import type { PiRuntimeAdapterHost } from './piRuntimeAdapterHost';
import { ToolActivityTracker } from './toolActivity';

export function buildPiUserMessage(
  text: string,
  {
    skillIds,
    imageAttachments,
    fileAttachments,
    experts,
    queueDelivery,
  }: Pick<CoworkPendingMessage, 'skillIds' | 'imageAttachments' | 'fileAttachments'> & {
    experts?: CoworkMessageExpertIdentity[];
    queueDelivery?: CoworkQueueDelivery;
  },
): Omit<CoworkMessage, 'id' | 'timestamp'> {
  return {
    type: CoworkMessageType.User,
    content: text,
    metadata:
      skillIds?.length ||
      imageAttachments?.length ||
      fileAttachments?.length ||
      experts ||
      queueDelivery
        ? {
            ...(skillIds?.length ? { skillIds } : {}),
            ...(imageAttachments?.length ? { imageAttachments } : {}),
            ...(fileAttachments?.length ? { fileAttachments } : {}),
            ...(experts ? { experts } : {}),
            ...(queueDelivery ? { queueDelivery } : {}),
          }
        : undefined,
  };
}

/** Commit the user transcript before publishing it to live consumers. */
export function persistPiUserMessage(
  host: Pick<PiRuntimeAdapterHost, 'getStore' | 'emit'>,
  sessionId: string,
  text: string,
  metadata: Parameters<typeof buildPiUserMessage>[1],
): string | undefined {
  const message = buildPiUserMessage(text, metadata);
  const store = host.getStore(sessionId);
  const saved = store
    ? store.messages.addMessage(sessionId, message)
    : { ...message, id: randomUUID(), timestamp: Date.now() };
  host.emit('message', sessionId, saved);
  return saved?.id;
}

type PiQueueOptions = Parameters<AgentSession['steer']>[2] & {
  onQueued?: (message: NonNullable<PiEvent['message']>) => void;
};

/** Minimal type for the Pi AgentSession — only the methods used by this adapter. */
export interface PiSession {
  readonly isCompacting?: boolean;
  readonly isStreaming?: boolean;
  readonly pendingMessageCount?: number;
  readonly messages?: readonly unknown[];
  readonly thinkingLevel?: string;
  readonly agent?: {
    steer(message: NonNullable<PiEvent['message']>): void;
    followUp(message: NonNullable<PiEvent['message']>): void;
    streamFunction?: (...args: unknown[]) => unknown;
  };
  clearQueue?(): { steering: string[]; followUp: string[] };
  prompt(text: string, options?: { streamingBehavior?: 'steer' | 'followUp' }): Promise<void>;
  sendUserMessage?(
    content:
      | string
      | Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>,
    options?: { deliverAs?: 'steer' | 'followUp' },
  ): Promise<void>;
  steer(
    text: string,
    images?: Parameters<AgentSession['steer']>[1],
    options?: PiQueueOptions,
  ): ReturnType<AgentSession['steer']>;
  followUp(
    text: string,
    images?: Parameters<AgentSession['followUp']>[1],
    options?: PiQueueOptions,
  ): ReturnType<AgentSession['followUp']>;
  abort(): Promise<void>;
  abortBash(): void;
  dispose?(): void;
  reload(): Promise<void>;
  setModel(model: unknown): Promise<void>;
  setThinkingLevel?(level: string): unknown;
  bindExtensions?(bindings: Record<string, unknown>): Promise<void>;
  compact?(customInstructions?: string): Promise<{ cancelled?: boolean }>;
  getContextUsage?():
    | {
        tokens: number | null;
        contextWindow: number;
        percent: number | null;
      }
    | undefined;
  subscribe(listener: (event: PiEvent) => void): () => void;
}

interface PiContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
}

export interface PiUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning?: number;
  totalTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
}

export interface PiEvent {
  displayResultText?: string;
  type: string;
  success?: boolean;
  attempt?: number;
  finalError?: string;
  reason?: string;
  aborted?: boolean;
  errorMessage?: string;
  message?: {
    id?: string;
    role: string;
    // For message_update / message_end this is the FULL accumulating snapshot
    // (blocks: {type:'text',text} / {type:'thinking',thinking}), NOT a delta.
    content: string | PiContentBlock[];
    model?: string;
    usage?: PiUsage;
    stopReason?: string;
    rawStopReason?: string;
    errorMessage?: string;
  };
  // message_update carries the fine-grained streaming delta here.
  assistantMessageEvent?: {
    type: string; // text_delta | thinking_delta | text_end | thinking_end | ...
    delta?: string;
    content?: string;
    contentIndex?: number;
    partial?: unknown;
    toolCall?: unknown;
  };
  // tool_execution_start / _update / _end fields
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  result?: unknown;
  partialResult?: unknown;
  isError?: boolean;
}

export interface ActivePiSession {
  eventProjection?: PiEventProjection<PiEvent>;
  /** Maps native message object identity to the Cowork row created by its delivery. */
  piUserMessageIds?: WeakMap<object, string>;
  pendingPiUserMessageId?: string;
  sessionId: string;
  piSession: PiSession;
  abortController: AbortController;
  model: Record<string, unknown>;
  isLocalModel?: boolean;
  modelRuntime: PiModelRuntime;
  isCurrentModelRoute: () => boolean;
  revalidateModelScope?: () => Promise<void>;
  revalidatingModelScope?: boolean;
  /** Synchronously claimed before async continueSession / model patch preflight. */
  continuingSession?: boolean;
  /** True after Pi emits agent_start for the active turn, until settlement. */
  turnAgentStarted?: boolean;
  /** Whether this session runs with the pi 1.0 codemode tool active. */
  codemodeEnabled: boolean;
  capabilities: ModelCapabilities;
  /** Endpoint identity behind the current model; scopes image observations. */
  harnessModelProfile: HarnessModelProfileInput;
  /** System prompt requested by the current Cowork session snapshot. */
  requestedSystemPrompt: string;
  requestedModelOverride?: string;
  requestedSkillIds: string[] | undefined;
  requestedExpertIds: string[];
  /** Experts selected for the current turn, retained when messages are persisted. */
  turnExperts: CoworkMessageExpertIdentity[];
  resourceState: PiResourceState;
  /** Message id for the visible answer (text) bubble of the current turn. */
  assistantMessageId: string | null;
  /** Message id for the thinking bubble of the current turn. */
  thinkingMessageId: string | null;
  /** Latest full snapshot of answer text for the current turn. */
  answerText: string;
  /** Latest full snapshot of thinking text for the current turn. */
  thinkingText: string;
  streamAccumulator: PiStreamAccumulator;
  piTranslatorState: PiTranslatorState;
  thinkingLifecycle: PiThinkingLifecycle;
  /** Latest completed answer message, promoted to final only when the agent run ends. */
  lastCompletedAnswerMessageId: string | null;
  lastCompletedAnswerText: string;
  onSettled?: PiStartOptions['onSettled'];
  submissionToken: symbol;
  /** Latest assistant message payload from Pi, including stopReason. */
  lastAssistantMessage?: PiEvent['message'];
  /** Consecutive `stopReason === 'length'` assistant replies containing tool calls. */
  consecutiveTruncatedToolCalls?: number;
  /**
   * Set once a settled turn's error was shown, preventing duplicate reporting.
   */
  errorSurfaced: boolean;
  /** Set when the model wrote (or explicitly skipped) this turn's checkpoint. */
  summaryCheckpointWritten?: boolean;
  summaryCheckpointSkipped?: string | true;
  /** Artifact work covered by the latest checkpoint outcome in this run. */
  summaryCheckpointWorkVersion?: number;
  /** Original request for this turn, before history, memory or workflow injection. */
  summaryCheckpointGoal?: string;
  /** One retry notice per turn: the user learns the model answered with an error. */
  retryNoticeEmitted: boolean;
  /** Retry attempts Pi reported in the current turn. */
  retryAttempts: number;
  /** When set, the next turn_start reuses assistant/thinking message ids (auto-retry). */
  retryStreamReusePending: boolean;
  /** Last visible answer body before a retry turn_start cleared in-memory stream state. */
  retryPriorAnswer: string;
  requestStartedAt: number | null;
  firstVisibleTextAt: number | null;
  /** Timestamp when this in-process Pi AgentSession finished creation. */
  piSessionCreatedAt: number;
  /** First agent_start timestamp for this Pi AgentSession. */
  agentStartedAt: number | null;
  /** Startup timings are recorded once, on the first visible token. */
  startupLatencyRecorded: boolean;
  startupLatency?: PiStartupLatency;
  confirmationMode: 'modal' | 'text';
  unsubscribe: () => void;
  /** Set to true once stopSession has aborted the turn. continueSession must not
   * reuse the underlying Pi session object after it has been aborted; instead it
   * should reconstruct the conversation from SQLite and create a fresh session. */
  aborted: boolean;
  /** toolCallId → tool_result message id, for streaming updates + de-dup */
  toolResultMessageIdByCallId: Map<string, string>;
  toolStartedAtByCallId: Map<string, number>;
  preparingToolCallIdByContentIndex: Map<number, string>;
  toolActivityTracker: ToolActivityTracker;
  goalMode: boolean;
  /** Whether the current turn runs in read-only plan mode. */
  planMode: boolean;
  /**
   * Error from the latest failed attempt (message_end with stopReason=error).
   * Deferred — not persisted/emitted — because Pi may auto-retry the turn;
   * flushPendingError surfaces it once the run settles (auto_retry_end /
   * agent_settled). Cleared when a retry succeeds or the turn is reset.
   */
  pendingError: { message: string; classified: CoworkError } | null;
  workbenchRunId: string | null;
  workspaceRoot: string;
  /** Event-time artifact capture for this session (null in chat mode or when
   * the host exposes no ledger). */
  artifactRecorder: ArtifactRecorder | null;
  sessionManager?: unknown;
  lastCompactionError?: Error;
  settingsManager: PiSettingsManager | null;
  approvalMode: WorkbenchApprovalMode;
  unattended: boolean;
  scheduledTaskRun?: boolean;
  /** True while Pi is executing the current Work/Chat turn. */
  isRunning: boolean;
  /** Last time this session was used by a turn; idle sessions may be rebuilt from SQLite. */
  lastUsedAt: number;
  /** True when the current turn settled with an unrecoverable Pi error. */
  turnFailed: boolean;
  /**
   * True when skills changed mid-stream (via steer/followUp) and Pi should
   * reload its ResourceLoader once idle before starting another turn.
   */
  pendingSkillReload?: boolean;
  /** The newly attached CAD Skill needs a new idle session to register its viewer tool. */
  pendingCadToolReload?: boolean;
  /** Newly recalled memory block staged for injection in `before_agent_start`. */
  pendingTurnMemory?: { userPrompt: string; context: string | null };
  /** Prevents duplicate queue drains when Pi emits multiple settled events. */
  controlActionInFlight: boolean;
  /** Stored MCP configuration generation loaded by this Pi session. */
  mcpConfigGeneration: number;
}

// ── Dynamic imports ──

export interface PiModules {
  createAgentSession: (
    options?: CreateAgentSessionOptions | Record<string, unknown>,
  ) => Promise<{ session: PiSession }>;
  DefaultResourceLoader: new (options?: Record<string, unknown>) => PiResourceLoader;
  formatSkillsForPrompt: typeof formatSkillsForPrompt;
  SessionManager?: {
    inMemory(cwd?: string): unknown;
    create(cwd: string, sessionDir?: string, options?: { id?: string }): unknown;
    open(sessionFile: string, sessionDir?: string, cwdOverride?: string): unknown;
  };
  SettingsManager?: {
    create(cwd: string, agentDir?: string): PiSettingsManager;
    inMemory?(): PiSettingsManager;
  };
  getAgentDir: () => string;
  createProvider: typeof createProvider;
  createAssistantMessageEventStream?: typeof createAssistantMessageEventStream;
  anthropicMessagesApi: typeof anthropicMessagesApi;
  openAICompletionsApi: typeof openAICompletionsApi;
  openAIResponsesApi: typeof openAIResponsesApi;
  ModelRuntime: {
    create(options?: PiModelRuntimeCreateOptions): Promise<PiModelRuntime>;
  };
  /** Registers the codemode sandbox tool (inactive until defaultTools names it). */
  createCodemodeExtension?: (options?: Record<string, unknown>) => unknown;
  /** Registers the deferred tool-loading tool (inactive until defaultTools names it). */
  createToolSearchExtension?: () => unknown;
  /** Registers the builtin MCP extension (config/transport injectable). */
  createMcpExtension?: (options?: Record<string, unknown>) => unknown;
  createPowerShellToolDefinition?: typeof createPowerShellToolDefinition;
  createLocalPowerShellOperations?: typeof createLocalPowerShellOperations;
  createBashToolDefinition?: typeof createBashToolDefinition;
  createLocalBashOperations?: typeof createLocalBashOperations;
}

export interface PiResourceLoader {
  reload(): Promise<void>;
  settingsManager?: PiSettingsManager | null;
}

export interface PiSettingsManager {
  applyOverrides(overrides: {
    shellPath?: string;
    compaction?: {
      enabled?: boolean;
      reserveTokens?: number;
      keepRecentTokens?: number;
      /** Per-model budget overrides keyed by provider/modelId (pi 1.0.0). */
      modelOverrides?: Record<string, { reserveTokens?: number; keepRecentTokens?: number }>;
    };
    /** Tool activation overrides; "+name"/"-name" add/remove relative to defaults. */
    defaultTools?: string[];
  }): void;
  getShellPath?(): string | undefined;
  setHttpIdleTimeoutMs?(timeoutMs: number): void;
  getCompactionSettings?(model?: unknown): {
    enabled: boolean;
    reserveTokens: number;
    keepRecentTokens: number;
  };
  getRetrySettings?(): unknown;
}

export interface PiResourceState {
  companionChat?: true;
  systemPrompt: string;
  skillIds: string[] | undefined;
  maxOutputTokens: number;
  fileToolsEnabled: boolean;
  unattended: boolean;
  /** Chat keeps the Pi kernel but opts out of Work resource discovery. */
  chatMode: boolean;
  /** Child sessions expose native tools, without the host's custom tools. */
  nativeToolsOnly?: boolean;
  /** Child subagent sessions skip parent memory and plan injection. */
  isSubagent?: boolean;
  /** Bundled preset skill dirs for the session's experts (file-sourced, live). */
  expertSkillDirs: string[];
  skillRoots: Record<string, string>;
  /** Formats explicitly attached Skills missing from the native run's loadout. */
  describeQueuedSkills?: (skillIds: readonly string[]) => string;
}

export interface PiStartupLatency {
  sessionCreatedAt: number;
  agentStartedAt: number;
  firstTokenAt: number;
  sessionCreateToAgentStartMs: number;
  agentStartToFirstTokenMs: number;
  sessionCreateToFirstTokenMs: number;
}

export interface InitializingPiSession {
  abortController: AbortController;
  generation: symbol;
  nativeAcquisition?: Promise<void>;
  onSettled?: PiStartOptions['onSettled'];
  workbenchRunId?: string;
}

export interface PiModelRuntime {
  registerNativeProvider(provider: Provider): void;
  completeSimple(
    model: unknown,
    context: ReturnType<typeof buildPiBackgroundCompletionContext>,
  ): Promise<PiBackgroundCompletionResult>;
}

interface PiModelRuntimeCreateOptions {
  allowModelNetwork?: boolean;
}

export type PiResolvedModel = {
  isCurrentModelRoute: () => boolean;
  model: Record<string, unknown>;
  isLocalModel?: boolean;
  modelRuntime: PiModelRuntime;
  maxOutputTokens: number;
  providerName: string;
  capabilities?: Partial<ModelCapabilities>;
  revalidateModelScope?: () => Promise<void>;
};

export function preparePiPrompt(
  text: string,
  attachments: PiStartOptions['imageAttachments'] | undefined,
  verdict: ImageInputVerdict,
  ocrCommandFor?: (imagePath: string) => string,
  pathImageReferences: readonly ImageInputAttachmentRef[] = [],
  signal?: AbortSignal,
): PreparedPiPrompt | Promise<PreparedPiPrompt> {
  const sendImages = verdict === ImageInputVerdict.Supported;
  // A path-only image is only worth explaining when the model cannot open it as
  // an image: a vision-capable model just reads the file.
  const pathOnly = sendImages ? [] : pathImageReferences;
  if (!attachments?.length && pathOnly.length === 0) {
    return { content: text, hasImages: false, sentImages: [], omittedImages: [] };
  }
  const imageAttachments = (attachments ?? []).filter(item => item.mimeType.startsWith('image/'));
  const references = imageAttachments.map(item => ({ name: item.name, path: item.path }));
  // Pi answers a non-vision model's `read` with an in-band note instead of a
  // failed request; Cowork images never pass through `read`, so the same facts
  // (why the picture is absent, plus the file paths) have to travel with the
  // prompt itself. Images withheld by capability and images the UI could only
  // attach by path share one note: in both cases the model holds a path, not
  // pixels.
  const withoutImages = (): PreparedPiPrompt => {
    const notice = buildImageOmittedNotice([...references, ...pathOnly], {
      verdict,
      ocrCommandFor,
    });
    return {
      content: text.trim() ? `${text}\n\n${notice}` : notice,
      hasImages: false,
      sentImages: [],
      omittedImages: references,
    };
  };
  if (!sendImages) return withoutImages();

  const load = (item: (typeof imageAttachments)[number]) => {
    const part = (data: string) => ({ type: 'image' as const, data, mimeType: item.mimeType });
    const data = readCoworkImageBase64(item, signal);
    return typeof data === 'string' ? part(data) : data.then(part);
  };
  const finish = (
    parts: Array<{ type: 'image'; data: string; mimeType: string }>,
  ): PreparedPiPrompt => {
    const images = parts.filter(part => part.data.length > 0);
    return images.length > 0
      ? {
          content: [{ type: 'text', text }, ...images],
          hasImages: true,
          sentImages: references,
          omittedImages: [],
        }
      : withoutImages();
  };
  const parts: Array<{ type: 'image'; data: string; mimeType: string }> = [];
  for (const [index, item] of imageAttachments.entries()) {
    const loaded = load(item);
    if (!(loaded instanceof Promise)) {
      parts.push(loaded);
      continue;
    }
    return loaded.then(async firstFile => {
      parts.push(firstFile);
      for (const remaining of imageAttachments.slice(index + 1)) parts.push(await load(remaining));
      return finish(parts);
    });
  }
  return finish(parts);
}

/**
 * Prompt content prepared for one Pi turn: the text, plus image blocks when the
 * model may receive them, and the attachment bookkeeping the failure path needs.
 */
export interface PreparedPiPrompt {
  content:
    | string
    | Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;
  hasImages: boolean;
  sentImages: ImageInputAttachmentRef[];
  omittedImages: ImageInputAttachmentRef[];
}

/**
 * Sends a prompt that was already prepared (and recorded) by the caller.
 *
 * Preparation is deliberately separated from sending: the SDK can report a
 * rejected payload through events that land before the send promise settles, so
 * the turn's image state must be recorded *before* the request leaves.
 */
export async function sendPiPrompt(
  session: PiSession,
  prepared: PreparedPiPrompt,
  streamingBehavior?: 'steer' | 'followUp',
): Promise<void> {
  if (prepared.hasImages) {
    if (!session.sendUserMessage) {
      throw new Error('The installed agent runtime cannot send image attachments.');
    }
    await session.sendUserMessage(
      prepared.content,
      streamingBehavior ? { deliverAs: streamingBehavior } : undefined,
    );
    return;
  }
  if (streamingBehavior) {
    await session.prompt(prepared.content as string, { streamingBehavior });
  } else {
    await session.prompt(prepared.content as string);
  }
}

let _piModules: PiModules | null = null;

export async function getPiModules(): Promise<PiModules> {
  if (!_piModules) {
    try {
      // Pi packages are ESM-only (package.json "exports" with only "import" condition).
      // Vite/esbuild resolves them correctly at build time, and NodeNext module resolution
      // resolves native type declarations from package exports for tsc --noEmit.
      const codingAgent = await import('@earendil-works/pi-coding-agent');
      const compat = (await import('@earendil-works/pi-ai/compat')) as Awaited<
        typeof import('@earendil-works/pi-ai/compat')
      > & {
        createAssistantMessageEventStream?: typeof createAssistantMessageEventStream;
        isContextOverflow?: typeof isContextOverflow;
      };
      if (
        Object.prototype.hasOwnProperty.call(compat, 'isContextOverflow') &&
        typeof compat.isContextOverflow === 'function'
      ) {
        registerPiOverflowDetector(compat.isContextOverflow);
      }
      _piModules = {
        createAgentSession:
          codingAgent.createAgentSession as unknown as PiModules['createAgentSession'],
        DefaultResourceLoader:
          codingAgent.DefaultResourceLoader as unknown as PiModules['DefaultResourceLoader'],
        formatSkillsForPrompt: codingAgent.formatSkillsForPrompt,
        SessionManager: Object.prototype.hasOwnProperty.call(codingAgent, 'SessionManager')
          ? ((codingAgent as typeof codingAgent & { SessionManager?: unknown })
              .SessionManager as PiModules['SessionManager'])
          : undefined,
        SettingsManager: Object.prototype.hasOwnProperty.call(codingAgent, 'SettingsManager')
          ? ((codingAgent as typeof codingAgent & { SettingsManager?: unknown })
              .SettingsManager as PiModules['SettingsManager'])
          : undefined,
        getAgentDir: codingAgent.getAgentDir as PiModules['getAgentDir'],
        ModelRuntime: codingAgent.ModelRuntime as unknown as PiModules['ModelRuntime'],
        createCodemodeExtension: Object.prototype.hasOwnProperty.call(
          codingAgent,
          'createCodemodeExtension',
        )
          ? ((
              codingAgent as typeof codingAgent & {
                createCodemodeExtension?: unknown;
              }
            ).createCodemodeExtension as PiModules['createCodemodeExtension'])
          : undefined,
        createToolSearchExtension: Object.prototype.hasOwnProperty.call(
          codingAgent,
          'createToolSearchExtension',
        )
          ? ((
              codingAgent as typeof codingAgent & {
                createToolSearchExtension?: unknown;
              }
            ).createToolSearchExtension as PiModules['createToolSearchExtension'])
          : undefined,
        createMcpExtension: Object.prototype.hasOwnProperty.call(codingAgent, 'createMcpExtension')
          ? ((
              codingAgent as typeof codingAgent & {
                createMcpExtension?: unknown;
              }
            ).createMcpExtension as PiModules['createMcpExtension'])
          : undefined,
        createPowerShellToolDefinition: Object.prototype.hasOwnProperty.call(
          codingAgent,
          'createPowerShellToolDefinition',
        )
          ? codingAgent.createPowerShellToolDefinition
          : undefined,
        createLocalPowerShellOperations: Object.prototype.hasOwnProperty.call(
          codingAgent,
          'createLocalPowerShellOperations',
        )
          ? codingAgent.createLocalPowerShellOperations
          : undefined,
        createBashToolDefinition: Object.prototype.hasOwnProperty.call(
          codingAgent,
          'createBashToolDefinition',
        )
          ? codingAgent.createBashToolDefinition
          : undefined,
        createLocalBashOperations: Object.prototype.hasOwnProperty.call(
          codingAgent,
          'createLocalBashOperations',
        )
          ? codingAgent.createLocalBashOperations
          : undefined,
        createProvider: compat.createProvider,
        createAssistantMessageEventStream:
          Object.prototype.hasOwnProperty.call(compat, 'createAssistantMessageEventStream') &&
          typeof compat.createAssistantMessageEventStream === 'function'
            ? compat.createAssistantMessageEventStream
            : undefined,
        anthropicMessagesApi: compat.anthropicMessagesApi,
        openAICompletionsApi: compat.openAICompletionsApi,
        openAIResponsesApi: compat.openAIResponsesApi,
      };
    } catch (err) {
      throw new Error(
        `[PiRuntime] Pi engine packages not found. ` +
          `Ensure @earendil-works/pi-coding-agent and @earendil-works/pi-ai are installed.\n${err}`,
      );
    }
  }
  return _piModules;
}

// ── Constants ──

/**
 * How much a streaming body must grow before its next SQLite checkpoint.
 * better-sqlite3 is synchronous and blocks the main-process event loop, so
 * writing the accumulated body on a timer made a turn's write cost quadratic
 * in message length. Checkpoints persist only crash protection for the
 * in-flight turn; the finalize write is authoritative.
 */
export const STREAM_CHECKPOINT_GROWTH_CHARS = 32_768;

/**
 * Time floor between SQLite checkpoints. Most replies never grow past
 * {@link STREAM_CHECKPOINT_GROWTH_CHARS}, and without this floor a crash
 * mid-stream would leave the row at the first delta — the old 250 ms timer
 * bounded the loss to one tick. A body that keeps growing gets a checkpoint
 * at least this often; an unchanged body is never rewritten.
 */
export const STREAM_CHECKPOINT_MIN_INTERVAL_MS = 3_000;

/**
 * This throttles the in-process bus event `messageUpdate` for IM/coding-room
 * consumers only. It never reaches renderer IPC (piUiForwarder drops
 * non-final messageUpdate), so it is not a second UI throttle.
 */

export const normalizeSkillIds = (skillIds: string[] | undefined): string[] | undefined =>
  skillIds === undefined
    ? undefined
    : [...new Set(skillIds.map(skillId => skillId.trim()).filter(Boolean))].sort();

/**
 * Skills are additive: a queued turn keeps whatever the session already runs
 * and adds the ones the user attached to that queued input. Both sides unknown
 * keeps the session's implicit "no explicit skill set" state instead of
 * materializing an empty list, which would force a session rebuild.
 */
export const mergeSkillIds = (
  base: string[] | undefined,
  added: string[] | undefined,
): string[] | undefined =>
  base === undefined && added === undefined
    ? undefined
    : [...new Set([...(base ?? []), ...(added ?? [])])];

export const haveSameStringList = (
  left: string[] | undefined,
  right: string[] | undefined,
): boolean =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.length === right.length &&
    left.every((value, index) => value === right[index]));
