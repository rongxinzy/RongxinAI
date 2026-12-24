import { addAbortListener } from 'node:events';

import {
  LlamaCppModelResidencyMode,
  type LlamaCppModelResidencyMode as LlamaCppModelResidencyModeType,
} from '../../shared/llamacpp';

const DEFAULT_IDLE_MINUTES = 30;
const MIN_IDLE_MINUTES = 0;
const MAX_IDLE_MINUTES = 10_080;

export const LlamaCppModelResidencyState = {
  Unloaded: 'unloaded',
  Loading: 'loading',
  Ready: 'ready',
  InUse: 'in-use',
  Unloading: 'unloading',
} as const;
export type LlamaCppModelResidencyState =
  (typeof LlamaCppModelResidencyState)[keyof typeof LlamaCppModelResidencyState];

export type LlamaCppModelResidencyPolicy = {
  mode: LlamaCppModelResidencyModeType;
  idleMinutes?: number;
};

export type LlamaCppModelResidencySnapshot = {
  modelName: string;
  state: LlamaCppModelResidencyState;
  activeRequests: number;
  expiresAt?: number;
  policy: LlamaCppModelResidencyPolicy;
};

export type LlamaCppModelUnloadReservation = {
  /** Finalize the model as Unloaded after the router confirms unload. */
  commitUnloaded: () => void;
  /** Cancel the unload reservation and restore prior Ready state if still current. */
  abort: () => void;
};

type ModelRecord = LlamaCppModelResidencySnapshot & {
  activeLeaseIds: Set<number>;
  epoch: number;
  loading?: Promise<void>;
  loadingAbortController?: AbortController;
  loadingWaiters: number;
  unloading?: Promise<void>;
  resolveUnloading?: () => void;
};

type TimerApi = {
  now: () => number;
  setTimeout: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (timer: ReturnType<typeof setTimeout>) => void;
};

type LlamaCppModelResidencyManagerOptions = {
  unload: (modelName: string) => Promise<void>;
  getPolicy: (modelName: string) => LlamaCppModelResidencyPolicy | undefined;
  /** Optional live check so stale Ready/InUse records reload if the router or worker crashed. */
  isModelActuallyLoaded?: (modelName: string) => Promise<boolean> | boolean;
  timer?: TimerApi;
  onStateChanged?: (snapshot: LlamaCppModelResidencySnapshot) => void;
};

export class LlamaCppModelResidencyManager {
  private readonly records = new Map<string, ModelRecord>();
  private readonly unavailable = new Set<string>();
  private readonly timer: TimerApi;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private nextLeaseId = 0;

  constructor(private readonly options: LlamaCppModelResidencyManagerOptions) {
    this.timer =
      options.timer ??
      ({
        now: Date.now,
        setTimeout,
        clearTimeout,
      } satisfies TimerApi);
  }

  getSnapshot(modelName: string): LlamaCppModelResidencySnapshot | undefined {
    const record = this.records.get(modelName.trim());
    return record ? this.toSnapshot(record) : undefined;
  }

  hasActiveWork(): boolean {
    for (const record of this.records.values()) {
      if (record.loading || record.unloading || record.activeRequests > 0) return true;
    }
    return false;
  }

  markReady(modelName: string): void {
    const record = this.getOrCreateRecord(modelName);
    record.epoch += 1;
    if (record.activeRequests > 0) {
      record.state = LlamaCppModelResidencyState.InUse;
      record.expiresAt = undefined;
    } else {
      record.state = LlamaCppModelResidencyState.Ready;
      this.renewExpiry(record);
    }
    this.emit(record);
    this.scheduleExpiryTimer();
  }

  markUnloaded(modelName: string): void {
    this.markRecordUnloaded(this.getOrCreateRecord(modelName));
    this.scheduleExpiryTimer();
  }

  /**
   * Atomically reserves a model for unloading (`Ready -> Unloading`) so no
   * concurrent `retainModel`, `acquire`, or `ensureReady` can race with
   * eviction or idle expiry. Returns `null` if the model is pinned (`Forever`),
   * in use, already loading/unloading, or unavailable.
   */
  tryBeginUnload(
    modelName: string,
    options?: { allowUntracked?: boolean },
  ): LlamaCppModelUnloadReservation | null {
    const name = modelName.trim();
    if (!name || this.unavailable.has(name)) return null;
    const existing = this.records.get(name);
    if (!existing && !options?.allowUntracked) return null;

    const latestPolicy = normalizePolicy(this.options.getPolicy(name));
    if (latestPolicy.mode === LlamaCppModelResidencyMode.Forever) {
      if (existing && existing.policy.mode !== LlamaCppModelResidencyMode.Forever) {
        existing.policy = latestPolicy;
        existing.expiresAt = undefined;
        this.emit(existing);
        this.scheduleExpiryTimer();
      }
      return null;
    }

    if (existing) {
      if (
        existing.activeRequests > 0 ||
        existing.activeLeaseIds.size > 0 ||
        existing.loading ||
        existing.unloading ||
        existing.state === LlamaCppModelResidencyState.Loading ||
        existing.state === LlamaCppModelResidencyState.Unloading ||
        existing.state === LlamaCppModelResidencyState.InUse ||
        (existing.state === LlamaCppModelResidencyState.Unloaded && !options?.allowUntracked)
      ) {
        return null;
      }
    }

    const record = existing ?? this.getOrCreateRecord(name);
    const previousState = record.state;
    const generation = this.generation;
    const unloadEpoch = ++record.epoch;
    const unloadingDeferred = Promise.withResolvers<void>();
    record.policy = latestPolicy;
    record.state = LlamaCppModelResidencyState.Unloading;
    record.expiresAt = undefined;
    record.unloading = unloadingDeferred.promise;
    record.resolveUnloading = unloadingDeferred.resolve;
    this.emit(record);
    this.scheduleExpiryTimer();

    let settled = false;
    const finish = (unloaded: boolean): void => {
      if (settled) return;
      settled = true;
      if (generation === this.generation && record.epoch === unloadEpoch) {
        record.unloading = undefined;
        record.resolveUnloading = undefined;
        if (unloaded) {
          this.markRecordUnloaded(record);
        } else if (previousState === LlamaCppModelResidencyState.Ready) {
          record.epoch += 1;
          record.state = LlamaCppModelResidencyState.Ready;
          this.renewExpiry(record);
          this.emit(record);
        } else {
          this.markRecordUnloaded(record);
        }
        this.scheduleExpiryTimer();
      }
      unloadingDeferred.resolve();
    };

    return {
      commitUnloaded: () => finish(true),
      abort: () => finish(false),
    };
  }

  private markRecordUnloaded(record: ModelRecord): void {
    record.epoch += 1;
    const abortController = record.loadingAbortController;
    const resolveUnloading = record.resolveUnloading;
    record.state = LlamaCppModelResidencyState.Unloaded;
    record.expiresAt = undefined;
    record.loading = undefined;
    record.loadingAbortController = undefined;
    record.loadingWaiters = 0;
    record.unloading = undefined;
    record.resolveUnloading = undefined;
    record.activeLeaseIds.clear();
    record.activeRequests = 0;
    this.emit(record);
    abortController?.abort(new DOMException('The local model was unloaded.', 'AbortError'));
    resolveUnloading?.();
  }

  async ensureReady(
    modelName: string,
    load: (signal: AbortSignal) => Promise<void>,
    options?: { signal?: AbortSignal },
  ): Promise<void> {
    const name = modelName.trim();
    if (!name) throw new Error('Model name is required');
    const generation = this.generation;
    const signal = options?.signal;

    while (true) {
      this.assertGeneration(generation);
      throwIfAborted(signal);
      if (this.unavailable.has(name)) {
        throw new Error('The local model is being deleted.');
      }
      const record = this.getOrCreateRecord(name);

      if (record.unloading) {
        await raceWithOptionalAbort(
          record.unloading.catch((): undefined => undefined),
          signal,
        );
        this.assertGeneration(generation);
        continue;
      }

      if (
        record.state === LlamaCppModelResidencyState.Ready ||
        record.state === LlamaCppModelResidencyState.InUse
      ) {
        if (!this.options.isModelActuallyLoaded) return;
        const observedEpoch = record.epoch;
        const actuallyLoaded = await raceWithOptionalAbort(
          Promise.resolve(this.options.isModelActuallyLoaded(record.modelName)),
          signal,
        );
        this.assertGeneration(generation);
        throwIfAborted(signal);
        if (this.unavailable.has(record.modelName)) {
          throw new Error('The local model is being deleted.');
        }
        // Re-check state and epoch after awaiting live check so a concurrent
        // unload or state transition is serialized instead of racing.
        if (
          record.epoch !== observedEpoch ||
          record.unloading ||
          (record.state !== LlamaCppModelResidencyState.Ready &&
            record.state !== LlamaCppModelResidencyState.InUse)
        ) {
          continue;
        }
        if (actuallyLoaded) return;
        record.epoch += 1;
        record.state = LlamaCppModelResidencyState.Unloaded;
        record.expiresAt = undefined;
      }

      if (!record.loading) {
        const loadEpoch = ++record.epoch;
        const loadController = new AbortController();
        record.state = LlamaCppModelResidencyState.Loading;
        record.expiresAt = undefined;
        record.loadingAbortController = loadController;
        record.loadingWaiters = 0;
        this.emit(record);
        const loadPromise = Promise.resolve()
          .then(() => load(loadController.signal))
          .then(() => {
            this.assertGeneration(generation);
            if (record.epoch !== loadEpoch) {
              throw new DOMException('The local model load was superseded.', 'AbortError');
            }
            record.loading = undefined;
            record.loadingAbortController = undefined;
            record.loadingWaiters = 0;
            this.markReady(record.modelName);
          })
          .catch(error => {
            if (generation === this.generation && record.epoch === loadEpoch) {
              record.loading = undefined;
              record.loadingAbortController = undefined;
              record.loadingWaiters = 0;
              record.activeLeaseIds.clear();
              record.activeRequests = 0;
              record.state = LlamaCppModelResidencyState.Unloaded;
              record.expiresAt = undefined;
              this.emit(record);
              this.scheduleExpiryTimer();
            }
            throw error;
          });
        record.loading = loadPromise;
      }

      const pendingLoad = record.loading;
      const loadController = record.loadingAbortController;
      record.loadingWaiters += 1;
      let waiterActive = true;
      const releaseWaiter = (aborted: boolean) => {
        if (!waiterActive) return;
        waiterActive = false;
        if (record.loading === pendingLoad) {
          record.loadingWaiters = Math.max(0, record.loadingWaiters - 1);
          if (aborted && record.loadingWaiters === 0) {
            loadController?.abort(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
          }
        }
      };
      try {
        await raceWithOptionalAbort(pendingLoad, signal, () => releaseWaiter(true));
      } finally {
        releaseWaiter(Boolean(signal?.aborted));
      }

      this.assertGeneration(generation);
      throwIfAborted(signal);
      if (this.unavailable.has(record.modelName)) {
        throw new Error('The local model is being deleted.');
      }
      if (!record.unloading && isReadyOrInUseState(record.state)) {
        return;
      }
    }
  }

  async withModelUnavailable<T>(modelName: string, action: () => Promise<T>): Promise<T> {
    const name = modelName.trim();
    const record = this.records.get(name);
    if (
      this.unavailable.has(name) ||
      record?.state === LlamaCppModelResidencyState.Loading ||
      record?.state === LlamaCppModelResidencyState.Unloading ||
      record?.state === LlamaCppModelResidencyState.InUse ||
      (record?.activeRequests ?? 0) > 0
    ) {
      throw new Error('The local model is changing state.');
    }
    this.unavailable.add(name);
    try {
      return await action();
    } finally {
      this.unavailable.delete(name);
      this.scheduleExpiryTimer();
    }
  }

  async acquire(
    modelName: string,
    load: (signal: AbortSignal) => Promise<void>,
    options?: { signal?: AbortSignal },
  ): Promise<() => void> {
    const generation = this.generation;
    const record = this.getOrCreateRecord(modelName);
    while (true) {
      await this.ensureReady(record.modelName, load, options);
      this.assertGeneration(generation);
      throwIfAborted(options?.signal);
      if (this.unavailable.has(record.modelName)) {
        throw new Error('The local model is being deleted.');
      }
      if (
        record.unloading ||
        (record.state !== LlamaCppModelResidencyState.Ready &&
          record.state !== LlamaCppModelResidencyState.InUse)
      ) {
        continue;
      }
      const leaseId = ++this.nextLeaseId;
      record.activeLeaseIds.add(leaseId);
      record.activeRequests = record.activeLeaseIds.size;
      record.state = LlamaCppModelResidencyState.InUse;
      record.expiresAt = undefined;
      this.emit(record);
      this.scheduleExpiryTimer();

      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (generation === this.generation) this.release(record.modelName, leaseId);
      };
    }
  }

  /**
   * Holds an active residency lease on a tracked model (e.g. during an active
   * Pi Agent run across tool execution or approval waits) without loading it.
   * Returns an idempotent release handle; safely returns a no-op if untracked,
   * unavailable, or already unloaded/unloading.
   */
  retainModel(modelName: string): () => void {
    const name = modelName.trim();
    if (!name || this.unavailable.has(name)) return () => undefined;
    const record = this.records.get(name);
    if (
      !record ||
      record.unloading ||
      record.state === LlamaCppModelResidencyState.Unloaded ||
      record.state === LlamaCppModelResidencyState.Unloading
    ) {
      return () => undefined;
    }

    const generation = this.generation;
    const leaseId = ++this.nextLeaseId;
    record.activeLeaseIds.add(leaseId);
    record.activeRequests = record.activeLeaseIds.size;
    if (
      record.state === LlamaCppModelResidencyState.Ready ||
      record.state === LlamaCppModelResidencyState.InUse
    ) {
      record.state = LlamaCppModelResidencyState.InUse;
      record.expiresAt = undefined;
    }
    this.emit(record);
    this.scheduleExpiryTimer();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (generation === this.generation) this.release(record.modelName, leaseId);
    };
  }

  /** Re-reads the stored Keep-Alive policy and immediately cancels/reschedules expiry. */
  refreshPolicy(modelName: string): void {
    const name = modelName.trim();
    if (!name) return;
    const record = this.records.get(name);
    if (!record) return;

    const nextPolicy = normalizePolicy(this.options.getPolicy(record.modelName));
    record.policy = nextPolicy;
    if (record.state === LlamaCppModelResidencyState.Ready) {
      record.expiresAt =
        nextPolicy.mode === LlamaCppModelResidencyMode.Forever
          ? undefined
          : this.timer.now() + getIdleMilliseconds(nextPolicy);
    }
    this.emit(record);
    this.scheduleExpiryTimer();
  }

  reset(): void {
    this.generation += 1;
    this.dispose();
    const previous = [...this.records.values()];
    this.records.clear();
    this.nextLeaseId = 0;
    for (const record of previous) {
      if (record.state !== LlamaCppModelResidencyState.Unloaded) this.markRecordUnloaded(record);
    }
  }

  dispose(): void {
    if (this.expiryTimer) {
      this.timer.clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
  }

  private assertGeneration(generation: number): void {
    if (generation !== this.generation) {
      throw new DOMException('The local inference service was reset.', 'AbortError');
    }
  }

  private release(modelName: string, leaseId: number): void {
    const record = this.records.get(modelName);
    if (!record || !record.activeLeaseIds.delete(leaseId)) return;

    record.activeRequests = record.activeLeaseIds.size;
    if (record.activeRequests === 0 && record.state === LlamaCppModelResidencyState.InUse) {
      record.state = LlamaCppModelResidencyState.Ready;
      this.renewExpiry(record);
    }
    this.emit(record);
    this.scheduleExpiryTimer();
  }

  private getOrCreateRecord(rawModelName: string): ModelRecord {
    const modelName = rawModelName.trim();
    if (!modelName) throw new Error('Model name is required');
    const existing = this.records.get(modelName);
    if (existing) return existing;

    const record: ModelRecord = {
      modelName,
      state: LlamaCppModelResidencyState.Unloaded,
      activeRequests: 0,
      activeLeaseIds: new Set<number>(),
      epoch: 0,
      loadingWaiters: 0,
      policy: normalizePolicy(this.options.getPolicy(modelName)),
    };
    this.records.set(modelName, record);
    return record;
  }

  private renewExpiry(record: ModelRecord): void {
    record.policy = normalizePolicy(this.options.getPolicy(record.modelName));
    if (record.policy.mode === LlamaCppModelResidencyMode.Forever) {
      record.expiresAt = undefined;
      return;
    }
    record.expiresAt = this.timer.now() + getIdleMilliseconds(record.policy);
  }

  private scheduleExpiryTimer(): void {
    if (this.expiryTimer) {
      this.timer.clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    const now = this.timer.now();
    const nextExpiry = [...this.records.values()]
      .filter(
        record =>
          record.state === LlamaCppModelResidencyState.Ready &&
          record.expiresAt !== undefined &&
          !this.unavailable.has(record.modelName),
      )
      .map(record => record.expiresAt as number)
      .sort((left, right) => left - right)[0];
    if (nextExpiry === undefined) return;

    const generation = this.generation;
    this.expiryTimer = this.timer.setTimeout(
      () => {
        if (generation !== this.generation) return;
        this.expiryTimer = null;
        void this.handleExpiry(generation).catch(error => {
          console.warn('[LlamaCppResidency] automatic model unload failed:', error);
        });
      },
      Math.max(0, nextExpiry - now),
    );
  }

  private async handleExpiry(generation: number): Promise<void> {
    try {
      const now = this.timer.now();
      const dueRecords = [...this.records.values()].filter(
        record =>
          record.state === LlamaCppModelResidencyState.Ready &&
          !this.unavailable.has(record.modelName) &&
          record.activeRequests === 0 &&
          record.expiresAt !== undefined &&
          record.expiresAt <= now,
      );
      for (const record of dueRecords) {
        if (generation !== this.generation) return;
        if (
          record.state !== LlamaCppModelResidencyState.Ready ||
          record.activeRequests > 0 ||
          record.loading ||
          record.unloading ||
          this.unavailable.has(record.modelName)
        ) {
          continue;
        }
        // Re-check latest policy so a stale timer never evicts a model switched
        // to Forever or a longer idle TTL.
        const latestPolicy = normalizePolicy(this.options.getPolicy(record.modelName));
        const previousIdleMs =
          record.policy.mode === LlamaCppModelResidencyMode.Timed
            ? getIdleMilliseconds(record.policy)
            : undefined;
        record.policy = latestPolicy;
        if (latestPolicy.mode === LlamaCppModelResidencyMode.Forever) {
          record.expiresAt = undefined;
          this.emit(record);
          continue;
        }
        const latestIdleMs = getIdleMilliseconds(latestPolicy);
        if (
          previousIdleMs !== undefined &&
          latestIdleMs > previousIdleMs &&
          record.expiresAt !== undefined
        ) {
          const extendedExpiresAt = record.expiresAt + (latestIdleMs - previousIdleMs);
          if (extendedExpiresAt > now) {
            record.expiresAt = extendedExpiresAt;
            this.emit(record);
            continue;
          }
        }
        const reservation = this.tryBeginUnload(record.modelName);
        if (!reservation) continue;
        try {
          await this.options.unload(record.modelName);
          if (generation !== this.generation) {
            reservation.abort();
            return;
          }
          reservation.commitUnloaded();
        } catch (error) {
          reservation.abort();
          if (generation !== this.generation) return;
          console.warn(
            `[LlamaCppResidency] automatic model unload failed for ${record.modelName}:`,
            error,
          );
        }
      }
    } finally {
      if (generation === this.generation) this.scheduleExpiryTimer();
    }
  }

  private emit(record: ModelRecord): void {
    this.options.onStateChanged?.(this.toSnapshot(record));
  }

  private toSnapshot(record: ModelRecord): LlamaCppModelResidencySnapshot {
    return {
      modelName: record.modelName,
      state: record.state,
      activeRequests: record.activeRequests,
      ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
      policy: { ...record.policy },
    };
  }
}

export function normalizeLlamaCppModelResidencyPolicy(
  policy: LlamaCppModelResidencyPolicy | undefined,
): LlamaCppModelResidencyPolicy {
  return normalizePolicy(policy);
}

function normalizePolicy(
  policy: LlamaCppModelResidencyPolicy | undefined,
): LlamaCppModelResidencyPolicy {
  if (policy?.mode === LlamaCppModelResidencyMode.Forever) {
    return { mode: LlamaCppModelResidencyMode.Forever };
  }
  const idleMinutes = Number.isFinite(policy?.idleMinutes)
    ? Math.round(policy?.idleMinutes ?? DEFAULT_IDLE_MINUTES)
    : DEFAULT_IDLE_MINUTES;
  return {
    mode: LlamaCppModelResidencyMode.Timed,
    idleMinutes: Math.min(MAX_IDLE_MINUTES, Math.max(MIN_IDLE_MINUTES, idleMinutes)),
  };
}

function isReadyOrInUseState(state: LlamaCppModelResidencyState): boolean {
  return state === LlamaCppModelResidencyState.Ready || state === LlamaCppModelResidencyState.InUse;
}

function getIdleMilliseconds(policy: LlamaCppModelResidencyPolicy): number {
  return (policy.idleMinutes ?? DEFAULT_IDLE_MINUTES) * 60_000;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  }
}

async function raceWithOptionalAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  onAbort?: () => void,
): Promise<T> {
  if (!signal) return await promise;
  // Suppress unhandled rejection if caller aborts before the underlying promise settles.
  void promise.catch((): undefined => undefined);
  if (signal.aborted) {
    onAbort?.();
    throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  }
  const aborted = Promise.withResolvers<never>();
  const listener = addAbortListener(signal, () => {
    onAbort?.();
    aborted.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  });
  try {
    return await Promise.race([promise, aborted.promise]);
  } finally {
    listener[Symbol.dispose]();
  }
}
