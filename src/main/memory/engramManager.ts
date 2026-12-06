import { randomBytes } from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';

import {
  ENGRAM_DATA_DIRECTORY_SEGMENTS,
  ENGRAM_LOOPBACK_HOST,
  EngramEnvironment,
  EngramManagerPhase,
} from './constants';
import { SidecarSupervisor, type SupervisedChild } from '../libs/sidecarSupervisor';
import { resolveEngramBinary } from './binaryResolver';
import type { EngramConnection, EngramManagerStatus } from './types';

const START_TIMEOUT_MS = 10_000;
const HEALTH_POLL_MS = 100;
const MAX_RESTART_ATTEMPTS = 3;
const RESTART_DELAYS_MS = [500, 1_000, 2_000] as const;

export interface EngramManagerOptions {
  userDataPath: string;
  resourcesPath?: string;
  projectRoot?: string;
  env?: NodeJS.ProcessEnv;
  fileExists?: (candidate: string) => boolean;
  spawnProcess?: (binaryPath: string, env: NodeJS.ProcessEnv) => SupervisedChild;
  reservePort?: () => Promise<number>;
  checkHealth?: (connection: EngramConnection) => Promise<boolean>;
  restartDelaysMs?: readonly number[];
}

export class EngramManager {
  private readonly supervisor: SidecarSupervisor<EngramConnection>;
  private status: EngramManagerStatus = {
    phase: EngramManagerPhase.Stopped,
    available: false,
    restartAttempts: 0,
  };
  private closed = false;

  constructor(private readonly options: EngramManagerOptions) {
    const delays = options.restartDelaysMs ?? RESTART_DELAYS_MS;
    this.supervisor = new SidecarSupervisor<EngramConnection>({
      name: 'engram',
      resourcesPath: options.resourcesPath,
      readyTimeoutMs: START_TIMEOUT_MS,
      readyPollMs: HEALTH_POLL_MS,
      restart: {
        enabled: true,
        maxRestarts: Math.min(MAX_RESTART_ATTEMPTS, delays.length),
        delaysMs: delays,
      },
      prepareLaunch: () => this.prepareLaunch(),
      probeReady: connection => (this.options.checkHealth ?? defaultHealthCheck)(connection),
      spawnProcess: options.spawnProcess
        ? spec => options.spawnProcess!(spec.command, spec.env ?? {})
        : undefined,
      onReady: () => {
        this.status = {
          phase: EngramManagerPhase.Running,
          available: true,
          restartAttempts: 0,
        };
        console.log('[MemoryRuntime] Local memory service started.');
      },
      onStartFailed: error => {
        this.status = {
          phase: EngramManagerPhase.Degraded,
          available: false,
          restartAttempts: this.status.restartAttempts,
          error: error.message,
        };
        console.warn('[MemoryRuntime] Failed to start local memory service:', error);
      },
      onUnexpectedExit: ({ error }) => {
        this.status = {
          phase: EngramManagerPhase.Degraded,
          available: false,
          restartAttempts: this.status.restartAttempts,
          error: error?.message ?? 'Memory runtime exited unexpectedly.',
        };
        if (error) console.warn('[MemoryRuntime] Local memory service failed:', error);
        else console.warn('[MemoryRuntime] Local memory service exited unexpectedly.');
      },
      onRestartScheduled: ({ attempt }) => {
        this.status = { ...this.status, restartAttempts: attempt };
      },
    });
  }

  getStatus(): EngramManagerStatus {
    return { ...this.status };
  }

  start(): Promise<EngramConnection | null> {
    if (this.closed) return Promise.resolve(null);
    return this.supervisor.start();
  }

  async stop(): Promise<void> {
    this.closed = true;
    this.status = { ...this.status, phase: EngramManagerPhase.Stopping, available: false };
    await this.supervisor.stop();
    this.status = {
      phase: EngramManagerPhase.Stopped,
      available: false,
      restartAttempts: 0,
    };
  }

  private async prepareLaunch() {
    const binaryPath = resolveEngramBinary({
      env: this.options.env,
      resourcesPath: this.options.resourcesPath,
      projectRoot: this.options.projectRoot,
      fileExists: this.options.fileExists,
    });
    if (!binaryPath) {
      this.status = {
        phase: EngramManagerPhase.Degraded,
        available: false,
        restartAttempts: this.status.restartAttempts,
        error: 'Bundled memory runtime is unavailable.',
      };
      console.warn('[MemoryRuntime] Bundled runtime is unavailable; continuing without memory.');
      return null;
    }

    this.status = { ...this.status, phase: EngramManagerPhase.Starting, available: false };
    const token = randomBytes(32).toString('hex');
    const backendPort = await (this.options.reservePort ?? reserveLoopbackPort)();
    if (this.closed) return null;
    const dataDirectory = path.join(this.options.userDataPath, ...ENGRAM_DATA_DIRECTORY_SEGMENTS);
    fs.mkdirSync(dataDirectory, { recursive: true });
    const env: NodeJS.ProcessEnv = {
      ...(this.options.env ?? process.env),
      [EngramEnvironment.DataDirectory]: dataDirectory,
      [EngramEnvironment.Port]: String(backendPort),
      [EngramEnvironment.HttpToken]: token,
      [EngramEnvironment.CloudAutosync]: '0',
    };
    // The boundary is the loopback bind on a reserved random port: only local
    // processes can reach the runtime. The token is defense in depth — as of
    // rongxinzy/engram v3.6.0-zhiyuan.2 the runtime only enforces it on the
    // destructive and export routes (delete observation/session, export,
    // import, project migration); search and writes are unauthenticated, and
    // the adapter sends the bearer token on every request anyway. The only
    // client is the in-process adapter, so no proxy hop is needed.
    return {
      command: binaryPath,
      args: ['serve'],
      env,
      stdio: 'ignore' as const,
      context: { url: `http://${ENGRAM_LOOPBACK_HOST}:${backendPort}`, token },
    };
  }
}

async function reserveLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, ENGRAM_LOOPBACK_HOST, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Failed to reserve a memory service port.'));
        return;
      }
      server.close(error => (error ? reject(error) : resolve(address.port)));
    });
  });
}

async function defaultHealthCheck(connection: EngramConnection): Promise<boolean> {
  const response = await fetch(`${connection.url}/health`, {
    headers: { Authorization: `Bearer ${connection.token}` },
    signal: AbortSignal.timeout(500),
  });
  return response.ok;
}
