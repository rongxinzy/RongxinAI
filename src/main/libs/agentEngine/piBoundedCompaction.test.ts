import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import {
  contentText,
  type AssistantMessage,
  type Model,
  type TextContent,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import {
  compactPiSessionIfOversizedBeforePrompt,
  computePiCompactionDefaults,
  enforcePostCompactionSummaryIntegrity,
  installPiCompactionSettingsGuard,
  installPiSessionManagerGuards,
  runBoundedCompaction,
} from './piBoundedCompaction';
import { estimateWeightedTokens } from './piBoundedCompactionBudgets';

function makeModel(contextWindow: number, maxTokens = 4096): Model<'openai-completions'> {
  return {
    id: 'budget-model',
    name: 'Budget Model',
    api: 'openai-completions',
    provider: 'magpie',
    baseUrl: 'http://127.0.0.1:8080/v1',
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow,
    maxTokens,
  };
}

function makeAssistantMessage(
  text = 'condensed',
  overrides: Partial<AssistantMessage> = {},
): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-completions',
    provider: 'magpie',
    model: 'budget-model',
    stopReason: 'stop',
    timestamp: Date.now(),
    usage: {
      input: 100,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 110,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    ...overrides,
  };
}

test('computePiCompactionDefaults and installPiCompactionSettingsGuard scale budgets and preserve overrides', () => {
  expect(computePiCompactionDefaults(1024)).toEqual({
    reserveTokens: 256,
    keepRecentTokens: 512,
  });
  expect(computePiCompactionDefaults(65_536)).toEqual({
    reserveTokens: 16_384,
    keepRecentTokens: 20_000,
  });

  const settings = SettingsManager.inMemory();
  installPiCompactionSettingsGuard(settings);
  const small = makeModel(1024);
  expect(settings.getCompactionSettings(small)).toEqual({
    enabled: true,
    reserveTokens: 256,
    keepRecentTokens: 512,
  });
  expect(settings.getCompactionSettings(makeModel(65_536)).reserveTokens).toBe(16_384);

  settings.applyOverrides({
    compaction: {
      reserveTokens: 64,
      modelOverrides: { 'magpie/budget-model': { keepRecentTokens: 100 } },
    },
  });
  expect(settings.getCompactionSettings(small)).toEqual({
    enabled: true,
    reserveTokens: 64,
    keepRecentTokens: 100,
  });
});

test('installPiCompactionSettingsGuard calibrates keepRecentTokens for CJK density and overflow pressure', () => {
  const manager = SessionManager.inMemory(process.cwd());
  for (let i = 0; i < 16; i++) {
    manager.appendMessage({
      role: 'user',
      content: '数据库事务日志索引调度一致性故障恢复'.repeat(30),
      timestamp: 10,
    });
    manager.appendMessage(
      makeAssistantMessage('已记录。', {
        timestamp: 20,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      }),
    );
  }
  const settings = SettingsManager.inMemory();
  installPiCompactionSettingsGuard(settings, () => manager);
  const resolved = settings.getCompactionSettings(makeModel(32_768));
  expect(resolved.reserveTokens).toBe(8192);
  expect(resolved.keepRecentTokens).toBeLessThan(6000);
  expect(resolved.keepRecentTokens).toBeGreaterThan(0);
});

test('installPiSessionManagerGuards normalizes legacy strings without altering JSONL, zeroes stale usage, and enforces monotonic timestamps', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pi-session-guards-'));
  try {
    const manager = SessionManager.create(dir, dir);
    manager.appendMessage({ role: 'user', content: 'turn 1', timestamp: 100 });
    manager.appendMessage(
      makeAssistantMessage('Recorded.', {
        timestamp: 200,
        usage: {
          input: 60000,
          output: 100,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 60100,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      }),
    );
    const firstUserId = manager.getBranch()[0]!.id;
    const compactionId = manager.appendCompaction('summary', firstUserId, 60100);
    const compactionMs = new Date(manager.getEntry(compactionId)!.timestamp).getTime();

    const file = manager.getSessionFile()!;
    const raw = (await readFile(file, 'utf8')).replace(
      '"content":[{"type":"text","text":"Recorded."}]',
      '"content":"Recorded."',
    );
    await writeFile(file, raw);

    const reopened = SessionManager.open(file, dir, dir);
    installPiSessionManagerGuards(reopened);

    // Disk file stays untouched.
    expect(await readFile(file, 'utf8')).toBe(raw);

    // In-memory assistant content is array-normalized and stale pre-compaction usage is zeroed.
    const projection = reopened.buildSessionProjection();
    const staleAssistant = projection.messages.find(
      m => m.role === 'assistant',
    ) as AssistantMessage;
    expect(Array.isArray(staleAssistant.content)).toBe(true);
    expect(contentText(staleAssistant.content as TextContent[])).toBe('Recorded.');
    expect(staleAssistant.usage.totalTokens).toBe(0);

    // Raw entry usage stays preserved for billing/diagnostics.
    const rawAssistant = reopened
      .getBranch()
      .find(e => e.type === 'message' && e.message.role === 'assistant');
    expect(
      rawAssistant?.type === 'message' ? rawAssistant.message.usage.totalTokens : undefined,
    ).toBe(60100);

    // Post-compaction assistant message at same or earlier ms gets compactionMs + 1.
    const nextAssistant = makeAssistantMessage('after', { timestamp: compactionMs });
    reopened.appendMessage(nextAssistant);
    expect(nextAssistant.timestamp).toBe(compactionMs + 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function runSummaryProbe(
  messages: Parameters<typeof runBoundedCompaction>[0]['preparation']['messagesToSummarize'],
  respond: (text: string) => AssistantMessage,
  options: {
    splitTurn?: boolean;
    model?: Model<'openai-completions'>;
    firstKeptEntryId?: string;
  } = {},
) {
  return runBoundedCompaction({
    model: options.model ?? makeModel(4096, 256),
    preparation: {
      firstKeptEntryId: options.firstKeptEntryId ?? 'keep',
      tokensBefore: 3000,
      messagesToSummarize: options.splitTurn ? [] : messages,
      turnPrefixMessages: options.splitTurn ? messages : [],
      isSplitTurn: options.splitTurn ?? false,
      fileOps: { read: new Set(), edited: new Set(), written: new Set() },
      settings: { enabled: true, reserveTokens: 1000, keepRecentTokens: 1000 },
    },
    streamFn: (_model, request: TranscriptContext) => ({
      result: async () =>
        respond(contentText(request.messages.find(message => message.role === 'user')!.content)),
    }),
  });
}

const contextOverflow = () =>
  makeAssistantMessage('', { stopReason: 'error', errorMessage: 'Context window exceeded' });

test('compaction sends fitting history once and balances overflow splits by estimated tokens at user turns', async () => {
  const messages = [
    { role: 'user' as const, content: `TURN-1 ${'a'.repeat(600)}`, timestamp: 1 },
    { role: 'user' as const, content: `TURN-2 ${'b'.repeat(600)}`, timestamp: 2 },
    { role: 'user' as const, content: `TURN-3 ${'中'.repeat(400)}`, timestamp: 3 },
  ];
  const inputs: string[] = [];
  await runSummaryProbe(messages, text => {
    inputs.push(text);
    return makeAssistantMessage();
  });
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toContain('TURN-3');

  inputs.length = 0;
  const output = await runSummaryProbe(messages, text => {
    inputs.push(text);
    return inputs.length === 1 ? contextOverflow() : makeAssistantMessage();
  });
  expect(inputs).toHaveLength(4);
  expect(inputs[1]).toContain('TURN-1');
  expect(inputs[1]).toContain('TURN-2');
  expect(inputs[1]).not.toContain('TURN-3');
  expect(inputs[2]).toContain('TURN-3');
  expect(inputs[2]).not.toContain('TURN-2');
  expect(inputs[3]).toContain('<earlier-summary>');
  expect(output.usage.totalTokens).toBe(440);
  expect(output.firstKeptEntryId).toBe('keep');
});

test('compaction accepts a summary-only continuation boundary', async () => {
  const output = await runSummaryProbe(
    [{ role: 'user', content: 'Oversized first request', timestamp: 1 }],
    () => makeAssistantMessage(),
    { firstKeptEntryId: '' },
  );

  expect(output.firstKeptEntryId).toBe('');
  expect(output.summary).toBeTruthy();
});

test('compaction splits a long turn prefix between complete parallel tool batches without editing messages', async () => {
  const result = (id: string, text: string) => ({
    role: 'toolResult' as const,
    toolCallId: id,
    toolName: 'read',
    content: [{ type: 'text' as const, text }],
    isError: false,
    timestamp: 3,
  });
  const call = (id: string, marker: string) => ({
    type: 'toolCall' as const,
    id,
    name: 'read',
    arguments: { path: marker },
  });
  const messages = [
    { role: 'user' as const, content: 'Inspect the files', timestamp: 1 },
    makeAssistantMessage('', { content: [call('a', 'CALL-A'), call('b', 'CALL-B')] }),
    result('b', `RESULT-B ${'b'.repeat(500)}`),
    result('a', `RESULT-A ${'a'.repeat(500)}`),
    makeAssistantMessage('', { content: [call('c', 'CALL-C')] }),
    result('c', `RESULT-C ${'c'.repeat(1100)}`),
  ];
  const original = structuredClone(messages);
  const inputs: string[] = [];
  const output = await runSummaryProbe(
    messages,
    text => {
      inputs.push(text);
      return inputs.length === 1 ? contextOverflow() : makeAssistantMessage();
    },
    { splitTurn: true },
  );

  expect(inputs).toHaveLength(4);
  for (const marker of ['CALL-A', 'CALL-B', 'RESULT-A', 'RESULT-B']) {
    expect(inputs[1]).toContain(marker);
    expect(inputs[2]).not.toContain(marker);
  }
  expect(inputs[2]).toContain('CALL-C');
  expect(inputs[2]).toContain('RESULT-C');
  expect(output.summary).toContain('Turn Context (split turn)');
  expect(messages).toEqual(original);

  const accepted: string[] = [];
  await runSummaryProbe(messages, text => {
    if (text.includes('RESULT-A') && text.includes('RESULT-B')) return contextOverflow();
    accepted.push(text);
    return makeAssistantMessage();
  });
  expect(accepted.find(text => text.includes('RESULT-A'))).toContain('CALL-A');
  expect(accepted.find(text => text.includes('RESULT-B'))).toContain('CALL-B');
  expect(accepted.find(text => text.includes('RESULT-B'))).not.toContain('CALL-A');
  expect(messages).toEqual(original);
});

test('compaction splits an oversized single tool result into excerpts labeled with its call ID', async () => {
  const accepted: string[] = [];
  await runSummaryProbe(
    [
      makeAssistantMessage('', {
        content: [{ type: 'toolCall', id: 'log-1', name: 'bash', arguments: { command: 'test' } }],
      }),
      {
        role: 'toolResult',
        toolCallId: 'log-1',
        toolName: 'bash',
        isError: true,
        content: [
          { type: 'text', text: `LOG-HEAD\n${'🏮'.repeat(200)}\n${'中'.repeat(200)}\nLOG-TAIL` },
        ],
        timestamp: 2,
      },
    ],
    text => {
      if (text.includes('LOG-HEAD') && text.includes('LOG-TAIL')) return contextOverflow();
      accepted.push(text);
      return makeAssistantMessage();
    },
  );

  for (const marker of ['LOG-HEAD', 'LOG-TAIL']) {
    const excerpt = accepted.find(text => text.includes(marker));
    expect(excerpt).toContain('[Tool bash, call log-1, error]');
    expect(excerpt?.isWellFormed()).toBe(true);
  }
});

test('compaction rejects incomplete generation and stops when an irreducible excerpt overflows', async () => {
  const messages = [{ role: 'user' as const, content: 'x', timestamp: 1 }];
  await expect(
    runSummaryProbe(messages, () => makeAssistantMessage('partial', { stopReason: 'length' })),
  ).rejects.toThrow('summary is incomplete');

  const complete = vi.fn(contextOverflow);
  await expect(runSummaryProbe(messages, complete)).rejects.toThrow(
    'Summary instructions leave no room for source text in the model context',
  );
  expect(complete.mock.calls.length).toBe(1);

  const smallAlwaysOverflow = vi.fn(contextOverflow);
  await expect(
    runSummaryProbe(
      [{ role: 'user' as const, content: 'Trigger persistent overflow.', timestamp: 1 }],
      smallAlwaysOverflow,
      { model: makeModel(128_000, 4096) },
    ),
  ).rejects.toThrow('Summary instructions leave no room for source text in the model context');
  expect(smallAlwaysOverflow.mock.calls.length).toBe(1);
});

test('getCompactionSettings avoids full-conversation scan until keepRecentTokens is accessed and caches by leaf', () => {
  const manager = SessionManager.inMemory(process.cwd());
  for (let i = 0; i < 16; i++) {
    manager.appendMessage({
      role: 'user',
      content: '数据库事务日志索引调度一致性故障恢复'.repeat(30),
      timestamp: 10,
    });
    manager.appendMessage(
      makeAssistantMessage('已记录。', {
        timestamp: 20,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      }),
    );
  }
  const projectionSpy = vi.spyOn(manager, 'buildSessionProjection');
  const branchSpy = vi.spyOn(manager, 'getBranch');
  const settings = SettingsManager.inMemory();
  installPiCompactionSettingsGuard(settings, () => manager);

  const model = makeModel(32_768);
  const resolved = settings.getCompactionSettings(model);
  expect(resolved.enabled).toBe(true);
  expect(resolved.reserveTokens).toBe(8192);
  expect(projectionSpy).toHaveBeenCalledTimes(0);
  expect(branchSpy).toHaveBeenCalledTimes(0);

  expect(resolved.keepRecentTokens).toBeLessThan(6000);
  expect(resolved.keepRecentTokens).toBeGreaterThan(0);
  expect(settings.getCompactionSettings(model).keepRecentTokens).toBe(resolved.keepRecentTokens);
  expect(projectionSpy).toHaveBeenCalledTimes(1);
});

test('compactPiSessionIfOversizedBeforePrompt skips fresh or single-turn sessions on long first prompt and compacts multi-turn oversized history', async () => {
  const model = makeModel(65_536) as unknown as Record<string, unknown>;
  const settings = SettingsManager.inMemory();
  let activeManager = SessionManager.inMemory(process.cwd());
  installPiCompactionSettingsGuard(settings, () => activeManager);

  // 1. Fresh session with metadata entries only + 200,000-'a' first prompt (PR #1487 review repro).
  activeManager.appendModelChange('magpie', 'budget-model');
  activeManager.appendThinkingLevelChange('medium');
  const freshCompact = vi.fn(async () => {
    throw new Error('Nothing to compact (session too small)');
  });
  await expect(
    compactPiSessionIfOversizedBeforePrompt({
      session: { compact: freshCompact },
      sessionManager: activeManager,
      settingsManager: settings,
      model,
      promptText: 'a'.repeat(200_000),
      active: {},
    }),
  ).resolves.toBeUndefined();
  expect(freshCompact).not.toHaveBeenCalled();

  // 2. Single short exchange (< keepRecentTokens) + 200,000-'a' prompt still has nothing to compact.
  activeManager = SessionManager.inMemory(process.cwd());
  activeManager.appendMessage({ role: 'user', content: 'hi', timestamp: 1 });
  activeManager.appendMessage(makeAssistantMessage('hello', { timestamp: 2 }));
  const shortCompact = vi.fn(async () => {
    throw new Error('Nothing to compact (session too small)');
  });
  await compactPiSessionIfOversizedBeforePrompt({
    session: { compact: shortCompact },
    sessionManager: activeManager,
    settingsManager: settings,
    model,
    promptText: 'a'.repeat(200_000),
    active: {},
  });
  expect(shortCompact).not.toHaveBeenCalled();

  // 3. Multi-turn oversized history compacts before prompt.
  activeManager = SessionManager.inMemory(process.cwd());
  for (let i = 0; i < 12; i++) {
    activeManager.appendMessage({
      role: 'user',
      content: 'x'.repeat(24_000),
      timestamp: i * 2 + 1,
    });
    activeManager.appendMessage(
      makeAssistantMessage('y'.repeat(24_000), {
        timestamp: i * 2 + 2,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      }),
    );
  }
  const oversizedCompact = vi.fn(async () => ({}));
  await compactPiSessionIfOversizedBeforePrompt({
    session: { compact: oversizedCompact },
    sessionManager: activeManager,
    settingsManager: settings,
    model,
    promptText: 'continue',
    active: {},
  });
  expect(oversizedCompact).toHaveBeenCalledTimes(1);
});

test('installPiCompactionSettingsGuard lowers keepRecentTokens to 0 when a post-compaction long script sits at boundaryStart', async () => {
  const manager = SessionManager.inMemory(process.cwd());
  installPiSessionManagerGuards(manager);
  const firstUserId = manager.appendMessage({
    role: 'user',
    content: 'Reconcile 60 Excel sheets and write the final report.',
    timestamp: 1,
  });
  // First compaction summarizes earlier turns and keeps a long reconciliation script at boundaryStart.
  const longScriptId = manager.appendMessage(
    makeAssistantMessage('running reconciliation script', {
      timestamp: 2,
      content: [
        {
          type: 'toolCall',
          id: 'py-reconcile',
          name: 'python_execute',
          arguments: { code: 'print("reconcile_sheet_row")\n'.repeat(3_500) },
        },
      ],
      stopReason: 'toolUse',
    }),
  );
  manager.appendMessage({
    role: 'toolResult',
    toolCallId: 'py-reconcile',
    toolName: 'python_execute',
    content: [{ type: 'text', text: '60 sheets reconciled: matched=60, diff=0' }],
    isError: false,
    timestamp: 3,
  });
  manager.appendCompaction(
    'Previous summary: '.repeat(800),
    longScriptId,
    246_000,
    undefined,
    false,
  );
  expect(firstUserId).toBeTruthy();

  // Subsequent turn after first compaction is small in chars/4, while provider usage exceeds threshold again.
  manager.appendMessage(
    makeAssistantMessage('Verified all 60 sheets. Preparing the final report next.', {
      timestamp: Date.now() + 10,
      usage: {
        input: 248_000,
        output: 300,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 248_300,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    }),
  );

  const settings = SettingsManager.inMemory();
  installPiCompactionSettingsGuard(settings, () => manager);
  const model256k = makeModel(262_144, 8_192);
  const resolved = settings.getCompactionSettings(model256k);

  // Total estimatedNonSystemDiv4 exceeds default keepRecentTokens (20,000), yet tokens strictly
  // after boundaryStart are tiny. Calibrating keepRecentTokens down to 0 lets Pi cut at the
  // latest assistant turn and summarize the long script instead of silently skipping compaction.
  expect(resolved.keepRecentTokens).toBe(0);

  const compact = vi.fn(async () => ({}));
  await compactPiSessionIfOversizedBeforePrompt({
    session: { compact },
    sessionManager: manager,
    settingsManager: settings,
    model: model256k as unknown as Record<string, unknown>,
    promptText: 'Write the final report.',
    active: {},
  });
  expect(compact).toHaveBeenCalledTimes(1);
});

test('compactPiSessionIfOversizedBeforePrompt triggers compaction for CJK-heavy history that div4 would underestimate', async () => {
  // 32,768 window -> reserveTokens = 8,192 -> threshold = 24,576 tokens.
  // 24,000 Chinese chars = 6,000 div4 tokens (would NOT trigger under div4),
  // but 30,000 weighted tokens (> 24,576, MUST trigger under weightedTokens).
  const model = makeModel(32_768) as unknown as Record<string, unknown>;
  const manager = SessionManager.inMemory(process.cwd());
  for (let i = 0; i < 4; i++) {
    manager.appendMessage({
      role: 'user',
      content: '中文测试内容'.repeat(500),
      timestamp: i * 2 + 1,
    });
    manager.appendMessage(
      makeAssistantMessage('回复摘要内容'.repeat(500), {
        timestamp: i * 2 + 2,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      }),
    );
  }
  const settings = SettingsManager.inMemory();
  installPiCompactionSettingsGuard(settings, () => manager);
  const compact = vi.fn(async () => ({}));
  await compactPiSessionIfOversizedBeforePrompt({
    session: { compact },
    sessionManager: manager,
    settingsManager: settings,
    model,
    promptText: '请继续总结所有章节内容。',
    active: {},
  });
  expect(compact).toHaveBeenCalledTimes(1);
});

test('enforcePostCompactionSummaryIntegrity validates non-empty summaries and deterministically truncates oversized ones', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(() => enforcePostCompactionSummaryIntegrity('   \n  ', { tokensBefore: 1000 })).toThrow(
      /summary is empty/i,
    );

    const ok = enforcePostCompactionSummaryIntegrity('Concise summary of decisions.', {
      tokensBefore: 10_000,
      targetBudget: 8_000,
    });
    expect(ok).toEqual({
      summary: 'Concise summary of decisions.',
      shrunk: true,
      truncated: false,
    });

    const bloated = '这是一段失控的超长摘要内容。'.repeat(1_000);
    const fallback = enforcePostCompactionSummaryIntegrity(bloated, {
      tokensBefore: 2_000,
      targetBudget: 1_500,
    });
    expect(fallback.truncated).toBe(true);
    expect(fallback.shrunk).toBe(true);
    expect(fallback.summary.length).toBeGreaterThan(0);
    expect(estimateWeightedTokens(fallback.summary)).toBeLessThanOrEqual(1_500);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[PiCompaction] post-compaction summary exceeded budget'),
    );
  } finally {
    warnSpy.mockRestore();
  }
});
