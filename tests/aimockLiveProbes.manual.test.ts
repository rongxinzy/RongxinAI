import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { describe, expect, it } from 'vitest';
import { ModelCapabilityStatus } from '@shared/providers';
import { WorkbenchApprovalMode } from '@shared/workbenchTask';

import { CoworkExecutionMode } from '../src/shared/cowork/constants';
import { CoworkStore } from '../src/main/coworkStore';
import { composeCoworkSystemPrompt } from '../src/main/coworkPrompt/composer';
import { installTestMagpie } from './helpers/installTestMagpie';
import { PiRuntimeAdapter } from '../src/main/libs/agentEngine/piRuntimeAdapter';
import { SqliteStore } from '../src/main/sqliteStore';
import { initializeWorkbenchTaskSchema } from '../src/main/workbenchTask/schema';
import { WorkbenchTaskService } from '../src/main/workbenchTask/taskService';
import { startAimockProvider } from './replay/aimockProvider';

const mutableApp = app as unknown as Record<string, unknown>;
if (typeof mutableApp.getAppPath !== 'function') {
  mutableApp.getAppPath = () => process.cwd();
}

const UPSTREAM = process.env.LIVE_LLM_UPSTREAM || 'http://172.18.5.188:3000';
const API_KEY = process.env.LIVE_LLM_API_KEY || '';
const MODEL = process.env.LIVE_LLM_MODEL || 'glm-5.3-flash';
const FIXTURES_ROOT = path.join(os.tmpdir(), 'aimock-live-probes-fixtures');

interface ProbeRunResult {
  outcome: { status: string; reason?: string };
  errors: string[];
  toolsCalled: string[];
  eventCount: number;
  elapsedMs: number;
  workbenchTaskStatus: string | null;
  workDir: string;
}

async function runLiveOrReplayProbe(opts: {
  name: string;
  mode: 'record' | 'replay';
  seed: (workDir: string) => void;
  prompt: string;
  hardCapMs?: number;
}): Promise<ProbeRunResult> {
  const fixturesDir = path.join(FIXTURES_ROOT, opts.name);
  if (opts.mode === 'record') {
    fs.rmSync(fixturesDir, { recursive: true, force: true });
  }
  const workDir = path.join(os.tmpdir(), `live-probe-${opts.name}-${opts.mode}`);
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  opts.seed(workDir);

  const aimock = await startAimockProvider({
    fixturesDir,
    recordUpstream: opts.mode === 'record' ? UPSTREAM : undefined,
    recordApiKey: opts.mode === 'record' ? API_KEY : undefined,
    logLevel: 'warn',
  });

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'live-probe-store-'));
  const store = await SqliteStore.create(userData);
  let adapter: PiRuntimeAdapter | null = null;
  let disposeGateway: (() => void) | null = null;
  const startedAt = Date.now();
  try {
    const providerId = 'custom_live_probe';
    store.set('app_config', {
      api: { key: '', baseUrl: '' },
      model: {
        availableModels: [{ id: MODEL, name: MODEL }],
        defaultModel: MODEL,
        defaultModelProvider: providerId,
      },
      providers: {
        [providerId]: {
          enabled: true,
          apiKey: opts.mode === 'record' ? API_KEY : 'replay-key',
          baseUrl: aimock.baseUrl,
          apiFormat: 'openai',
          models: [
            {
              id: MODEL,
              name: MODEL,
              supportsImage: false,
              capabilities: { imageInput: ModelCapabilityStatus.Unsupported },
              contextWindow: 65_536,
              maxTokens: 4096,
            },
          ],
        },
      },
      theme: 'system',
      language: 'zh',
      useSystemProxy: false,
      app: { port: 0, isDevelopment: false },
    });

    const gateway = installTestMagpie({
      gatewayUrl: `http://127.0.0.1:${aimock.port}`,
      defaultModelId: MODEL,
      acceptUnknownModels: false,
    });
    gateway.upsert(MODEL, {
      context_window: 65_536,
      max_output_tokens: 4096,
    });
    disposeGateway = gateway.dispose;

    const db = store.getDatabase();
    initializeWorkbenchTaskSchema(db);
    const coworkStore = new CoworkStore(db);
    const workbenchTaskService = new WorkbenchTaskService(db);

    adapter = new PiRuntimeAdapter();
    adapter.setCoworkStore(coworkStore);
    adapter.setWorkbenchTaskService(workbenchTaskService);

    const toolsCalled: string[] = [];
    const errors: string[] = [];
    let eventCount = 0;

    adapter.on('executionEvent', (_sessionId, event) => {
      eventCount += 1;
      if (event.type === 'tool_execution_start') {
        toolsCalled.push((event as { toolName?: string }).toolName ?? 'unknown');
      }
    });
    adapter.on('permissionRequest', (_sessionId, request) => {
      adapter?.respondToPermission(request.requestId, { behavior: 'allow' });
    });
    adapter.on('error', (_sessionId, error) => {
      errors.push(String(error instanceof Error ? error.message : JSON.stringify(error)));
    });

    const systemPrompt = composeCoworkSystemPrompt({
      basePrompt: '',
      expertSnapshots: [],
      language: 'zh',
    });
    const session = coworkStore.createSession(
      `probe-${opts.name}`,
      workDir,
      systemPrompt,
      CoworkExecutionMode.Local,
      [],
      'main',
      '',
      'work',
      `probe-${opts.name}-${opts.mode}`,
    );

    const hardCapMs = opts.hardCapMs ?? 240_000;
    const outcome = await new Promise<{ status: string; reason?: string }>(resolve => {
      let settled = false;
      let errorGraceTimer: ReturnType<typeof setTimeout> | null = null;
      const finish = (res: { status: string; reason?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(capTimer);
        if (errorGraceTimer) clearTimeout(errorGraceTimer);
        resolve(res);
      };
      const capTimer = setTimeout(
        () => finish({ status: 'timeout', reason: `hard cap ${hardCapMs}ms` }),
        hardCapMs,
      );
      adapter!.on('complete', id => {
        if (id === session.id) finish({ status: 'complete' });
      });
      adapter!.on('error', id => {
        if (id !== session.id) return;
        if (errorGraceTimer) clearTimeout(errorGraceTimer);
        errorGraceTimer = setTimeout(() => {
          if (!adapter!.isSessionRunning(session.id)) {
            finish({ status: 'error', reason: errors.join('; ') || 'session stopped' });
          }
        }, 2000);
      });
      adapter!
        .startSession(session.id, opts.prompt, {
          skipInitialUserMessage: true,
          systemPrompt,
          workspaceRoot: workDir,
          confirmationMode: 'modal',
          sessionMode: 'work',
          approvalMode: WorkbenchApprovalMode.Ask,
        })
        .catch((err: unknown) => finish({ status: 'start_rejected', reason: String(err) }));
    });

    return {
      outcome,
      errors,
      toolsCalled,
      eventCount,
      elapsedMs: Date.now() - startedAt,
      workbenchTaskStatus: workbenchTaskService.getCurrent(session.id)?.task.status ?? null,
      workDir,
    };
  } finally {
    if (adapter) await adapter.stopAllSessions();
    disposeGateway?.();
    await aimock.stop();
    if (opts.mode === 'record') {
      // Allow aimock's async SSE fixture flusher to finish writing the final turn.
      await new Promise(r => setTimeout(r, 400));
    }
    store.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

describe.skipIf(!API_KEY)('Live LLM + aimock Task Execution Probes', () => {
  it(
    'Probe 1: File I/O & JSON synthesis (record + offline replay)',
    { timeout: 300_000 },
    async () => {
      const seed = (dir: string) => {
        fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
        fs.writeFileSync(
          path.join(dir, 'data', 'sales.json'),
          JSON.stringify(
            [
              { region: 'East', q1: 120, q2: 150 },
              { region: 'West', q1: 95, q2: 110 },
              { region: 'North', q1: 80, q2: 135 },
            ],
            null,
            2,
          ),
        );
      };
      const prompt =
        '读取 data/sales.json，计算每个大区的总销售额（q1+q2）以及全公司总销售额，把结果写入 summary.md（包含大区明细表和总计数字 690）。';

      const rec = await runLiveOrReplayProbe({ name: 'file-io', mode: 'record', seed, prompt });
      console.log('[Probe 1 RECORD]', JSON.stringify({ ...rec, workDir: undefined }));
      expect(rec.outcome.status).toBe('complete');
      expect(fs.existsSync(path.join(rec.workDir, 'summary.md'))).toBe(true);
      const summaryRec = fs.readFileSync(path.join(rec.workDir, 'summary.md'), 'utf8');
      expect(summaryRec).toContain('690');
      expect(summaryRec).toContain('270');

      const rep = await runLiveOrReplayProbe({ name: 'file-io', mode: 'replay', seed, prompt });
      console.log('[Probe 1 REPLAY]', JSON.stringify({ ...rep, workDir: undefined }));
      expect(rep.outcome.status).toBe('complete');
      expect(fs.existsSync(path.join(rep.workDir, 'summary.md'))).toBe(true);
    },
  );

  it(
    'Probe 2: Shell/Python compute & self-verification (record + offline replay)',
    { timeout: 300_000 },
    async () => {
      const seed = (dir: string) => {
        fs.writeFileSync(
          path.join(dir, 'numbers.csv'),
          'id,value\na,13\nb,29\nc,41\nd,57\ne,60\n',
          'utf8',
        );
      };
      const prompt =
        '用脚本读取 numbers.csv，计算 value 列的和（sum）、均值（mean）和最大值（max），将合法 JSON 写入 stats.json（键名为 sum, mean, max），并用命令验证 stats.json 可解析。';

      const rec = await runLiveOrReplayProbe({ name: 'compute', mode: 'record', seed, prompt });
      console.log('[Probe 2 RECORD]', JSON.stringify({ ...rec, workDir: undefined }));
      expect(rec.outcome.status).toBe('complete');
      const statsPath = path.join(rec.workDir, 'stats.json');
      expect(fs.existsSync(statsPath)).toBe(true);
      const stats = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
      expect(stats.sum).toBe(200);
      expect(stats.mean).toBe(40);
      expect(stats.max).toBe(60);

      const rep = await runLiveOrReplayProbe({ name: 'compute', mode: 'replay', seed, prompt });
      console.log('[Probe 2 REPLAY]', JSON.stringify({ ...rep, workDir: undefined }));
      expect(rep.outcome.status).toBe('complete');
      expect(fs.existsSync(path.join(rep.workDir, 'stats.json'))).toBe(true);
    },
  );

  it(
    'Probe 3: Code bug diagnosis & fix with verification (record + offline replay)',
    { timeout: 300_000 },
    async () => {
      const seed = (dir: string) => {
        fs.writeFileSync(
          path.join(dir, 'calc.mjs'),
          [
            'export function discount(price, pct) {',
            '  // BUG: adds discount instead of subtracting',
            '  return price * (1 + pct / 100);',
            '}',
          ].join('\n'),
          'utf8',
        );
        fs.writeFileSync(
          path.join(dir, 'verify.mjs'),
          [
            "import assert from 'node:assert/strict';",
            "import { discount } from './calc.mjs';",
            'assert.equal(discount(100, 20), 80);',
            'assert.equal(discount(250, 10), 225);',
            "console.log('ALL_OK');",
          ].join('\n'),
          'utf8',
        );
      };
      const prompt =
        '运行 node verify.mjs 检查报错，定位并修复 calc.mjs 中的 bug，再次运行 node verify.mjs 确认输出 ALL_OK。';

      const rec = await runLiveOrReplayProbe({ name: 'bugfix', mode: 'record', seed, prompt });
      console.log('[Probe 3 RECORD]', JSON.stringify({ ...rec, workDir: undefined }));
      expect(rec.outcome.status).toBe('complete');
      const fixedCode = fs.readFileSync(path.join(rec.workDir, 'calc.mjs'), 'utf8');
      expect(fixedCode).toContain('1 - pct / 100');

      const rep = await runLiveOrReplayProbe({ name: 'bugfix', mode: 'replay', seed, prompt });
      console.log('[Probe 3 REPLAY]', JSON.stringify({ ...rep, workDir: undefined }));
      expect(rep.outcome.status).toBe('complete');
    },
  );

  it(
    'Probe 4: Multi-file search, cross-reference & structured output (record + offline replay)',
    { timeout: 300_000 },
    async () => {
      const seed = (dir: string) => {
        fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
        fs.writeFileSync(
          path.join(dir, 'docs', 'service-a.md'),
          '# Service A\nOwner: Alice\nPort: 8081\nDependsOn: Service B\n',
          'utf8',
        );
        fs.writeFileSync(
          path.join(dir, 'docs', 'service-b.md'),
          '# Service B\nOwner: Bob\nPort: 8082\nDependsOn: none\n',
          'utf8',
        );
        fs.writeFileSync(
          path.join(dir, 'docs', 'service-c.md'),
          '# Service C\nOwner: Carol\nPort: 8083\nDependsOn: Service A, Service B\n',
          'utf8',
        );
      };
      const prompt =
        '扫描 docs/ 下全部文档，提取每个服务的 owner、port 和依赖关系，写入 topology.json（数组，按 port 升序），并简短总结启动顺序（被依赖者先启动）。';

      const rec = await runLiveOrReplayProbe({ name: 'multi-file', mode: 'record', seed, prompt });
      console.log('[Probe 4 RECORD]', JSON.stringify({ ...rec, workDir: undefined }));
      expect(rec.outcome.status).toBe('complete');
      const topoPath = path.join(rec.workDir, 'topology.json');
      expect(fs.existsSync(topoPath)).toBe(true);
      const topo = JSON.parse(fs.readFileSync(topoPath, 'utf8'));
      expect(Array.isArray(topo)).toBe(true);
      expect(topo.length).toBe(3);

      const rep = await runLiveOrReplayProbe({ name: 'multi-file', mode: 'replay', seed, prompt });
      console.log('[Probe 4 REPLAY]', JSON.stringify({ ...rep, workDir: undefined }));
      expect(rep.outcome.status).toBe('complete');
      expect(fs.existsSync(path.join(rep.workDir, 'topology.json'))).toBe(true);
    },
  );
});
