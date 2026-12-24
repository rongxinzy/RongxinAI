import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { afterEach, expect, test, vi } from 'vitest';

import {
  LlamaCppIpcChannel as Ch,
  LlamaCppModelResidencyMode as Mode,
  LlamaCppModelStatus as Status,
  LlamaCppRuntimeBackend,
  type LlamaCppRunningModel,
} from '../src/shared/llamacpp';
import { registerLlamaCppIpcHandlers } from '../src/main/ipcHandlers/llamacpp/registerHandlers';
import { LlamaCppClient } from '../src/main/libs/llamacppClient';
import { loadLlamaCppModelWithRetry } from '../src/main/libs/llamacppModelLoadRetry';
import {
  LlamaCppModelResidencyManager as Residency,
  LlamaCppModelResidencyState as State,
  type LlamaCppModelResidencySnapshot as Snap,
} from '../src/main/libs/llamacppModelResidencyManager';
import { evictIdleLlamaCppRouterModelsForLoad as evictIdle } from '../src/main/libs/llamacppRouterEviction';
import { LlamaCppRouterOrchestrator as Orchestrator } from '../src/main/libs/llamacppRouterOrchestrator';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const T1 = { mode: Mode.Timed, idleMinutes: 1 };
const T5 = { mode: Mode.Timed, idleMinutes: 5 };
const CUDA = { device: 'CUDA0' };
const noop = () => undefined;
const ok = async () => undefined;
const defer = <T = void>() => Promise.withResolvers<T>();
const names = (xs: Array<{ name?: string; id?: string }>) => xs.map(x => x.name ?? x.id);
type OrchOpts = ConstructorParameters<typeof Orchestrator>[0];

function mkStore(init: Record<string, unknown> = {}) {
  const m = new Map(Object.entries(init));
  return {
    get: <T = unknown>(k: string) => m.get(k) as T | undefined,
    set: (k: string, v: unknown) => void m.set(k, v),
    delete: (k: string) => void m.delete(k),
  };
}

async function startRouter(
  opts: Partial<Pick<OrchOpts, 'onRouterExited' | 'acquireModelLease' | 'loadModelOnDemand'>> & {
    states?: Map<string, string>;
    onPost?: (u: string, m: string, r: http.ServerResponse) => boolean | void;
    onModels?: () => void;
    spawn?: (dir: string, args: string[], o: SpawnOptions) => ChildProcess;
  },
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-'));
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port: gwPort } = probe.address() as net.AddressInfo;
  probe.close();
  const states = opts.states ?? new Map<string, string>();
  let srv: http.Server | null = null;
  let port = 0;
  const orch = new Orchestrator({
    ...opts,
    userDataPath: dir,
    getStore: () => mkStore(),
    getServiceConfig: () => ({ port: String(gwPort) }),
    getModelsDir: () => dir,
    resolveExecutable: async () => process.execPath,
    spawnProcess: (_c, args, so) => {
      if (opts.spawn) return opts.spawn(dir, args, so);
      port = Number(args[args.indexOf('--port') + 1]);
      srv = http
        .createServer((req, res) => {
          const bufs: Buffer[] = [];
          req.on('data', c => bufs.push(Buffer.from(c)));
          req.on('end', () => {
            const u = req.url ?? '';
            const send = (x: unknown, c = 200) => res.writeHead(c).end(JSON.stringify(x));
            if (u === '/health') return send({ status: 'ok' });
            if (u.startsWith('/models') && req.method === 'GET') {
              opts.onModels?.();
              return send({
                data: [...states].map(([id, value]) => ({
                  id,
                  status: { value, args: ['--model', `/m/${id}`, '--port', '35021'] },
                })),
              });
            }
            const m =
              (JSON.parse(Buffer.concat(bufs).toString() || '{}') as { model?: string }).model ??
              '';
            if (u === '/models/load' || u === '/models/unload') {
              if (!opts.onPost?.(u, m, res)) {
                states.set(m, u === '/models/load' ? 'loaded' : 'unloaded');
                send({ success: true });
              }
              return;
            }
            send({ choices: [] });
          });
        })
        .listen(port, '127.0.0.1');
      return Object.assign(new EventEmitter(), {
        pid: 424242,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill(s: NodeJS.Signals = 'SIGTERM') {
          if (this.signalCode) return false;
          this.signalCode = s;
          this.emit('exit', null, s);
          return true;
        },
      }) as never;
    },
  });
  await orch.start();
  return {
    orch,
    port,
    dir,
    close: async () => {
      await orch.stopService();
      srv?.closeAllConnections();
      srv?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('#1, #4a, #5 & #12: residency, epoch, expiry & leases', async () => {
  vi.useFakeTimers();
  const tick = () => vi.advanceTimersByTimeAsync(60_000);
  const seq: string[] = [];
  let uG = defer();
  let probe: PromiseWithResolvers<boolean> | null = null;
  let failOnce = false;
  const mgr = new Residency({
    unload: async n => {
      if (n === 'fail' && failOnce) {
        failOnce = false;
        throw new Error('err');
      }
      seq.push(`u0:${n}`);
      await uG.promise;
      seq.push(`u1:${n}`);
    },
    getPolicy: () => T1,
    isModelActuallyLoaded: () => (probe ? probe.promise : true),
  });
  const sn = (k: string) => mgr.getSnapshot(k);
  mgr.markReady('a');
  await tick();
  const l1 = vi.fn(async () => void seq.push('l0:a'));
  const p1 = mgr.acquire('a', l1);
  await Promise.resolve();
  expect(l1).not.toHaveBeenCalled();
  uG.resolve();
  (await p1)();
  expect(seq).toEqual(['u0:a', 'u1:a', 'l0:a']);
  mgr.markUnloaded('a');
  uG = defer();
  probe = defer<boolean>();
  const l2 = vi.fn(ok);
  mgr.markReady('b');
  const p2 = mgr.acquire('b', l2);
  await tick();
  probe.resolve(true);
  await Promise.resolve();
  expect(l2).not.toHaveBeenCalled();
  probe = null;
  uG.resolve();
  (await p2)();
  expect(l2).toHaveBeenCalledTimes(1);

  const sG = defer();
  const stale = mgr.ensureReady('q', () => sG.promise);
  mgr.markUnloaded('q');
  const rel = await mgr.acquire('q', ok);
  sG.reject(new Error('stale'));
  await expect(stale).rejects.toThrow('stale');
  expect(sn('q')).toMatchObject({ state: State.InUse, activeRequests: 1 });
  await expect(mgr.withModelUnavailable('q', ok)).rejects.toThrow();
  rel();
  const dG = defer();
  const dP = mgr.withModelUnavailable('q', () => dG.promise);
  mgr.retainModel('q')();
  expect(sn('q')?.activeRequests).toBe(0);
  dG.resolve();
  await dP;
  const fG = defer();
  const fP = mgr.ensureReady('bad', () => fG.promise);
  mgr.retainModel('bad');
  fG.reject(new Error('oom'));
  await expect(fP).rejects.toThrow('oom');
  expect(sn('bad')).toMatchObject({ state: State.Unloaded, activeRequests: 0 });
  expect(mgr.hasActiveWork()).toBe(false);
  seq.length = 0;
  failOnce = true;
  mgr.reset();
  mgr.markReady('fail');
  mgr.markReady('ok');
  await tick();
  expect(seq).toContain('u1:ok');
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  await tick();
  expect(seq).toContain('u1:fail');
  mgr.dispose();
});

test('#2: eviction TOCTOU & signal abort', async () => {
  let pinA = false;
  const res = new Residency({
    unload: ok,
    getPolicy: n => (n === 'a' && pinA ? { mode: Mode.Forever } : T5),
  });
  const base = {
    runningModelNames: ['a', 'b'],
    targetModelName: 'c',
    slotsBusy: async () => false,
    stopModel: ok,
  };
  res.markReady('a');
  res.markReady('b');
  expect(
    await evictIdle({
      ...base,
      limit: 2,
      lastUsedAt: n => (n === 'a' ? 1 : 2),
      isPinned: n => res.getSnapshot(n)?.policy.mode === Mode.Forever,
      isInUse: n => (res.getSnapshot(n)?.activeRequests ?? 0) > 0,
      slotsBusy: async n => {
        if (n === 'a') res.retainModel('a');
        return false;
      },
    }),
  ).toEqual(['b']);
  res.markUnloaded('a');
  res.markReady('a');
  pinA = true;
  expect(
    await evictIdle({ ...base, limit: 1, tryBeginUnload: n => res.tryBeginUnload(n) }),
  ).toEqual(['b']);
  expect(res.getSnapshot('a')?.state).toBe(State.Ready);
  await expect(evictIdle({ ...base, limit: 1, signal: AbortSignal.abort() })).rejects.toThrow();
  res.dispose();
});

test('#3, #4b, #7b, #9 & #13: IPC lifecycle', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-ipc-'));
  const h = new Map<string, (...a: unknown[]) => unknown>();
  const em = new Map<string, Snap>();
  vi.spyOn(app, 'getPath').mockReturnValue(dir);
  vi.spyOn(ipcMain, 'handle').mockImplementation(
    (c, f) => void h.set(c, f as (...a: unknown[]) => unknown),
  );
  const send = (c: string, s: unknown) => {
    if (c === Ch.ModelResidencyChanged) em.set((s as Snap).modelName, s as Snap);
  };
  vi.spyOn(BrowserWindow, 'getAllWindows').mockReturnValue([
    { isDestroyed: () => false, webContents: { send } } as never,
  ]);
  const st = {
    fail: false,
    sticky: '',
    hold: false,
    running: [] as LlamaCppRunningModel[],
    bindings: [] as string[][],
  };
  const status = { status: 'running' as const, managedByApp: true, checkedAt: '' };
  const snap = () => ({
    status,
    runningModels: st.running,
    modelProcesses: [],
    gatewayBaseUrl: 'http://127.0.0.1:8080/v1',
  });
  const bG = defer();
  const spy = <K extends keyof Orchestrator>(k: K, f: Orchestrator[K]) =>
    vi.spyOn(Orchestrator.prototype, k).mockImplementation(f as never);
  const running = async () => st.running;
  spy('stopService', async () => void (st.running = []));
  spy('restart', async () => status);
  spy('reconnect', async () => snap());
  const listRun = spy('listRunningModels', running);
  spy('listActiveModelsIfRunning', running);
  spy('getModelSlots', async () => ({ busy: false, processingSlots: 0, totalSlots: 2 }));
  const ensure = spy('ensureModel', async i => {
    if (st.fail) throw new Error('HTTP 500');
    st.running = [{ name: i.model, status: Status.Loaded }];
    return snap();
  });
  spy('stopModel', async n => {
    if (n !== st.sticky) st.running = st.running.filter(m => m.name !== n);
    return snap();
  });
  const listLocal = vi.fn();
  const store = mkStore({
    llamacpp_service_config: { modelsMax: '1', runtimeBackend: LlamaCppRuntimeBackend.Cuda },
  });
  const ipc = registerLlamaCppIpcHandlers(
    {
      on: noop,
      getModelsDir: () => dir,
      listLocalModels: listLocal,
      getRuntimeCapabilities: async () => ({
        success: true,
        deviceProbeSucceeded: true,
        gpuDeviceCount: 1,
        devices: [{ id: 'CUDA0', backend: 'cuda', description: 'G' }],
        backendKinds: ['cuda'],
      }),
    } as never,
    {
      getStore: () => store as never,
      onModelBindingsChanged: async (_u, m) => {
        if (st.hold) await bG.promise;
        st.bindings.push(m.map(x => x.id));
      },
    },
  );
  const inv = (ch: string, ...a: unknown[]) => Promise.resolve(h.get(ch)!(undefined, ...a));
  const load = (model: string) => inv(Ch.LoadModel, { model, options: CUDA });
  try {
    await new Promise(r => setImmediate(r));
    for (const [i, ch] of ([Ch.Stop, Ch.Restart, Ch.UnloadModel] as const).entries()) {
      const g = defer<Array<{ name: string; path: string }>>();
      listLocal.mockImplementationOnce(() => g.promise);
      const lp = load(`m-${i}`);
      await vi.waitFor(() => expect(listLocal).toHaveBeenCalledTimes(i + 1));
      const r = ch === Ch.UnloadModel ? await inv(ch, `m-${i}`) : await inv(ch);
      if (ch === Ch.UnloadModel) expect(r).toMatchObject({ confirmed: true });
      g.resolve([{ name: `m-${i}`, path: `/m/${i}.gguf` }]);
      await expect(lp).rejects.toThrow();
    }
    expect(listRun).not.toHaveBeenCalled();
    expect(ensure).not.toHaveBeenCalled();
    listLocal.mockResolvedValue(['a', 'b', 'c'].map(name => ({ name, path: `/m/${name}.gguf` })));
    st.hold = true;
    const loadC = load('c');
    await vi.waitFor(() => expect(ensure).toHaveBeenCalledTimes(1));
    expect(await inv(Ch.CancelModelLoad, 'c')).toMatchObject({ cancelled: true });
    bG.resolve();
    await expect(loadC).rejects.toThrow();
    expect(st.running).toEqual([]);
    expect(em.get('c')?.state).toBe(State.Unloaded);
    st.hold = false;
    await load('a');
    st.fail = true;
    await expect(load('b')).rejects.toThrow();
    expect(st.bindings.at(-1)).toEqual([]);
    st.fail = false;
    st.sticky = 'a';
    await load('a');
    expect(await inv(Ch.UnloadModel, 'a')).toMatchObject({ confirmed: false });
    expect(em.get('a')?.state).toBe(State.Ready);
  } finally {
    await ipc.shutdownForQuit().stopped;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#6, #7a, #10, #11 & #14: router, client, retry & abort', async () => {
  const states = new Map([
    ['sticky', 'loaded'],
    ['orgA/q4.gguf', 'loaded'],
    ['orgB/q4.gguf', 'loading'],
    ['slow', 'loading'],
  ]);
  const unloaded: string[] = [];
  let polls = 0;
  const started = defer();
  let aborted = 0;
  let done = 0;
  const res = new Residency({ unload: ok, getPolicy: () => T5 });
  const r = await startRouter({
    states,
    acquireModelLease: (m, load, sig) => res.acquire(m, load, { signal: sig }),
    loadModelOnDemand: async (_m, sig) => {
      started.resolve();
      await new Promise<void>((resolve, reject) => {
        sig?.addEventListener(
          'abort',
          () => (++aborted, reject(new DOMException('Aborted', 'AbortError'))),
          { once: true },
        );
        setTimeout(() => (++done, resolve()), 5_000).unref();
      });
    },
    onPost: (u, m, resp) => {
      if (u === '/models/load' && (m === 'orgB/q4.gguf' || m === 'slow')) {
        states.set(m, 'loading');
        resp.writeHead(200).end('{}');
        return true;
      }
      if (u === '/models/unload') {
        if (m === 'sticky') {
          resp.writeHead(500).end('{}');
          return true;
        }
        unloaded.push(m);
      }
    },
    onModels: () => {
      if (states.get('orgB/q4.gguf') === 'loading' && ++polls >= 2) {
        states.set('orgB/q4.gguf', 'loaded');
      }
    },
  });
  let sock: net.Socket | null = null;
  try {
    const base = r.orch.gatewayBaseUrl()!;
    expect(names((await r.orch.stopModel('sticky')).runningModels)).toContain('sticky');
    const gwList = (await (await fetch(`${base}/models`)).json()) as { data: { id: string }[] };
    expect(names(gwList.data)).toContain('sticky');
    expect(names(await r.orch.listActiveModelsIfRunning())).toContain('slow');
    expect(names(await r.orch.listRunningModels({ includeLoading: true }))).toContain('slow');
    const client = new LlamaCppClient(`http://127.0.0.1:${r.port}`, { loadTimeoutMs: 400 });
    await client.loadModel({ model: 'orgB/q4.gguf' });
    expect(polls).toBeGreaterThanOrEqual(2);
    unloaded.length = 0;
    states.set('slow', 'loading');
    await expect(client.loadModel({ model: 'slow' })).rejects.toThrow(/timeout/i);
    expect(unloaded).toContain('slow');
    states.set('orgB/q4.gguf', 'loading');
    polls = -99;
    const retryUnloads: string[] = [];
    await expect(
      loadLlamaCppModelWithRetry({
        initialInput: { model: 'orgB/q4.gguf', options: { ctxSize: 4096 } },
        maxRetries: 1,
        attemptLoad: async () => {
          throw new Error('did not become ready before timeout');
        },
        listRunningModels: () => r.orch.listActiveModelsIfRunning(),
        unloadModel: async n => void retryUnloads.push(n),
      }),
    ).rejects.toThrow();
    expect(retryUnloads).toEqual(['orgB/q4.gguf', 'orgB/q4.gguf']);
    const ac = new AbortController();
    const req = fetch(`${base}/chat/completions`, {
      method: 'POST',
      body: '{"model":"cold"}',
      signal: ac.signal,
    }).catch(noop);
    await started.promise;
    ac.abort();
    await vi.waitFor(() => expect(aborted).toBe(1));
    await req;
    await vi.waitFor(() => expect(res.getSnapshot('cold')?.state).toBe(State.Unloaded));
    expect(done).toBe(0);
    const { port: gp, hostname } = new URL(base);
    sock = net.connect(Number(gp), hostname);
    await once(sock, 'connect');
    const acc = once(sock, 'data');
    sock.write(
      'POST /v1/chat/completions HTTP/1.1\r\nHost: a\r\nExpect: 100-continue\r\nContent-Length: 99\r\n\r\n{',
    );
    expect(String((await acc)[0])).toContain('100 Continue');
    const t0 = Date.now();
    await r.orch.stopService();
    expect(Date.now() - t0).toBeLessThan(3_500);
  } finally {
    sock?.destroy();
    res.dispose();
    await r.close();
  }
});

test('#8: router crash reaps workers', async () => {
  if (process.platform === 'win32') return;
  let pid = 0;
  const exited = defer();
  const r = await startRouter({
    onRouterExited: () => exited.resolve(),
    spawn: (dir, args, opts) => {
      const s = path.join(dir, 'r.cjs');
      const pf = path.join(dir, 'p');
      fs.writeFileSync(
        s,
        `const f=require('node:fs'),h=require('node:http'),{spawn}=require('node:child_process');const w=spawn(process.execPath,['-e','setInterval(()=>{},1e3)'],{stdio:'ignore'});f.writeFileSync(${JSON.stringify(pf)},''+w.pid);h.createServer((q,r)=>r.writeHead(200).end(q.url==='/health'?'{"status":"ok"}':'{"data":[]}')).listen(Number(process.argv[process.argv.indexOf('--port')+1]),'127.0.0.1');`,
      );
      const ch = spawn(process.execPath, [s, ...args], opts);
      pid = ch.pid ?? 0;
      return ch;
    },
  });
  try {
    const gpid = Number(fs.readFileSync(path.join(r.dir, 'p'), 'utf8'));
    process.kill(pid, 'SIGKILL');
    await exited.promise;
    await vi.waitFor(() => expect(() => process.kill(gpid, 0)).toThrow());
  } finally {
    await r.close();
  }
});
