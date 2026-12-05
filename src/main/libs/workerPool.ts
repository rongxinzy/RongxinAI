/**
 * Shared bounded `worker_threads` pool for one-shot CPU-bound main-process tasks.
 *
 * Enforces AGENTS.md worker requirements:
 * - Bounded concurrency (<= 2 workers)
 * - Bounded waiting queue
 * - AbortSignal cancellation (queued and in-flight)
 * - Structured error propagation (`WorkerPoolError`)
 */
import { Worker, type WorkerOptions } from 'node:worker_threads';

export const WorkerPoolLimit = {
  MaxConcurrency: 2,
  DefaultQueueSize: 16,
} as const;

export const WorkerPoolErrorCode = {
  Cancelled: 'WORKER_POOL_CANCELLED',
  QueueFull: 'WORKER_POOL_QUEUE_FULL',
  TimedOut: 'WORKER_POOL_TIMED_OUT',
  WorkerFailed: 'WORKER_POOL_WORKER_FAILED',
  WorkerExited: 'WORKER_POOL_WORKER_EXITED',
} as const;

export type WorkerPoolErrorCode = (typeof WorkerPoolErrorCode)[keyof typeof WorkerPoolErrorCode];

export class WorkerPoolError extends Error {
  readonly code: WorkerPoolErrorCode;

  constructor(code: WorkerPoolErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'WorkerPoolError';
    this.code = code;
  }
}

export interface BoundedWorkerPoolOptions {
  /** Maximum concurrent workers, clamped to [1, 2]. */
  maxConcurrency?: number;
  /** Maximum queued tasks waiting for a worker slot. */
  maxQueueSize?: number;
}

export interface WorkerPoolRunOptions {
  workerPath: string;
  workerData?: unknown;
  transferList?: WorkerOptions['transferList'];
  /** Optional message posted via `worker.postMessage` right after spawn. */
  message?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Optional custom error messages for domain callers. */
  messages?: {
    cancelled?: string;
    timedOut?: string;
    failed?: string;
    exited?: string;
  };
}

interface QueuedTask<T> {
  options: WorkerPoolRunOptions;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  onAbort?: () => void;
}

export class BoundedWorkerPool {
  private readonly maxConcurrency: number;
  private readonly maxQueueSize: number;
  private readonly queue: Array<QueuedTask<unknown>> = [];
  private active = 0;

  constructor(options: BoundedWorkerPoolOptions = {}) {
    const requested = options.maxConcurrency ?? WorkerPoolLimit.MaxConcurrency;
    this.maxConcurrency = Math.max(1, Math.min(WorkerPoolLimit.MaxConcurrency, requested));
    this.maxQueueSize = Math.max(0, options.maxQueueSize ?? WorkerPoolLimit.DefaultQueueSize);
  }

  get activeCount(): number {
    return this.active;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  run<T = unknown>(options: WorkerPoolRunOptions): Promise<T> {
    const { signal, messages } = options;
    if (signal?.aborted) {
      return Promise.reject(
        new WorkerPoolError(
          WorkerPoolErrorCode.Cancelled,
          messages?.cancelled ?? 'Worker task cancelled',
        ),
      );
    }
    if (this.active >= this.maxConcurrency && this.queue.length >= this.maxQueueSize) {
      return Promise.reject(
        new WorkerPoolError(WorkerPoolErrorCode.QueueFull, 'Worker pool queue is full'),
      );
    }

    return new Promise<T>((resolve, reject) => {
      const task: QueuedTask<T> = { options, resolve, reject };
      if (this.active < this.maxConcurrency) {
        this.start(task as QueuedTask<unknown>);
        return;
      }
      if (signal) {
        const onAbort = (): void => {
          const index = this.queue.indexOf(task as QueuedTask<unknown>);
          if (index >= 0) this.queue.splice(index, 1);
          signal.removeEventListener('abort', onAbort);
          reject(
            new WorkerPoolError(
              WorkerPoolErrorCode.Cancelled,
              messages?.cancelled ?? 'Worker task cancelled',
            ),
          );
        };
        task.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.queue.push(task as QueuedTask<unknown>);
    });
  }

  private pump(): void {
    while (this.active < this.maxConcurrency && this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (next.onAbort && next.options.signal) {
        next.options.signal.removeEventListener('abort', next.onAbort);
        next.onAbort = undefined;
      }
      if (next.options.signal?.aborted) {
        next.reject(
          new WorkerPoolError(
            WorkerPoolErrorCode.Cancelled,
            next.options.messages?.cancelled ?? 'Worker task cancelled',
          ),
        );
        continue;
      }
      this.start(next);
    }
  }

  private start(task: QueuedTask<unknown>): void {
    const { workerPath, workerData, transferList, message, signal, timeoutMs, messages } =
      task.options;
    this.active += 1;

    let worker: Worker;
    try {
      const workerOptions: WorkerOptions = {};
      if (workerData !== undefined) workerOptions.workerData = workerData;
      if (transferList !== undefined) workerOptions.transferList = [...transferList];
      worker = new Worker(workerPath, workerOptions);
    } catch (error) {
      this.active -= 1;
      this.pump();
      task.reject(
        new WorkerPoolError(
          WorkerPoolErrorCode.WorkerFailed,
          error instanceof Error ? error.message : (messages?.failed ?? 'Unable to start worker'),
          { cause: error },
        ),
      );
      return;
    }

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (error?: Error, result?: unknown): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      worker.removeAllListeners();
      void worker.terminate().catch((): undefined => undefined);
      this.active -= 1;
      this.pump();
      if (error) task.reject(error);
      else task.resolve(result);
    };

    const onAbort = (): void => {
      finish(
        new WorkerPoolError(
          WorkerPoolErrorCode.Cancelled,
          messages?.cancelled ?? 'Worker task cancelled',
        ),
      );
    };

    if (timeoutMs !== undefined && timeoutMs > 0) {
      timer = setTimeout(() => {
        finish(
          new WorkerPoolError(
            WorkerPoolErrorCode.TimedOut,
            messages?.timedOut ?? 'Worker task timed out',
          ),
        );
      }, timeoutMs);
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
    }

    worker.once('error', error => {
      finish(
        new WorkerPoolError(
          WorkerPoolErrorCode.WorkerFailed,
          messages?.failed ?? (error instanceof Error ? error.message : 'Worker failed'),
          { cause: error },
        ),
      );
    });

    worker.once('exit', code => {
      finish(
        new WorkerPoolError(
          WorkerPoolErrorCode.WorkerExited,
          messages?.exited ?? `Worker exited before returning a result (${code})`,
        ),
      );
    });

    worker.once('message', (payload: unknown) => {
      finish(undefined, payload);
    });

    if (message !== undefined) {
      try {
        worker.postMessage(message);
      } catch (error) {
        finish(
          new WorkerPoolError(
            WorkerPoolErrorCode.WorkerFailed,
            error instanceof Error ? error.message : String(error),
            { cause: error },
          ),
        );
      }
    }
  }
}

/** Shared bounded worker pool (<= 2 concurrent workers) for one-shot main-process CPU tasks. */
export const sharedWorkerPool = new BoundedWorkerPool({
  maxConcurrency: WorkerPoolLimit.MaxConcurrency,
  maxQueueSize: WorkerPoolLimit.DefaultQueueSize,
});
