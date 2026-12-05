import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import {
  contentText,
  normalizeContext,
  type AssistantMessage,
  type Model,
  type TextContent,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import {
  compactPiSessionIfOversizedBeforePrompt,
  completeBoundedSummary,
  computePiCompactionDefaults,
  enforcePostCompactionSummaryIntegrity,
  installPiCompactionSettingsGuard,
  installPiSessionManagerGuards,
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

test('completeBoundedSummary splits on word boundaries, rejects length-truncated chunks, and stops at single-newline floor', async () => {
  const inputs: string[] = [];
  const source = `${'a'.repeat(2000)} MARKER_ABCDEF ${'b'.repeat(2000)}`;
  const buildCtx = (text: string): TranscriptContext =>
    normalizeContext({ messages: [{ role: 'user', content: text, timestamp: 0 }] });

  const merged = await completeBoundedSummary(makeModel(1024), source, buildCtx, async request => {
    const msg = request.messages.find(m => m.role === 'user')!;
    inputs.push(contentText(msg.content as TextContent[]));
    return makeAssistantMessage('condensed');
  });
  expect(contentText(merged.content as TextContent[])).toBe('condensed');
  expect(inputs.length).toBeGreaterThan(1);
  expect(inputs.some(text => text.includes('MARKER_ABCDEF'))).toBe(true);

  await expect(
    completeBoundedSummary(makeModel(4096), 'chunk1 chunk2', buildCtx, async () =>
      makeAssistantMessage('partial', { stopReason: 'length' }),
    ),
  ).rejects.toThrow('summary is incomplete');

  let newlineRequests = 0;
  await expect(
    completeBoundedSummary(
      makeModel(8192),
      'x\ny',
      text => buildCtx(`${text}\n\n# Instructions\nSummarize.`),
      async request => {
        const text = contentText(request.messages[0]!.content as TextContent[]);
        const start = text.startsWith('This is a contiguous excerpt')
          ? text.indexOf('\n\n') + 2
          : 0;
        const excerpt = text.slice(start, text.lastIndexOf('\n\n# Instructions'));
        if (excerpt === '\n') {
          newlineRequests++;
          return makeAssistantMessage('', {
            stopReason: 'error',
            errorMessage: 'Context window exceeded',
          });
        }
        return excerpt.includes('\n')
          ? makeAssistantMessage('', {
              stopReason: 'error',
              errorMessage: 'Context window exceeded',
            })
          : makeAssistantMessage('condensed');
      },
    ),
  ).rejects.toThrow('Summary instructions leave no room for source text in the model context');
  expect(newlineRequests).toBe(1);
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
