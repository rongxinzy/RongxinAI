import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  LlamaCppIpcChannel,
  LlamaCppModelLaunchLogPhase,
  LlamaCppModelLaunchLogSessionStatus,
  LlamaCppModelLaunchLogSource,
  type LlamaCppModelLaunchLogEvent,
  type LlamaCppModelLaunchLogSession,
  type LlamaCppReadModelLaunchLogFileResult,
} from '../src/shared/llamacpp';
import { registerLlamaCppModelLaunchLogIpcHandlers } from '../src/main/ipcHandlers/llamacppModelLaunchLogs';
import { createLlamaCppModelLaunchLogger } from '../src/main/libs/llamacppModelLaunchLog';
import {
  createLlamaCppModelLaunchLogFileStore,
  MODEL_LAUNCH_LOG_MAX_READ_BYTES,
} from '../src/main/libs/llamacppModelLaunchLogFile';
import { getLlamaCppModelRuntimeLogDir } from '../src/main/libs/llamacppModelRuntimeLog';
import { LlamaCppRouterLogSplitter } from '../src/main/libs/llamacppRouterLogSplitter';
import { LlamaCppRouterOrchestrator } from '../src/main/libs/llamacppRouterOrchestrator';

const ipcState = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcState.handlers.set(channel, handler);
    }),
  },
}));

describe('Local inference unified log pipeline (end-to-end)', () => {
  let userDataPath: string;

  beforeEach(() => {
    ipcState.handlers.clear();
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-log-pipeline-'));
  });

  afterEach(() => {
    fs.rmSync(userDataPath, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function setupPipeline(opts?: { maxFiles?: number; maxTotalBytes?: number }) {
    const broadcasts: Array<{ channel: string; payload: unknown }> = [];
    const ipc = registerLlamaCppModelLaunchLogIpcHandlers({
      userDataPath,
      broadcast: (channel, payload) => broadcasts.push({ channel, payload }),
      ...opts,
    });
    const getLatest = (modelName?: string) =>
      ipcState.handlers.get(LlamaCppIpcChannel.GetLatestModelLaunchLogSession)!(undefined, {
        modelName,
      }) as Promise<LlamaCppModelLaunchLogSession | null>;
    const readFile = (sessionId: string, offset?: number) =>
      ipcState.handlers.get(LlamaCppIpcChannel.ReadModelLaunchLogFile)!(undefined, {
        sessionId,
        ...(offset !== undefined ? { offset } : {}),
      }) as Promise<LlamaCppReadModelLaunchLogFileResult>;
    return { ipc, broadcasts, getLatest, readFile };
  }

  test('streams live ProcessOutput and persists Starting -> Succeeded in one unified file', async () => {
    const { ipc, broadcasts, getLatest, readFile } = setupPipeline();
    const splitter = new LlamaCppRouterLogSplitter({
      userDataPath,
      createWriter: ipc.createRouterLogWriter,
    });
    const logger = createLlamaCppModelLaunchLogger({
      modelName: 'qwen3-30b',
      emit: ipc.sendModelLaunchLog,
    });

    logger.info(LlamaCppModelLaunchLogPhase.Requested, undefined, { modelName: 'qwen3-30b' });
    const startingSession = await getLatest('qwen3-30b');
    expect(startingSession?.status).toBe(LlamaCppModelLaunchLogSessionStatus.Starting);

    splitter.appendChunk(
      [
        '0.10.001.000 I srv load: spawning server instance with name=qwen3-30b on port 49001',
        '[49001] 0.10.100.000 I srv load_model: loading weights...',
        '[49001] 0.10.900.000 I srv main: model loaded',
        '[49001] cmd_child_to_router:ready',
      ].join('\n') + '\n',
      'stdout',
    );
    await splitter.idle();

    const processOutputEvents = broadcasts
      .filter(entry => entry.channel === LlamaCppIpcChannel.ModelLaunchLog)
      .map(entry => entry.payload as LlamaCppModelLaunchLogEvent)
      .filter(event => event.source === LlamaCppModelLaunchLogSource.ProcessOutput);
    expect(processOutputEvents.length).toBeGreaterThanOrEqual(3);
    expect(processOutputEvents.every(event => event.sessionId === startingSession?.sessionId)).toBe(
      true,
    );

    const midRead = await readFile(startingSession!.sessionId);
    expect(midRead.success).toBe(true);
    expect(midRead.session?.status).toBe(LlamaCppModelLaunchLogSessionStatus.Starting);
    expect(midRead.content).toContain('loading weights...');
    expect(midRead.content).toContain('main: model loaded');

    logger.info(LlamaCppModelLaunchLogPhase.Succeeded, undefined, { runningModelCount: 1 });
    const doneSession = await getLatest('qwen3-30b');
    expect(doneSession?.sessionId).toBe(startingSession?.sessionId);
    expect(doneSession?.status).toBe(LlamaCppModelLaunchLogSessionStatus.Succeeded);

    // Only one log file was created for the entire launch attempt.
    const logDir = getLlamaCppModelRuntimeLogDir(userDataPath);
    const files = fs.readdirSync(logDir).filter(name => name.endsWith('.txt'));
    expect(files).toHaveLength(1);
    expect(splitter.getCurrentLogFilePath('qwen3-30b')).toBe(doneSession?.filePath);

    // Incremental read picks up the Succeeded line without re-reading earlier bytes.
    const incRead = await readFile(doneSession!.sessionId, midRead.nextOffset);
    expect(incRead.success).toBe(true);
    expect(incRead.startOffset).toBe(midRead.nextOffset);
    expect(incRead.content).toContain('Model started successfully');

    // A fresh store (simulating app restart) recovers Succeeded instead of hardcoded Starting.
    const restartedStore = createLlamaCppModelLaunchLogFileStore({ userDataPath });
    const diskSession = await restartedStore.getLatestSession('qwen3-30b');
    expect(diskSession?.status).toBe(LlamaCppModelLaunchLogSessionStatus.Succeeded);
  });

  test('preserves CUDA OOM stderr in the same single failure log instead of hiding it in a second file', async () => {
    const { ipc, getLatest, readFile } = setupPipeline();
    const splitter = new LlamaCppRouterLogSplitter({
      userDataPath,
      createWriter: ipc.createRouterLogWriter,
    });
    const logger = createLlamaCppModelLaunchLogger({
      modelName: 'gemma-4-26b',
      emit: ipc.sendModelLaunchLog,
    });

    logger.info(LlamaCppModelLaunchLogPhase.Requested, undefined, { modelName: 'gemma-4-26b' });
    splitter.appendChunk(
      [
        '0.01.000.001 I srv load: spawning server instance with name=gemma-4-26b on port 49002',
        '[49002] ggml_cuda_op_mul_mat: CUDA error: out of memory allocating 14200 MiB on device 0',
        '[49002] common_init_from_params: failed to load model',
        '[49002] srv main: exiting due to model loading error',
      ].join('\n') + '\n',
      'stderr',
    );
    await splitter.idle();
    logger.error(LlamaCppModelLaunchLogPhase.Failed, undefined, 'Insufficient VRAM');

    const logDir = getLlamaCppModelRuntimeLogDir(userDataPath);
    const files = fs.readdirSync(logDir).filter(name => name.endsWith('.txt'));
    expect(files).toHaveLength(1);

    const latest = await getLatest('gemma-4-26b');
    expect(latest?.status).toBe(LlamaCppModelLaunchLogSessionStatus.Failed);
    const read = await readFile(latest!.sessionId);
    expect(read.content).toContain('CUDA error: out of memory allocating 14200 MiB');
    expect(read.content).toContain('exiting due to model loading error');
    expect(read.content).toContain('Model startup failed');

    // Fresh store recovers Failed status from disk.
    const restartedStore = createLlamaCppModelLaunchLogFileStore({ userDataPath });
    expect((await restartedStore.getLatestSession('gemma-4-26b'))?.status).toBe(
      LlamaCppModelLaunchLogSessionStatus.Failed,
    );
  });

  test('surfaces unattributed router startup stderr (preset/bind/CUDA crash) in startup diagnostics', async () => {
    const observed: Array<{ line: string; stream: string }> = [];
    const orchestrator = new LlamaCppRouterOrchestrator({
      userDataPath,
      getStore: () => ({
        get: () => undefined,
        set: () => undefined,
        delete: () => undefined,
      }),
      getServiceConfig: () => ({ port: '18999' }),
      getModelsDir: () => path.join(userDataPath, 'models'),
      resolveExecutable: async () => '/fake/llama-server',
      onUnattributedLine: (line, stream) => observed.push({ line, stream }),
      spawnProcess: () => {
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const child = Object.assign(new EventEmitter(), {
          pid: 42424,
          stdout,
          stderr,
          exitCode: null as number | null,
          signalCode: null as NodeJS.Signals | null,
          killed: false,
          kill: () => true,
        });
        queueMicrotask(() => {
          stderr.write('error while parsing preset INI: unknown section header\n');
          stderr.write('ggml-cuda: failed to initialize CUDA driver: version mismatch\n');
          stderr.end();
          child.exitCode = 1;
          child.emit('exit', 1, null);
        });
        return child as never;
      },
    });

    const snapshot = await orchestrator.start();
    expect(snapshot.status).toBe('stopped');
    expect(snapshot.error).toContain('unknown section header');
    expect(snapshot.error).toContain('failed to initialize CUDA driver');
    expect(orchestrator.getRecentRouterLines()).toEqual(
      expect.arrayContaining([
        'error while parsing preset INI: unknown section header',
        'ggml-cuda: failed to initialize CUDA driver: version mismatch',
      ]),
    );
    expect(observed.some(entry => entry.stream === 'stderr')).toBe(true);
  });

  test('bounds tail reads to <= 256 KB on multi-MB logs without reading the whole file', async () => {
    const { ipc, getLatest, readFile } = setupPipeline();
    const logger = createLlamaCppModelLaunchLogger({
      modelName: 'big-log-model',
      emit: ipc.sendModelLaunchLog,
    });
    logger.info(LlamaCppModelLaunchLogPhase.Requested);
    const session = await getLatest('big-log-model');
    expect(session).not.toBeNull();

    // Write ~600 KB directly into the session file, including multi-byte UTF-8 chars near the cut.
    const fillerLine = `${'A'.repeat(100)}中文日志\n`;
    const bigPayload = fillerLine.repeat(6_000) + 'TAIL_MARKER_END\n';
    fs.appendFileSync(session!.filePath, bigPayload, 'utf8');
    const totalSize = fs.statSync(session!.filePath).size;
    expect(totalSize).toBeGreaterThan(MODEL_LAUNCH_LOG_MAX_READ_BYTES * 2);

    const tailRead = await readFile(session!.sessionId);
    expect(tailRead.success).toBe(true);
    expect(Buffer.byteLength(tailRead.content ?? '', 'utf8')).toBeLessThanOrEqual(
      MODEL_LAUNCH_LOG_MAX_READ_BYTES,
    );
    expect(tailRead.startOffset).toBeGreaterThanOrEqual(
      totalSize - MODEL_LAUNCH_LOG_MAX_READ_BYTES,
    );
    expect(tailRead.nextOffset).toBe(totalSize);
    expect(tailRead.content).toContain('TAIL_MARKER_END');
    expect(tailRead.content?.startsWith('\uFFFD')).toBe(false);
  });

  test('infers Succeeded on disk recovery even after >64 KB of post-load runtime output', async () => {
    const { ipc, getLatest } = setupPipeline();
    const logger = createLlamaCppModelLaunchLogger({
      modelName: 'long-lived-model',
      emit: ipc.sendModelLaunchLog,
    });
    logger.info(LlamaCppModelLaunchLogPhase.Requested);
    logger.info(LlamaCppModelLaunchLogPhase.Succeeded);
    const session = await getLatest('long-lived-model');
    expect(session?.status).toBe(LlamaCppModelLaunchLogSessionStatus.Succeeded);

    // Append >100 KB of post-load inference output so the ready line scrolls past the tail window.
    fs.appendFileSync(
      session!.filePath,
      `${'slot 0: eval tokens=128 prompt=64 speed=42.0 t/s\n'.repeat(2_500)}`,
      'utf8',
    );

    // Simulate app restart with a fresh IPC/store instance reading from disk.
    const freshPipeline = setupPipeline();
    const recovered = await freshPipeline.getLatest('long-lived-model');
    expect(recovered?.status).toBe(LlamaCppModelLaunchLogSessionStatus.Succeeded);
  });

  test('prunes oldest launch log files to enforce retention caps and supports clearModelLaunchLog', async () => {
    const { ipc, broadcasts, getLatest, readFile } = setupPipeline({
      maxFiles: 3,
      maxTotalBytes: 1024 * 1024,
    });
    const logDir = getLlamaCppModelRuntimeLogDir(userDataPath);

    for (let i = 1; i <= 5; i += 1) {
      const logger = createLlamaCppModelLaunchLogger({
        modelName: `model-${i}`,
        emit: ipc.sendModelLaunchLog,
        now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
      });
      logger.info(LlamaCppModelLaunchLogPhase.Requested);
      logger.info(LlamaCppModelLaunchLogPhase.Succeeded);
      const latest = await getLatest(`model-${i}`);
      const mtime = new Date(Date.UTC(2026, 0, 1, 0, 0, i));
      fs.utimesSync(latest!.filePath, mtime, mtime);
    }

    const remaining = fs.readdirSync(logDir).filter(name => name.endsWith('.txt'));
    expect(remaining).toHaveLength(3);
    expect(remaining.some(name => name.startsWith('model-5_'))).toBe(true);
    expect(remaining.some(name => name.startsWith('model-1_'))).toBe(false);

    // clearModelLaunchLog removes both in-memory session and disk file and broadcasts cleared event.
    const beforeClear = await getLatest('model-5');
    expect(beforeClear).not.toBeNull();
    ipc.clearModelLaunchLog('model-5');

    expect(await getLatest('model-5')).toBeNull();
    expect((await readFile(beforeClear!.sessionId)).success).toBe(false);
    expect(fs.existsSync(beforeClear!.filePath)).toBe(false);
    expect(
      broadcasts.some(
        entry =>
          entry.channel === LlamaCppIpcChannel.ModelLaunchLogCleared &&
          (entry.payload as { modelName?: string })?.modelName === 'model-5',
      ),
    ).toBe(true);
  });
});
