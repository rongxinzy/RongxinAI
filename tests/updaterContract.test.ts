import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { UpdateInfo, VelopackAsset, VelopackLocatorConfig } from 'velopack';

import {
  AppUpdateChannelPreference as Channel,
  AppUpdateFailureStage as Stage,
  AppUpdateStatus as Status,
  type AppUpdateRuntimeState,
} from '../src/shared/appUpdate/constants';
import {
  resolveUpdateViewModel,
  UpdateViewMode,
} from '../src/renderer/components/settings/about/updateViewModel';
import type { SqliteStore } from '../src/main/sqliteStore';
import {
  buildVelopackChannelName,
  VelopackUpdateCoordinator,
  type VelopackClient,
  type VelopackUpdaterOptions,
} from '../src/main/updater/velopackUpdater';

class MemoryStore {
  private readonly map = new Map<string, unknown>();
  get = <T>(k: string): T | undefined => this.map.get(k) as T | undefined;
  set = (k: string, v: unknown): void => {
    this.map.set(k, v);
  };
}

interface Pkg {
  asset: VelopackAsset;
  bytes: Buffer;
}

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => (resolve = r));
  return { promise, resolve };
}

function makePkg(version: string): Pkg {
  const comment = Buffer.from(`ZhiYuanAgent-${version}`, 'utf8');
  const bytes = Buffer.alloc(22 + comment.length);
  bytes.writeUInt32LE(0x06054b50, 0);
  bytes.writeUInt16LE(comment.length, 20);
  comment.copy(bytes, 22);
  return {
    bytes,
    asset: {
      PackageId: 'ZhiYuanAgent',
      Version: version,
      Type: 'Full',
      FileName: `ZhiYuanAgent-${version}-full.nupkg`,
      SHA1: createHash('sha1').update(bytes).digest('hex'),
      SHA256: createHash('sha256').update(bytes).digest('hex'),
      Size: bytes.length,
      NotesMarkdown: '',
      NotesHtml: '',
    },
  };
}

const toInfo = (pkg: Pkg): UpdateInfo => ({
  TargetFullRelease: pkg.asset,
  DeltasToTarget: [],
  IsDowngrade: false,
});

const stubClient = (overrides: Partial<VelopackClient>): VelopackClient => ({
  getCurrentVersion: () => '1.0.0',
  getUpdatePendingRestart: () => null,
  checkForUpdatesAsync: async () => null,
  downloadUpdateAsync: async () => {},
  waitExitThenApplyUpdate: vi.fn(),
  ...overrides,
});

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const PLATFORM: NodeJS.Platform = process.platform === 'win32' ? 'win32' : 'darwin';
const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';
const STABLE = buildVelopackChannelName({
  platform: PLATFORM,
  arch: ARCH,
  edition: 'lite',
  channel: Channel.Stable,
});
const BETA = buildVelopackChannelName({
  platform: PLATFORM,
  arch: ARCH,
  edition: 'lite',
  channel: Channel.Beta,
});

function createEnv(channelName = STABLE) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zy-upd-'));
  const packagesDir = path.join(root, 'packages');
  const currentDir = path.join(root, 'current');
  fs.mkdirSync(packagesDir, { recursive: true });
  fs.mkdirSync(currentDir, { recursive: true });
  const manifest = path.join(root, 'sq.version');
  fs.writeFileSync(
    manifest,
    `<package><metadata><id>ZhiYuanAgent</id><version>1.0.0</version><title>Z</title><authors>T</authors><channel>${channelName}</channel></metadata></package>`,
  );
  const applyLog = path.join(root, 'apply.log');
  const updateExe = path.join(root, 'UpdateMac');
  fs.writeFileSync(updateExe, `#!/bin/sh\necho "$*" >> "${applyLog}"\n`, { mode: 0o755 });
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const locator: VelopackLocatorConfig = {
    RootAppDir: root,
    UpdateExePath: updateExe,
    PackagesDir: packagesDir,
    ManifestPath: manifest,
    CurrentBinaryDir: currentDir,
    IsPortable: true,
  };
  return { packagesDir, applyLog, locator };
}

type RouteHook = (urlPath: string, res: http.ServerResponse) => boolean;

async function startFeedServer() {
  const feeds = new Map<string, Pkg[]>();
  const hits = new Map<string, number>();
  let hook: RouteHook | null = null;
  const server = http.createServer((req, res) => {
    const p = (req.url ?? '/').split('?')[0];
    hits.set(p, (hits.get(p) ?? 0) + 1);
    if (hook?.(p, res)) return;
    const [ch, file] = p.replace(/^\/+/, '').split('/');
    const pkgs = feeds.get(ch) ?? [];
    if (file === `releases.${ch}.json`) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ Assets: pkgs.map(x => x.asset) }));
      return;
    }
    const pkg = pkgs.find(x => x.asset.FileName === decodeURIComponent(file ?? ''));
    if (!pkg) return void res.writeHead(404).end();
    res.writeHead(200, { 'Content-Length': String(pkg.bytes.length) }).end(pkg.bytes);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('bind failed');
  cleanups.push(
    () =>
      new Promise<void>(r => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    hits,
    set: (ch: string, pkgs: Pkg[]) => feeds.set(ch, pkgs),
    setHook: (next: RouteHook | null) => {
      hook = next;
    },
  };
}

const makeCoord = (options: VelopackUpdaterOptions) =>
  new VelopackUpdateCoordinator(new MemoryStore() as unknown as SqliteStore, {
    platform: PLATFORM,
    arch: ARCH,
    edition: 'lite',
    quitApp: vi.fn(),
    broadcastState: () => {},
    ...options,
  });

const CLEARED = { readyFilePath: null, readyFileHash: null };
const check = (c: VelopackUpdateCoordinator) => c.checkNow({ manual: true });
const stage = (dir: string, pkg: Pkg) =>
  fs.writeFileSync(path.join(dir, pkg.asset.FileName), pkg.bytes);
const readLog = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
const makeHooks = () => ({ quitApp: vi.fn(), hideWindows: vi.fn(), restoreWindows: vi.fn() });
const makeServerCoord = (
  server: Awaited<ReturnType<typeof startFeedServer>>,
  env: ReturnType<typeof createEnv>,
  extra: VelopackUpdaterOptions = {},
) => makeCoord({ feedBaseUrl: server.baseUrl, locator: env.locator, ...extra });

function makeGatedHook(targetPath: string, bytes: Buffer, failFirst = false) {
  let failOnce = failFirst;
  let gateOnce = true;
  const started = deferred();
  const gate = deferred();
  const hook: RouteHook = (urlPath, res) => {
    if (urlPath !== targetPath) return false;
    if (failOnce) {
      failOnce = false;
      res.writeHead(500).end('err');
      return true;
    }
    if (!gateOnce) return false;
    gateOnce = false;
    started.resolve();
    res.writeHead(200, { 'Content-Length': String(bytes.length) });
    void gate.promise.then(() => res.end(bytes));
    return true;
  };
  return { hook, started: started.promise, release: gate.resolve };
}

describe('VelopackUpdateCoordinator formal FSM contract', () => {
  test('P0-1 & P1-6: channel switch invalidates Ready and blocks wrong-channel disk reuse', async () => {
    const server = await startFeedServer();
    const env = createEnv();
    const beta = makePkg('2.0.0-beta.1');
    server.set(BETA, [beta]);
    server.set(STABLE, []);

    const states: AppUpdateRuntimeState[] = [];
    const coord = makeServerCoord(server, env, { broadcastState: s => states.push(s) });

    coord.setChannelPreference(Channel.Beta);
    const betaRes = await check(coord);
    expect(betaRes.state.status).toBe(Status.Ready);
    expect(betaRes.state.readyFilePath).toBe(path.join(env.packagesDir, beta.asset.FileName));

    coord.setChannelPreference(Channel.Stable);
    expect(coord.getState()).toMatchObject({ status: Status.Idle, info: null, ...CLEARED });
    expect(states.at(-1)?.status).toBe(Status.Idle);

    const stableRes = await check(coord);
    expect(server.hits.get(`/${STABLE}/releases.${STABLE}.json`) ?? 0).toBeGreaterThan(0);
    expect(stableRes).toMatchObject({ success: true, updateFound: false });
    expect(stableRes.state.status).toBe(Status.UpToDate);
    expect(readLog(env.applyLog)).toBe('');
  });

  test('P0-2: PublishNewer aborts stale handoff, triggers VerifyNewer, skips stale cache', async () => {
    const server = await startFeedServer();
    const env = createEnv();
    const [v2, v3, v4] = [makePkg('2.0.0'), makePkg('3.0.0'), makePkg('4.0.0')];
    server.set(STABLE, [v2]);

    const hooks = makeHooks();
    const coord = makeServerCoord(server, env, hooks);

    expect((await check(coord)).state.status).toBe(Status.Ready);

    server.set(STABLE, [v2, v3]);
    const stale = await coord.installReadyUpdate();
    expect(stale.success).toBe(false);
    expect(stale.state).toMatchObject({ status: Status.Available, ...CLEARED });
    expect(stale.state.info?.latestVersion).toBe('3.0.0');
    expect(hooks.hideWindows).toHaveBeenCalledTimes(1);
    expect(hooks.restoreWindows).toHaveBeenCalledTimes(1);
    expect(hooks.quitApp).not.toHaveBeenCalled();
    expect(readLog(env.applyLog)).toBe('');

    server.setHook((urlPath, res) => {
      if (urlPath !== `/${STABLE}/${v3.asset.FileName}`) return false;
      server.set(STABLE, [v2, v3, v4]);
      res.writeHead(200, { 'Content-Length': String(v3.bytes.length) });
      res.end(v3.bytes);
      return true;
    });
    const res3 = await check(coord);
    expect(res3.state.status).toBe(Status.Available);
    expect(res3.state.info?.latestVersion).toBe('4.0.0');
    server.setHook(null);

    const res4 = await check(coord);
    expect(res4.state.status).toBe(Status.Ready);
    expect(res4.state.info?.latestVersion).toBe('4.0.0');
    expect(res4.state.readyFileHash).toBe(v4.asset.SHA256);
  });

  test('P0-3: tampered or missing .nupkg fails pre-handoff verify and restores windows', async () => {
    const server = await startFeedServer();
    const env = createEnv();
    const v2 = makePkg('2.0.0');
    server.set(STABLE, [v2]);

    const hooks = makeHooks();
    const coord = makeServerCoord(server, env, hooks);

    const staged = (await check(coord)).state.readyFilePath!;
    expect(staged).toBe(path.join(env.packagesDir, v2.asset.FileName));

    fs.writeFileSync(staged, 'TAMPERED_BYTES');
    const tampered = await coord.installReadyUpdate();
    expect(tampered.success).toBe(false);
    expect(tampered.state).toMatchObject({
      status: Status.Error,
      failureStage: Stage.Verify,
      ...CLEARED,
    });
    expect(hooks.hideWindows).toHaveBeenCalledTimes(1);
    expect(hooks.restoreWindows).toHaveBeenCalledTimes(1);
    expect(hooks.quitApp).not.toHaveBeenCalled();
    expect(readLog(env.applyLog)).toBe('');

    expect((await coord.retryDownload()).status).toBe(Status.Ready);
    fs.unlinkSync(staged);
    const missing = await coord.installReadyUpdate();
    expect(missing.success).toBe(false);
    expect(missing.state.failureStage).toBe(Stage.Verify);
    expect(hooks.restoreWindows).toHaveBeenCalledTimes(2);
    expect(hooks.quitApp).not.toHaveBeenCalled();
  });

  test('P0-4: concurrent retryDownload(v2) + checkNow(v3) serializes cleanly', async () => {
    const server = await startFeedServer();
    const env = createEnv();
    const [v2, v3] = [makePkg('2.0.0'), makePkg('3.0.0')];
    server.set(STABLE, [v2]);

    const transfer = makeGatedHook(`/${STABLE}/${v2.asset.FileName}`, v2.bytes, true);
    server.setHook(transfer.hook);

    const coord = makeServerCoord(server, env);
    expect((await check(coord)).success).toBe(false);

    const retryP = coord.retryDownload();
    await transfer.started;

    server.set(STABLE, [v2, v3]);
    expect((await check(coord)).success).toBe(false);
    expect(coord.getState().info?.latestVersion).toBe('2.0.0');

    transfer.release();
    const finalState = await retryP;
    expect(finalState).toMatchObject({ status: Status.Available, ...CLEARED });
    expect(finalState.info?.latestVersion).toBe('3.0.0');
  });

  test('P0-5: handedOff lock blocks mutations and keeps Installing on quitApp throw', async () => {
    const env = createEnv();
    const v2 = makePkg('2.0.0');
    stage(env.packagesDir, v2);
    const applySpy = vi.fn();
    const hooks = makeHooks();

    const coord = makeCoord({
      packagesDir: env.packagesDir,
      createClient: () =>
        stubClient({
          checkForUpdatesAsync: async () => toInfo(v2),
          waitExitThenApplyUpdate: applySpy,
        }),
      ...hooks,
      quitApp: () => {
        throw new Error('quit failed');
      },
    });
    await check(coord);
    expect((await coord.installReadyUpdate()).success).toBe(false);
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(coord.getState().status).toBe(Status.Installing);
    expect(hooks.hideWindows).toHaveBeenCalledTimes(1);
    expect(hooks.restoreWindows).not.toHaveBeenCalled();

    expect((await check(coord)).success).toBe(false);
    expect((await coord.retryDownload()).status).toBe(Status.Installing);
    coord.setChannelPreference(Channel.Beta);
    expect(coord.getChannelPreference()).toBe(Channel.Stable);
    expect(coord.cancelDownload().status).toBe(Status.Installing);
    expect((await coord.installReadyUpdate()).success).toBe(false);
    expect(applySpy).toHaveBeenCalledTimes(1);
  });

  test('P1-6 & P1-9: generation fencing isolates channel switch, shutdown, and dispose', async () => {
    const env = createEnv();
    const [v2, betaV3] = [makePkg('2.0.0'), makePkg('3.0.0-beta.1')];
    stage(env.packagesDir, v2);
    stage(env.packagesDir, betaV3);

    const stableCheck = deferred<UpdateInfo | null>();
    const stableDl = vi.fn(async () => {});
    const coord = makeCoord({
      packagesDir: env.packagesDir,
      createClient: (_u, opts) =>
        opts.ExplicitChannel === STABLE
          ? stubClient({
              checkForUpdatesAsync: () => stableCheck.promise,
              downloadUpdateAsync: stableDl,
            })
          : stubClient({ checkForUpdatesAsync: async () => toInfo(betaV3) }),
    });

    const stale = check(coord);
    coord.setChannelPreference(Channel.Beta);
    const fresh = await check(coord);
    expect(fresh.state.status).toBe(Status.Ready);
    expect(fresh.state.info?.latestVersion).toBe('3.0.0-beta.1');

    stableCheck.resolve(toInfo(v2));
    expect((await stale).success).toBe(false);
    expect(stableDl).not.toHaveBeenCalled();
    expect(coord.getState().info?.latestVersion).toBe('3.0.0-beta.1');

    const lateCheck = deferred<UpdateInfo | null>();
    const lateDl = vi.fn(async () => {});
    const coord2 = makeCoord({
      packagesDir: env.packagesDir,
      createClient: () =>
        stubClient({ checkForUpdatesAsync: () => lateCheck.promise, downloadUpdateAsync: lateDl }),
    });
    const inFlight = check(coord2);
    await coord2.shutdown();
    coord2.dispose();
    lateCheck.resolve(toInfo(v2));
    expect((await inFlight).success).toBe(false);
    expect(lateDl).not.toHaveBeenCalled();
    expect((await check(coord2)).success).toBe(false);
  });

  test('P1-7: HttpSource enforces TimeoutMilliseconds on stalled server', async () => {
    const server = await startFeedServer();
    const env = createEnv();
    server.setHook(() => true);
    const coord = makeServerCoord(server, env, { httpTimeoutMs: 250 });
    const t0 = Date.now();
    const res = await check(coord);
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(res.success).toBe(false);
    expect(res.state).toMatchObject({ status: Status.Error, failureStage: Stage.Check });
  });

  test('P1-8: cancelDownload sets Available, fences late completion, allows retry', async () => {
    const server = await startFeedServer();
    const env = createEnv();
    const v2 = makePkg('2.0.0');
    server.set(STABLE, [v2]);

    const transfer = makeGatedHook(`/${STABLE}/${v2.asset.FileName}`, v2.bytes);
    server.setHook(transfer.hook);

    const coord = makeServerCoord(server, env);
    const checkP = check(coord);
    await transfer.started;

    const cancelled = coord.cancelDownload();
    expect(cancelled).toMatchObject({ status: Status.Available, ...CLEARED });
    expect(resolveUpdateViewModel(cancelled).mode).toBe(UpdateViewMode.Available);

    transfer.release();
    expect((await checkP).success).toBe(false);
    expect(coord.getState().status).toBe(Status.Available);

    const retried = await coord.retryDownload();
    expect(retried.status).toBe(Status.Ready);
    expect(retried.readyFileHash).toBe(v2.asset.SHA256);
  });

  test('P1-10 & P2-11: alreadyPending clears pendingUpdateInfo and non-Ready clears hashes', async () => {
    const env = createEnv();
    const [v2, v3] = [makePkg('2.0.0'), makePkg('3.0.0')];
    stage(env.packagesDir, v2);

    let feedTarget = v3;
    let pendingOnDisk: VelopackAsset | null = null;
    const applied: Array<UpdateInfo | VelopackAsset> = [];
    const coord = makeCoord({
      packagesDir: env.packagesDir,
      createClient: () =>
        stubClient({
          getUpdatePendingRestart: () => pendingOnDisk,
          checkForUpdatesAsync: async () => toInfo(feedTarget),
          downloadUpdateAsync: async () => {
            throw new Error('v3 download failed');
          },
          waitExitThenApplyUpdate: u => applied.push(u),
        }),
    });

    expect((await check(coord)).state).toMatchObject({ status: Status.Error, ...CLEARED });

    feedTarget = v2;
    pendingOnDisk = { ...v2.asset, SHA256: '' };
    expect((await check(coord)).state).toMatchObject({
      status: Status.Ready,
      readyFileHash: v2.asset.SHA256,
      readyFilePath: path.join(env.packagesDir, v2.asset.FileName),
    });

    expect((await coord.installReadyUpdate()).success).toBe(true);
    expect(applied).toHaveLength(1);
    const ver =
      'TargetFullRelease' in applied[0] ? applied[0].TargetFullRelease.Version : applied[0].Version;
    expect(ver).toBe('2.0.0');
  });
});
