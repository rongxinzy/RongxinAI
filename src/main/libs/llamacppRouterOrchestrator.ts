import { type ChildProcess, spawn } from 'node:child_process';
import type { SpawnOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { addAbortListener } from 'node:events';
import path from 'node:path';

import {
  type LlamaCppModel,
  type LlamaCppModelLaunchInput,
  type LlamaCppRunningModel,
  type LlamaCppServiceConfig,
  type LlamaCppStatusSnapshot,
} from '../../shared/llamacpp';
import { LlamaCppClient } from './llamacppClient';
import { LlamaCppGatewayCredentialVault } from './llamacppGatewayCredentialVault';
import {
  createLlamaCppModelGateway,
  resolveLlamaCppGatewayPort,
  type LlamaCppModelGateway,
} from './llamacppModelGateway';
import { terminateProcessTree } from './ownedProcessStop';
import { scanLocalModelsAsync } from '../workbenchTask/artifactWorkerPool';
import { collectModelDeleteFilePaths, findCompanionMmproj } from './llamacppModelCatalog';
import { createLlamaCppServerSpawnOptions } from './llamacppProcessLifecycle';
import { buildLlamaCppServeEnv } from './llamacppServe';
import {
  LlamaCppRouterLogSplitter,
  type LlamaCppRouterLogStream,
  type LlamaCppRouterModelLogWriter,
} from './llamacppRouterLogSplitter';
import {
  buildLlamaCppRouterProcessArgs,
  findAvailableLlamaCppRouterPort,
  upsertLlamaCppRouterModelPresetSection,
  writeLlamaCppRouterPresetGlobalSection,
} from './llamacppRouterProcess';
import type {
  LlamaCppRouterModelSlots,
  LlamaCppRouterModelSnapshot,
  LlamaCppRouterStatus,
} from './llamacppRouterStatus';
import { LLAMACPP_ROUTER_SLOTS_BUSY_UNKNOWN } from './llamacppRouterStatus';
import { findLlamaCppExecutable } from './llamacppRuntimePaths';
import { unlinkWithRetry } from './win32FsRetry';

const LLAMACPP_ROUTER_START_TIMEOUT_MS = 10_000;
const LLAMACPP_ROUTER_START_POLL_INTERVAL_MS = 150;
const LLAMACPP_ROUTER_STOP_UNLOAD_BUDGET_MS = 1_500;
const LLAMACPP_ROUTER_STOP_MODEL_CONFIRM_TIMEOUT_MS = 3_000;
const LLAMACPP_ROUTER_UNLOAD_TIMEOUT_MS = 15_000;
const LLAMACPP_ROUTER_UNLOAD_POLL_INTERVAL_MS = 150;
const LLAMACPP_ROUTER_RECONNECT_TIMEOUT_MS = 5_000;
const LLAMACPP_ROUTER_LOG_TAIL_ERROR_LINES = 200;
const LLAMACPP_ROUTER_UNATTRIBUTED_LOG_LINES = 80;
const LLAMACPP_ROUTER_ERROR_UNATTRIBUTED_TAIL_LINES = 15;
const LLAMACPP_ROUTER_DEFAULT_TIMEOUT_SECONDS = 600;
const LLAMACPP_ROUTER_STILL_STOPPING = 'The previous local inference router is still stopping.';

type KeyValueStore = {
  get<T = unknown>(key: string): T | undefined;
  set<T = unknown>(key: string, value: T): void;
  delete(key: string): void;
};

type RouterInstance = {
  client: LlamaCppClient;
  modelsDir: string;
  presetPath: string;
};

export type LlamaCppRouterOrchestratorOptions = {
  userDataPath: string;
  getStore: () => KeyValueStore;
  getServiceConfig: () => LlamaCppServiceConfig;
  getModelsDir: () => string;
  /** Spawns the router process; overridable in tests. */
  spawnProcess?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  /** Resolves the llama-server executable; overridable in tests. */
  resolveExecutable?: (config: LlamaCppServiceConfig) => Promise<string | null>;
  /**
   * Integrates gateway acquisitions with the main-process residency in-flight
   * counting: returns the lease release. Optional so tests can omit it.
   */
  acquireModelLease?: (
    modelName: string,
    load: (signal?: AbortSignal) => Promise<void>,
    signal?: AbortSignal,
  ) => Promise<() => void>;
  /**
   * Optional shared model-load pipeline (locks, preferences, GPU placement,
   * eviction, OOM retry, bindings refresh) used for gateway on-demand loads.
   */
  loadModelOnDemand?: (modelName: string, signal?: AbortSignal) => Promise<void>;
  /**
   * Optional hardware-aware defaults resolver applied to serviceConfig before
   * spawning the router or refreshing its preset global section.
   */
  resolveServiceConfigDefaults?: (config: LlamaCppServiceConfig) => Promise<LlamaCppServiceConfig>;
  /** Called when a running router process exits unexpectedly. */
  onRouterExited?: () => void;
  /** Optional unified log writer factory for per-model router output. */
  createModelLogWriter?: (input: { modelName: string }) => LlamaCppRouterModelLogWriter;
  /** Optional observer for router-level unattributed stdout/stderr lines. */
  onUnattributedLine?: (line: string, stream: LlamaCppRouterLogStream) => void;
};

/**
 * In-process orchestrator that runs one llama-server router bound to an
 * ephemeral loopback port with `--models-max 0 --no-models-autoload`, so the
 * app owns capacity, eviction and idle unloading instead of the router's
 * unsafe LRU. The shared loopback gateway keeps owning config.port for
 * on-demand loads and the loaded-only model listing; LAN access is served by
 * the bundled model gateway. All router HTTP goes through one LlamaCppClient
 * pointed at the router's loopback base URL.
 */
export class LlamaCppRouterOrchestrator {
  private readonly credentials: LlamaCppGatewayCredentialVault;
  private readonly spawnProcess: (
    command: string,
    args: string[],
    options: SpawnOptions,
  ) => ChildProcess;
  private readonly resolveExecutable: (config: LlamaCppServiceConfig) => Promise<string | null>;

  private routerProcess: ChildProcess | null = null;
  private routerPort: number | null = null;
  private router: RouterInstance | null = null;
  private splitter: LlamaCppRouterLogSplitter | null = null;
  private unattributedLogTail: string[] = [];
  private readonly gateway: LlamaCppModelGateway;
  private lastRunningModels: LlamaCppRunningModel[] = [];
  private starting: Promise<void> | null = null;
  private stopping: Promise<void> | null = null;
  private routerStopping: Promise<void> | undefined;
  private readonly quitController = new AbortController();

  constructor(private readonly options: LlamaCppRouterOrchestratorOptions) {
    this.credentials = new LlamaCppGatewayCredentialVault(options.getStore());
    this.spawnProcess = options.spawnProcess ?? spawn;
    this.resolveExecutable = options.resolveExecutable ?? findLlamaCppExecutable;
    this.gateway = createLlamaCppModelGateway({
      shutdownSignal: this.quitController.signal,
      acquireModel: async (modelName, signal) => this.acquireGatewayModel(modelName, signal),
      listModels: () =>
        this.lastRunningModels.map(model => ({
          id: (model.name || model.model || model.id || '').trim(),
        })),
    });
  }

  async reconnect(options?: { requireResponsive?: boolean }): Promise<LlamaCppRouterStatus | null> {
    if (options?.requireResponsive && (this.starting || this.stopping)) {
      throw new Error('The local inference router is changing state.');
    }
    // The router is an in-process child with no on-disk registry, so there is
    // nothing to reconnect to across app restarts; report live state only.
    const child = this.routerProcess;
    const router = this.router;
    if (!child) return null;
    const childAlive = () =>
      this.routerProcess === child && child.exitCode === null && child.signalCode === null;
    if (!router) {
      if (options?.requireResponsive) throw new Error(LLAMACPP_ROUTER_STILL_STOPPING);
      if (this.starting && !this.stopping && !this.quitController.signal.aborted && childAlive()) {
        return {
          status: { status: 'running', managedByApp: true, checkedAt: new Date().toISOString() },
          runningModels: this.lastRunningModels,
          modelProcesses: [],
          gatewayBaseUrl: this.gateway.baseUrl(),
        };
      }
      return null;
    }
    const ownsLiveChild = () => childAlive() && this.router === router;
    const isAliveAndActive = () =>
      ownsLiveChild() && !this.stopping && !this.quitController.signal.aborted;
    const isCurrent = () => isAliveAndActive() && !this.starting && !this.gateway.isChanging();
    if (!isCurrent()) {
      if (options?.requireResponsive && ownsLiveChild()) {
        throw new Error('The local inference router is changing state.');
      }
      // Preserve last known bindings while the live child is transiently starting or rebinding.
      if (isAliveAndActive()) {
        return this.currentStatus();
      }
      return null;
    }
    try {
      const models = await router.client.listModelsSnapshot(LLAMACPP_ROUTER_RECONNECT_TIMEOUT_MS);
      const processes = options?.requireResponsive
        ? await router.client.listRouterModels(LLAMACPP_ROUTER_RECONNECT_TIMEOUT_MS)
        : undefined;
      if (!isCurrent()) {
        return !options?.requireResponsive && isAliveAndActive() ? this.currentStatus() : null;
      }
      this.lastRunningModels = toRunningModels(models);
      const status = this.currentStatus();
      if (processes) {
        status.modelProcesses = processes.filter(ownsModelProcess).map(model => ({
          modelName: model.id,
          modelPath: model.modelPath ?? '',
          port: model.port ?? 0,
        }));
      }
      return status;
    } catch (error) {
      if (options?.requireResponsive && ownsLiveChild()) throw error;
      // Transient /models probe failure while the router child is still alive must not
      // report the router as stopped or wipe active model bindings.
      if (isAliveAndActive()) {
        return this.currentStatus();
      }
      return null;
    }
  }

  async start(): Promise<LlamaCppStatusSnapshot> {
    try {
      await this.ensureStarted();
      this.lastRunningModels = await this.fetchRunningModels();
      return { status: 'running', managedByApp: true, checkedAt: new Date().toISOString() };
    } catch (error) {
      return {
        status: 'stopped',
        managedByApp: true,
        error: toErrorMessage(error),
        checkedAt: new Date().toISOString(),
      };
    }
  }

  async listRunningModels(options?: {
    signal?: AbortSignal;
    includeLoading?: boolean;
  }): Promise<LlamaCppRunningModel[]> {
    const signal = options?.signal
      ? AbortSignal.any([this.quitController.signal, options.signal])
      : this.quitController.signal;
    signal.throwIfAborted();
    await raceWithAbort(this.ensureStarted(), signal);
    const router = this.currentRouter();
    this.assertCurrentRouter(router);
    const models = await raceWithAbort(router.client.listModels({ signal }), signal);
    this.assertCurrentRouter(router);
    this.lastRunningModels = toRunningModels(models);
    return options?.includeLoading ? toActiveModels(models) : this.lastRunningModels;
  }

  /**
   * Queries active models (including `loading`) without spawning a stopped
   * router or forcing a preset reload, for retry/abort cleanup paths.
   */
  async listActiveModelsIfRunning(options?: {
    signal?: AbortSignal;
  }): Promise<LlamaCppRunningModel[]> {
    const router = this.router;
    if (!router || this.stopping || this.quitController.signal.aborted) return [];
    const signal = options?.signal
      ? AbortSignal.any([this.quitController.signal, options.signal])
      : this.quitController.signal;
    if (signal.aborted) return [];
    const models = await raceWithAbort(
      router.client.listModelsSnapshot(LLAMACPP_ROUTER_RECONNECT_TIMEOUT_MS),
      signal,
    );
    if (this.router !== router || this.stopping) return [];
    return toActiveModels(models);
  }

  async ensureModel(
    input: LlamaCppModelLaunchInput,
    options?: { signal?: AbortSignal },
  ): Promise<LlamaCppRouterStatus> {
    const signal = options?.signal
      ? AbortSignal.any([this.quitController.signal, options.signal])
      : this.quitController.signal;
    const modelName = input.model.trim();
    if (!modelName) throw new Error('Model name is required.');
    signal.throwIfAborted();
    await raceWithAbort(this.ensureStarted(), signal);
    const router = this.currentRouter();
    this.assertCurrentRouter(router);

    // Already resident: never rewrite the preset, since a changed section makes
    // the router restart a running instance (and an option-less gateway load
    // would drop the ctx/GPU options of the last explicit load).
    const known = (await raceWithAbort(router.client.listRouterModels(), signal)).find(
      model => model.id === modelName,
    );
    this.assertCurrentRouter(router);
    if (known?.state === 'loaded' || known?.state === 'sleeping') {
      this.lastRunningModels = await raceWithAbort(this.fetchRunningModels(router), signal);
      return this.currentStatus();
    }
    const localModel =
      input.modelPath?.trim() || known?.modelPath
        ? undefined
        : await this.findLocalModel(router.modelsDir, modelName, signal);
    const modelPath = input.modelPath?.trim() || known?.modelPath || localModel?.path;
    this.assertCurrentRouter(router);
    if (!modelPath) throw new Error(`Local model was not found: ${modelName}.`);
    const mmprojPath =
      input.mmprojPath?.trim() || localModel?.mmprojPath || findCompanionMmproj(modelPath)?.path;

    if (input.options || input.modelPath || mmprojPath || !known) {
      upsertLlamaCppRouterModelPresetSection({
        presetPath: router.presetPath,
        modelName,
        modelPath,
        mmprojPath,
        options: input.options,
      });
      // listModels performs GET /models?reload=1 so the router sees the section.
      await router.client.listModels({ signal });
    }

    this.assertCurrentRouter(router);
    try {
      const { runningModels } = await router.client.loadModel(
        { model: modelName, ...(input.options ? { options: input.options } : {}) },
        { signal },
      );
      this.assertCurrentRouter(router);
      this.lastRunningModels = toRunningModels(runningModels);
    } catch (error) {
      this.assertCurrentRouter(router);
      throw this.describeModelFailure(modelName, error);
    }
    return this.currentStatus();
  }

  async stopModel(modelName: string): Promise<LlamaCppRouterStatus> {
    const normalizedModelName = modelName.trim();
    const router = this.router;
    if (!router || !normalizedModelName) return this.currentStatus();
    await router.client.unloadModel(normalizedModelName).catch((): undefined => undefined);
    // Wait briefly for the router to reap the model worker so VRAM is freed
    // before a replacement load probes nvidia-smi.
    const deadline = Date.now() + LLAMACPP_ROUTER_STOP_MODEL_CONFIRM_TIMEOUT_MS;
    let confirmedUnloaded = false;
    while (this.router === router && !this.quitController.signal.aborted) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      const models = await router.client.listRouterModels(remainingMs).catch((): null => null);
      if (!models) break;
      const stillOwned = models.some(
        model => model.id === normalizedModelName && ownsModelProcess(model),
      );
      if (!stillOwned) {
        confirmedUnloaded = true;
        break;
      }
      const delayMs = Math.min(deadline - Date.now(), LLAMACPP_ROUTER_UNLOAD_POLL_INTERVAL_MS);
      if (delayMs <= 0) break;
      await waitMs(delayMs);
    }
    if (this.router === router && confirmedUnloaded) {
      this.lastRunningModels = this.lastRunningModels.filter(
        model => (model.name || model.model || model.id) !== normalizedModelName,
      );
    }
    return this.currentStatus();
  }

  async stopAll(): Promise<LlamaCppRouterStatus> {
    await this.unloadRouterModels();
    return this.currentStatus();
  }

  async deleteModelFile(modelName: string, modelPath: string): Promise<void> {
    const router = this.router;
    if (router) {
      this.assertCurrentRouter(router);
      await this.unloadRouterModels(
        undefined,
        model => model.id === modelName || model.modelPath === modelPath,
      );
      this.assertCurrentRouter(router);
    }
    const associatedPaths = collectModelDeleteFilePaths(modelPath);
    await unlinkWithRetry(modelPath);
    const primaryResolved = path.resolve(modelPath);
    for (const siblingPath of associatedPaths) {
      if (path.resolve(siblingPath) === primaryResolved) continue;
      await unlinkWithRetry(siblingPath).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      });
    }
  }

  private async unloadRouterModels(
    deadline = Date.now() + LLAMACPP_ROUTER_UNLOAD_TIMEOUT_MS,
    matches?: (model: LlamaCppRouterModelSnapshot) => boolean,
  ): Promise<void> {
    const router = this.router;
    if (!router) return;
    const { client } = router;
    const remaining = () => {
      if (this.router !== router) throw new Error('The local inference router has stopped.');
      const ms = deadline - Date.now();
      if (ms <= 0) throw new Error('Local model unload timed out.');
      return ms;
    };
    const isActiveTarget = (model: LlamaCppRouterModelSnapshot) =>
      ownsModelProcess(model) && (!matches || matches(model));
    for (const model of (await client.listRouterModels(remaining())).filter(isActiveTarget)) {
      await client.unloadModel(model.id, remaining());
    }
    while ((await client.listRouterModels(remaining())).some(isActiveTarget)) {
      await waitMs(Math.min(remaining(), LLAMACPP_ROUTER_UNLOAD_POLL_INTERVAL_MS));
    }
    if (this.router === router && !matches) this.lastRunningModels = [];
  }

  async applyConfig(config: LlamaCppServiceConfig): Promise<LlamaCppRouterStatus> {
    await this.ensureStarted(config);
    await this.applyConfigWhileRunning(config);
    return this.currentStatus();
  }

  async applyConfigIfRunning(config: LlamaCppServiceConfig): Promise<LlamaCppRouterStatus> {
    if (this.stopping) await this.stopping;
    if (!this.routerProcess) return this.stoppedStatus();
    return await this.applyConfig(config);
  }

  async restart(config: LlamaCppServiceConfig): Promise<LlamaCppStatusSnapshot> {
    this.quitController.signal.throwIfAborted();
    await this.stopService();
    await this.ensureStarted(config);
    return { status: 'running', managedByApp: true, checkedAt: new Date().toISOString() };
  }

  async stopService(): Promise<void> {
    if (this.stopping) return await this.stopping;
    this.stopping = this.stopEverything().finally(() => {
      this.stopping = null;
    });
    return await this.stopping;
  }

  getCachedRunningModels(): LlamaCppRunningModel[] {
    return this.lastRunningModels;
  }

  /** Bounded ring-buffer of router-level stdout/stderr lines not attributed to a model worker. */
  getRecentRouterLines(maxLines: number = LLAMACPP_ROUTER_UNATTRIBUTED_LOG_LINES): string[] {
    const limit = Math.max(0, maxLines);
    return this.unattributedLogTail.slice(Math.max(0, this.unattributedLogTail.length - limit));
  }

  /**
   * Router mode never leaves a resident process behind: models are unloaded
   * and the router exits with the app.
   */
  async shutdownForQuit(): Promise<void> {
    this.quitController.abort(new Error('The local inference router is shutting down.'));
    await this.stopService();
  }

  gatewayBaseUrl(): string | null {
    return this.router ? this.gateway.baseUrl() : null;
  }

  getLanToken(): string {
    return this.credentials.ensureLanToken();
  }

  async regenerateLanToken(): Promise<string> {
    // The bundled model gateway authenticates LAN requests; its imported key is
    // replaced through the management API, not by this loopback path.
    return this.credentials.regenerateLanToken();
  }

  /** In-flight probe for one model; any failure reports busy so callers never evict unknown state. */
  async getModelSlots(modelName: string): Promise<LlamaCppRouterModelSlots> {
    if (!this.router) return LLAMACPP_ROUTER_SLOTS_BUSY_UNKNOWN;
    return await this.router.client.getModelSlots(modelName);
  }

  private async ensureStarted(config?: LlamaCppServiceConfig): Promise<void> {
    const { signal } = this.quitController;
    signal.throwIfAborted();
    if (this.stopping) await this.stopping;
    signal.throwIfAborted();
    if (this.starting) return await this.starting;
    if (this.router) return;
    if (this.routerProcess) throw new Error(LLAMACPP_ROUTER_STILL_STOPPING);
    this.starting = this.startRouter(config).finally(() => {
      this.starting = null;
    });
    return await this.starting;
  }

  private async startRouter(config?: LlamaCppServiceConfig): Promise<void> {
    const { signal } = this.quitController;
    const baseConfig = config ?? this.options.getServiceConfig();
    const serviceConfig = this.options.resolveServiceConfigDefaults
      ? await this.options.resolveServiceConfigDefaults(baseConfig)
      : baseConfig;
    signal.throwIfAborted();
    const modelsDir = path.resolve(serviceConfig.modelsDir?.trim() || this.options.getModelsDir());
    // Per-model INI sections contain absolute paths, so they belong to one library.
    const libraryKey = createHash('sha256').update(modelsDir).digest('hex');
    const presetPath = path.join(
      this.options.userDataPath,
      'llamacpp',
      'router-presets',
      `${libraryKey}.ini`,
    );
    const executablePath = await this.resolveExecutable(serviceConfig);
    signal.throwIfAborted();
    if (!executablePath) throw new Error('llama.cpp runtime is not installed.');

    const port = await findAvailableLlamaCppRouterPort();
    signal.throwIfAborted();
    writeLlamaCppRouterPresetGlobalSection({ presetPath, config: serviceConfig });

    const unattributedTail: string[] = [];
    this.unattributedLogTail = unattributedTail;
    const splitter = new LlamaCppRouterLogSplitter({
      userDataPath: this.options.userDataPath,
      ...(this.options.createModelLogWriter
        ? { createWriter: this.options.createModelLogWriter }
        : {}),
      onUnattributedLine: (line, stream) => {
        const trimmed = line.trim();
        if (trimmed) {
          unattributedTail.push(trimmed);
          if (unattributedTail.length > LLAMACPP_ROUTER_UNATTRIBUTED_LOG_LINES) {
            unattributedTail.splice(
              0,
              unattributedTail.length - LLAMACPP_ROUTER_UNATTRIBUTED_LOG_LINES,
            );
          }
          if (stream === 'stderr') {
            console.warn(`[LlamaCppRouter] ${trimmed}`);
          }
        }
        this.options.onUnattributedLine?.(line, stream);
      },
    });
    const args = buildLlamaCppRouterProcessArgs({
      config: serviceConfig,
      modelsDir,
      presetPath,
      port,
    });
    const child = this.spawnProcess(executablePath, args, {
      ...createLlamaCppServerSpawnOptions({
        env: buildLlamaCppServeEnv(process.env, executablePath, process.platform),
      }),
      // A separate POSIX process group includes the model workers forked by the router.
      detached: process.platform !== 'win32',
    });
    let spawnError: Error | null = null;
    child.once('error', error => {
      spawnError = error;
    });
    child.stdout?.on('data', (chunk: Buffer) => splitter.appendChunk(chunk, 'stdout'));
    child.stderr?.on('data', (chunk: Buffer) => splitter.appendChunk(chunk, 'stderr'));
    child.once('exit', () => {
      splitter.flush();
      // Reap any descendant model workers in the detached POSIX process group if
      // the router crashed outside an active stopRouterChild termination.
      if (
        !this.routerStopping &&
        process.platform !== 'win32' &&
        typeof child.pid === 'number' &&
        child.pid > 0
      ) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            console.warn(
              `[LlamaCppRouter] failed to clean up exited router process group -${child.pid}:`,
              error,
            );
          }
        }
      }
      if (this.routerProcess === child) {
        const unexpected =
          this.router !== null && !this.stopping && !this.quitController.signal.aborted;
        this.clearRuntimeState();
        if (unexpected) {
          this.options.onRouterExited?.();
        }
      }
    });

    const client = new LlamaCppClient(`http://127.0.0.1:${port}`, {
      loadTimeoutMs: this.resolveModelStartupTimeoutMs(),
    });
    this.routerProcess = child;
    this.splitter = splitter;

    try {
      const deadline = Date.now() + LLAMACPP_ROUTER_START_TIMEOUT_MS;
      const defaultError = 'Local inference router did not become ready.';
      let lastError = defaultError;
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        if (spawnError || child.exitCode !== null || child.signalCode !== null) {
          splitter.flush();
          const stderrDetail = formatUnattributedTail(unattributedTail);
          const detail = formatStartupFailureDetail(
            spawnError?.message,
            lastError,
            defaultError,
            stderrDetail,
          );
          throw new Error(
            `Local inference router exited during startup (code ${child.exitCode ?? 'null'}): ${detail}`,
          );
        }
        try {
          await client.health(1_000);
          signal.throwIfAborted();
          await this.gateway.start(resolveLlamaCppGatewayPort(serviceConfig.port));
          signal.throwIfAborted();
          if (this.routerProcess !== child) throw new Error('The local inference router exited.');
          this.routerPort = port;
          this.router = { client, modelsDir, presetPath };
          return;
        } catch (error) {
          signal.throwIfAborted();
          lastError = toErrorMessage(error);
          await waitMs(LLAMACPP_ROUTER_START_POLL_INTERVAL_MS);
        }
      }
      splitter.flush();
      const stderrDetail = formatUnattributedTail(unattributedTail);
      throw new Error(stderrDetail ? `${lastError}\n${stderrDetail}` : lastError);
    } catch (error) {
      if (!signal.aborted) {
        const gatewayStopped = this.gateway.stop().catch(() => {});
        try {
          if (this.routerProcess === child) await this.stopRouterChild(child);
        } catch (stopError) {
          throw new Error(`${toErrorMessage(error)}. ${toErrorMessage(stopError)}`, {
            cause: stopError,
          });
        } finally {
          await gatewayStopped;
          await splitter.idle().catch(() => {});
        }
      }
      throw error;
    }
  }

  /**
   * Applies a config change while the router keeps running: the preset's
   * global GPU section is refreshed so subsequent model loads pick up the new
   * service-level options (the router command line itself is fixed at spawn),
   * and the gateway listener restarts only when its port changed.
   */
  private async applyConfigWhileRunning(config: LlamaCppServiceConfig): Promise<void> {
    const router = this.currentRouter();
    this.assertCurrentRouter(router);
    const effectiveConfig = this.options.resolveServiceConfigDefaults
      ? await this.options.resolveServiceConfigDefaults(config)
      : config;
    this.assertCurrentRouter(router);
    writeLlamaCppRouterPresetGlobalSection({
      presetPath: router.presetPath,
      config: effectiveConfig,
    });
    // Reload router presets (GET /models?reload=1) so updated [*] defaults take effect immediately.
    const models = await router.client.listModels({ signal: this.quitController.signal });
    this.assertCurrentRouter(router);
    this.lastRunningModels = toRunningModels(models);
    await this.gateway.start(resolveLlamaCppGatewayPort(effectiveConfig.port));
  }

  private async acquireGatewayModel(
    modelName: string,
    requestSignal?: AbortSignal,
  ): Promise<{ baseUrl: string; release: () => void }> {
    const { signal } = this.quitController;
    signal.throwIfAborted();
    requestSignal?.throwIfAborted();
    if (this.stopping) {
      throw new Error('The local inference router is not running.');
    }
    if (!this.router || !this.routerPort) {
      const startSignal = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
      await raceWithAbort(this.ensureStarted(), startSignal);
    }
    signal.throwIfAborted();
    requestSignal?.throwIfAborted();
    const router = this.router;
    if (!router || !this.routerPort || this.stopping) {
      throw new Error('The local inference router is not running.');
    }
    const baseUrl = `http://127.0.0.1:${this.routerPort}`;
    const load = async (loadSignal?: AbortSignal): Promise<void> => {
      this.assertCurrentRouter(router);
      const effectiveSignal = loadSignal
        ? AbortSignal.any([signal, loadSignal])
        : requestSignal
          ? AbortSignal.any([signal, requestSignal])
          : signal;
      effectiveSignal.throwIfAborted();
      if (this.options.loadModelOnDemand) {
        await this.options.loadModelOnDemand(modelName, effectiveSignal);
        return;
      }
      await this.ensureModel({ model: modelName }, { signal: effectiveSignal });
    };
    if (this.options.acquireModelLease) {
      const release = await this.options.acquireModelLease(modelName, load, requestSignal);
      try {
        this.assertCurrentRouter(router);
        requestSignal?.throwIfAborted();
      } catch (error) {
        release();
        throw error;
      }
      return { baseUrl, release };
    }
    await load(requestSignal);
    this.assertCurrentRouter(router);
    requestSignal?.throwIfAborted();
    return { baseUrl, release: (): void => undefined };
  }

  private async stopEverything(): Promise<void> {
    const { signal } = this.quitController;
    if (this.starting && !signal.aborted) {
      const quitting = Promise.withResolvers<void>();
      const listener = addAbortListener(signal, () => quitting.resolve());
      try {
        await Promise.race([this.starting.catch(() => {}), quitting.promise]);
      } finally {
        listener[Symbol.dispose]();
      }
    }

    const child = this.routerProcess;
    const splitter = this.splitter;
    const gatewayStopped = this.gateway.stop().catch(() => {});
    try {
      if (child && !this.starting) await this.unloadBeforeStop();
      if (child) await this.stopRouterChild(child);
    } finally {
      await gatewayStopped;
      this.lastRunningModels = [];
      await splitter?.idle().catch((): undefined => undefined);
    }
  }

  private stopRouterChild(child: ChildProcess): Promise<void> {
    // Always terminate the full process tree (including win32 taskkill /T /F)
    // so child llama-server model workers never survive as VRAM-locking zombies.
    return (this.routerStopping ??= terminateProcessTree(child)
      .then(() => {
        if (this.routerProcess === child) this.clearRuntimeState();
      })
      .finally(() => {
        this.routerStopping = undefined;
      }));
  }

  private async unloadBeforeStop(): Promise<void> {
    const deadline = Date.now() + LLAMACPP_ROUTER_STOP_UNLOAD_BUDGET_MS;
    const budget = Promise.withResolvers<void>();
    const timer = setTimeout(budget.resolve, LLAMACPP_ROUTER_STOP_UNLOAD_BUDGET_MS);
    try {
      await Promise.race([this.unloadRouterModels(deadline).catch(() => {}), budget.promise]);
    } finally {
      clearTimeout(timer);
    }
  }

  private clearRuntimeState(): void {
    this.routerProcess = null;
    this.routerPort = null;
    this.router = null;
    this.splitter = null;
    this.lastRunningModels = [];
  }

  private currentRouter(): RouterInstance {
    if (!this.router) throw new Error('The local inference router is not running.');
    return this.router;
  }

  private assertCurrentRouter(router: RouterInstance): void {
    this.quitController.signal.throwIfAborted();
    if (this.router !== router || this.stopping) {
      throw new Error('The local inference router has stopped.');
    }
  }

  private async fetchRunningModels(router = this.currentRouter()): Promise<LlamaCppRunningModel[]> {
    const { signal } = this.quitController;
    this.assertCurrentRouter(router);
    const models = await router.client.listModels({ signal });
    this.assertCurrentRouter(router);
    return toRunningModels(models);
  }

  private async findLocalModel(
    modelsDir: string,
    modelName: string,
    signal: AbortSignal,
  ): Promise<LlamaCppModel | undefined> {
    return (await scanLocalModelsAsync(modelsDir, signal)).find(
      model => model.name === modelName || model.id === modelName || model.model === modelName,
    );
  }

  private resolveModelStartupTimeoutMs(): number {
    const configuredSeconds = Number.parseInt(this.options.getServiceConfig().timeout ?? '', 10);
    const seconds =
      Number.isFinite(configuredSeconds) && configuredSeconds > 0
        ? configuredSeconds
        : LLAMACPP_ROUTER_DEFAULT_TIMEOUT_SECONDS;
    return seconds * 1000;
  }

  /** Error text for the classifier: the model's log tail from its most recent spawn. */
  private describeModelFailure(modelName: string, cause: unknown): Error {
    const tail =
      this.splitter?.getRecentLines(modelName, LLAMACPP_ROUTER_LOG_TAIL_ERROR_LINES) ?? [];
    if (tail.length === 0) {
      const routerTail = formatUnattributedTail(this.unattributedLogTail);
      if (routerTail) {
        return new Error(`${toErrorMessage(cause)}\n${routerTail}`);
      }
      return cause instanceof Error ? cause : new Error(String(cause));
    }
    return new Error(`Local inference could not load model ${modelName}:\n${tail.join('\n')}`);
  }

  private currentStatus(): LlamaCppRouterStatus {
    if (!this.router) return this.stoppedStatus();
    return {
      status: { status: 'running', managedByApp: true, checkedAt: new Date().toISOString() },
      runningModels: this.lastRunningModels,
      modelProcesses: this.lastRunningModels.map(model => ({
        modelName: (model.name || model.model || model.id || '').trim(),
        modelPath: model.path ?? '',
        port: this.routerPort ?? 0,
      })),
      gatewayBaseUrl: this.gatewayBaseUrl(),
    };
  }

  private stoppedStatus(): LlamaCppRouterStatus {
    this.lastRunningModels = [];
    return {
      status: { status: 'stopped', managedByApp: true, checkedAt: new Date().toISOString() },
      runningModels: [],
      modelProcesses: [],
      gatewayBaseUrl: null,
    };
  }
}

function toRunningModels(models: LlamaCppModel[]): LlamaCppRunningModel[] {
  return models.filter(
    model => model.status === 'loaded' || model.status === 'sleeping',
  ) as LlamaCppRunningModel[];
}

function toActiveModels(models: LlamaCppModel[]): LlamaCppRunningModel[] {
  return models.filter(
    model => model.status === 'loaded' || model.status === 'loading' || model.status === 'sleeping',
  ) as LlamaCppRunningModel[];
}

function ownsModelProcess(model: LlamaCppRouterModelSnapshot): boolean {
  // Router publishes the terminal state after reaping the child. Its launch args may keep the port.
  return model.state !== 'unloaded' && model.state !== 'failed';
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatUnattributedTail(lines: readonly string[]): string {
  if (lines.length === 0) return '';
  return lines.slice(-LLAMACPP_ROUTER_ERROR_UNATTRIBUTED_TAIL_LINES).join('\n');
}

function formatStartupFailureDetail(
  spawnErrorMessage: string | undefined,
  lastError: string,
  defaultError: string,
  stderrDetail: string,
): string {
  if (spawnErrorMessage) {
    return stderrDetail ? `${spawnErrorMessage}\n${stderrDetail}` : spawnErrorMessage;
  }
  if (!stderrDetail) return lastError;
  return lastError === defaultError ? stderrDetail : `${lastError}\n${stderrDetail}`;
}

function waitMs(delayMs: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, delayMs));
}

export async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  // Attach before throwIfAborted so pre-aborted callers still suppress late rejections.
  void promise.catch((): undefined => undefined);
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const listener = addAbortListener(signal, () => {
    aborted.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  });
  try {
    return await Promise.race([promise, aborted.promise]);
  } finally {
    listener[Symbol.dispose]();
  }
}
