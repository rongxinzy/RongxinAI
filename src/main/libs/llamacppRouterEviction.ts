import type { LlamaCppRouterModelSlots } from './llamacppRouterStatus';
import { LLAMACPP_ROUTER_SLOTS_BUSY_UNKNOWN } from './llamacppRouterStatus';

/**
 * App-side capacity planning for the llama-server router. The router's own
 * --models-max LRU is unsafe (it evicts models mid-stream and evicts healthy
 * models before a doomed load), so the router runs with `--models-max 0` and
 * the app decides evictions: candidates are ordered least-recently-used first,
 * and a model is only evictable when its /slots probe succeeded and reports no
 * slot processing. Unknown or busy slot state always blocks eviction.
 */
export type LlamaCppRouterEvictionCandidate = {
  modelName: string;
  /** Residency last-used timestamp (ms); missing entries sort as never used. */
  lastUsedAt?: number;
  /** True when the model is pinned (e.g. Forever residency) and must not be evicted. */
  pinned?: boolean;
  /** True when the model holds an active residency lease (e.g. Pi Agent run). */
  inUse?: boolean;
  /** Lower bound position from the router's listing order as an LRU fallback. */
  routerOrder: number;
};

export type LlamaCppRouterEvictionPlan = {
  /** Evictable models in eviction order (LRU first). */
  evictable: string[];
  /** Candidates that must be kept, with the reason they are protected. */
  protected: Array<{ modelName: string; reason: 'busy' | 'unknown' | 'pinned' | 'in-use' }>;
};

const LLAMACPP_ROUTER_EVICTION_NEVER_USED_LAST_USED_AT = Number.NEGATIVE_INFINITY;

export function planLlamaCppRouterEviction(input: {
  candidates: LlamaCppRouterEvictionCandidate[];
  slotsByModel: ReadonlyMap<string, LlamaCppRouterModelSlots>;
}): LlamaCppRouterEvictionPlan {
  const ordered = [...input.candidates].sort(compareEvictionCandidates);
  const evictable: string[] = [];
  const protectedEntries: LlamaCppRouterEvictionPlan['protected'] = [];
  const seen = new Set<string>();

  for (const candidate of ordered) {
    const modelName = candidate.modelName.trim();
    if (!modelName || seen.has(modelName)) continue;
    seen.add(modelName);

    if (candidate.pinned) {
      protectedEntries.push({ modelName, reason: 'pinned' });
      continue;
    }

    if (candidate.inUse) {
      protectedEntries.push({ modelName, reason: 'in-use' });
      continue;
    }

    const slots = input.slotsByModel.get(modelName);
    if (!slots || slots === LLAMACPP_ROUTER_SLOTS_BUSY_UNKNOWN) {
      protectedEntries.push({ modelName, reason: 'unknown' });
      continue;
    }
    if (slots.busy) {
      protectedEntries.push({ modelName, reason: 'busy' });
      continue;
    }
    evictable.push(modelName);
  }

  return { evictable, protected: protectedEntries };
}

function compareEvictionCandidates(
  left: LlamaCppRouterEvictionCandidate,
  right: LlamaCppRouterEvictionCandidate,
): number {
  const leftLastUsed = left.lastUsedAt ?? LLAMACPP_ROUTER_EVICTION_NEVER_USED_LAST_USED_AT;
  const rightLastUsed = right.lastUsedAt ?? LLAMACPP_ROUTER_EVICTION_NEVER_USED_LAST_USED_AT;
  if (leftLastUsed !== rightLastUsed) return leftLastUsed - rightLastUsed;
  return left.routerOrder - right.routerOrder;
}

export type LlamaCppRouterEvictionUnloadReservation = {
  commitUnloaded: () => void;
  abort: () => void;
};

/**
 * Router-mode capacity recovery during a model load: evicts idle, non-pinned
 * models (LRU first, guarded by atomic unloading reservation and /slots probe —
 * never busy, pinned, in-use, or unknown ones) until the running count drops
 * below `limit`.
 */
export async function evictIdleLlamaCppRouterModelsForLoad(input: {
  limit: number;
  runningModelNames: string[];
  targetModelName: string;
  lastUsedAt?: (modelName: string) => number | undefined;
  isPinned?: (modelName: string) => boolean;
  isInUse?: (modelName: string) => boolean;
  tryBeginUnload?: (modelName: string) => LlamaCppRouterEvictionUnloadReservation | null;
  slotsBusy: (modelName: string) => Promise<boolean>;
  stopModel: (modelName: string) => Promise<unknown>;
  signal?: AbortSignal;
}): Promise<string[]> {
  const evicted: string[] = [];
  let running = input.runningModelNames.filter(name => name && name !== input.targetModelName);
  if (running.length < input.limit) return evicted;

  const throwIfAborted = () => {
    if (input.signal?.aborted) {
      throw input.signal.reason ?? new DOMException('Aborted', 'AbortError');
    }
  };
  throwIfAborted();

  const orderedCandidates: LlamaCppRouterEvictionCandidate[] = [];
  const seen = new Set<string>();
  for (const [routerOrder, rawName] of running.entries()) {
    const modelName = rawName.trim();
    if (!modelName || seen.has(modelName)) continue;
    seen.add(modelName);
    orderedCandidates.push({
      modelName,
      routerOrder,
      lastUsedAt: input.lastUsedAt?.(modelName),
    });
  }
  orderedCandidates.sort(compareEvictionCandidates);

  for (const candidate of orderedCandidates) {
    if (running.length < input.limit) break;
    throwIfAborted();
    const { modelName } = candidate;
    if (input.isPinned?.(modelName) === true || input.isInUse?.(modelName) === true) {
      continue;
    }

    const reservation = input.tryBeginUnload ? input.tryBeginUnload(modelName) : undefined;
    if (input.tryBeginUnload && !reservation) {
      continue;
    }

    let committed = false;
    try {
      const busy = await input.slotsBusy(modelName);
      throwIfAborted();
      if (busy || input.isPinned?.(modelName) === true || input.isInUse?.(modelName) === true) {
        continue;
      }
      const stopResult = await input.stopModel(modelName);
      if (
        stopResult &&
        typeof stopResult === 'object' &&
        'confirmed' in stopResult &&
        (stopResult as { confirmed?: unknown }).confirmed === false
      ) {
        continue;
      }
      reservation?.commitUnloaded();
      committed = true;
      evicted.push(modelName);
      running = running.filter(name => name !== modelName);
    } finally {
      if (!committed) {
        reservation?.abort();
      }
    }
  }
  return evicted;
}
