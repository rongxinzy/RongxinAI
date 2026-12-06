import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { resolveSupervisedSpawnArgs, terminateSupervisedProcess } from '../pythonRuntime/process';

export type SupervisedChild = Pick<
  ChildProcess,
  'on' | 'once' | 'removeListener' | 'kill' | 'pid' | 'exitCode' | 'signalCode'
>;

export interface SidecarLaunchSpec<TContext = void> {
  command: string;
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdio?: StdioOptions;
  context: TContext;
}

export interface SidecarRestartPolicy {
  enabled: boolean;
  maxRestarts?: number;
  windowMs?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  delaysMs?: readonly number[];
}

export interface SidecarSupervisorOptions<TContext = void> {
  name: string;
  prepareLaunch: () =>
    | Promise<SidecarLaunchSpec<TContext> | null>
    | SidecarLaunchSpec<TContext>
    | null;
  probeReady?: (context: TContext, signal: AbortSignal) => Promise<boolean>;
  readyTimeoutMs?: number;
  readyPollMs?: number;
  stopGraceMs?: number;
  restart?: SidecarRestartPolicy;
  platform?: NodeJS.Platform;
  jobRunnerPath?: string;
  resourcesPath?: string;
  spawnProcess?: (spec: SidecarLaunchSpec<TContext>) => SupervisedChild;
  onReady?: (context: TContext) => void;
  onStartFailed?: (error: Error) => void;
  onUnexpectedExit?: (info: {
    code: number | null;
    signal: NodeJS.Signals | null;
    error?: Error;
  }) => void;
  onRestartScheduled?: (info: { attempt: number; delayMs: number }) => void;
  onCircuitOpen?: (info: { restartsInWindow: number; windowMs: number }) => void;
}

export class SidecarSupervisor<TContext = void> {
  private readonly platform: NodeJS.Platform;
  private active: { child: SupervisedChild; managed: boolean; context: TContext } | null = null;
  private ready = false;
  private autoRestart = false;
  private generation = 0;
  private startPromise: Promise<TContext | null> | null = null;
  private stopPromise: Promise<void> | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private readyAbort: AbortController | null = null;
  private restartTimestamps: number[] = [];

  constructor(private readonly options: SidecarSupervisorOptions<TContext>) {
    this.platform = options.platform ?? process.platform;
  }

  get pid(): number | undefined {
    return this.active && !hasExited(this.active.child) ? this.active.child.pid : undefined;
  }
  isRunning(): boolean {
    return this.ready && this.active !== null && !hasExited(this.active.child);
  }
  isStopping(): boolean {
    return this.stopPromise !== null;
  }

  start(): Promise<TContext | null> {
    if (this.stopPromise) return Promise.resolve(null);
    if (this.startPromise) return this.startPromise;
    if (this.isRunning() && this.active) return Promise.resolve(this.active.context);
    if (this.active) return Promise.resolve(null);
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.autoRestart = true;
    const gen = ++this.generation;
    this.startPromise = this.startInternal(gen)
      .catch(async (error: unknown): Promise<null> => {
        if (gen !== this.generation) return null;
        await this.disposeChild().catch(e =>
          console.warn(`[SidecarSupervisor:${this.options.name}] Stop failed:`, e),
        );
        if (gen !== this.generation) return null;
        this.options.onStartFailed?.(error instanceof Error ? error : new Error(String(error)));
        return null;
      })
      .finally(() => {
        this.startPromise = null;
        if (this.autoRestart && !this.ready) this.scheduleRestart();
      });
    return this.startPromise;
  }
  async stop(): Promise<void> {
    this.autoRestart = false;
    this.generation += 1;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.readyAbort?.abort();
    this.readyAbort = null;
    this.ready = false;
    this.restartTimestamps = [];
    await this.disposeChild();
  }
  private async startInternal(gen: number): Promise<TContext | null> {
    const spec = await this.options.prepareLaunch();
    if (gen !== this.generation) return null;
    if (!spec) {
      this.autoRestart = false;
      return null;
    }
    const child = this.options.spawnProcess
      ? this.options.spawnProcess(spec)
      : spawnSupervised(spec, this.platform, this.options);
    this.active = { child, managed: !this.options.spawnProcess, context: spec.context };
    const readyAbort = new AbortController();
    this.readyAbort = readyAbort;
    const failExit = (code: number | null, signal: NodeJS.Signals | null, error?: Error) => {
      if (gen !== this.generation) return;
      this.generation += 1;
      this.active = null;
      this.ready = false;
      this.options.onUnexpectedExit?.({ code, signal, error });
    };
    child.once('exit', (code, signal) => {
      if (this.active?.child === child) this.active = null;
      readyAbort.abort();
      failExit(code, signal);
      if (this.autoRestart && !this.ready) this.scheduleRestart();
    });
    child.on('error', error => {
      if (child.pid !== undefined) {
        console.warn(`[SidecarSupervisor:${this.options.name}] Process error:`, error);
        return;
      }
      readyAbort.abort();
      failExit(null, null, error);
    });
    const isReady = await this.waitForReady(spec.context, gen, readyAbort.signal);
    if (this.readyAbort === readyAbort) this.readyAbort = null;
    if (gen !== this.generation) return null;
    if (!isReady) throw new Error(`Sidecar "${this.options.name}" failed readiness probe.`);
    this.ready = true;
    this.options.onReady?.(spec.context);
    return spec.context;
  }
  private async waitForReady(ctx: TContext, gen: number, signal: AbortSignal): Promise<boolean> {
    const probe = this.options.probeReady;
    if (!probe) return true;
    const deadline = Date.now() + (this.options.readyTimeoutMs ?? 10_000);
    const pollMs = this.options.readyPollMs ?? 100;
    while (gen === this.generation && !signal.aborted && Date.now() < deadline) {
      if (await probe(ctx, signal).catch(() => false)) return true;
      if (gen !== this.generation || signal.aborted) break;
      await sleepAbortable(pollMs, signal);
    }
    return false;
  }
  private scheduleRestart(): void {
    const p = this.options.restart;
    const busy = this.active || this.stopPromise || this.startPromise || this.restartTimer;
    if (!this.autoRestart || !p?.enabled || busy) return;
    const now = Date.now();
    const windowMs = p.windowMs ?? 60_000;
    const maxRestarts = p.maxRestarts ?? 5;
    this.restartTimestamps = this.restartTimestamps.filter(ts => now - ts < windowMs);
    if (this.restartTimestamps.length >= maxRestarts) {
      console.warn(
        `[SidecarSupervisor:${this.options.name}] Circuit open (${maxRestarts}/${windowMs}ms).`,
      );
      this.options.onCircuitOpen?.({ restartsInWindow: this.restartTimestamps.length, windowMs });
      return;
    }
    this.restartTimestamps.push(now);
    const attempt = this.restartTimestamps.length;
    const init = p.initialDelayMs ?? 500;
    const delayMs = p.delaysMs?.length
      ? (p.delaysMs[attempt - 1] ?? p.delaysMs.at(-1) ?? init)
      : Math.min(p.maxDelayMs ?? 30_000, init * 2 ** (attempt - 1));
    this.options.onRestartScheduled?.({ attempt, delayMs });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.start();
    }, delayMs);
  }
  private disposeChild(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    const cur = this.active;
    if (!cur?.child.pid || hasExited(cur.child)) {
      this.active = null;
      return Promise.resolve();
    }
    const { child, managed } = cur;
    const graceMs = this.options.stopGraceMs ?? 1_000;
    const posix = managed && this.platform !== 'win32';
    const sendGraceful = () => {
      if (posix && child.pid) {
        try {
          process.kill(-child.pid, 'SIGTERM');
          return;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
        }
      }
      child.kill('SIGTERM');
    };
    const sendForce = () =>
      managed ? terminateSupervisedProcess(child, this.platform) : child.kill('SIGKILL');
    this.stopPromise = (async () => {
      if (await waitExit(child, sendGraceful, graceMs)) {
        if (posix) {
          try {
            terminateSupervisedProcess(child, this.platform);
          } catch {}
        }
      } else if (!(await waitExit(child, sendForce, graceMs))) {
        throw new Error(`Sidecar process (pid ${child.pid}) did not exit after SIGTERM/SIGKILL.`);
      }
      if (this.active === cur) this.active = null;
    })().finally(() => {
      this.stopPromise = null;
    });
    return this.stopPromise;
  }
}

const hasExited = (c: SupervisedChild): boolean => c.exitCode !== null || c.signalCode !== null;

const sleepAbortable = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise(resolve => {
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });

function spawnSupervised<TContext>(
  spec: SidecarLaunchSpec<TContext>,
  platform: NodeJS.Platform,
  opts: { jobRunnerPath?: string; resourcesPath?: string },
): SupervisedChild {
  let jobRunnerPath = opts.jobRunnerPath;
  if (!jobRunnerPath && platform === 'win32') {
    const sub = path.join('python-runtime', 'job-runner.exe');
    const roots = [
      opts.resourcesPath,
      process.resourcesPath,
      path.join(process.cwd(), 'resources'),
    ];
    jobRunnerPath = roots.find(r => r && existsSync(path.join(r, sub)));
    if (jobRunnerPath) jobRunnerPath = path.join(jobRunnerPath, sub);
  }
  const s = resolveSupervisedSpawnArgs(spec.command, spec.args ?? [], { platform, jobRunnerPath });
  return spawn(s.command, s.args, {
    cwd: spec.cwd,
    env: spec.env,
    shell: false,
    windowsHide: true,
    detached: s.detached,
    stdio: spec.stdio ?? 'ignore',
  });
}

function waitExit(child: SupervisedChild, send: () => void, ms: number): Promise<boolean> {
  if (hasExited(child)) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const onExit = () => {
      clearTimeout(t);
      resolve(true);
    };
    const t = setTimeout(() => {
      child.removeListener('exit', onExit);
      resolve(hasExited(child));
    }, ms);
    child.once('exit', onExit);
    try {
      send();
    } catch (err) {
      clearTimeout(t);
      child.removeListener('exit', onExit);
      reject(err);
    }
  });
}
