/**
 * PiRuntimeAdapter unit tests: session continuation and control actions.
 *
 * Split from the original piRuntimeAdapter.test.ts; the shared mocks and
 * adapter lifecycle live in piRuntimeAdapter.testHarness.ts (imported first so
 * the Pi SDK mocks are registered before any module under test loads).
 */

import {
  createTestPiRuntime,
  adapter,
  mockCreateAgentSession,
  mockDefaultResourceLoader,
  mockSession,
  setupPiRuntimeAdapterSuite,
} from './piRuntimeAdapter.testHarness';

import { describe, expect, it, vi } from 'vitest';
import { agentResourceDiagnostics } from '../../agentResourceDiagnostics';
import { ArtifactLedger } from '../../artifactLedger/artifactLedger';
import { ArtifactRecorder } from '../../artifactLedger/artifactRecorder';
import { createCoworkStoreHarness } from '../../coworkStore/coworkStore.testHarness';
import type { CoworkStore } from '../../coworkStore';
import type { WorkbenchTaskService } from '../../workbenchTask/taskService';

describe('PiRuntimeAdapter', () => {
  setupPiRuntimeAdapterSuite();

  describe('continueSession', () => {
    it('should fall back to startSession for unknown session', async () => {
      await adapter.continueSession('unknown', 'Hello');
      // Should not throw; falls back to creating new session
      expect(mockSession.subscribe).toHaveBeenCalled();
    });

    it.each(['stop', 'shutdown'] as const)(
      'cancels a prompt waiting for artifact capture on %s',
      async action => {
        const { db } = createCoworkStoreHarness();
        const capture = Promise.withResolvers<number>();
        const sessionId = 'artifact-capture';
        const recorder = new ArtifactRecorder({
          sessionId,
          workspaceRoot: '',
          ledger: new ArtifactLedger(db),
        });
        vi.spyOn(recorder, 'pendingFinalCapture', 'get').mockReturnValue(capture.promise);
        try {
          await adapter.startSession(sessionId, 'First');
          const listener = mockSession.subscribe.mock.calls[0]![0] as (event: {
            type: string;
          }) => void;
          listener({ type: 'agent_settled' });
          const active = adapter.activeSessions.get(sessionId)!;
          active.artifactRecorder = recorder;

          const next = adapter.continueSession(sessionId, 'Second');
          const waitingFinished = vi.fn();
          const cancelled = expect(next)
            .rejects.toThrow('The session closed')
            .then(waitingFinished);
          adapter.evictIdleSessions(Date.now() + 60 * 60 * 1000);
          expect(adapter.activeSessions.get(sessionId)).toBe(active);
          expect(mockSession.prompt).toHaveBeenCalledTimes(1);

          const shutdown = action === 'shutdown' ? adapter.shutdown() : undefined;
          if (action === 'stop') adapter.stopSession(sessionId);
          await vi.waitFor(() => expect(waitingFinished).toHaveBeenCalledOnce());
          await cancelled;
          expect(mockSession.prompt).toHaveBeenCalledTimes(1);
          capture.resolve(1);
          await shutdown?.drained;
        } finally {
          capture.resolve(1);
          adapter.stopAllSessions();
          db.close();
        }
      },
    );
  });

  describe('builtin control actions', () => {
    const subscribeListener = () =>
      mockSession.subscribe.mock.calls[0]?.[0] as (event: { type: string }) => void;

    it('compacts an idle session and refuses one with a turn in flight', async () => {
      await adapter.startSession('compact-session', 'Start work', { sessionMode: 'work' });
      await expect(adapter.compactSession('compact-session')).rejects.toThrow(/still running/);

      subscribeListener()({ type: 'agent_end' });
      subscribeListener()({ type: 'agent_settled' });

      await expect(adapter.compactSession('compact-session')).resolves.toEqual({
        cancelled: false,
      });
      expect(mockSession.compact).toHaveBeenCalledTimes(1);
    });

    it('runs a queued control action once the current turn settles', async () => {
      await adapter.startSession('queue-session', 'Start work', { sessionMode: 'work' });
      const action = vi.fn(async () => undefined);

      expect(adapter.enqueueControlAction('queue-session', action)).toEqual({ success: true });
      expect(action).not.toHaveBeenCalled();

      subscribeListener()({ type: 'agent_end' });
      subscribeListener()({ type: 'agent_settled' });
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(action).toHaveBeenCalledTimes(1);
    });

    it('drops queued control actions when the current turn is stopped', async () => {
      await adapter.startSession('stopped-session', 'Start work', { sessionMode: 'work' });
      const action = vi.fn(async () => undefined);
      expect(adapter.enqueueControlAction('stopped-session', action)).toEqual({ success: true });

      adapter.stopSession('stopped-session');

      const queue = (
        adapter as unknown as {
          queue: { queuedControlActions: Map<string, Array<() => Promise<void>>> };
        }
      ).queue;
      expect(queue.queuedControlActions.has('stopped-session')).toBe(false);
      expect(action).not.toHaveBeenCalled();
    });

    it('drops queued control actions when the current turn failed', async () => {
      await adapter.startSession('failed-session', 'Start work', { sessionMode: 'work' });
      const action = vi.fn(async () => undefined);
      expect(adapter.enqueueControlAction('failed-session', action)).toEqual({ success: true });

      const sessions = adapter as unknown as {
        activeSessions: Map<string, { turnFailed: boolean }>;
        queue: {
          queuedControlActions: Map<string, Array<() => Promise<void>>>;
          flushControlActions(sessionId: string, active: unknown): Promise<void>;
        };
      };
      const active = sessions.activeSessions.get('failed-session');
      if (!active) throw new Error('The test session was not registered.');
      // Pi sets turnFailed when a settled run surfaces a deferred error.
      active.turnFailed = true;

      await sessions.queue.flushControlActions('failed-session', active);

      expect(sessions.queue.queuedControlActions.has('failed-session')).toBe(false);
      expect(action).not.toHaveBeenCalled();
    });
  });

  describe('continueSession', () => {
    const settleTurn = () => {
      const listener = mockSession.subscribe.mock.calls.at(-1)?.[0] as
        | ((event: { type: string }) => void)
        | undefined;
      listener?.({ type: 'agent_settled' });
    };

    it('should reuse existing session for continuation', async () => {
      await adapter.startSession('test', 'First');
      settleTurn();
      await adapter.continueSession('test', 'Second');
      // prompt() called twice total (once for start, once for continue)
      expect(mockSession.prompt).toHaveBeenCalledTimes(2);
    });

    it('persists only the skills the user attached to the turn, not the execution set', async () => {
      const added: Array<{ content: string; metadata?: Record<string, unknown> }> = [];
      // Only the members this path reads; getSession backs both the transcript
      // lookup and the experts/turn snapshot.
      const adapter = createTestPiRuntime({
        coworkStore: {
          messages: {
            addMessage: (_sessionId: string, message: unknown) => {
              added.push(message as { content: string; metadata?: Record<string, unknown> });
              return message;
            },
          },
          getSession: () => ({ messages: [], experts: [] }),
        } as unknown as CoworkStore,
      });

      await adapter.startSession('attached-skills', 'First', {
        skipInitialUserMessage: true,
        skillIds: ['expert-preset'],
      });
      settleTurn();
      // Expert/turn execution set kept, nothing attached by the user this turn.
      await adapter.continueSession('attached-skills', 'Second', {
        skillIds: ['expert-preset'],
        attachedSkillIds: [],
      });
      settleTurn();
      await adapter.continueSession('attached-skills', 'Third', {
        skillIds: ['expert-preset'],
        attachedSkillIds: ['marketing-copy'],
      });
      settleTurn();
      // A caller with no per-input selection (IM channel turn, scheduled run,
      // workbench resume) records no attachment, so its turn shows no chips even
      // though the session keeps running with its skills.
      await adapter.continueSession('attached-skills', 'Fourth', { skillIds: ['queue-skill'] });

      expect(added.map(message => message.metadata?.skillIds)).toEqual([
        undefined,
        ['marketing-copy'],
        undefined,
      ]);
    });

    it('reloads the session in place before the next turn after MCP configuration changes', async () => {
      const adapter = createTestPiRuntime({ mcpServerSource: { listEnabled: () => [] } });
      await adapter.startSession('test', 'First');
      settleTurn();

      adapter.markMcpConfigurationChanged();
      expect(mockSession.reload).not.toHaveBeenCalled();
      await adapter.continueSession('test', 'Use Supabase');

      expect(mockSession.abort).not.toHaveBeenCalled();
      expect(mockCreateAgentSession).toHaveBeenCalledTimes(1);
      expect(mockSession.reload).toHaveBeenCalledOnce();
    });

    it('persists the selected expert on a continuation user message', async () => {
      const addMessage = vi.fn((_sessionId: string, message: Record<string, unknown>) => message);
      const getSessionExperts = vi.fn().mockReturnValue([]);
      const adapter = createTestPiRuntime({
        coworkStore: {
          messages: { addMessage },
          getSessionExperts,
          getAgent: vi.fn(),
          updateSession: vi.fn(),
        } as unknown as CoworkStore,
      });

      await adapter.startSession('test', 'First', {
        expertIds: ['expert-a'],
        skipInitialUserMessage: true,
      });
      settleTurn();
      getSessionExperts.mockReturnValue([
        {
          expertId: 'expert-a',
          expertName: 'Expert A',
          packageId: 'package-a',
        },
      ]);

      await adapter.continueSession('test', 'Second', { expertIds: ['expert-a'] });

      expect(addMessage).toHaveBeenCalledWith(
        'test',
        expect.objectContaining({
          type: 'user',
          content: 'Second',
          metadata: {
            experts: [
              {
                expertId: 'expert-a',
                expertName: 'Expert A',
                presetId: 'package-a',
              },
            ],
          },
        }),
      );
    });

    it('should reload an active session when its system prompt changes', async () => {
      await adapter.startSession('test', 'First', { systemPrompt: 'You are the original expert.' });
      settleTurn();
      await adapter.continueSession('test', 'Second', {
        systemPrompt: 'You are the replacement expert.',
      });

      expect(mockSession.reload).toHaveBeenCalledOnce();
      expect(mockSession.abort).not.toHaveBeenCalled();
      expect(mockDefaultResourceLoader).toHaveBeenCalledOnce();
      expect(mockCreateAgentSession).toHaveBeenCalledOnce();
      expect(mockSession.prompt).toHaveBeenCalledTimes(2);
    });

    it('should not reload or recreate an active session when resources are unchanged', async () => {
      const options = { systemPrompt: 'Stable prompt', skillIds: ['skill-b', 'skill-a'] };
      await adapter.startSession('test', 'First', options);
      settleTurn();
      await adapter.continueSession('test', 'Second', options);
      settleTurn();
      await adapter.continueSession('test', 'Third', options);

      expect(mockSession.reload).not.toHaveBeenCalled();
      expect(mockCreateAgentSession).toHaveBeenCalledOnce();
      expect(mockSession.prompt).toHaveBeenCalledTimes(3);
    });

    it('resolves the newly selected model before continuing a cached session', async () => {
      await adapter.startSession('test', 'First', { modelOverride: 'openai/gpt-5.2' });
      settleTurn();
      await adapter.continueSession('test', 'Second', { modelOverride: 'zhipu/glm-5.3-flash' });
      settleTurn();

      expect(mockCreateAgentSession).toHaveBeenCalledTimes(2);
      const models = mockCreateAgentSession.mock.calls.map(
        call => (call[0] as { model?: { id?: string } }).model?.id,
      );
      expect(models).toEqual(['openai/gpt-5.2', 'zhipu/glm-5.3-flash']);
      expect(mockSession.abort).toHaveBeenCalledOnce();
      await adapter.continueSession('test', 'Third', { modelOverride: 'zhipu/glm-5.3-flash' });
      expect(mockCreateAgentSession).toHaveBeenCalledTimes(2);
    });

    it('reloads an idle Work session in place when skills change without CAD topology change', async () => {
      await adapter.startSession('test', 'First', { sessionMode: 'work', skillIds: ['skill-a'] });
      settleTurn();
      await adapter.continueSession('test', 'Second', {
        sessionMode: 'work',
        skillIds: ['skill-b'],
      });

      expect(mockSession.reload).toHaveBeenCalledOnce();
      expect(mockSession.abort).not.toHaveBeenCalled();
      expect(mockCreateAgentSession).toHaveBeenCalledOnce();
      const loader = mockDefaultResourceLoader.mock.calls[0]?.[0] as {
        skillsOverride: (base: { skills: Array<{ id: string }>; diagnostics: unknown[] }) => {
          skills: Array<{ id: string }>;
        };
      };
      expect(
        loader.skillsOverride({
          skills: [{ id: 'skill-a' }, { id: 'skill-b' }],
          diagnostics: [],
        }).skills,
      ).toEqual([{ id: 'skill-b' }]);
    });

    it('recreates a Chat session when its selected skills change', async () => {
      await adapter.startSession('chat-skills', 'First', {
        sessionMode: 'chat',
        skillIds: ['skill-a'],
      });
      settleTurn();
      await adapter.continueSession('chat-skills', 'Second', {
        sessionMode: 'chat',
        skillIds: ['skill-b'],
      });

      expect(mockSession.reload).not.toHaveBeenCalled();
      expect(mockSession.abort).toHaveBeenCalledOnce();
      expect(mockSession.dispose).toHaveBeenCalledOnce();
      expect(mockCreateAgentSession).toHaveBeenCalledTimes(2);
      const replacementLoader = mockDefaultResourceLoader.mock.calls[1]?.[0] as {
        skillsOverride: (base: { skills: Array<{ id: string }>; diagnostics: unknown[] }) => {
          skills: Array<{ id: string }>;
        };
      };
      expect(
        replacementLoader.skillsOverride({
          skills: [{ id: 'skill-a' }, { id: 'skill-b' }],
          diagnostics: [],
        }).skills,
      ).toEqual([{ id: 'skill-b' }]);
    });

    it('reloads without creating an extra workbench run when Work skillIds change', async () => {
      const beginRun = vi.fn().mockImplementation((_input: unknown) => ({
        run: { id: `run-${beginRun.mock.calls.length}` },
      }));
      const adapter = createTestPiRuntime({
        workbenchTaskService: {
          beginRun,
          updateRunContext: vi.fn(),
          on: vi.fn(),
          off: vi.fn(),
        } as unknown as WorkbenchTaskService,
      });

      await adapter.startSession('test', 'First', { sessionMode: 'work', skillIds: ['skill-a'] });
      settleTurn();
      await adapter.continueSession('test', 'Second', {
        sessionMode: 'work',
        skillIds: ['skill-b'],
      });

      expect(mockSession.reload).toHaveBeenCalledOnce();
      expect(beginRun).toHaveBeenCalledTimes(2);
    });

    it('emits continuation turn lifecycle logs and records startPiTurn/finishPiTurn across success and failure paths', async () => {
      const startSpy = vi.spyOn(agentResourceDiagnostics, 'startPiTurn');
      const finishSpy = vi.spyOn(agentResourceDiagnostics, 'finishPiTurn');
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorListener = vi.fn();
      adapter.on('error', errorListener);

      try {
        await adapter.startSession('cont-obs', 'First turn', { sessionMode: 'work' });
        const listener = mockSession.subscribe.mock.calls.at(-1)![0] as (event: unknown) => void;
        listener({ type: 'agent_start' });
        listener({ type: 'turn_start' });
        listener({
          type: 'message_end',
          message: {
            role: 'assistant',
            stopReason: 'stop',
            content: [{ type: 'text', text: 'First answer' }],
          },
        });
        listener({ type: 'agent_settled' });
        expect(agentResourceDiagnostics.hasPiTurn('cont-obs')).toBe(false);

        startSpy.mockClear();
        finishSpy.mockClear();
        logSpy.mockClear();

        // Reuse continuation turn -> settles cleanly
        await adapter.continueSession('cont-obs', 'Second turn');
        expect(startSpy).toHaveBeenCalledWith('cont-obs', 1, 1, { turnKind: 'continue' });
        expect(agentResourceDiagnostics.hasPiTurn('cont-obs')).toBe(true);
        listener({ type: 'agent_start' });
        listener({ type: 'turn_start' });
        listener({
          type: 'message_end',
          message: {
            role: 'assistant',
            stopReason: 'stop',
            content: [{ type: 'text', text: 'Second answer' }],
          },
        });
        listener({ type: 'agent_settled' });

        expect(finishSpy).toHaveBeenCalledWith('cont-obs', 1, 0, { failed: false });
        expect(agentResourceDiagnostics.hasPiTurn('cont-obs')).toBe(false);
        const logMessages = logSpy.mock.calls.map(call => String(call[0]));
        expect(
          logMessages.some(m => m.includes('continueSession: reusing active session cont-obs')),
        ).toBe(true);
        expect(
          logMessages.some(m =>
            m.includes('continueSession: dispatching prompt for session cont-obs'),
          ),
        ).toBe(true);
        expect(
          logMessages.some(m => m.includes('agent_start for cont-obs (continuation turn)')),
        ).toBe(true);
        expect(logMessages.some(m => m.includes('turn_start for cont-obs'))).toBe(true);
        expect(
          logMessages.some(m => m.includes('agent_settled for cont-obs (outcome=completed)')),
        ).toBe(true);

        // Reuse continuation turn -> settles with error (must still call finishPiTurn)
        finishSpy.mockClear();
        await adapter.continueSession('cont-obs', 'Third turn');
        listener({ type: 'agent_start' });
        listener({ type: 'turn_start' });
        listener({
          type: 'message_end',
          message: { role: 'assistant', stopReason: 'aborted', content: [] },
        });
        listener({ type: 'agent_settled' });
        expect(finishSpy).toHaveBeenCalledWith('cont-obs', 1, 0, {
          failed: true,
          reason: expect.any(String),
        });
        expect(agentResourceDiagnostics.hasPiTurn('cont-obs')).toBe(false);

        // Reuse continuation turn -> prompt rejects before agent_settled
        finishSpy.mockClear();
        mockSession.prompt.mockRejectedValueOnce(new Error('Dispatch failed'));
        await expect(adapter.continueSession('cont-obs', 'Fourth turn')).rejects.toThrow(
          'Dispatch failed',
        );
        expect(finishSpy).toHaveBeenCalledWith('cont-obs', 1, 0, {
          failed: true,
          reason: 'Dispatch failed',
        });
        expect(agentResourceDiagnostics.hasPiTurn('cont-obs')).toBe(false);
      } finally {
        startSpy.mockRestore();
        finishSpy.mockRestore();
        logSpy.mockRestore();
        warnSpy.mockRestore();
      }
    });
  });
});
