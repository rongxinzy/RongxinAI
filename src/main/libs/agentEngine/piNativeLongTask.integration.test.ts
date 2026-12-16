import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { Type } from 'typebox';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
// Exercise the installed SDK with production session guards and no live provider.
import {
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
} from '@earendil-works/pi-coding-agent';
import { createPiPromptOverrides, getZhiyuanProductPreamble } from './piPromptOverrides';
import {
  installPiCompactionSettingsGuard,
  installPiSessionManagerGuards,
} from './piBoundedCompaction';

test.each(['threshold', 'overflow', 'missing usage'] as const)(
  'native SDK finishes 128 tool steps across 10+ %s compactions without harness continuation',
  async reason => {
    const stepCount = 128;
    const cwd = await mkdtemp(path.join(tmpdir(), 'pi-native-long-task-'));
    const runtime = await ModelRuntime.create({
      authPath: path.join(cwd, 'auth.json'),
      modelsPath: null,
      allowModelNetwork: false,
    });
    const model = {
      id: 'audit',
      name: 'Audit',
      provider: 'harness-audit',
      api: 'openai-completions' as const,
      baseUrl: 'http://unused.invalid/v1',
      reasoning: false,
      input: ['text' as const],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 16384,
      maxTokens: 1024,
    };
    runtime.registerProvider(model.provider, {
      api: model.api,
      baseUrl: model.baseUrl,
      models: [model],
    });
    await runtime.setRuntimeApiKey(model.provider, 'offline-test');
    const settings = SettingsManager.inMemory();
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      settingsManager: settings,
      noContextFiles: true,
      noSkills: true,
      noExtensions: true,
      noPromptTemplates: true,
      noThemes: true,
      ...createPiPromptOverrides(
        { chatMode: false, systemPrompt: 'You are the assigned specialist.' },
        () => [],
      ),
    });
    await loader.reload();
    let completed = 0;
    let summaries = 0;
    let overflowSent = false;
    const events: string[] = [];
    const compactions: string[] = [];
    const tokensAfterCompaction: Array<number | null | undefined> = [];
    const sessionManager = SessionManager.inMemory(cwd);
    installPiSessionManagerGuards(sessionManager);
    installPiCompactionSettingsGuard(settings, () => sessionManager);
    const { session } = await createAgentSession({
      cwd,
      model,
      modelRuntime: runtime,
      resourceLoader: loader,
      settingsManager: settings,
      sessionManager,
      tools: ['record_step'],
      customTools: [
        {
          name: 'record_step',
          label: 'Record step',
          description: 'Record the next verified step.',
          parameters: Type.Object({ step: Type.Number() }),
          execute: async (_id, input) => {
            expect(input.step).toBe(completed + 1);
            completed = input.step;
            await writeFile(path.join(cwd, `step-${completed}.txt`), `verified ${completed}`);
            return {
              content: [
                { type: 'text', text: `Completed ${completed}. ${'evidence '.repeat(2500)}` },
              ],
              details: {},
            };
          },
        },
      ],
    });
    session.subscribe(event => {
      events.push(event.type);
      if (event.type === 'compaction_end' && event.result) {
        compactions.push(event.reason);
        tokensAfterCompaction.push(session.getContextUsage()?.tokens);
      }
    });
    session.agent.streamFunction = (_model, context) => {
      const stream = createAssistantMessageEventStream();
      const summary = JSON.stringify(context).includes('context summarization assistant');
      const overflow = !summary && reason === 'overflow' && completed === 6 && !overflowSent;
      if (overflow) overflowSent = true;
      if (summary) summaries += 1;
      const message: AssistantMessage = {
        role: 'assistant',
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
        content: summary
          ? [
              {
                type: 'text',
                text: `Verified steps 1-${completed}. Next step ${completed + 1}. Goal: ${stepCount} verified files.`,
              },
            ]
          : completed < stepCount && !overflow
            ? [
                {
                  type: 'toolCall',
                  id: `step-${completed + 1}`,
                  name: 'record_step',
                  arguments: { step: completed + 1 },
                },
              ]
            : [{ type: 'text', text: overflow ? '' : `All ${stepCount} files are verified.` }],
        stopReason: overflow ? 'error' : summary || completed === stepCount ? 'stop' : 'toolUse',
        ...(overflow
          ? { errorMessage: 'context_length_exceeded: maximum context length exceeded' }
          : {}),
        usage: {
          input:
            reason === 'missing usage'
              ? 0
              : summary
                ? 100
                : Math.ceil(JSON.stringify(context).length / 4),
          output: reason === 'missing usage' ? 0 : 64,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      if (overflow) stream.push({ type: 'error', reason: 'error', error: message });
      else
        stream.push({
          type: 'done',
          reason: message.stopReason === 'toolUse' ? 'toolUse' : 'stop',
          message,
        });
      return stream;
    };
    // A fixed clock proves post-compaction recovery does not depend on time
    // advancing between a summary and the next provider response.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await session.prompt(`Create and verify ${stepCount} files.`);
      expect(session.agent.state.systemPrompt).toContain(getZhiyuanProductPreamble());
      expect(session.agent.state.systemPrompt).not.toContain(
        'You are a coding assistant running inside pi',
      );
      expect(session.agent.state.systemPrompt).toContain('You are the assigned specialist.');
      expect(completed).toBe(stepCount);
      expect(summaries).toBeGreaterThanOrEqual(10);
      expect(compactions.length).toBeGreaterThanOrEqual(10);
      expect(compactions).toContain(reason === 'overflow' ? 'overflow' : 'threshold');
      expect(tokensAfterCompaction).toEqual(compactions.map(() => null));
      expect(events.filter(event => event === 'agent_settled')).toHaveLength(1);
      expect((await readdir(cwd)).filter(name => /^step-\d+\.txt$/.test(name))).toHaveLength(
        stepCount,
      );
      expect(await readFile(path.join(cwd, `step-${stepCount}.txt`), 'utf8')).toBe(
        `verified ${stepCount}`,
      );
      console.log(
        `[NativeLongTask] ${reason}: ${compactions.length} compactions, ${completed} files`,
      );
    } finally {
      await session.abort();
      session.dispose();
      await rm(cwd, { recursive: true, force: true });
      vi.useRealTimers();
    }
  },
);
