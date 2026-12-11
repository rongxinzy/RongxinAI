/**
 * Bounded compaction, session-history normalization, and proportional budget
 * safeguards implemented inside the host runtime on top of unpatched Pi 1.5.2.
 */

import type {
  AssistantMessage,
  Model,
  RetryPolicy,
  TranscriptContext,
  Usage,
} from '@earendil-works/pi-ai';
import type {
  CompactionSettings,
  SessionBeforeCompactEvent,
  SessionEntry,
  SessionProjection,
} from '@earendil-works/pi-coding-agent';
import { clampMagpieMaxTokensToContext } from './piMagpieApiGuard';

export type CompactionPreparation = Omit<
  SessionBeforeCompactEvent['preparation'],
  'firstKeptEntryId'
> & {
  firstKeptEntryId: string | null;
};
type OverflowDetector = (message: AssistantMessage, contextWindow?: number) => boolean;

let registeredOverflowDetector: OverflowDetector | undefined;
let piAiModulePromise: Promise<typeof import('@earendil-works/pi-ai')> | undefined;

export function registerPiOverflowDetector(detector: OverflowDetector): void {
  registeredOverflowDetector = detector;
}

export function loadPiAi(): Promise<typeof import('@earendil-works/pi-ai')> {
  piAiModulePromise ??= import('@earendil-works/pi-ai').then(mod => {
    if (typeof mod.isContextOverflow === 'function') {
      registeredOverflowDetector ??= mod.isContextOverflow;
    }
    return mod;
  });
  return piAiModulePromise;
}

const FALLBACK_OVERFLOW_PATTERNS = [
  /prompt (?:is )?too long/i,
  /exceeds the context window/i,
  /exceeds the available context size/i,
  /context window exceeded/i,
  /context[_ ]length[_ ]exceeded/i,
  /exceeded model token limit/i,
];

export function detectContextOverflowSync(
  message: AssistantMessage,
  contextWindow?: number,
): boolean {
  if (registeredOverflowDetector) {
    return registeredOverflowDetector(message, contextWindow);
  }
  if (message.stopReason === 'error' && message.errorMessage) {
    return FALLBACK_OVERFLOW_PATTERNS.some(pattern => pattern.test(message.errorMessage!));
  }
  if (contextWindow && message.stopReason === 'stop' && message.usage) {
    return message.usage.input + message.usage.cacheRead > contextWindow;
  }
  return false;
}

export function extractContentText(
  content: string | ReadonlyArray<{ type?: unknown; text?: unknown }>,
  separator = '\n',
): string {
  if (typeof content === 'string') return content;
  return content
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text as string)
    .join(separator);
}

export function calculateUsageTokens(usage: Usage): number {
  return usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

export const DEFAULT_RESERVE_TOKENS = 16_384;
export const DEFAULT_KEEP_RECENT_TOKENS = 20_000;
export const ESTIMATED_IMAGE_CHARS = 4800;

export const SUMMARIZATION_SYSTEM_PROMPT = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`;

export const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

const UPDATE_SUMMARIZATION_INSTRUCTIONS = `Update the existing structured summary with new information. RULES:
- PRESERVE all existing information from the previous summary
- ADD new progress, decisions, and context from the new messages
- UPDATE the Progress section: move items from "In Progress" to "Done" when completed
- UPDATE "Next Steps" based on what was accomplished
- PRESERVE exact file paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

## Goal
[Preserve existing goals, add new ones if the task expanded]

## Constraints & Preferences
- [Preserve existing, add new ones discovered]

## Progress
### Done
- [x] [Include previously done items AND newly completed items]

### In Progress
- [ ] [Current work - update based on progress]

### Blocked
- [Current blockers - remove if resolved]

## Key Decisions
- **[Decision]**: [Brief rationale] (preserve all previous, add new)

## Next Steps
1. [Update based on current state]

## Critical Context
- [Preserve important context, add new if needed]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

export const UPDATE_SUMMARIZATION_PROMPT = `The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.

${UPDATE_SUMMARIZATION_INSTRUCTIONS}`;

export const TURN_PREFIX_SUMMARIZATION_PROMPT = `The messages above are earlier context from an ongoing conversation. Later messages are stored separately and do not need to be reconstructed.

Create a concise checkpoint of the user's request and the progress shown above. This checkpoint will be placed before the later messages so the conversation can continue with the necessary context.

## Original Request
[What did the user ask for?]

## Progress So Far
- [Key decisions and work completed in these messages]

## Context Needed to Continue
- [Information from these messages needed to understand the later work]

Only summarize information explicitly present above. Do not infer or recreate later messages.`;

export type SessionManagerLike = {
  fileEntries?: Array<SessionEntry | { type: string }>;
  byId?: Map<string, SessionEntry>;
  getBranch?: () => SessionEntry[];
  buildSessionProjection?: () => SessionProjection;
  appendMessage?: (message: unknown) => string;
};

export type SettingsManagerLike = {
  settings?: {
    compaction?: {
      reserveTokens?: number;
      keepRecentTokens?: number;
      modelOverrides?: Record<string, { reserveTokens?: number; keepRecentTokens?: number }>;
    };
  };
  getCompactionSettings?: (model?: {
    provider?: string;
    id?: string;
    contextWindow?: number;
  }) => CompactionSettings;
};

const guardedSessionManagers = new WeakSet<object>();
export const guardedSettingsManagers = new WeakSet<object>();
export const messageTokenMetricsCache = new WeakMap<
  object,
  { div4Tokens: number; weightedTokens: number }
>();
export const keepRecentCalibrationCache = new WeakMap<object, { key: string; value: number }>();
export const CUT_POINT_ROLES = new Set([
  'user',
  'assistant',
  'bashExecution',
  'custom',
  'branchSummary',
  'compactionSummary',
]);

function normalizeSessionMessageObject(message: Record<string, unknown>): boolean {
  const role = message.role;
  if (role === 'assistant' && !Array.isArray(message.content)) {
    message.content =
      typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : [];
    messageTokenMetricsCache.delete(message);
    return true;
  }
  if ((role === 'user' || role === 'toolResult') && message.content == null) {
    message.content = [];
    messageTokenMetricsCache.delete(message);
    return true;
  }
  if (role === 'system' && message.content == null) {
    message.content = '';
    messageTokenMetricsCache.delete(message);
    return true;
  }
  return false;
}

/**
 * Installs three runtime safeguards on a Pi SessionManager instance without
 * modifying persisted JSONL bytes on disk:
 * 1. Normalizes legacy string/null assistant content in memory so JSONL resume
 *    never throws `msg.content.some is not a function`.
 * 2. Zeroes stale pre-compaction assistant usage in `buildSessionProjection()`
 *    so token clamping cannot reuse old usage after compaction or context edits.
 * 3. Ensures post-compaction assistant timestamps strictly exceed the latest
 *    compaction entry timestamp even within the same millisecond.
 */
export function installPiSessionManagerGuards(manager: unknown): void {
  if (!manager || typeof manager !== 'object' || guardedSessionManagers.has(manager)) {
    return;
  }
  const typed = manager as SessionManagerLike;
  if (
    typeof typed.buildSessionProjection !== 'function' &&
    typeof typed.appendMessage !== 'function' &&
    !Array.isArray(typed.fileEntries)
  ) {
    return;
  }
  guardedSessionManagers.add(manager);

  if (Array.isArray(typed.fileEntries)) {
    for (const entry of typed.fileEntries) {
      if (entry && entry.type === 'message' && 'message' in entry && entry.message) {
        normalizeSessionMessageObject(entry.message as unknown as Record<string, unknown>);
      }
    }
  }
  if (typed.byId instanceof Map) {
    for (const entry of typed.byId.values()) {
      if (entry && entry.type === 'message' && entry.message) {
        normalizeSessionMessageObject(entry.message as unknown as Record<string, unknown>);
      }
    }
  }

  if (typeof typed.buildSessionProjection === 'function') {
    const origBuildProjection = typed.buildSessionProjection;
    typed.buildSessionProjection = function guardedBuildSessionProjection(): SessionProjection {
      const projection = origBuildProjection.call(this);
      const path = typeof typed.getBranch === 'function' ? typed.getBranch.call(this) : [];
      const boundary = path.findLastIndex(
        (entry: SessionEntry) => entry.type === 'context_edit' || entry.type === 'compaction',
      );
      const freshSourceIds = new Set<string>(
        boundary >= 0 ? path.slice(boundary + 1).map((entry: SessionEntry) => entry.id) : [],
      );
      let modified = false;
      for (const projected of projection.entries) {
        const isStaleAssistant =
          boundary >= 0 &&
          !freshSourceIds.has(projected.sourceEntry.id) &&
          projected.sourceEntry.type === 'message' &&
          projected.sourceEntry.message.role === 'assistant';
        for (let i = 0; i < projected.messages.length; i++) {
          const message = projected.messages[i] as unknown as Record<string, unknown>;
          if (normalizeSessionMessageObject(message)) {
            modified = true;
          }
          if (isStaleAssistant && message.role === 'assistant' && message.usage) {
            const usage = message.usage as Record<string, unknown>;
            projected.messages[i] = {
              ...(message as Record<string, unknown>),
              usage: {
                ...usage,
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
              },
            } as unknown as (typeof projected.messages)[number];
            modified = true;
          }
        }
      }
      if (modified) {
        projection.messages = projection.entries.flatMap(
          (entry: SessionProjection['entries'][number]) => entry.messages,
        );
      }
      return projection;
    };
  }

  if (typeof typed.appendMessage === 'function') {
    const origAppendMessage = typed.appendMessage;
    typed.appendMessage = function guardedAppendMessage(message: unknown): string {
      if (message && typeof message === 'object') {
        const msg = message as Record<string, unknown>;
        normalizeSessionMessageObject(msg);
        if (
          msg.role === 'assistant' &&
          typeof msg.timestamp === 'number' &&
          typeof typed.getBranch === 'function'
        ) {
          const branch = typed.getBranch.call(this);
          for (let i = branch.length - 1; i >= 0; i--) {
            const entry = branch[i];
            if (entry.type === 'compaction') {
              const compactionMs = new Date(entry.timestamp).getTime();
              if (Number.isFinite(compactionMs) && msg.timestamp <= compactionMs) {
                msg.timestamp = compactionMs + 1;
              }
              break;
            }
          }
        }
      }
      return origAppendMessage.call(this, message);
    };
  }
}
