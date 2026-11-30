/**
 * Session launch for the Pi runtime adapter.
 *
 * Extracted from PiRuntimeAdapter.startSession: creates the Pi AgentSession
 * for a Cowork turn — resource state, model resolution, settings overrides,
 * custom tools, workbench run bookkeeping, event subscription, and dispatch
 * of the initial (history- and memory-augmented) prompt.
 */

import { observeWorkbench } from '../../workbenchTask/observe';

import { randomUUID } from 'crypto';

import { classifyCoworkError } from '../../../common/coworkError';
import { normalizeSingleExpertIds } from '../../../shared/cowork/sessionExperts';
import { CoworkSessionMode } from '../../../shared/cowork/constants';
import { assertCoworkSubmissionContent } from '../../../shared/cowork/submissionContent';
import {
  HarnessVersion,
  type HarnessActivationEvent,
  type HarnessModelProfileInput,
} from '../../../shared/harness';
import { ZhiyuanModelPoolWorkload } from '../../../shared/modelPool/constants';
import {
  WorkbenchApprovalMode,
  WorkbenchContractKind,
  WorkbenchRunTrigger,
} from '../../../shared/workbenchTask';
import { isLocalProviderName, ModelCapabilityStatus } from '../../../shared/providers';
import { agentResourceDiagnostics } from '../../agentResourceDiagnostics';
import type { CoworkMessage } from '../../coworkStore';
import { t } from '../../i18n';
import { captureMemoryPromptForE2e } from '../../memory/memoryPromptE2eCapture';
import { resolveProjectMemoryContextForPiPrompt } from '../../memory/piRuntimeProjectMemoryPrompt';
import { getPythonRuntimeService } from '../../pythonRuntime/host';
import type { PythonRuntimeService } from '../../pythonRuntime/service';
import { applyApplicationRuntimeEnv } from '../coworkUtil';
import {
  assertLlamaCppWorkModeContext,
  assertWorkModeContextWindow,
} from '../llamacppWorkModeContextGuard';
import { PiAgentEventType } from './piStreamConstants';
import { resolvePiSkillRoots } from './piSkillRoots';
import { PiThinkingLifecycle } from './piThinkingLifecycle';
import { PiStreamAccumulator } from './piStreamAccumulator';
import { createPiTranslatorState } from './piTranslate/piTranslateUiMessageChunk';
import { PiEventProjection } from './piEventProjection';
import { ToolActivityTracker } from './toolActivity';
import { collectImagePathReferences } from './piImageInputFallback';
import { DEFAULT_PI_LOCAL_MAX_TOKENS, resolvePiModel } from './piMagpiePiModel';
import { createPiSettingsManager, resolvePiSessionModel } from './piRuntimeSettingsOverrides';
import { resolveExpertPresetSkillDirs, resolveZhiyuanSkillDirs } from './piRuntimeSkillDirs';
import { createPiRuntimeResourceLoader } from './piRuntimeResourceLoader';
import { openPersistentPiSessionManager } from './piSessionStore';
import { buildPiSessionCustomTools } from './piRuntimeSessionCustomTools';
import {
  getPiModules,
  normalizeSkillIds,
  preparePiPrompt,
  sendPiPrompt,
  type ActivePiSession,
  type InitializingPiSession,
  type PiEvent,
  type PiResourceState,
} from './piRuntimeSessionState';
import type { PiRuntimeAdapterHost } from './piRuntimeAdapterHost';
import { ArtifactRecorder } from '../../artifactLedger/artifactRecorder';
import type { PiStartOptions } from './piRuntimeTypes';

// Pi's bash tool inherits the main-process environment. Initialize the
// application-managed runtime once so later session creation cannot duplicate
// PATH entries in process.env.
let hasAppliedApplicationRuntimeEnv = false;

export async function startPiRuntimeSession(
  host: PiRuntimeAdapterHost,
  sessionId: string,
  prompt: string,
  options: PiStartOptions = {},
): Promise<void> {
  assertCoworkSubmissionContent({ prompt, imageAttachments: options.imageAttachments });
  host.evictIdleSessions();
  const expertIds = normalizeSingleExpertIds(options.expertIds);

  if (host.activeSessions.has(sessionId) || host.initializingSessions.has(sessionId)) {
    host.stopActiveSession(sessionId, 'The session was replaced by a new run.');
  }

  const abortController = new AbortController();
  const initialization: InitializingPiSession = {
    abortController,
    generation: Symbol(sessionId),
  };
  host.initializingSessions.set(sessionId, initialization);
  const isCurrentInitialization = (): boolean =>
    host.initializingSessions.get(sessionId)?.generation === initialization.generation &&
    !abortController.signal.aborted;

  const pi = await getPiModules();
  if (!isCurrentInitialization()) return;

  // Emit user message to UI (unless the caller already did).
  // Must persist via store.addMessage() — the CoworkStore is the source of
  // truth for messages; emit alone delivers to the in-memory Redux state
  // but never writes to SQLite, causing the prompt to vanish on session switch.
  if (!options.skipInitialUserMessage) {
    const storedImages = host.persistImageAttachments(sessionId, options.imageAttachments);
    // The transcript shows what the user attached to this input, never the
    // session's execution set (which also carries the expert preset bundle).
    // A caller that passes nothing attaches nothing.
    const attachedSkillIds = options.attachedSkillIds;
    const userMsg: CoworkMessage = {
      id: randomUUID(),
      type: 'user',
      content: prompt,
      timestamp: Date.now(),
      metadata:
        attachedSkillIds?.length ||
        expertIds.length ||
        storedImages?.length ||
        options.fileAttachments?.length
          ? {
              ...(attachedSkillIds?.length ? { skillIds: attachedSkillIds } : {}),
              ...(expertIds.length
                ? {
                    experts: (
                      host.getStore()?.getSession(sessionId, 0, { includeArtifacts: false })
                        ?.experts ?? []
                    )
                      .filter(expert => expertIds.includes(expert.expertId))
                      .map(expert => ({
                        expertId: expert.expertId,
                        expertName: expert.expertName,
                        presetId: expert.packageId,
                      })),
                  }
                : {}),
              ...(storedImages?.length ? { imageAttachments: storedImages } : {}),
              ...(options.fileAttachments?.length
                ? { fileAttachments: options.fileAttachments }
                : {}),
            }
          : undefined,
    };
    const store = host.getStore();
    const persisted = store ? store.addMessage(sessionId, userMsg) : userMsg;
    host.emit('message', sessionId, persisted);
  }

  let workbenchRunId: string | null = null;
  let activeSession: ActivePiSession | null = null;

  try {
    const workspaceRoot = options.workspaceRoot || process.cwd();
    // Pi's built-in shell tools snapshot process.env when they execute. Give
    // that snapshot the same app-managed Node/npm, Python, and uv
    // PATH configuration used by direct Skill execution.
    if (!hasAppliedApplicationRuntimeEnv) {
      await applyApplicationRuntimeEnv(process.env as Record<string, string | undefined>);
      hasAppliedApplicationRuntimeEnv = true;
    }
    const sessionOptions: Record<string, unknown> = { cwd: workspaceRoot };
    // Pi's session manager keeps the structured transcript (tool calls,
    // results, images, thinking) in a per-Cowork-session JSONL. Rebuilds
    // Reopen any persisted Pi JSONL session file so Pi owns structured history.
    const piSessionStoreRoot = host.getPiSessionStoreRoot();
    const historyRestoreStartedAt = Date.now();
    let restoredNativeHistory = false;
    if (piSessionStoreRoot && pi.SessionManager?.create && pi.SessionManager?.open) {
      const persisted = openPersistentPiSessionManager(
        pi.SessionManager,
        piSessionStoreRoot,
        sessionId,
        workspaceRoot,
      );
      sessionOptions.sessionManager = persisted.manager;
      restoredNativeHistory = persisted.reusedFile;
    } else if (pi.SessionManager?.inMemory) {
      sessionOptions.sessionManager = pi.SessionManager.inMemory(workspaceRoot);
    }

    // System prompt — user config only. Skills are discovered and appended
    // by the resource loader (additionalSkillPaths), which renders them via
    // pi's formatSkillsForPrompt — no manual injection here to avoid
    // duplicating the skills section.
    const basePrompt = options.systemPrompt?.trim() || '';
    const expertStore = host.getStore();
    const expertSession =
      options.expertIds?.length && expertStore
        ? expertStore
            .getSession(sessionId, 0, { includeArtifacts: false })
            ?.experts?.find(e => options.expertIds!.includes(e.expertId))
        : null;
    // Experts bind skills as part of their definition; load them alongside
    // the caller's picks without changing sessions that have no expert.
    const effectiveSkillIds = expertSession?.skillIds?.length
      ? normalizeSkillIds([...(options.skillIds ?? []), ...expertSession.skillIds])
      : normalizeSkillIds(options.skillIds);
    const chatMode = options.sessionMode === CoworkSessionMode.Chat;
    const resourceState: PiResourceState = {
      systemPrompt: basePrompt,
      skillIds: effectiveSkillIds,
      maxOutputTokens: DEFAULT_PI_LOCAL_MAX_TOKENS,
      fileToolsEnabled: options.confirmationMode !== 'text',
      unattended: options.unattended === true,
      chatMode,
      expertSkillDirs: resolveExpertPresetSkillDirs(options.expertIds, agentId =>
        host.getStore()?.getAgent(agentId),
      ),
      skillRoots: {},
    };
    resourceState.skillRoots = resolvePiSkillRoots(
      resourceState.skillIds,
      resolveZhiyuanSkillDirs(),
      resourceState.expertSkillDirs,
    );

    const workflowKind = chatMode ? WorkbenchContractKind.Chat : WorkbenchContractKind.GenericWork;
    if (!chatMode) {
      workbenchRunId =
        observeWorkbench(
          sessionId,
          () =>
            host.getWorkbenchTaskService()?.beginRun({
              sessionId,
              goal: prompt,
              contract: { kind: workflowKind },
              trigger: WorkbenchRunTrigger.Message,
              preparedRunId: options._workbenchRunId,
              preparedTaskId: options._workbenchTaskId,
            }).run.id,
        ) ?? null;
    }

    // Pi's createAgentSession does not accept a systemPrompt option. Its
    // default resource loader supplies the Pi Coding Assistant identity,
    // so override that loader per session to keep expert contexts isolated.
    // Resolve model early — needed by both MCP proxy and subagent tool
    const resolvedModel = await resolvePiModel(pi, options.modelOverride, undefined, {
      conversationId: sessionId,
      workload:
        options.sessionMode === CoworkSessionMode.Chat
          ? ZhiyuanModelPoolWorkload.Chat
          : ZhiyuanModelPoolWorkload.Work,
    });
    if (!isCurrentInitialization()) return;
    const modelId =
      typeof resolvedModel.model.id === 'string'
        ? resolvedModel.model.id
        : options.modelOverride || 'unknown';
    if (options.sessionMode === CoworkSessionMode.Work) {
      assertLlamaCppWorkModeContext({
        providerName: resolvedModel.providerName,
        modelId,
      });
      assertWorkModeContextWindow({
        providerName: resolvedModel.providerName,
        modelId,
        contextWindow:
          typeof resolvedModel.model.contextWindow === 'number'
            ? resolvedModel.model.contextWindow
            : undefined,
      });
    }
    const reasoning = resolvedModel.model.reasoning;
    const harnessModelProfile: HarnessModelProfileInput = {
      provider: resolvedModel.providerName,
      model: modelId,
      reasoningProfile:
        typeof reasoning === 'string' ? reasoning : reasoning === true ? 'enabled' : 'default',
      workflowKind,
      harnessVersion: HarnessVersion,
    };
    observeWorkbench(sessionId, () => {
      const workbenchForContext = host.getWorkbenchTaskService();
      if (workbenchRunId && workbenchForContext) {
        workbenchForContext.updateRunContext(workbenchRunId, {
          model: harnessModelProfile.model,
          provider: harnessModelProfile.provider,
          reasoningProfile: harnessModelProfile.reasoningProfile,
          workspaceRoot,
          skillIds: resourceState.skillIds ?? [],
        });
        workbenchForContext.measurement?.recordModelProfile(workbenchRunId, harnessModelProfile);
      }
    });
    const recordActivation = (event: HarnessActivationEvent): void => {
      const currentRunId = host.activeSessions.get(sessionId)?.workbenchRunId ?? workbenchRunId;
      if (!currentRunId) return;
      observeWorkbench(sessionId, () => {
        host.getWorkbenchTaskService()?.measurement?.recordActivation(currentRunId, event);
      });
    };
    if (
      options.sessionMode === CoworkSessionMode.Work &&
      isLocalProviderName(resolvedModel.providerName) &&
      resolvedModel.capabilities?.toolCalling !== ModelCapabilityStatus.Supported
    ) {
      throw new Error(
        resolvedModel.capabilities?.toolCalling === ModelCapabilityStatus.Unsupported
          ? t('coworkLocalModelToolCallingUnsupported')
          : t('coworkLocalModelToolCallingUnknown'),
      );
    }
    resourceState.maxOutputTokens = resolvedModel.maxOutputTokens;
    const sessionModel = resolvePiSessionModel(resolvedModel.model, resourceState.chatMode);
    sessionOptions.model = sessionModel;
    if (options.thinkingLevel) {
      // Pi clamps the level to what the resolved model actually supports.
      sessionOptions.thinkingLevel = options.thinkingLevel;
    }
    if (resolvedModel.modelRuntime) {
      sessionOptions.modelRuntime = resolvedModel.modelRuntime;
    }

    console.debug(`[PiRuntime] loading isolated resources for session ${sessionId}`);
    const settingsManager = createPiSettingsManager(pi, workspaceRoot);
    const codemodeEnabled =
      options.codemode === true && !resourceState.chatMode && options.confirmationMode !== 'text';
    const expertMcpIds = Array.isArray(expertSession?.capabilityPolicy?.mcpIds)
      ? (expertSession.capabilityPolicy.mcpIds as string[])
      : [];
    const resourceLoader = await createPiRuntimeResourceLoader(
      host,
      pi,
      workspaceRoot,
      resourceState,
      {
        sessionId,
        getRunId: () => host.activeSessions.get(sessionId)?.workbenchRunId ?? workbenchRunId,
        settingsManager,
        getApprovalMode: () =>
          host.activeSessions.get(sessionId)?.approvalMode ??
          options.approvalMode ??
          WorkbenchApprovalMode.Ask,
        enableCodemode: codemodeEnabled,
        expertMcpIds,
      },
    );
    if (codemodeEnabled && settingsManager) {
      // "+codemode" adds the sandbox tool on top of the default tool set;
      // tool_search stays dormant until a deferred MCP server needs it.
      settingsManager.applyOverrides({ defaultTools: ['+codemode'] });
    }
    if (!isCurrentInitialization()) return;
    sessionOptions.resourceLoader = resourceLoader;
    if (settingsManager) {
      sessionOptions.settingsManager = settingsManager;
    }

    const { customTools } = buildPiSessionCustomTools(host, {
      pi,
      sessionId,
      options,
      resourceState,
      resolvedModel,
      workspaceRoot,
      workbenchRunId,
      expertIds,
      abortSignal: abortController.signal,
      recordActivation,
    });

    if (customTools.length > 0) {
      sessionOptions.customTools = customTools;
    }

    // Chat mode: disable all built-in tools for direct LLM access
    if (options.confirmationMode === 'text') {
      sessionOptions.noTools = 'all';
    } else {
      const readOnlyWorkspace = options.planMode === true || options.readOnlyWorkspace === true;
      const customToolNames = customTools.map(t => (t as { name: string }).name);
      if (readOnlyWorkspace) {
        sessionOptions.tools = ['read', 'grep', 'find', 'ls', ...customToolNames];
      } else {
        // Use +modifiers so platform defaultTools (powershell on Windows, bash on POSIX,
        // plus optional +codemode) stay intact rather than being replaced by a plain list.
        sessionOptions.tools = [
          '+grep',
          '+find',
          '+ls',
          ...customToolNames.map(name => `+${name}`),
        ];
        if (process.platform === 'win32') {
          // Ensure resumed transcripts never reactivate bash on Windows.
          sessionOptions.excludeTools = ['bash'];
        }
      }
    }

    const piSessionCreateStartedAt = Date.now();
    console.debug(`[PiRuntime] creating agent session for ${sessionId}`);
    const result = await pi.createAgentSession(sessionOptions);
    const session = result.session;
    if (restoredNativeHistory) {
      agentResourceDiagnostics.recordPiHistoryRestored(sessionId, {
        source: 'jsonl',
        messageCount: session.messages?.length,
        promptChars: prompt.length,
        restoreMs: Date.now() - historyRestoreStartedAt,
        contextWindow:
          typeof sessionModel.contextWindow === 'number' ? sessionModel.contextWindow : undefined,
        model: modelId,
      });
    }
    if (!resourceState.chatMode && typeof session.bindExtensions === 'function') {
      // Pi's builtin MCP extension connects servers on session_start; without
      // an explicit bind, SDK sessions never emit it.
      await session.bindExtensions({});
    }
    const piSessionCreatedAt = Date.now();
    if (!isCurrentInitialization()) {
      void session.abort();
      session.dispose?.();
      return;
    }

    const active: ActivePiSession = {
      sessionId,
      piSession: session,
      abortController,
      model: sessionModel,
      modelRuntime: resolvedModel.modelRuntime,
      modelRequestOptions: resolvedModel.requestOptions,
      codemodeEnabled,
      capabilities: {
        toolCalling: ModelCapabilityStatus.Unknown,
        imageInput: ModelCapabilityStatus.Unknown,
        videoInput: ModelCapabilityStatus.Unknown,
        audioInput: ModelCapabilityStatus.Unknown,
        documentInput: ModelCapabilityStatus.Unknown,
        reasoning: ModelCapabilityStatus.Unknown,
        ...resolvedModel.capabilities,
      },
      harnessModelProfile,
      requestedSystemPrompt: basePrompt,
      requestedModelOverride: options.modelOverride,
      requestedSkillIds: resourceState.skillIds,
      requestedExpertIds: expertIds,
      turnExperts: (
        host.getStore()?.getSession(sessionId, 0, { includeArtifacts: false })?.experts ?? []
      )
        .filter(expert => expertIds.includes(expert.expertId))
        .map(expert => ({
          expertId: expert.expertId,
          expertName: expert.expertName,
          presetId: expert.packageId,
        })),
      resourceState,
      assistantMessageId: null,
      thinkingMessageId: null,
      answerText: '',
      thinkingText: '',
      streamAccumulator: new PiStreamAccumulator(),
      piTranslatorState: createPiTranslatorState(),
      thinkingLifecycle: new PiThinkingLifecycle(),
      lastCompletedAnswerMessageId: null,
      lastCompletedAnswerText: '',
      summaryCheckpointGoal: prompt,
      requestStartedAt: null,
      firstVisibleTextAt: null,
      piSessionCreatedAt,
      agentStartedAt: null,
      startupLatencyRecorded: false,
      confirmationMode: options.confirmationMode || 'modal',
      unsubscribe: () => {},
      aborted: false,
      toolResultMessageIdByCallId: new Map(),
      toolStartedAtByCallId: new Map(),
      preparingToolCallIdByContentIndex: new Map(),
      toolActivityTracker: new ToolActivityTracker(),
      goalMode: options.goalMode === true,
      planMode: options.planMode === true,
      pendingSkillReload: false,
      pendingTurnMemoryContext: null,
      injectedProjectMemorySections: [],
      pendingError: null,
      errorSurfaced: false,
      retryNoticeEmitted: false,
      retryAttempts: 0,
      retryStreamReusePending: false,
      retryPriorAnswer: '',
      workbenchRunId,
      workspaceRoot,
      artifactRecorder: createArtifactRecorderForSession(
        host,
        sessionId,
        workspaceRoot,
        resourceState,
      ),
      settingsManager,
      approvalMode: options.approvalMode ?? WorkbenchApprovalMode.Ask,
      unattended: resourceState.unattended,
      isRunning: true,
      lastUsedAt: Date.now(),
      turnFailed: false,
      controlActionInFlight: false,
      mcpToolManifestGeneration: host.getMcpToolManifestGeneration(),
    };
    activeSession = active;

    // Session ownership stays on main; display transforms preserve SDK event order.
    active.eventProjection = new PiEventProjection<PiEvent>(
      [
        event => {
          if (event.type === PiAgentEventType.CompactionEnd && event.result) {
            host.memoryInjectionDedup.reset(sessionId);
            active.injectedProjectMemorySections = [];
          }
        },
        event => host.emit('executionEvent', sessionId, event),
        event => host.turnEvents.handlePiEvent(sessionId, active, event),
      ],
      abortController.signal,
      error => console.warn(`[PiRuntime] event projection failed in session ${sessionId}:`, error),
    );
    console.debug(
      `[PiRuntime] Pi session created for ${sessionId} in ${piSessionCreatedAt - piSessionCreateStartedAt}ms`,
    );

    // Subscribe to Pi events before sending the prompt
    active.unsubscribe = session.subscribe(event => {
      if (abortController.signal.aborted || host.activeSessions.get(sessionId) !== active) {
        return;
      }
      active.eventProjection?.push(event);
    });

    if (!isCurrentInitialization()) {
      active.unsubscribe();
      void session.abort();
      session.dispose?.();
      return;
    }
    host.activeSessions.set(sessionId, active);
    const projectMemoryService = host.getProjectMemoryService();
    if (projectMemoryService && typeof projectMemoryService.registerSession === 'function') {
      void projectMemoryService
        .registerSession(sessionId, active.workspaceRoot)
        .catch(error => console.warn('[SessionResume] registration failed:', error));
    }
    prewarmWorkspacePythonIfEligible(workspaceRoot, resourceState);
    agentResourceDiagnostics.startPiTurn(
      sessionId,
      host.activeSessions.size,
      [...host.activeSessions.values()].filter(session => session.isRunning).length,
    );
    host.initializingSessions.delete(sessionId);
    // A live Pi session replaces the lightweight IM retention marker.
    host.retainedSessionIds.delete(sessionId);

    // A fresh Pi transcript never contains an earlier memory block, so the
    // per-session dedup fingerprint must restart with it.
    host.memoryInjectionDedup.reset(sessionId);
    const projectMemoryContext = await resolveProjectMemoryContextForPiPrompt({
      chatMode: resourceState.chatMode,
      memoryInjectionDedup: host.memoryInjectionDedup,
      projectMemoryService: host.getProjectMemoryService(),
      workspaceRoot,
      sessionId,
      userPrompt: prompt,
      signal: abortController.signal,
    });
    if (host.activeSessions.get(sessionId) !== active || abortController.signal.aborted) return;
    active.pendingTurnMemoryContext = projectMemoryContext;
    captureMemoryPromptForE2e({
      sessionId,
      userPrompt: prompt,
      memoryContext: projectMemoryContext,
      initialPrompt: prompt,
    });

    // The user may stop the session while the execution-mode question is
    // open. Do not revive an aborted Pi turn when that question resolves.
    if (abortController.signal.aborted) return;

    console.debug(`[PiRuntime] dispatching initial prompt for session ${sessionId}`);
    const initialImagePrompt = preparePiPrompt(
      prompt,
      options.imageAttachments,
      host.recovery.imageInputVerdictForActive(active),
      host.getOcrCommandFor(),
      collectImagePathReferences(options.fileAttachments),
    );
    host.recovery.reportOmittedImages(sessionId, initialImagePrompt);
    await sendPiPrompt(session, initialImagePrompt, undefined);
  } catch (error) {
    // A stopped turn can immediately restart from the first queued follow-up.
    // Its eventual abort rejection must not delete that replacement session.
    if (activeSession && host.activeSessions.get(sessionId) === activeSession) {
      host.memoryInjectionDedup.reset(sessionId);
      host.activeSessions.delete(sessionId);
    }
    if (abortController.signal.aborted) {
      host.emit('sessionStopped', sessionId);
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    observeWorkbench(sessionId, () =>
      host.getWorkbenchTaskService()?.failRun(sessionId, { message }),
    );
    host.emit('error', sessionId, classifyCoworkError(message));
    throw error;
  } finally {
    if (host.initializingSessions.get(sessionId)?.generation === initialization.generation) {
      host.initializingSessions.delete(sessionId);
    }
  }
}

/** Recorder factory: artifact capture is active only for Work-mode sessions
 * with file tools enabled, a workspace root, and a host-provided ledger. */
function createArtifactRecorderForSession(
  host: PiRuntimeAdapterHost,
  sessionId: string,
  workspaceRoot: string,
  resourceState: PiResourceState,
): ArtifactRecorder | null {
  if (resourceState.chatMode || !resourceState.fileToolsEnabled) return null;
  if (!workspaceRoot) return null;
  const ledger = host.getArtifactLedger();
  if (!ledger) return null;
  return new ArtifactRecorder({ sessionId, workspaceRoot, ledger });
}

/** Fire-and-forget workspace Python venv pre-warm for real Work sessions so
 * cold venv creation overlaps with initial LLM thinking time. */
export function prewarmWorkspacePythonIfEligible(
  workspaceRoot: string,
  resourceState: Pick<PiResourceState, 'chatMode' | 'fileToolsEnabled'>,
  options?: {
    env?: NodeJS.ProcessEnv;
    getService?: () => Pick<PythonRuntimeService, 'prepare'> &
      Partial<Pick<PythonRuntimeService, 'hasPreinstalledRuntime'>>;
  },
): void {
  if (resourceState.chatMode || !resourceState.fileToolsEnabled || !workspaceRoot) return;
  const env = options?.env ?? process.env;
  if (env.VITEST || env.NODE_ENV === 'test') return;
  try {
    const service = (options?.getService ?? getPythonRuntimeService)();
    if (service.hasPreinstalledRuntime && !service.hasPreinstalledRuntime()) return;
    void service.prepare({ workspace: workspaceRoot }).catch(error => {
      console.debug(
        `[PiRuntime] background workspace Python pre-warm failed for ${workspaceRoot}:`,
        error,
      );
    });
  } catch (error) {
    console.debug(
      `[PiRuntime] background workspace Python pre-warm skipped for ${workspaceRoot}:`,
      error,
    );
  }
}
