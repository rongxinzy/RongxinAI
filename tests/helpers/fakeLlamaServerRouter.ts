import fs from 'node:fs';
import http from 'node:http';
import type { Socket } from 'node:net';

/** Keys removed in llama.cpp b12977 (common/preset.h:64 ignore_unknown_keys=false). */
export const REMOVED_B12977_PRESET_KEYS = new Set([
  'mmap',
  'no-mmap',
  'mlock',
  'checkpoint-every-n-tokens',
]);

const VALID_B12977_PRESET_KEYS = new Set([
  'model',
  'mmproj',
  'ctx-size',
  'batch-size',
  'ubatch-size',
  'n-gpu-layers',
  'n-cpu-moe',
  'moe-cache-mib',
  'moe-cache-cpu-share',
  'threads',
  'threads-batch',
  'device',
  'main-gpu',
  'split-mode',
  'tensor-split',
  'load-mode',
  'flash-attn',
  'parallel',
  'cache-type-k',
  'cache-type-v',
  'jinja',
  'reasoning',
  'reasoning-format',
  'reasoning-budget',
  'reasoning-budget-message',
  'chat-template',
  'chat-template-file',
  'skip-chat-parsing',
  'prefill-assistant',
  'checkpoint-min-step',
  'ctx-checkpoints',
  'cache-reuse',
  'cache-ram',
  'kv-unified',
  'no-kv-unified',
]);

export type ParsedPresetIni = {
  version?: string;
  sections: Record<string, Record<string, string>>;
};

/**
 * Strict b12977 preset.ini parser matching llama-server's ignore_unknown_keys=false:
 * rejects removed legacy keys (mmap, no-mmap, mlock, checkpoint-every-n-tokens) and unknown keys.
 */
export function parseB12977PresetIni(source: string): ParsedPresetIni {
  const sections: Record<string, Record<string, string>> = {};
  let currentSection: string | null = null;
  let version: string | undefined;

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      sections[currentSection] ??= {};
      continue;
    }
    const kvMatch = /^([^=]+?)\s*=\s*(.*)$/.exec(line);
    if (!kvMatch) {
      throw new Error(`Invalid preset.ini line: ${line}`);
    }
    const key = kvMatch[1].trim();
    const value = kvMatch[2].trim();
    if (currentSection === null) {
      if (key === 'version') {
        version = value;
        continue;
      }
      throw new Error(`Unexpected top-level preset.ini key "${key}"`);
    }
    if (REMOVED_B12977_PRESET_KEYS.has(key)) {
      throw new Error(`Removed b12977 preset key "${key}" in [${currentSection}]`);
    }
    if (!VALID_B12977_PRESET_KEYS.has(key)) {
      throw new Error(`Unknown b12977 preset key "${key}" in [${currentSection}]`);
    }
    sections[currentSection][key] = value;
  }

  return { version, sections };
}

type FakeRouterModelStatus = 'unloaded' | 'loading' | 'loaded' | 'failed';

export type FakeRouterModelSeed = {
  id: string;
  modelPath: string;
  status?: FakeRouterModelStatus;
  nCtx?: number;
  nCtxTrain?: number;
};

type InternalModelState = {
  id: string;
  modelPath: string;
  status: FakeRouterModelStatus;
  nCtx: number;
  nCtxTrain: number;
  childPort: number;
  inFlightRequests: number;
  loadTimer?: ReturnType<typeof setTimeout>;
};

export type FakeChatCompletionChunk = {
  reasoningContent?: string;
  content?: string;
  toolCalls?: Array<{
    index: number;
    id?: string;
    type?: 'function';
    function?: { name?: string; arguments?: string };
  }>;
  finishReason?: string | null;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
};

export type RecordedChatRequest = {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
};

export type FakeLlamaServerRouterOptions = {
  presetPath?: string;
  models?: FakeRouterModelSeed[];
};

/**
 * Loopback b12977-faithful fake llama-server router with programmable chaos hooks.
 * Never fabricates legacy status.n_ctx; serves real meta.n_ctx / meta.n_ctx_train.
 */
export class FakeLlamaServerRouter {
  private server: http.Server | null = null;
  private boundPort = 0;
  private nextChildPort = 41_000;
  private readonly sockets = new Set<Socket>();
  private readonly models = new Map<string, InternalModelState>();
  private parsedPreset: ParsedPresetIni | null = null;
  private loadDelayMs = 0;
  private contextOverflowOnce = false;
  private failNextLoadModel: string | null = null;
  private streamScriptQueue: FakeChatCompletionChunk[][] = [];
  private streamGate: {
    firstChunkSent: PromiseWithResolvers<void>;
    release: PromiseWithResolvers<void>;
  } | null = null;
  private abortedWaiter: PromiseWithResolvers<void> | null = null;

  readonly recordedRequests: RecordedChatRequest[] = [];
  abortedRequestCount = 0;

  constructor(private readonly options: FakeLlamaServerRouterOptions = {}) {
    for (const seed of options.models ?? []) {
      this.upsertModel(seed);
    }
    if (options.presetPath && fs.existsSync(options.presetPath)) {
      this.reloadPreset();
    }
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.boundPort}`;
  }

  get port(): number {
    return this.boundPort;
  }

  get presets(): ParsedPresetIni | null {
    return this.parsedPreset;
  }

  upsertModel(seed: FakeRouterModelSeed): void {
    const existing = this.models.get(seed.id);
    if (existing?.loadTimer) clearTimeout(existing.loadTimer);
    this.models.set(seed.id, {
      id: seed.id,
      modelPath: seed.modelPath,
      status: seed.status ?? existing?.status ?? 'unloaded',
      nCtx: seed.nCtx ?? existing?.nCtx ?? 32_768,
      nCtxTrain: seed.nCtxTrain ?? existing?.nCtxTrain ?? 131_072,
      childPort: existing?.childPort ?? this.nextChildPort++,
      inFlightRequests: existing?.inFlightRequests ?? 0,
    });
  }

  reloadPreset(): ParsedPresetIni | null {
    if (!this.options.presetPath || !fs.existsSync(this.options.presetPath)) return null;
    const raw = fs.readFileSync(this.options.presetPath, 'utf8');
    const parsed = parseB12977PresetIni(raw);
    this.parsedPreset = parsed;
    const globalCtx = Number.parseInt(parsed.sections['*']?.['ctx-size'] ?? '', 10);
    for (const [section, entries] of Object.entries(parsed.sections)) {
      if (section === '*' || !entries.model) continue;
      const sectionCtx = Number.parseInt(entries['ctx-size'] ?? '', 10);
      this.upsertModel({
        id: section,
        modelPath: entries.model,
        nCtx: Number.isFinite(sectionCtx)
          ? sectionCtx
          : Number.isFinite(globalCtx)
            ? globalCtx
            : 32_768,
      });
    }
    return parsed;
  }

  setLoadDelayMs(ms: number): void {
    this.loadDelayMs = Math.max(0, ms);
  }

  setContextOverflowOnce(enabled: boolean): void {
    this.contextOverflowOnce = enabled;
  }

  failNextLoad(modelId: string | null): void {
    this.failNextLoadModel = modelId;
  }

  enqueueStreamScript(chunks: FakeChatCompletionChunk[]): void {
    this.streamScriptQueue.push(chunks);
  }

  /** Pauses the next SSE stream after flushing its first chunk until release() is called. */
  armStreamPauseAfterFirstChunk(): {
    firstChunkSent: Promise<void>;
    release: () => void;
  } {
    const firstChunkSent = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    this.streamGate = { firstChunkSent, release };
    return {
      firstChunkSent: firstChunkSent.promise,
      release: () => release.resolve(),
    };
  }

  waitForAbortedRequest(): Promise<void> {
    if (this.abortedRequestCount > 0) return Promise.resolve();
    this.abortedWaiter ??= Promise.withResolvers<void>();
    return this.abortedWaiter.promise;
  }

  setModelBusyForTest(modelId: string, busy: boolean): void {
    const model = this.models.get(modelId);
    if (model) model.inFlightRequests = busy ? Math.max(1, model.inFlightRequests) : 0;
  }

  async start(port = 0): Promise<string> {
    if (this.server) return this.baseUrl;
    const srv = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    srv.on('connection', socket => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(port, '127.0.0.1', () => {
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('FakeLlamaServerRouter failed to bind TCP port'));
          return;
        }
        this.boundPort = addr.port;
        this.server = srv;
        resolve();
      });
    });
    return this.baseUrl;
  }

  /** Simulates SIGKILL mid-stream: destroys all sockets abruptly and resets loaded state. */
  async simulateCrash(): Promise<void> {
    for (const model of this.models.values()) {
      if (model.loadTimer) clearTimeout(model.loadTimer);
      model.loadTimer = undefined;
      model.status = 'unloaded';
      model.inFlightRequests = 0;
    }
    this.streamGate?.release.resolve();
    this.streamGate = null;
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();
    const srv = this.server;
    this.server = null;
    if (!srv) return;
    await new Promise<void>(resolve => srv.close(() => resolve()));
  }

  async stop(): Promise<void> {
    await this.simulateCrash();
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/health') {
      writeJson(res, 200, { status: 'ok' });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/models') {
      if (url.searchParams.get('reload') === '1') {
        try {
          this.reloadPreset();
        } catch (error) {
          writeJson(res, 500, {
            error: { message: error instanceof Error ? error.message : String(error) },
          });
          return;
        }
      }
      const data = [
        // Synthetic preset default section with no --model arg (matches real b12977 router).
        { id: 'default', source: 'preset', status: { value: 'unloaded', args: [] } },
        ...[...this.models.values()].map(model => ({
          id: model.id,
          source: 'preset',
          meta: {
            n_ctx: model.nCtx,
            n_ctx_train: model.nCtxTrain,
          },
          status: {
            value: model.status === 'failed' ? 'unloaded' : model.status,
            ...(model.status === 'failed' ? { failed: true, exit_code: 1 } : {}),
            args: [
              'llama-server',
              '--model',
              model.modelPath,
              '--port',
              String(model.childPort),
              '--ctx-size',
              String(model.nCtx),
            ],
          },
        })),
      ];
      writeJson(res, 200, { object: 'list', data });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/slots') {
      const modelId = url.searchParams.get('model')?.trim() ?? '';
      const model = this.models.get(modelId);
      if (!model || model.status !== 'loaded') {
        writeJson(res, 404, { error: { message: `Model not loaded: ${modelId}` } });
        return;
      }
      writeJson(res, 200, [{ id: 0, is_processing: model.inFlightRequests > 0 }]);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/models/load') {
      const body = await readJsonBody(req);
      const modelId = typeof body.model === 'string' ? body.model.trim() : '';
      const model = this.models.get(modelId);
      if (!model) {
        writeJson(res, 404, { error: { message: `Unknown model: ${modelId}` } });
        return;
      }
      if (model.loadTimer) clearTimeout(model.loadTimer);
      const shouldFail = this.failNextLoadModel === modelId;
      if (shouldFail) this.failNextLoadModel = null;
      const finishLoad = () => {
        model.loadTimer = undefined;
        model.status = shouldFail ? 'failed' : 'loaded';
      };
      if (this.loadDelayMs > 0) {
        model.status = 'loading';
        model.loadTimer = setTimeout(finishLoad, this.loadDelayMs);
      } else {
        finishLoad();
      }
      writeJson(res, 200, { status: model.status });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/models/unload') {
      const body = await readJsonBody(req);
      const modelId = typeof body.model === 'string' ? body.model.trim() : '';
      const model = this.models.get(modelId);
      if (model) {
        if (model.loadTimer) clearTimeout(model.loadTimer);
        model.loadTimer = undefined;
        model.status = 'unloaded';
        model.inFlightRequests = 0;
      }
      writeJson(res, 200, { status: 'unloaded' });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      await this.handleChatCompletions(req, res);
      return;
    }
    writeJson(res, 404, { error: { message: `Not found: ${url.pathname}` } });
  }

  private async handleChatCompletions(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const body = await readJsonBody(req);
    const modelId = typeof body.model === 'string' ? body.model.trim() : '';
    const model = this.models.get(modelId);
    const isPingProbe =
      body.stream === false &&
      body.max_tokens === 1 &&
      Array.isArray(body.messages) &&
      body.messages.length === 1 &&
      (body.messages[0] as { content?: unknown })?.content === 'ping';

    if (!isPingProbe) {
      this.recordedRequests.push({
        url: req.url ?? '/v1/chat/completions',
        headers: req.headers,
        body,
      });
    }

    if (!model || model.status !== 'loaded') {
      writeJson(res, 503, { error: { message: `Model ${modelId} is not loaded` } });
      return;
    }

    if (isPingProbe) {
      writeJson(res, 200, {
        id: 'chatcmpl-fake-probe',
        object: 'chat.completion',
        model: modelId,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'pong' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
      return;
    }

    if (this.contextOverflowOnce) {
      this.contextOverflowOnce = false;
      writeJson(res, 500, {
        error: {
          message: 'the context size has been exceeded',
          type: 'server_error',
          code: 500,
        },
      });
      return;
    }

    const script = this.streamScriptQueue.shift() ?? [
      { reasoningContent: 'thinking step', content: undefined, finishReason: null },
      {
        content: 'ok',
        finishReason: 'stop',
        usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
      },
    ];

    if (body.stream !== true) {
      const content = script.map(chunk => chunk.content ?? '').join('');
      const reasoningContent = script.map(chunk => chunk.reasoningContent ?? '').join('');
      const toolCalls = script.flatMap(chunk => chunk.toolCalls ?? []);
      const usage = script.findLast(chunk => chunk.usage)?.usage ?? {
        prompt_tokens: 4,
        completion_tokens: 1,
        total_tokens: 5,
      };
      writeJson(res, 200, {
        id: 'chatcmpl-fake',
        object: 'chat.completion',
        model: modelId,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content,
              ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
              ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
          },
        ],
        usage,
      });
      return;
    }

    model.inFlightRequests += 1;
    let completed = false;
    let aborted = false;
    const gate = this.streamGate;
    this.streamGate = null;

    const onDisconnect = () => {
      if (completed || aborted) return;
      aborted = true;
      this.abortedRequestCount += 1;
      this.abortedWaiter?.resolve();
      this.abortedWaiter = null;
      gate?.release.resolve();
    };
    req.once('aborted', onDisconnect);
    res.once('close', () => {
      if (!res.writableFinished) onDisconnect();
    });

    res.statusCode = 200;
    res.setHeader('content-type', 'text/event-stream; charset=utf-8');
    res.setHeader('cache-control', 'no-cache');
    res.flushHeaders();

    try {
      for (let i = 0; i < script.length; i += 1) {
        if (aborted || res.destroyed) return;
        const item = script[i];
        const delta: Record<string, unknown> = {};
        if (item.reasoningContent !== undefined) delta.reasoning_content = item.reasoningContent;
        if (item.content !== undefined) delta.content = item.content;
        if (item.toolCalls !== undefined) delta.tool_calls = item.toolCalls;
        const payload = {
          id: 'chatcmpl-fake-sse',
          object: 'chat.completion.chunk',
          model: modelId,
          choices: [{ index: 0, delta, finish_reason: item.finishReason ?? null }],
          ...(item.usage ? { usage: item.usage } : {}),
        };
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
        if (i === 0 && gate) {
          gate.firstChunkSent.resolve();
          await gate.release.promise;
        }
      }
      if (!aborted && !res.destroyed) {
        res.write('data: [DONE]\n\n');
        completed = true;
        res.end();
      }
    } finally {
      model.inFlightRequests = Math.max(0, model.inFlightRequests - 1);
    }
  }
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text) as Record<string, unknown>;
}

function writeJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}
