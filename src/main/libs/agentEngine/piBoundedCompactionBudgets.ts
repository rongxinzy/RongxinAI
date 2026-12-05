import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { SessionProjection } from '@earendil-works/pi-coding-agent';
import {
  CUT_POINT_ROLES,
  DEFAULT_KEEP_RECENT_TOKENS,
  DEFAULT_RESERVE_TOKENS,
  ESTIMATED_IMAGE_CHARS,
  type SessionManagerLike,
  type SettingsManagerLike,
  calculateUsageTokens,
  detectContextOverflowSync,
  guardedSettingsManagers,
  keepRecentCalibrationCache,
  messageTokenMetricsCache,
} from './piBoundedCompactionSessionGuards';

export function computePiCompactionDefaults(contextWindow?: number): {
  reserveTokens: number;
  keepRecentTokens: number;
} {
  if (typeof contextWindow !== 'number' || contextWindow <= 0) {
    return {
      reserveTokens: DEFAULT_RESERVE_TOKENS,
      keepRecentTokens: DEFAULT_KEEP_RECENT_TOKENS,
    };
  }
  return {
    reserveTokens: Math.min(DEFAULT_RESERVE_TOKENS, Math.max(1, Math.floor(contextWindow * 0.25))),
    keepRecentTokens: Math.min(
      DEFAULT_KEEP_RECENT_TOKENS,
      Math.max(1, Math.floor(contextWindow * 0.5)),
    ),
  };
}

function estimateTextChars(text: string): { div4Chars: number; weightedTokens: number } {
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) nonAscii++;
  }
  const ascii = text.length - nonAscii;
  return {
    div4Chars: text.length,
    weightedTokens: Math.ceil(ascii / 4 + nonAscii * 1.25),
  };
}

export function estimateWeightedTokens(text: string): number {
  return estimateTextChars(text).weightedTokens;
}

export function estimateMessageTokenMetrics(message: unknown): {
  div4Tokens: number;
  weightedTokens: number;
} {
  if (!message || typeof message !== 'object') return { div4Tokens: 0, weightedTokens: 0 };
  const cached = messageTokenMetricsCache.get(message);
  if (cached) return cached;
  const msg = message as {
    role?: unknown;
    content?: unknown;
    details?: unknown;
    summary?: unknown;
    customType?: unknown;
  };
  let chars = 0;
  let weighted = 0;
  const addText = (text: string) => {
    const metrics = estimateTextChars(text);
    chars += metrics.div4Chars;
    weighted += metrics.weightedTokens;
  };
  if (typeof msg.content === 'string') {
    addText(msg.content);
  } else if (Array.isArray(msg.content)) {
    for (const block of msg.content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as {
        type?: unknown;
        text?: unknown;
        thinking?: unknown;
        name?: unknown;
        arguments?: unknown;
      };
      if (b.type === 'text' && typeof b.text === 'string') addText(b.text);
      else if (b.type === 'thinking' && typeof b.thinking === 'string') addText(b.thinking);
      else if (b.type === 'toolCall') {
        const serialized = `${String(b.name ?? '')}${JSON.stringify(b.arguments ?? {})}`;
        addText(serialized);
      } else if (b.type === 'image') {
        chars += ESTIMATED_IMAGE_CHARS;
        weighted += Math.ceil(ESTIMATED_IMAGE_CHARS / 4);
      }
    }
  } else if (typeof msg.summary === 'string') {
    addText(msg.summary);
  }
  const metrics = {
    div4Tokens: Math.ceil(chars / 4),
    weightedTokens: weighted,
  };
  messageTokenMetricsCache.set(message, metrics);
  return metrics;
}

function getLastValidUsageTokens(
  messages: readonly unknown[],
): { tokens: number; index: number } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i] as Partial<AssistantMessage> | undefined;
    if (
      msg &&
      msg.role === 'assistant' &&
      msg.stopReason !== 'aborted' &&
      msg.stopReason !== 'error' &&
      msg.usage
    ) {
      const tokens = calculateUsageTokens(msg.usage);
      if (tokens > 0) return { tokens, index: i };
    }
  }
  return null;
}

export function estimateProjectedDiv4Tokens(projection: SessionProjection): number {
  const usageInfo = getLastValidUsageTokens(projection.messages);
  if (usageInfo) {
    let trailing = 0;
    for (let i = usageInfo.index + 1; i < projection.messages.length; i++) {
      trailing += estimateMessageTokenMetrics(projection.messages[i]).div4Tokens;
    }
    return usageInfo.tokens + trailing;
  }
  let total = 0;
  for (const message of projection.messages) {
    total += estimateMessageTokenMetrics(message).div4Tokens;
  }
  return total;
}

export function estimateProjectedWeightedTokens(projection: SessionProjection): number {
  const usageInfo = getLastValidUsageTokens(projection.messages);
  if (usageInfo) {
    let trailing = 0;
    for (let i = usageInfo.index + 1; i < projection.messages.length; i++) {
      trailing += estimateMessageTokenMetrics(projection.messages[i]).weightedTokens;
    }
    return usageInfo.tokens + trailing;
  }
  let total = 0;
  for (const message of projection.messages) {
    total += estimateMessageTokenMetrics(message).weightedTokens;
  }
  return total;
}

function calibrateKeepRecentTokens(
  sessionManager: SessionManagerLike,
  contextWindow: number,
  reserveTokens: number,
  baseKeepRecentTokens: number,
): number {
  const branch = sessionManager.getBranch?.() ?? [];
  const lastId = branch[branch.length - 1]?.id ?? '';
  const cacheKey = `${branch.length}:${lastId}:${contextWindow}:${reserveTokens}:${baseKeepRecentTokens}`;
  const cached = keepRecentCalibrationCache.get(sessionManager);
  if (cached?.key === cacheKey) {
    return cached.value;
  }

  let keepRecentTokens = baseKeepRecentTokens;
  const projection = sessionManager.buildSessionProjection?.();
  if (projection) {
    let estimatedNonSystemDiv4 = 0;
    let weightedNonSystem = 0;
    for (const message of projection.messages) {
      if ((message as { role?: unknown }).role === 'system') continue;
      const metrics = estimateMessageTokenMetrics(message);
      estimatedNonSystemDiv4 += metrics.div4Tokens;
      weightedNonSystem += metrics.weightedTokens;
    }
    const totalProjectionDiv4 = estimateProjectedDiv4Tokens(projection);
    let branchPressureTokens = 0;
    let hasOverflowed = false;
    for (let i = branch.length - 1; i >= 0; i--) {
      const entry = branch[i];
      if (entry.type === 'compaction') break;
      if (entry.type !== 'message' || entry.message.role !== 'assistant') continue;
      const assistant = entry.message as AssistantMessage;
      const usageTokens = assistant.usage ? calculateUsageTokens(assistant.usage) : 0;
      const explicitOverflow =
        assistant.stopReason === 'error' && detectContextOverflowSync(assistant, contextWindow);
      if (usageTokens > 0 || explicitOverflow || assistant.stopReason === 'length') {
        branchPressureTokens = Math.max(usageTokens, explicitOverflow ? contextWindow : 0);
        hasOverflowed = explicitOverflow || assistant.stopReason === 'length';
        break;
      }
    }
    const effectivePressure = Math.max(
      totalProjectionDiv4,
      weightedNonSystem,
      branchPressureTokens,
    );
    if (estimatedNonSystemDiv4 > 0 && effectivePressure > estimatedNonSystemDiv4) {
      const tokenScale = effectivePressure / estimatedNonSystemDiv4;
      keepRecentTokens = Math.max(1, Math.floor(keepRecentTokens / tokenScale));
    }
    if (effectivePressure > contextWindow - reserveTokens || hasOverflowed) {
      // Never let keepRecentTokens suppress a required compaction:
      // 1) when total history is small in chars/4, or
      // 2) when messages strictly after the first post-compaction cut point total
      //    <= keepRecentTokens (e.g. a long script at boundaryStart would absorb the
      //    remaining budget during backward scan and leave zero summarizable prefix).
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
          entry.messages.some(message =>
            CUT_POINT_ROLES.has((message as { role?: string }).role ?? ''),
          )
        ) {
          cutPoints.push(i);
        }
      }
      let tokensAfterFirstCutPoint = 0;
      if (cutPoints.length >= 2) {
        for (let i = cutPoints[0]! + 1; i < activeEntries.length; i++) {
          for (const message of activeEntries[i]!.messages) {
            if ((message as { role?: unknown }).role === 'system') continue;
            tokensAfterFirstCutPoint += estimateMessageTokenMetrics(message).div4Tokens;
          }
        }
      }
      if (
        (estimatedNonSystemDiv4 > 0 && estimatedNonSystemDiv4 <= keepRecentTokens) ||
        (cutPoints.length >= 2 && tokensAfterFirstCutPoint <= keepRecentTokens)
      ) {
        keepRecentTokens = 0;
      }
    }
  }

  keepRecentCalibrationCache.set(sessionManager, { key: cacheKey, value: keepRecentTokens });
  return keepRecentTokens;
}

/**
 * Scales default compaction budgets (`reserveTokens` and `keepRecentTokens`) to
 * the model's context window and calibrates `keepRecentTokens` lazily against
 * provider usage / non-ASCII token density when cut-point selection runs.
 */
export function installPiCompactionSettingsGuard(
  settingsManager: unknown,
  getSessionManager?: () => unknown,
): void {
  if (
    !settingsManager ||
    typeof settingsManager !== 'object' ||
    guardedSettingsManagers.has(settingsManager)
  ) {
    return;
  }
  const typed = settingsManager as SettingsManagerLike;
  if (typeof typed.getCompactionSettings !== 'function') return;
  guardedSettingsManagers.add(settingsManager);

  const origGetCompactionSettings = typed.getCompactionSettings;
  typed.getCompactionSettings = function guardedGetCompactionSettings(model) {
    const raw = origGetCompactionSettings.call(this, model);
    const compactionConfig = typed.settings?.compaction;
    const modelKey = model?.provider && model?.id ? `${model.provider}/${model.id}` : undefined;
    const modelOverride = modelKey ? compactionConfig?.modelOverrides?.[modelKey] : undefined;
    const defaults = computePiCompactionDefaults(model?.contextWindow);

    const hasExplicitReserve =
      modelOverride?.reserveTokens !== undefined || compactionConfig?.reserveTokens !== undefined;
    const hasExplicitKeepRecent =
      modelOverride?.keepRecentTokens !== undefined ||
      compactionConfig?.keepRecentTokens !== undefined;

    const reserveTokens = hasExplicitReserve ? raw.reserveTokens : defaults.reserveTokens;
    const baseKeepRecentTokens = hasExplicitKeepRecent
      ? raw.keepRecentTokens
      : defaults.keepRecentTokens;

    const sessionManager = getSessionManager?.() as SessionManagerLike | undefined;
    const contextWindow = model?.contextWindow;
    if (
      !hasExplicitKeepRecent &&
      sessionManager &&
      typeof sessionManager.buildSessionProjection === 'function' &&
      typeof sessionManager.getBranch === 'function' &&
      typeof contextWindow === 'number' &&
      contextWindow > 0
    ) {
      // Defer full-branch scanning until prepareCompaction or oversized pre-flight actually reads keepRecentTokens.
      let computedKeepRecentTokens: number | undefined;
      return {
        enabled: raw.enabled,
        reserveTokens,
        get keepRecentTokens(): number {
          computedKeepRecentTokens ??= calibrateKeepRecentTokens(
            sessionManager,
            contextWindow,
            reserveTokens,
            baseKeepRecentTokens,
          );
          return computedKeepRecentTokens;
        },
      };
    }

    return {
      enabled: raw.enabled,
      reserveTokens,
      keepRecentTokens: baseKeepRecentTokens,
    };
  };
}
