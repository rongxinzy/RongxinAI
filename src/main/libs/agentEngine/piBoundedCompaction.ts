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
import type { CompactionSettings, SessionEntry } from '@earendil-works/pi-coding-agent';
import { clampMagpieMaxTokensToContext } from './piMagpieApiGuard';
import {
  CUT_POINT_ROLES,
  SUMMARIZATION_PROMPT,
  SUMMARIZATION_SYSTEM_PROMPT,
  TURN_PREFIX_SUMMARIZATION_PROMPT,
  UPDATE_SUMMARIZATION_PROMPT,
  type CompactionPreparation,
  type SessionManagerLike,
  extractContentText,
  installPiSessionManagerGuards,
  loadPiAi,
  registerPiOverflowDetector,
} from './piBoundedCompactionSessionGuards';
import {
  computePiCompactionDefaults,
  estimateMessageTokenMetrics,
  estimateProjectedWeightedTokens,
  estimateWeightedTokens,
  installPiCompactionSettingsGuard,
} from './piBoundedCompactionBudgets';
import { truncateToolTextHeadTail } from './piToolOutputLimit';

export {
  computePiCompactionDefaults,
  installPiCompactionSettingsGuard,
  installPiSessionManagerGuards,
  registerPiOverflowDetector,
};

function combineUsageTotals(first: Usage, second: Usage): Usage {
  return {
    input: first.input + second.input,
    output: first.output + second.output,
    cacheRead: first.cacheRead + second.cacheRead,
    cacheWrite: first.cacheWrite + second.cacheWrite,
    ...(first.reasoning !== undefined || second.reasoning !== undefined
      ? { reasoning: (first.reasoning ?? 0) + (second.reasoning ?? 0) }
      : {}),
    totalTokens: first.totalTokens + second.totalTokens,
    cost: {
      input: first.cost.input + second.cost.input,
      output: first.cost.output + second.cost.output,
      cacheRead: first.cost.cacheRead + second.cost.cacheRead,
      cacheWrite: first.cost.cacheWrite + second.cost.cacheWrite,
      total: first.cost.total + second.cost.total,
    },
  };
}

function getSummarizationFailure(response: AssistantMessage, label: string): string | undefined {
  if (response.stopReason === 'error') {
    return `${label} failed: ${response.errorMessage || 'Unknown error'}`;
  }
  if (response.stopReason === 'length') {
    return `${label} failed: generation hit the token cap and the summary is incomplete`;
  }
  return undefined;
}

function buildSummarizationContext(promptText: string): TranscriptContext {
  return {
    messages: [
      {
        role: 'system',
        content: SUMMARIZATION_SYSTEM_PROMPT,
        timestamp: 0,
      },
      {
        role: 'user',
        content: [{ type: 'text', text: promptText }],
        timestamp: Date.now(),
      },
    ],
  } as unknown as TranscriptContext;
}

function formatFileOperationsFromPreparation(fileOps: CompactionPreparation['fileOps']): {
  readFiles: string[];
  modifiedFiles: string[];
  formatted: string;
} {
  const edited = fileOps?.edited ?? new Set<string>();
  const written = fileOps?.written ?? new Set<string>();
  const read = fileOps?.read ?? new Set<string>();
  const modified = new Set<string>([...edited, ...written]);
  const readFiles = [...read].filter(file => !modified.has(file)).sort();
  const modifiedFiles = [...modified].sort();
  const sections: string[] = [];
  if (readFiles.length > 0) sections.push(`<read-files>\n${readFiles.join('\n')}\n</read-files>`);
  if (modifiedFiles.length > 0) {
    sections.push(`<modified-files>\n${modifiedFiles.join('\n')}\n</modified-files>`);
  }
  return {
    readFiles,
    modifiedFiles,
    formatted: sections.length > 0 ? `\n\n${sections.join('\n\n')}` : '',
  };
}

/**
 * Recursively splits oversized summarization source text at line/word/surrogate-safe
 * boundaries so checkpoint generation always stays inside the model window, and
 * rejects truncated (`stopReason === 'length'`) or unreduced summaries atomically.
 */
export async function completeBoundedSummary(
  model: Model<any>,
  source: string,
  buildContext: (text: string) => TranscriptContext,
  complete: (context: TranscriptContext) => Promise<AssistantMessage>,
  signal?: AbortSignal,
  label = 'Summarization',
): Promise<AssistantMessage> {
  const { isContextOverflow } = await loadPiAi();
  let usage: Usage | undefined;
  const summarize = async (text: string, part = false): Promise<AssistantMessage> => {
    signal?.throwIfAborted();
    const prefix = part
      ? 'This is a contiguous excerpt or ordered partial summaries. It may start or end inside a message. Summarize only the information present.\n\n'
      : '';
    const context = buildContext(`${prefix}${text}`);
    let available: number;
    try {
      available = clampMagpieMaxTokensToContext(
        model,
        buildContext(prefix),
        Number.MAX_SAFE_INTEGER,
      );
    } catch {
      throw new Error('Summary instructions leave no room for source text in the model context');
    }
    let fits = true;
    try {
      const minimumOutput = Math.min(model.maxTokens, 4096, Math.max(1, Math.floor(available / 2)));
      fits = clampMagpieMaxTokensToContext(model, context, model.maxTokens) >= minimumOutput;
    } catch {
      fits = false;
    }
    if (fits) {
      const response = await complete(context);
      usage = usage ? combineUsageTotals(usage, response.usage) : response.usage;
      signal?.throwIfAborted();
      if (!isContextOverflow(response)) {
        const failure = getSummarizationFailure(response, label);
        if (failure) throw new Error(failure);
        if (response.content.some(block => block.type === 'toolCall')) {
          throw new Error(`${label} attempted to call a tool`);
        }
        if (response.stopReason !== 'stop') {
          throw new Error(`${label} failed: ${response.stopReason}`);
        }
        if (!extractContentText(response.content).trim()) {
          throw new Error(`${label} returned an empty summary`);
        }
        return response;
      }
    }
    let middle = Math.floor(text.length / 2);
    let boundary = text.lastIndexOf('\n', middle - 1);
    if (boundary < Math.floor(middle / 2)) boundary = text.lastIndexOf(' ', middle - 1);
    if (boundary >= Math.floor(middle / 2)) middle = boundary + 1;
    const before = text.charCodeAt(middle - 1);
    const after = text.charCodeAt(middle);
    if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) {
      middle--;
    }
    if (middle <= 0 || middle >= text.length) {
      throw new Error('Summary instructions leave no room for source text in the model context');
    }
    const left = await summarize(text.slice(0, middle), true);
    const right = await summarize(text.slice(middle), true);
    const merged = `<earlier-summary>\n${extractContentText(left.content)}\n</earlier-summary>\n<later-summary>\n${extractContentText(right.content)}\n</later-summary>`;
    if (merged.length >= text.length) {
      throw new Error('Summarization did not reduce the oversized history');
    }
    return summarize(merged, true);
  };
  const result = await summarize(source);
  return { ...result, usage: usage ?? result.usage };
}

/**
 * Zero-LLM deterministic structural check for a generated compaction summary:
 * verifies it is non-empty and strictly shrinks below `tokensBefore` and
 * `targetBudget`. If oversized, applies a deterministic head-tail truncation
 * fallback so corrupted/runaway summaries never inflate the session.
 */
export function enforcePostCompactionSummaryIntegrity(
  summary: string,
  params: { tokensBefore?: number; targetBudget?: number } = {},
): { summary: string; shrunk: boolean; truncated: boolean } {
  const trimmed = summary.trim();
  if (!trimmed) {
    throw new Error('Post-compaction check failed: summary is empty');
  }

  const summaryTokens = estimateWeightedTokens(trimmed);
  const tokensBeforeLimit =
    typeof params.tokensBefore === 'number' && params.tokensBefore > 0
      ? Math.max(1, params.tokensBefore - 1)
      : Number.POSITIVE_INFINITY;
  const targetBudgetLimit =
    typeof params.targetBudget === 'number' && params.targetBudget > 0
      ? params.targetBudget
      : Number.POSITIVE_INFINITY;
  const ceiling = Math.min(tokensBeforeLimit, targetBudgetLimit);

  if (!Number.isFinite(ceiling) || summaryTokens <= ceiling) {
    return { summary, shrunk: true, truncated: false };
  }

  console.warn(
    `[PiCompaction] post-compaction summary exceeded budget (summaryTokens=${summaryTokens}, ceiling=${ceiling}, tokensBefore=${params.tokensBefore ?? 'unknown'}); applying deterministic head-tail fallback`,
  );

  // Conservative char budget using worst-case CJK weight (1.25 tokens/char).
  let maxChars = Math.max(1, Math.floor(ceiling / 1.25));
  let fallback = truncateToolTextHeadTail(trimmed, maxChars).text;
  while (fallback.length > 1 && estimateWeightedTokens(fallback) > ceiling) {
    maxChars = Math.max(1, Math.floor(maxChars * 0.8));
    fallback = truncateToolTextHeadTail(trimmed, maxChars).text;
  }
  return {
    summary: fallback || trimmed.slice(0, 1),
    shrunk: estimateWeightedTokens(fallback) <= ceiling,
    truncated: true,
  };
}

export async function runBoundedCompaction(params: {
  preparation: CompactionPreparation;
  model: Model<any>;
  streamFn: (
    model: Model<any>,
    context: TranscriptContext,
    options?: Record<string, unknown>,
  ) => Promise<{ result(): Promise<AssistantMessage> }> | { result(): Promise<AssistantMessage> };
  customInstructions?: string;
  signal?: AbortSignal;
  thinkingLevel?: string;
  retry?: RetryPolicy;
}): Promise<{
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  usage: Usage;
  details: { readFiles: string[]; modifiedFiles: string[] };
}> {
  const { preparation, model, streamFn, customInstructions, signal, thinkingLevel, retry } = params;
  const {
    firstKeptEntryId,
    messagesToSummarize,
    turnPrefixMessages,
    isSplitTurn,
    tokensBefore,
    previousSummary,
    fileOps,
  } = preparation;
  if (!firstKeptEntryId) {
    throw new Error('First kept entry has no UUID - session may need migration');
  }
  const [{ retryAssistantCall, uuidv7 }, { convertToLlm, serializeConversation }] =
    await Promise.all([loadPiAi(), import('@earendil-works/pi-coding-agent')]);
  const complete = (context: TranscriptContext) => {
    const options: Record<string, unknown> = {
      signal,
      cacheRetention: 'none',
      sessionId: uuidv7(),
      ...(model.reasoning && thinkingLevel && thinkingLevel !== 'off'
        ? { reasoning: thinkingLevel }
        : {}),
    };
    const produce = async () => (await streamFn(model, context, options)).result();
    return retryAssistantCall(produce, retry, signal);
  };

  const summarizeMessages = async (
    messages: typeof messagesToSummarize,
    instructionsPrompt: string,
    includePreviousSummary: boolean,
    label: string,
    wrapPrefix: (source: string) => string,
  ): Promise<{ text: string; usage: Usage }> => {
    const serialized = serializeConversation(convertToLlm(messages));
    let source = `${wrapPrefix(serialized)}`;
    if (includePreviousSummary && previousSummary) {
      source += `<previous-summary>\n${previousSummary}\n</previous-summary>`;
    }
    const response = await completeBoundedSummary(
      model,
      source.trimEnd(),
      text => buildSummarizationContext(`${text}\n\n${instructionsPrompt}`),
      complete,
      signal,
      label,
    );
    return { text: extractContentText(response.content), usage: response.usage };
  };

  let basePrompt = previousSummary ? UPDATE_SUMMARIZATION_PROMPT : SUMMARIZATION_PROMPT;
  if (customInstructions) {
    basePrompt = `${basePrompt}\n\nAdditional focus: ${customInstructions}`;
  }

  let summary: string;
  let usage: Usage;
  if (isSplitTurn && turnPrefixMessages.length > 0) {
    let historyText = previousSummary ?? 'No prior history.';
    let historyUsage: Usage | undefined;
    if (messagesToSummarize.length > 0) {
      const historyResult = await summarizeMessages(
        messagesToSummarize,
        basePrompt,
        Boolean(previousSummary),
        'Summarization',
        serialized => `<conversation>\n${serialized}\n</conversation>\n\n`,
      );
      historyText = historyResult.text;
      historyUsage = historyResult.usage;
    }
    let turnInstructions = TURN_PREFIX_SUMMARIZATION_PROMPT;
    if (customInstructions) {
      turnInstructions = `${turnInstructions}\n\nAdditional focus: ${customInstructions}`;
    }
    const turnResult = await summarizeMessages(
      turnPrefixMessages,
      turnInstructions,
      false,
      'Turn prefix summarization',
      serialized => `# Conversation\n${serialized}`,
    );
    summary = `${historyText}\n\n---\n\n**Turn Context (split turn):**\n\n${turnResult.text}`;
    usage = historyUsage ? combineUsageTotals(historyUsage, turnResult.usage) : turnResult.usage;
  } else {
    const historyResult = await summarizeMessages(
      messagesToSummarize,
      basePrompt,
      Boolean(previousSummary),
      'Summarization',
      serialized => `<conversation>\n${serialized}\n</conversation>\n\n`,
    );
    summary = historyResult.text;
    usage = historyResult.usage;
  }

  const fileSections = formatFileOperationsFromPreparation(fileOps);
  summary += fileSections.formatted;
  const targetBudget =
    typeof model.contextWindow === 'number' && model.contextWindow > 0
      ? Math.max(
          1,
          model.contextWindow - computePiCompactionDefaults(model.contextWindow).reserveTokens,
        )
      : undefined;
  const checked = enforcePostCompactionSummaryIntegrity(summary, {
    tokensBefore,
    targetBudget,
  });
  return {
    summary: checked.summary,
    firstKeptEntryId,
    tokensBefore,
    usage,
    details: {
      readFiles: fileSections.readFiles,
      modifiedFiles: fileSections.modifiedFiles,
    },
  };
}

/**
 * Triggers bounded pre-flight compaction before sending a prompt when an
 * existing resumed history already exceeds the model's compaction threshold.
 */
export async function compactPiSessionIfOversizedBeforePrompt(params: {
  session: { compact?: (customInstructions?: string) => Promise<unknown> };
  sessionManager: unknown;
  settingsManager?: { getCompactionSettings?: (model?: unknown) => CompactionSettings } | null;
  model: Record<string, unknown>;
  promptText: string;
  active: { lastCompactionError?: Error };
}): Promise<void> {
  const { session, sessionManager, settingsManager, model, promptText, active } = params;
  const typedManager = sessionManager as SessionManagerLike | undefined;
  const contextWindow = model?.contextWindow;
  if (
    !typedManager ||
    typeof typedManager.buildSessionProjection !== 'function' ||
    typeof typedManager.getBranch !== 'function' ||
    typeof session.compact !== 'function' ||
    typeof contextWindow !== 'number' ||
    contextWindow <= 0
  ) {
    return;
  }
  const settings = settingsManager?.getCompactionSettings?.(model);
  if (settings?.enabled === false) return;
  const branch = typedManager.getBranch();
  if (branch.length === 0 || branch[branch.length - 1]?.type === 'compaction') {
    return;
  }
  const projection = typedManager.buildSessionProjection();
  const prevCompactionIndex = projection.entries.findIndex(
    entry => entry.sourceEntry.type === 'compaction' && entry.messages.length > 0,
  );
  const boundaryStart = prevCompactionIndex >= 0 ? prevCompactionIndex + 1 : 0;
  const activeEntries = projection.entries.slice(boundaryStart);
  const cutPoints: number[] = [];
  for (let i = 0; i < activeEntries.length; i++) {
    const entry = activeEntries[i]!;
    if (
      entry.sourceEntry.type !== 'compaction' &&
      entry.messages.some(message => CUT_POINT_ROLES.has((message as { role?: string }).role ?? ''))
    ) {
      cutPoints.push(i);
    }
  }
  if (cutPoints.length < 2) {
    return;
  }
  const projectedTokens =
    estimateProjectedWeightedTokens(projection) + estimateWeightedTokens(promptText);
  const reserveTokens =
    settings?.reserveTokens ?? computePiCompactionDefaults(contextWindow).reserveTokens;
  if (projectedTokens <= contextWindow - reserveTokens) {
    return;
  }
  const firstCutPointIndex = cutPoints[0]!;
  let tokensAfterFirstCutPoint = 0;
  for (let i = firstCutPointIndex + 1; i < activeEntries.length; i++) {
    for (const message of activeEntries[i]!.messages) {
      if ((message as { role?: unknown }).role === 'system') continue;
      tokensAfterFirstCutPoint += estimateMessageTokenMetrics(message).weightedTokens;
    }
  }
  const keepRecentTokens =
    settings?.keepRecentTokens ?? computePiCompactionDefaults(contextWindow).keepRecentTokens;
  if (tokensAfterFirstCutPoint === 0 || tokensAfterFirstCutPoint < keepRecentTokens) {
    return;
  }
  active.lastCompactionError = undefined;
  try {
    await session.compact();
  } catch (error) {
    const realError = active.lastCompactionError;
    active.lastCompactionError = undefined;
    if (
      !realError &&
      error instanceof Error &&
      (error.message === 'Nothing to compact (session too small)' ||
        error.message === 'Already compacted')
    ) {
      return;
    }
    throw realError ?? error;
  }
  if (active.lastCompactionError) {
    const realError = active.lastCompactionError;
    active.lastCompactionError = undefined;
    throw realError;
  }
  const postProjection = typedManager.buildSessionProjection();
  const postProjectedTokens =
    estimateProjectedWeightedTokens(postProjection) + estimateWeightedTokens(promptText);
  if (postProjectedTokens >= projectedTokens) {
    console.warn(
      `[PiCompaction] pre-flight compaction did not shrink projected tokens (before=${projectedTokens}, after=${postProjectedTokens})`,
    );
  }
}
