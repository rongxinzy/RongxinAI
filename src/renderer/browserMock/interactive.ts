/**
 * Fixture-backed behavior layered on the generated IPC surface.
 * These methods are implemented, so they do not emit the "not implemented" warning.
 */
import {
  CoworkExecutionMode,
  CoworkSessionMode,
  CoworkSessionSource,
  CoworkSessionStatus,
} from '../../shared/cowork/constants';
import { CoworkRunPhase } from '../../shared/cowork/runState';
import {
  PiUiEventSequencer,
  PiUiEventType,
  type PiUiEventPayload,
} from '../../shared/cowork/piUiEvent';
import type {
  LlamaCppModel,
  LlamaCppModelInstallSnapshot,
  LlamaCppModelLaunchLogSession,
  LlamaCppModelPreferences,
  LlamaCppRunningModel,
  LlamaCppServiceConfig,
} from '../../shared/llamacpp';
import { LlamaCppModelLaunchLogSessionStatus } from '../../shared/llamacpp';
import { LOCAL_GPU_MAGPIE_PROVIDER_ID } from '../../shared/magpie/constants';
import {
  mockLocalInferenceBackends,
  mockLocalInferenceLocalModels,
  mockLocalInferenceLogContent,
  mockLocalInferenceLogSession,
  mockLocalInferenceMarketplaceModels,
  mockLocalInferenceNvidiaSmi,
  mockLocalInferencePreferences,
  mockLocalInferenceRunningModels,
  mockLocalInferenceRuntimeInstallSnapshot,
  mockLocalInferenceServiceConfig,
  mockLocalInferenceStatus,
  mockLocalInferenceSystemMemory,
  PREVIEW_LOCAL_MODELS_DIR,
} from './fixtures/localInference';
import {
  mockActivityRuns,
  mockAgents,
  mockCoworkConfig,
  mockMagpieCatalog,
  mockMagpieAgents,
  mockMagpiePreferences,
  mockMcpServers,
  mockScheduledTasks,
  mockSession,
  mockSessionSummaries,
  mockSkills,
  mockWorkspaces,
  type MockMcpServer,
  type MockSession,
} from './fixtures';

type MockSkill = (typeof mockSkills)[number];
import {
  mockMagpieRoutingEmpty,
  mockMagpieRoutingPopulated,
  mockMagpieUsageBudget,
  mockMagpieUsageQuotas,
  mockMagpieUsageRequests,
  mockMagpieUsageSummary,
} from './fixtures/magpieRoutingUsage';
import { mockMagpieProviders } from './fixtures/magpieProviders';
import { readPreviewMagpieUsage, PreviewMagpieUsage } from './previewQuery';
import type { BrowserMockRuntime } from './runtime';
import { createDesktopPetPreview } from './desktopPet';
import type { DeepPartial } from './scenarioTypes';
import {
  getStreamReplayTrace,
  installStreamReplayController,
  installStreamReplayLongTaskObserver,
  readPreviewScrollMutation,
  readPreviewStreamReplayInstant,
  readStreamReplayFixtureId,
  seedStreamReplaySession,
  seedStreamReplaySessionFullParse,
  shouldAutoStartStreamReplay,
} from './streamReplay';

type ElectronApi = Window['electron'];
type StartOptions = Parameters<ElectronApi['cowork']['startSession']>[0];
type ContinueOptions = Parameters<ElectronApi['cowork']['continueSession']>[0];
type ListOptions = Parameters<ElectronApi['cowork']['listSessions']>[0];

const PREVIEW_REPLY =
  'Browser preview reply is ready. This answer was streamed by the mock so the conversation can be reviewed without a model.';
const PREVIEW_ROOT = '/home/user/projects/preview';

interface PreviewEntry {
  mode: CoworkSessionMode;
  session: MockSession;
}

function cloneSession(id: string, mode: CoworkSessionMode): PreviewEntry | undefined {
  const session = mockSession(id);
  if (!session) return undefined;
  return {
    mode,
    session: { ...session, mode, messages: session.messages.map(message => ({ ...message })) },
  };
}

function sessionMode(options: object): CoworkSessionMode {
  if ('mode' in options && options.mode === CoworkSessionMode.Chat) return CoworkSessionMode.Chat;
  return CoworkSessionMode.Work;
}

export function createInteractiveOverrides(runtime: BrowserMockRuntime): DeepPartial<ElectronApi> {
  const streamReplayFixtureId = readStreamReplayFixtureId();
  const magpieUsagePreview = readPreviewMagpieUsage();
  let preferences = { ...mockMagpiePreferences };
  let routingState =
    magpieUsagePreview === PreviewMagpieUsage.Empty
      ? { ...mockMagpieRoutingEmpty }
      : { ...mockMagpieRoutingPopulated };
  const store = new Map<string, unknown>();
  const sessions = new Map<string, PreviewEntry>();
  if (!streamReplayFixtureId) {
    for (const summary of mockSessionSummaries) {
      const entry = cloneSession(summary.id, CoworkSessionMode.Work);
      if (entry) sessions.set(summary.id, entry);
    }
  }
  const chatNow = Date.UTC(2026, 9, 16, 6, 0, 0);
  if (!streamReplayFixtureId)
    sessions.set('session-chat-1', {
      mode: CoworkSessionMode.Chat,
      session: {
        id: 'session-chat-1',
        title: 'Draft a weekly update',
        status: CoworkSessionStatus.Completed,
        pinned: false,
        cwd: mockWorkspaces[0]?.path ?? PREVIEW_ROOT,
        systemPrompt: '',
        modelOverride: '',
        executionMode: CoworkExecutionMode.Auto,
        activeSkillIds: [],
        workspaceId: '',
        agentId: 'main',
        source: CoworkSessionSource.Manual,
        mode: CoworkSessionMode.Chat,
        messages: [
          {
            id: 'msg-chat-1',
            type: 'user',
            content: 'Draft a short weekly update for the calculator project.',
            timestamp: chatNow,
          },
          {
            id: 'msg-chat-2',
            type: 'assistant',
            content: 'This week the calculator gained keyboard input and a division-by-zero test.',
            timestamp: chatNow + 1000,
          },
        ],
        messagesOffset: 0,
        totalMessages: 2,
        createdAt: chatNow,
        updatedAt: chatNow + 1000,
      },
    });

  let liveCount = 0;
  let eventCount = 0;
  const sequencer = new PiUiEventSequencer(() => {
    eventCount += 1;
    return `preview-event-${eventCount}`;
  });
  let skills: MockSkill[] = mockSkills.map(skill => ({ ...skill }));
  const skillConfigs = new Map<string, Record<string, string>>();
  let servers: MockMcpServer[] = mockMcpServers.map(server => ({ ...server }));
  const tasks = mockScheduledTasks.map(task => ({ ...task }));

  const emitUi = (payload: PiUiEventPayload) => {
    runtime.emit('cowork.onStreamUiEvent', sequencer.next(payload));
  };

  let streamReplayController: ReturnType<typeof installStreamReplayController> | undefined;
  if (streamReplayFixtureId) {
    const trace = getStreamReplayTrace(streamReplayFixtureId);
    const instantBaseline = readPreviewStreamReplayInstant();
    const seeded = instantBaseline
      ? seedStreamReplaySessionFullParse(trace)
      : seedStreamReplaySession(trace);
    sessions.set(seeded.id, { mode: CoworkSessionMode.Work, session: seeded });
    if (!instantBaseline) {
      installStreamReplayLongTaskObserver();
      streamReplayController = installStreamReplayController({
        runtime,
        fixtureId: streamReplayFixtureId,
        emitRecorded: payload => {
          runtime.emit('cowork.onStreamUiEvent', payload);
        },
        getSession: () => sessions.get(seeded.id)?.session,
        setSession: session => {
          sessions.set(session.id, { mode: CoworkSessionMode.Work, session });
        },
      });
      void import('./previewScrollMutationDev').then(module => {
        module.installPreviewScrollMutation(readPreviewScrollMutation());
      });
      if (shouldAutoStartStreamReplay()) {
        setTimeout(() => streamReplayController?.begin(), 80);
      }
    }
  }

  const streamAssistant = (sessionId: string, user?: { id: string; content: string }) => {
    setTimeout(() => {
      if (user) {
        emitUi({
          type: PiUiEventType.Message,
          sessionId,
          message: { id: user.id, type: 'user', content: user.content, timestamp: Date.now() },
        });
      }
      emitUi({ type: PiUiEventType.Started, sessionId });
      const assistantId = `msg-assistant-${Date.now()}`;
      const assistant = {
        id: assistantId,
        type: 'assistant' as const,
        content: '',
        timestamp: Date.now(),
      };
      const entry = sessions.get(sessionId);
      if (entry) {
        entry.session = {
          ...entry.session,
          messages: [...entry.session.messages, assistant],
          totalMessages: entry.session.messages.length + 1,
          status: CoworkSessionStatus.Running,
        };
      }
      // Emit a copy. Redux freezes the object it stores, so the fixture must not mutate it later.
      emitUi({ type: PiUiEventType.Message, sessionId, message: { ...assistant } });
      // Mirror production streaming: one StreamPart per chunk
      // (text-start → text-delta… → text-end) plus a single final
      // MessageUpdate. **禁止**用逐段全文 MessageUpdate 模拟流式（S6）。
      const partId = 'preview-reply-text';
      const chunks = [
        PREVIEW_REPLY.slice(0, 28),
        PREVIEW_REPLY.slice(28, 70),
        PREVIEW_REPLY.slice(70),
      ];
      emitUi({
        type: PiUiEventType.StreamPart,
        sessionId,
        messageId: assistantId,
        chunk: { type: 'text-start', id: partId },
      });
      chunks.forEach((chunk, index) => {
        setTimeout(
          () => {
            emitUi({
              type: PiUiEventType.StreamPart,
              sessionId,
              messageId: assistantId,
              chunk: { type: 'text-delta', id: partId, delta: chunk },
            });
            if (index !== chunks.length - 1) return;
            emitUi({
              type: PiUiEventType.StreamPart,
              sessionId,
              messageId: assistantId,
              chunk: { type: 'text-end', id: partId },
            });
            const current = sessions.get(sessionId);
            if (current) {
              current.session = {
                ...current.session,
                messages: current.session.messages.map(item =>
                  item.id === assistantId ? { ...item, content: PREVIEW_REPLY } : item,
                ),
                status: CoworkSessionStatus.Completed,
                updatedAt: Date.now(),
              };
            }
            emitUi({
              type: PiUiEventType.MessageUpdate,
              sessionId,
              messageId: assistantId,
              content: PREVIEW_REPLY,
              metadata: { isStreaming: false, isFinal: true },
            });
            emitUi({ type: PiUiEventType.Completed, sessionId });
          },
          70 * (index + 1),
        );
      });
    }, 30);
  };

  const summaryOf = (session: MockSession) => ({
    id: session.id,
    title: session.title,
    status: session.status,
    pinned: session.pinned,
    ...(session.workspaceId ? { workspaceId: session.workspaceId } : {}),
    agentId: session.agentId,
    source: session.source,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  });

  const logSession: LlamaCppModelLaunchLogSession = {
    sessionId: 'preview-log',
    modelName: 'preview-model',
    fileName: 'preview.log',
    filePath: '/home/user/.zhiyuan/logs/preview.log',
    startedAt: '2026-10-16T07:00:00.000Z',
    updatedAt: '2026-10-16T07:00:01.000Z',
    status: LlamaCppModelLaunchLogSessionStatus.Succeeded,
    sequence: 1,
  };

  return {
    desktopPet: createDesktopPetPreview(runtime),
    store: {
      get: (key: string) => Promise.resolve(store.has(key) ? store.get(key) : null),
      set: (key: string, value: unknown) => {
        store.set(key, value);
        return Promise.resolve();
      },
      remove: (key: string) => {
        store.delete(key);
        return Promise.resolve();
      },
    },
    appInfo: {
      getVersion: () => Promise.resolve('0.0.0-preview'),
      isDev: () => Promise.resolve(true),
      isEnterprise: () => Promise.resolve(false),
      getSystemLocale: () => Promise.resolve('en-US'),
    },
    checkApiConfig: () => Promise.resolve({ hasConfig: true, config: null }),
    getRecentCwds: () => Promise.resolve(mockWorkspaces.map(workspace => workspace.path)),
    window: {
      minimize: () => undefined,
      toggleMaximize: () => undefined,
      close: () => undefined,
      showSystemMenu: () => undefined,
      isMaximized: () => Promise.resolve(false),
    },
    log: { fromRenderer: () => undefined },
    networkStatus: { send: () => undefined },
    autoLaunch: { get: () => Promise.resolve({ enabled: false }) },
    preventSleep: { get: () => Promise.resolve({ enabled: false }) },
    enterprise: {
      getConfig: () => Promise.resolve(null),
      renderer: {
        sessionGateEntrypoint: () => Promise.resolve(null),
        settingsPages: () => Promise.resolve([]),
      },
    },
    activity: { list: () => Promise.resolve({ success: true, runs: mockActivityRuns }) },
    agents: {
      list: () => Promise.resolve(mockAgents),
      get: (id: string) => Promise.resolve(mockAgents.find(agent => agent.id === id) ?? null),
    },
    magpie: {
      catalog: () => Promise.resolve(mockMagpieCatalog),
      selectDefault: () => Promise.resolve(mockMagpieCatalog),
      status: () => Promise.resolve(mockMagpieCatalog.status),
      agents: () => Promise.resolve(mockMagpieAgents),
      providers: () => Promise.resolve(mockMagpieProviders),
      preferences: () => Promise.resolve(preferences),
      updatePreferences: patch => {
        preferences = { ...preferences, ...patch };
        if (patch.proxy !== undefined) {
          preferences.proxyNow = patch.proxy;
          preferences.proxySource = patch.proxy ? 'settings' : 'none';
        }
        return Promise.resolve(preferences);
      },
      routingGroups: () => {
        if (magpieUsagePreview === PreviewMagpieUsage.Error) {
          return Promise.reject(new Error('Preview routing data unavailable'));
        }
        return Promise.resolve(routingState);
      },
      saveRoutingGroup: input => {
        if (magpieUsagePreview === PreviewMagpieUsage.Error) {
          return Promise.reject(new Error('Preview routing save failed'));
        }
        routingState = {
          ...routingState,
          groups: [
            ...routingState.groups.filter(group => group.id !== input.id),
            {
              id: input.id,
              name: input.name,
              members: input.members,
              routing: input.routing,
              off: input.off,
              ready: true,
              memberInfo: input.members.map(member => ({ id: member, ready: true })),
            },
          ],
        };
        return Promise.resolve(routingState);
      },
      deleteRoutingGroup: id => {
        routingState = {
          ...routingState,
          groups: routingState.groups.filter(group => group.id !== id),
        };
        return Promise.resolve(routingState);
      },
      arrangeRoutingGroups: order => {
        const byId = new Map(routingState.groups.map(group => [group.id, group]));
        routingState = {
          ...routingState,
          groups: order.flatMap(groupId => {
            const group = byId.get(groupId);
            return group ? [group] : [];
          }),
        };
        return Promise.resolve(routingState);
      },
      usageSummary: () => {
        if (magpieUsagePreview === PreviewMagpieUsage.Error) {
          return Promise.reject(new Error('Preview usage summary failed'));
        }
        if (magpieUsagePreview === PreviewMagpieUsage.Empty) {
          return Promise.resolve({
            ...mockMagpieUsageSummary,
            calls: 0,
            errors: 0,
            input: 0,
            output: 0,
            cost: 0,
            unpriced: 0,
          });
        }
        return Promise.resolve(mockMagpieUsageSummary);
      },
      usageRequests: (_period, offset = 0, limit = 25) => {
        if (magpieUsagePreview === PreviewMagpieUsage.Error) {
          return Promise.reject(new Error('Preview call log failed'));
        }
        if (magpieUsagePreview === PreviewMagpieUsage.Empty) {
          return Promise.resolve({ ...mockMagpieUsageRequests, rows: [], total: 0 });
        }
        const safeOffset = Math.max(0, offset);
        const safeLimit = Math.max(1, limit);
        const rows = mockMagpieUsageRequests.rows.slice(safeOffset, safeOffset + safeLimit);
        return Promise.resolve({
          ...mockMagpieUsageRequests,
          offset: safeOffset,
          rows,
        });
      },
      usageQuotas: () => {
        if (magpieUsagePreview === PreviewMagpieUsage.Error) {
          return Promise.reject(new Error('Preview quota read failed'));
        }
        if (magpieUsagePreview === PreviewMagpieUsage.Empty) {
          return Promise.resolve([]);
        }
        return Promise.resolve(mockMagpieUsageQuotas);
      },
      usageBudget: () => Promise.resolve(mockMagpieUsageBudget),
    },
    llamacpp: {
      status: () =>
        Promise.resolve({
          status: 'running' as const,
          version: 'preview',
          managedByApp: true,
          checkedAt: '2026-10-16T07:00:00.000Z',
        }),
      listLocalModels: () => Promise.resolve([]),
      listRunningModels: () => Promise.resolve([]),
      getModelInstallSnapshot: () => Promise.resolve({ active: false }),
      modelsDir: () => Promise.resolve('/home/user/.zhiyuan/models'),
      readModelLaunchLogFile: () =>
        Promise.resolve({
          success: true,
          session: logSession,
          content: 'preview model server listening\n',
          startOffset: 0,
          nextOffset: 32,
        }),
    },
    skills: {
      list: () => Promise.resolve({ success: true, skills }),
      getConfig: (id: string) =>
        Promise.resolve({ success: true, config: skillConfigs.get(id) ?? {} }),
      setConfig: (id: string, config: Record<string, string>) => {
        skillConfigs.set(id, config);
        return Promise.resolve({ success: true });
      },
      setEnabled: ({ id, enabled }: { id: string; enabled: boolean }) => {
        skills = skills.map(skill => (skill.id === id ? { ...skill, enabled } : skill));
        return Promise.resolve({ success: true, skills });
      },
      setEnabledBatch: ({ ids, enabled }: { ids: string[]; enabled: boolean }) => {
        const selected = new Set(ids);
        skills = skills.map(skill => (selected.has(skill.id) ? { ...skill, enabled } : skill));
        return Promise.resolve({ success: true, skills });
      },
      setPinned: ({ id, pinned }: { id: string; pinned: boolean }) => {
        skills = skills.map(skill => (skill.id === id ? { ...skill, pinned } : skill));
        return Promise.resolve({ success: true, skills });
      },
      delete: (id: string) => {
        skills = skills.filter(skill => skill.id !== id);
        return Promise.resolve({ success: true, skills });
      },
      download: () => Promise.resolve({ success: true, skills }),
      getContent: (skillId: string) =>
        Promise.resolve({
          success: true,
          content: `# ${skills.find(skill => skill.id === skillId)?.name ?? skillId}\n\nPreview skill instructions.`,
        }),
    },
    mcp: {
      list: () => Promise.resolve({ success: true, servers }),
      setEnabled: ({ id, enabled }: { id: string; enabled: boolean }) => {
        servers = servers.map(server => (server.id === id ? { ...server, enabled } : server));
        return Promise.resolve({ success: true, servers });
      },
      delete: (id: string) => {
        servers = servers.filter(server => server.id !== id);
        return Promise.resolve({ success: true, servers });
      },
      testConnection: () => Promise.resolve({ success: true, toolCount: 2 }),
    },
    scheduledTasks: {
      list: () => Promise.resolve({ success: true, tasks }),
    },
    dialog: {
      selectDirectory: () => Promise.resolve({ success: true, path: PREVIEW_ROOT }),
      selectFiles: () => Promise.resolve({ success: true, paths: [`${PREVIEW_ROOT}/notes.md`] }),
    },
    shell: {
      // 浏览器预览无真实文件系统；本地路径一律按「未解析」处理，渲染为普通文本。
      resolveLocalPath: () => Promise.resolve({ path: null }),
    },
    project: {
      getDefaultBaseDir: () => Promise.resolve({ success: true, path: '/home/user/projects' }),
    },
    cowork: {
      getConfig: () => Promise.resolve({ success: true, config: mockCoworkConfig }),
      setConfig: () => Promise.resolve({ success: true }),
      listWorkspaces: () => Promise.resolve({ success: true, workspaces: mockWorkspaces }),
      listSessions: (options?: ListOptions) => {
        const matched = [...sessions.values()].filter(entry => {
          if (options?.mode && entry.mode !== options.mode) return false;
          if (options?.workspaceId && entry.session.workspaceId !== options.workspaceId)
            return false;
          if (options?.agentId && entry.session.agentId !== options.agentId) return false;
          if (options?.sources && !options.sources.includes(entry.session.source)) return false;
          return true;
        });
        const offset = options?.offset ?? 0;
        const limit = options?.limit ?? matched.length;
        const page = matched.slice(offset, offset + limit);
        return Promise.resolve({
          success: true,
          sessions: page.map(entry => summaryOf(entry.session)),
          hasMore: offset + limit < matched.length,
        });
      },
      getSession: (sessionId: string) => {
        const entry = sessions.get(sessionId);
        return Promise.resolve(
          entry
            ? { success: true, session: entry.session }
            : { success: false, error: 'Session not found' },
        );
      },
      getSessionMessages: ({ sessionId }: { sessionId: string }) => {
        const messages = sessions.get(sessionId)?.session.messages ?? [];
        return Promise.resolve({ success: true, messages, offset: 0, total: messages.length });
      },
      getRunSnapshot: (sessionId: string) => {
        const entry = sessions.get(sessionId);
        const running = entry?.session.status === CoworkSessionStatus.Running;
        const now = Date.now();
        return Promise.resolve({
          success: true,
          running,
          snapshot:
            running && entry
              ? {
                  sessionId,
                  runId: `run-${sessionId}`,
                  sequence: 1,
                  phase: CoworkRunPhase.Writing,
                  running: true,
                  startedAt: entry.session.updatedAt,
                  confirmedAt: entry.session.updatedAt,
                  lastProgressAt: now,
                }
              : null,
        });
      },
      getRuntimeSnapshots: () => Promise.resolve([]),
      requestStreamResync: (sessionId: string, resyncId?: string) => {
        if (streamReplayController) {
          return Promise.resolve(false);
        }
        emitUi({
          type: PiUiEventType.ResyncDone,
          sessionId,
          resyncId: resyncId ?? `mock-resync-${Date.now()}`,
        });
        return Promise.resolve(true);
      },
      listPendingMessages: () => Promise.resolve({ success: true, items: [] }),
      startSession: (options: StartOptions) => {
        liveCount += 1;
        const now = Date.now();
        const id = `session-live-${liveCount}`;
        const mode = sessionMode(options);
        const user = {
          id: `msg-user-${now}`,
          type: 'user' as const,
          content: options.prompt,
          timestamp: now,
        };
        const session: MockSession = {
          id,
          title: options.title?.trim() || options.prompt.slice(0, 80) || 'Preview',
          status: CoworkSessionStatus.Running,
          pinned: false,
          cwd: options.cwd || PREVIEW_ROOT,
          systemPrompt: options.systemPrompt ?? '',
          modelOverride: '',
          executionMode: CoworkExecutionMode.Auto,
          activeSkillIds: options.activeSkillIds ?? [],
          workspaceId: options.workspaceId ?? '',
          agentId: options.agentId ?? 'main',
          source: CoworkSessionSource.Manual,
          mode,
          messages: [user],
          messagesOffset: 0,
          totalMessages: 1,
          createdAt: now,
          updatedAt: now,
        };
        sessions.set(id, { mode, session });
        streamAssistant(id);
        return Promise.resolve({ success: true, session });
      },
      continueSession: (options: ContinueOptions) => {
        const entry = sessions.get(options.sessionId);
        if (!entry) return Promise.resolve({ success: false, error: 'Session not found' });
        const target = options.replaceMessageId
          ? entry.session.messages.findIndex(
              message => message.id === options.replaceMessageId && message.type === 'user',
            )
          : -1;
        if (
          options.replaceMessageId &&
          (target < 0 ||
            entry.session.status === CoworkSessionStatus.Running ||
            entry.session.remoteManaged)
        ) {
          return Promise.resolve({ success: false });
        }
        const now = Date.now();
        const user = {
          id: `msg-user-${now}`,
          content: options.prompt,
          type: 'user' as const,
          timestamp: now,
        };
        const prefix =
          target < 0 ? entry.session.messages : entry.session.messages.slice(0, target);
        const removedMessageIds =
          target < 0 ? [] : entry.session.messages.slice(target).map(message => message.id);
        const session = {
          ...entry.session,
          messages: [...prefix, user],
          status: CoworkSessionStatus.Running,
          updatedAt: now,
        };
        session.totalMessages = session.messages.length;
        entry.session = session;
        streamAssistant(options.sessionId, user);
        return Promise.resolve({
          success: true,
          session,
          ...(target >= 0
            ? {
                replacement: {
                  removedMessageIds,
                  message: user,
                  totalMessages: session.totalMessages,
                },
              }
            : {}),
        });
      },
      stopSession: (sessionId: string) => {
        const entry = sessions.get(sessionId);
        if (entry) entry.session.status = CoworkSessionStatus.Idle;
        emitUi({ type: PiUiEventType.Stopped, sessionId });
        return Promise.resolve({ success: true });
      },
    },
  };
}

export function createLocalInferenceScenarioOverrides(
  runtime: BrowserMockRuntime,
): DeepPartial<ElectronApi> {
  let localModels: LlamaCppModel[] = mockLocalInferenceLocalModels.map(model => ({ ...model }));
  let runningModels: LlamaCppRunningModel[] = mockLocalInferenceRunningModels.map(model => ({
    ...model,
  }));
  let modelPreferences: LlamaCppModelPreferences = { ...mockLocalInferencePreferences };
  let serviceConfig: LlamaCppServiceConfig = { ...mockLocalInferenceServiceConfig };
  let lanToken = 'zy-lan-preview-8f4e2a19c7b0';
  let lanTokenCounter = 0;
  let modelInstallSnapshot: LlamaCppModelInstallSnapshot = { active: false };

  return {
    hardware: {
      nvidiaSmi: () => Promise.resolve(mockLocalInferenceNvidiaSmi),
      systemMemory: () => Promise.resolve(mockLocalInferenceSystemMemory),
    },
    magpie: {
      catalog: () =>
        Promise.resolve({
          ...mockMagpieCatalog,
          models: [
            ...mockMagpieCatalog.models,
            {
              id: `${LOCAL_GPU_MAGPIE_PROVIDER_ID}/Qwen4-35B-A3B-Q4_K_M`,
              display_name: 'Qwen4-35B-A3B-Q4_K_M',
              owned_by: LOCAL_GPU_MAGPIE_PROVIDER_ID,
              provider_name: 'Local GPU',
              context_length: 65536,
              capabilities: { reasoning: true, tool_use: true, vision: false },
            },
          ],
        }),
    },
    llamacpp: {
      status: () => Promise.resolve(mockLocalInferenceStatus),
      getRuntimeInstallSnapshot: () => Promise.resolve(mockLocalInferenceRuntimeInstallSnapshot),
      listBackends: () =>
        Promise.resolve({
          success: true,
          backends: mockLocalInferenceBackends,
          selection: {
            version: 'b12977',
            backend: 'cuda-12',
            versionBackend: 'b12977-cuda-12',
          },
          recommended: {
            version: 'b12977',
            backend: 'cuda-12',
            versionBackend: 'b12977-cuda-12',
          },
        }),
      listLocalModels: () => Promise.resolve(localModels),
      listRunningModels: () => Promise.resolve(runningModels),
      modelsDir: () => Promise.resolve(serviceConfig.modelsDir ?? PREVIEW_LOCAL_MODELS_DIR),
      setModelsDir: (dir: string) => {
        serviceConfig = { ...serviceConfig, modelsDir: dir };
        return Promise.resolve(dir);
      },
      getServiceConfig: () => Promise.resolve(serviceConfig),
      setServiceConfig: patch => {
        serviceConfig = { ...serviceConfig, ...(patch as Partial<LlamaCppServiceConfig>) };
        return Promise.resolve(serviceConfig);
      },
      getGatewayLanToken: () => Promise.resolve({ token: lanToken }),
      regenerateGatewayLanToken: () => {
        lanTokenCounter += 1;
        lanToken = `zy-lan-preview-rotated-${lanTokenCounter}`;
        return Promise.resolve({ token: lanToken, lanAccessSynced: true });
      },
      getModelPreferences: () => Promise.resolve(modelPreferences),
      setModelPreference: input => {
        modelPreferences = {
          ...modelPreferences,
          [input.modelName]: {
            ...modelPreferences[input.modelName],
            ...(input.preference as LlamaCppModelPreferences[string]),
          },
        };
        return Promise.resolve(modelPreferences);
      },
      loadModel: input => {
        const matched = localModels.find(model => model.name === input.model);
        if (matched && !runningModels.some(model => model.name === matched.name)) {
          const ctx = input.options?.ctxSize ?? matched.trained_context_length ?? 32768;
          runningModels = [
            ...runningModels,
            { ...matched, status: 'loaded', context_length: ctx, size_vram: matched.size },
          ];
        }
        return Promise.resolve({ success: true as const, runningModels });
      },
      unloadModel: modelName => {
        runningModels = runningModels.filter(model => model.name !== modelName);
        return Promise.resolve({ success: true as const, runningModels, confirmed: true });
      },
      deleteModel: modelName => {
        localModels = localModels.filter(model => model.name !== modelName);
        runningModels = runningModels.filter(model => model.name !== modelName);
        return Promise.resolve({ success: true, deleted: true, removedModelName: modelName });
      },
      getLatestModelLaunchLogSession: input =>
        Promise.resolve({
          ...mockLocalInferenceLogSession,
          modelName: input?.modelName ?? mockLocalInferenceLogSession.modelName,
        }),
      readModelLaunchLogFile: () =>
        Promise.resolve({
          success: true,
          session: mockLocalInferenceLogSession,
          content: mockLocalInferenceLogContent,
          startOffset: 0,
          nextOffset: mockLocalInferenceLogContent.length,
        }),
      getModelInstallSnapshot: () => Promise.resolve(modelInstallSnapshot),
      installModel: input => {
        const total = input.fileSizeBytes ?? Math.round(9.1 * 1024 ** 3);
        const completed = Math.round(total * 0.46);
        const now = Date.now();
        modelInstallSnapshot = {
          active: true,
          modelName: input.displayName ?? input.modelId,
          displayName: input.displayName ?? input.modelId,
          repoId: input.modelId,
          ...(input.filePath ? { filePath: input.filePath } : {}),
          sizeBytes: total,
          phase: 'starting',
          progress: {
            phase: 'starting',
            modelId: input.modelId,
            modelName: input.displayName ?? input.modelId,
          },
          startedAt: now,
          updatedAt: now,
        };
        setTimeout(() => {
          const progress = {
            phase: 'downloading-progress' as const,
            modelId: input.modelId,
            modelName: input.displayName ?? input.modelId,
            percent: 46,
            completed,
            total,
            speed: Math.round(142 * 1024 * 1024),
            targetPath: `${PREVIEW_LOCAL_MODELS_DIR}/${input.filePath ?? 'model.gguf'}`,
          };
          modelInstallSnapshot = {
            ...modelInstallSnapshot,
            active: true,
            phase: progress.phase,
            progress,
            updatedAt: Date.now(),
          };
          runtime.emit('llamacpp.onInstallProgress', progress);
        }, 40);
        return new Promise(resolve => {
          setTimeout(() => resolve({ success: true, cancelled: false }), 60_000);
        });
      },
      cancelInstall: modelId => {
        const cancelledProgress = {
          phase: 'cancelled' as const,
          modelId,
          modelName: modelId,
        };
        modelInstallSnapshot = {
          ...modelInstallSnapshot,
          active: false,
          phase: 'cancelled',
          progress: cancelledProgress,
          updatedAt: Date.now(),
        };
        runtime.emit('llamacpp.onInstallProgress', cancelledProgress);
        return Promise.resolve({ success: true as const, cancelled: true });
      },
    },
    marketplace: {
      search: request => {
        const query = request?.params?.query?.trim().toLowerCase() ?? '';
        const task = request?.params?.task ?? 'all';
        const filtered = mockLocalInferenceMarketplaceModels.filter(model => {
          if (task !== 'all') {
            const caps = model.capabilities ?? [model.capability];
            if (!caps.includes(task)) return false;
          }
          if (!query) return true;
          const haystack =
            `${model.name} ${model.repoId} ${model.description} ${model.tags.join(' ')}`.toLowerCase();
          return haystack.includes(query);
        });
        return Promise.resolve({
          models: filtered,
          totalCount: filtered.length,
          hasMore: false,
          source: 'curated' as const,
        });
      },
      cancelSearch: () => Promise.resolve({ cancelled: false }),
    },
  };
}
