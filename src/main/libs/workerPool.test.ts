import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

import { BoundedWorkerPool, WorkerPoolError, WorkerPoolErrorCode } from './workerPool';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function writeTempWorker(code: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-pool-test-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'worker.mjs');
  await fs.writeFile(file, code, 'utf8');
  return file;
}

describe('BoundedWorkerPool', () => {
  test('enforces concurrency bound <= 2 even when a higher limit is requested', async () => {
    const workerPath = await writeTempWorker(`
      import { parentPort, workerData } from 'node:worker_threads';
      setTimeout(() => parentPort.postMessage({ id: workerData.id, done: true }), workerData.delayMs);
    `);

    const pool = new BoundedWorkerPool({ maxConcurrency: 8, maxQueueSize: 10 });
    let maxObservedActive = 0;

    const tasks = Array.from({ length: 5 }, (_, index) => {
      const promise = pool.run<{ id: number; done: boolean }>({
        workerPath,
        workerData: { id: index, delayMs: 40 },
      });
      maxObservedActive = Math.max(maxObservedActive, pool.activeCount);
      return promise;
    });

    const results = await Promise.all(tasks);
    expect(maxObservedActive).toBe(2);
    expect(results.map(item => item.id)).toEqual([0, 1, 2, 3, 4]);
    expect(pool.activeCount).toBe(0);
    expect(pool.queuedCount).toBe(0);
  });

  test('rejects with QueueFull when active and queue bounds are saturated', async () => {
    const workerPath = await writeTempWorker(`
      import { parentPort } from 'node:worker_threads';
      setTimeout(() => parentPort.postMessage({ ok: true }), 80);
    `);

    const pool = new BoundedWorkerPool({ maxConcurrency: 1, maxQueueSize: 1 });
    const first = pool.run({ workerPath });
    const second = pool.run({ workerPath });

    await expect(pool.run({ workerPath })).rejects.toMatchObject({
      name: 'WorkerPoolError',
      code: WorkerPoolErrorCode.QueueFull,
    });

    await expect(Promise.all([first, second])).resolves.toEqual([{ ok: true }, { ok: true }]);
  });

  test('cancels both queued and in-flight tasks via AbortSignal without blocking subsequent work', async () => {
    const workerPath = await writeTempWorker(`
      import { parentPort, workerData } from 'node:worker_threads';
      setTimeout(() => parentPort.postMessage({ id: workerData.id }), workerData.delayMs);
    `);

    const pool = new BoundedWorkerPool({ maxConcurrency: 1, maxQueueSize: 4 });
    const runningAbort = new AbortController();
    const queuedAbort = new AbortController();

    const runningTask = pool.run({
      workerPath,
      workerData: { id: 'running', delayMs: 2_000 },
      signal: runningAbort.signal,
    });
    const queuedTask = pool.run({
      workerPath,
      workerData: { id: 'queued', delayMs: 2_000 },
      signal: queuedAbort.signal,
    });
    const survivingTask = pool.run<{ id: string }>({
      workerPath,
      workerData: { id: 'survivor', delayMs: 10 },
    });

    queuedAbort.abort();
    await expect(queuedTask).rejects.toBeInstanceOf(WorkerPoolError);
    await expect(queuedTask).rejects.toMatchObject({ code: WorkerPoolErrorCode.Cancelled });

    runningAbort.abort();
    await expect(runningTask).rejects.toMatchObject({ code: WorkerPoolErrorCode.Cancelled });

    await expect(survivingTask).resolves.toEqual({ id: 'survivor' });
    expect(pool.activeCount).toBe(0);
    expect(pool.queuedCount).toBe(0);
  });

  test('isolates worker errors and timeouts so subsequent tasks succeed', async () => {
    const throwingWorker = await writeTempWorker(`
      throw new Error('boom inside worker');
    `);
    const slowWorker = await writeTempWorker(`
      import { parentPort } from 'node:worker_threads';
      setTimeout(() => parentPort.postMessage({ ok: true }), 500);
    `);
    const echoWorker = await writeTempWorker(`
      import { parentPort } from 'node:worker_threads';
      parentPort.once('message', msg => parentPort.postMessage({ echoed: msg }));
    `);

    const pool = new BoundedWorkerPool({ maxConcurrency: 2, maxQueueSize: 4 });

    await expect(pool.run({ workerPath: throwingWorker })).rejects.toMatchObject({
      code: WorkerPoolErrorCode.WorkerFailed,
    });
    await expect(pool.run({ workerPath: slowWorker, timeoutMs: 30 })).rejects.toMatchObject({
      code: WorkerPoolErrorCode.TimedOut,
    });
    await expect(
      pool.run<{ echoed: { value: number } }>({
        workerPath: echoWorker,
        message: { value: 42 },
      }),
    ).resolves.toEqual({ echoed: { value: 42 } });
    expect(pool.activeCount).toBe(0);
  });
});
