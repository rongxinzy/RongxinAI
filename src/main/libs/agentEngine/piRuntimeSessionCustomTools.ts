/**
 * Custom tool composition for a new Pi session.
 *
 * Extracted from PiRuntimeAdapter.startSession: assembles the per-session
 * custom tool set (web search, plan, elicitations, memory, history, scheduled
 * tasks, document/python/artifact tools, MCP gateway, skill runtime tools,
 * and cancellable subagents). Pi owns execution and completion.
 */

import type { ToolDefinition } from '@earendil-works/pi-coding-agent';

import { CoworkSessionExpertSource } from '../../../shared/cowork/sessionExperts';
import { CoworkSessionMode } from '../../../shared/cowork/constants';
import { CoworkToolActivityPhase } from '../../../shared/cowork/toolActivity';
import { type HarnessActivationEvent } from '../../../shared/harness';
import { WorkbenchApprovalMode } from '../../../shared/workbenchTask';
import { toToolActivityInput } from './toolActivity';
import { buildPiConversationHistoryTool } from '../../conversationHistory/piTool';
import type { BundledPresetMember } from '../../presetExpertSnapshot';
import { buildPiProjectMemoryTool } from '../../memory/piMemoryTool';
import { getPythonRuntimeService } from '../../pythonRuntime/host';
import { createPiAskUserQuestionTool } from './piAskUserQuestion';
import { buildPiArtifactStageTool } from './piArtifactStageTool';
import { createPiCodingElicitationTool } from './piCodingElicitation';
import { createPiPlanTool } from './piPlanTool';
import { buildPiSubagentTool } from './piSubagentTool';
import { buildPiSkillScriptTool } from './piSkillScriptTool';
import { buildPiSkillDiscoveryTools } from './piSkillDiscoveryTools';
import { buildPiCadViewerTool } from './piCadViewerTool';
import { buildPiSkillRuntimeCapabilitiesTool } from './piSkillRuntimeCapabilitiesTool';
import { buildPiDocumentReaderTool } from './piDocumentReaderTool';
import { buildPiArtifactReportTool } from '../../artifactLedger/piArtifactReportTool';
import { buildSessionSummaryTool } from '../../sessionSummary/tool';
import { HarnessActivationType } from '../../../shared/harness/constants';
import { buildPiPythonTools } from './piPythonTools';
import { buildPiScheduledTaskTool } from './piScheduledTaskTool';
import { buildGuardedPiShellTool } from './piShellToolTimeout';
import { shouldExposeAskUserQuestionTool } from './piUnattendedPolicy';
import { buildPiWebSearchTool } from './piWebSearchTool';
import { createPiRuntimeResourceLoader } from './piRuntimeResourceLoader';
import type { PiModules, PiResolvedModel, PiResourceState } from './piRuntimeSessionState';
import type { PiRuntimeAdapterHost } from './piRuntimeAdapterHost';
import type { PiStartOptions } from './piRuntimeTypes';

interface PiSessionCustomToolsParams {
  pi: PiModules;
  sessionId: string;
  options: PiStartOptions;
  resourceState: PiResourceState;
  resolvedModel: PiResolvedModel;
  workspaceRoot: string;
  shellPath?: string;
  workbenchRunId: string | null;
  expertIds: string[];
  abortSignal: AbortSignal;
  recordActivation: (event: HarnessActivationEvent) => void;
}

export async function buildPiSessionCustomTools(
  host: PiRuntimeAdapterHost,
  params: PiSessionCustomToolsParams,
): Promise<{
  customTools: ToolDefinition[];
}> {
  const {
    pi,
    sessionId,
    options,
    resourceState,
    resolvedModel,
    workspaceRoot,
    workbenchRunId,
    expertIds,
    abortSignal,
    recordActivation,
  } = params;
  // Build custom tools for this Pi session.
  // Each call creates a distinct tool instance so sequential execution mode cannot block another session.
  const customTools: (ToolDefinition | any)[] = [];
  customTools.push(buildPiWebSearchTool());

  if (options.planTool === true || options.planMode === true) {
    // The plan tool never touches the workspace: it publishes the structured
    // plan the coding lane renders. It stays registered for the session so a
    // plan turn can reuse a live transcript instead of rebuilding the session.
    customTools.push(createPiPlanTool(entries => host.emit('plan', sessionId, { entries })));
  }

  if (options.codingElicitation === true) {
    // Coding-only free-text pause point: the agent asks, the lane waits.
    customTools.push(
      createPiCodingElicitationTool((toolCallId, input, signal) =>
        host.recovery.requestCodingElicitation(sessionId, toolCallId, input, signal),
      ),
    );
  }

  if (shouldExposeAskUserQuestionTool(resourceState.unattended)) {
    customTools.push(
      createPiAskUserQuestionTool((toolCallId, input, signal) =>
        host.recovery.requestAskUserQuestion(sessionId, toolCallId, input, signal),
      ),
    );
  }
  if (!resourceState.chatMode)
    customTools.push(
      buildSessionSummaryTool({
        getProjectMemoryService: () => {
          const service = host.getProjectMemoryService();
          if (!service) throw new Error('Project memory service is unavailable.');
          return service;
        },
        sessionId,
        workingDirectory: workspaceRoot,
        runId: workbenchRunId,
        getExecutionIdentity: toolCallId => {
          const active = host.activeSessions.get(sessionId);
          return {
            runId: active?.workbenchRunId ?? workbenchRunId,
            turnId: active?.assistantMessageId ?? toolCallId,
          };
        },
        onOutcome: (outcome, reason) => {
          const active = host.activeSessions.get(sessionId);
          if (!active) return;
          if (outcome === 'written') active.summaryCheckpointWritten = true;
          if (outcome === 'skipped') active.summaryCheckpointSkipped = reason ?? true;
          active.summaryCheckpointWorkVersion = active.artifactRecorder?.recordedWorkVersion() ?? 0;
          recordActivation({
            activation:
              outcome === 'written'
                ? HarnessActivationType.SummaryWritten
                : HarnessActivationType.SummarySkipped,
            mechanism: 'session_checkpoint',
            ...(reason ? { evidence: { reason } } : {}),
          });
        },
      }),
    );
  const projectMemoryService = host.getProjectMemoryService();
  if (!resourceState.chatMode && projectMemoryService) {
    customTools.push(
      buildPiProjectMemoryTool({
        service: projectMemoryService,
        sessionId,
        workingDirectory: workspaceRoot,
        getMessages: () => host.getStore()?.getSession(sessionId, 32)?.messages ?? [],
        complete: async messages => {
          const complete = host.getSessionMemoryCompletion(sessionId);
          if (!complete) throw new Error('The session model is unavailable for memory extraction.');
          return await complete(messages);
        },
      }),
    );
  }
  const conversationHistoryService = host.getConversationHistoryService();
  if (!resourceState.chatMode && conversationHistoryService) {
    customTools.push(
      buildPiConversationHistoryTool({
        service: conversationHistoryService,
        workingDirectory: workspaceRoot,
        sessionId,
      }),
    );
  }
  const scheduledTaskService = host.getScheduledTaskService();
  if (scheduledTaskService && options.sessionMode === CoworkSessionMode.Work) {
    customTools.push(
      buildPiScheduledTaskTool({
        service: scheduledTaskService,
        workspaceId:
          host.getStore()?.getSession(sessionId, 0, { includeArtifacts: false })?.workspaceId ??
          null,
        sessionKey: sessionId,
        getDefaultDelivery: () => host.getScheduledTaskDeliveryForSession?.(sessionId) ?? null,
      }),
    );
  }
  if (!resourceState.chatMode && resourceState.fileToolsEnabled) {
    const artifactLedger = host.getArtifactLedger?.() ?? null;
    if (artifactLedger && workspaceRoot) {
      customTools.push(
        buildPiArtifactStageTool({
          sessionId,
          workspaceRoot,
          ledger: artifactLedger,
          getExecutionIdentity: toolCallId => {
            const active = host.activeSessions.get(sessionId);
            return {
              messageId: active?.assistantMessageId ?? toolCallId,
              runId: active?.workbenchRunId ?? workbenchRunId,
            };
          },
          onDeclaredWork: filePath => {
            host.activeSessions.get(sessionId)?.artifactRecorder?.recordDeclaredWork(filePath);
          },
        }),
      );
    }
    if (!options.planMode && !options.readOnlyWorkspace) {
      customTools.push(
        buildPiArtifactReportTool({
          getRecorder: () => host.activeSessions.get(sessionId)?.artifactRecorder ?? null,
          getMessageId: toolCallId =>
            host.activeSessions.get(sessionId)?.assistantMessageId ?? toolCallId,
        }),
      );
    }
    customTools.push(buildPiDocumentReaderTool({ workspaceRoot }));
    customTools.push(
      ...buildPiPythonTools({
        service: getPythonRuntimeService(),
        workspace: workspaceRoot,
      }),
    );
    const readOnlyWorkspace = options.planMode === true || options.readOnlyWorkspace === true;
    if (!readOnlyWorkspace) {
      const guardedShellTool = buildGuardedPiShellTool(pi, workspaceRoot, {
        shellPath: params.shellPath,
      });
      if (guardedShellTool) customTools.push(guardedShellTool);
    }
  }

  if (options.sessionMode === CoworkSessionMode.Work && resourceState.fileToolsEnabled) {
    customTools.push(buildPiSkillRuntimeCapabilitiesTool());
    customTools.push(
      buildPiSkillScriptTool({
        workspaceRoot,
        allowedSkillIds: resourceState.skillIds ?? [],
        skillRoots: resourceState.skillRoots,
        getSkillSelection: () => ({
          skillIds: resourceState.skillIds,
          skillRoots: resourceState.skillRoots,
        }),
      }),
    );
    const cadSkillRoot = resourceState.skillRoots['text-to-cad'];
    if (cadSkillRoot) {
      customTools.push(
        buildPiCadViewerTool({
          workspaceRoot,
          skillRoot: cadSkillRoot,
          service: host.cadViewerService,
        }),
      );
    }
  }

  // Subagent tool: registered for every cowork session. When the session
  // agent is a Team Lead from a package, its presetId additionally exposes
  // the team member agents alongside the built-in profiles.
  let subagentPresetId: string | undefined;
  const store = host.getStore();
  if (!resourceState.chatMode && store) {
    const candidateAgentIds = expertIds.length
      ? expertIds
      : options.agentId
        ? [options.agentId]
        : [];
    const leadAgent = candidateAgentIds
      .map(agentId => store?.getAgent(agentId))
      .find(
        candidate => candidate?.source === CoworkSessionExpertSource.Package && candidate.presetId,
      );
    subagentPresetId = leadAgent?.presetId;
  }
  const memberProfiles = subagentPresetId
    ? await host
        .readPresetMembers(subagentPresetId, abortSignal)
        .catch((error): BundledPresetMember[] => {
          abortSignal.throwIfAborted();
          console.warn(
            `[PiSubagentTool] failed to load team members for session ${sessionId}:`,
            error,
          );
          return [];
        })
    : undefined;
  const subagentTool = resourceState.chatMode
    ? null
    : buildPiSubagentTool({
        memberProfiles,
        resolvedModel,
        getResolvedModel: () => {
          const active = host.activeSessions.get(sessionId);
          return active
            ? {
                model: active.model,
                modelRuntime: active.modelRuntime,
                maxOutputTokens: active.resourceState.maxOutputTokens,
              }
            : resolvedModel;
        },
        signal: abortSignal,
        workspaceRoot,
        onChildToolActivity: childEvent => {
          const active = host.activeSessions.get(sessionId);
          if (!active) return;
          if (childEvent.type === 'tool_execution_start') {
            const runningActivity = active.toolActivityTracker.upsert(
              {
                toolCallId: childEvent.toolCallId,
                parentToolCallId: childEvent.parentToolCallId,
                toolName: childEvent.toolName,
                toolInput: toToolActivityInput(childEvent.args),
              },
              CoworkToolActivityPhase.Running,
            );
            if (runningActivity) host.emit('toolActivity', sessionId, runningActivity);
          } else if (childEvent.type === 'tool_execution_update') {
            const runningActivity = active.toolActivityTracker.upsert(
              {
                toolCallId: childEvent.toolCallId,
                parentToolCallId: childEvent.parentToolCallId,
                toolName: childEvent.toolName,
                toolInput: toToolActivityInput(childEvent.args),
                partialResult: childEvent.partialResult,
              },
              CoworkToolActivityPhase.Running,
            );
            if (runningActivity) host.emit('toolActivity', sessionId, runningActivity);
          } else if (childEvent.type === 'tool_execution_end') {
            const removeActivity = active.toolActivityTracker.remove(childEvent.toolCallId);
            if (removeActivity) host.emit('toolActivity', sessionId, removeActivity);
          }
        },
        createPiResourceLoader: (cwd, systemPrompt, maxOutputTokens) =>
          createPiRuntimeResourceLoader(
            host,
            pi,
            cwd,
            {
              systemPrompt,
              skillIds: [],
              maxOutputTokens,
              fileToolsEnabled: true,
              unattended: resourceState.unattended,
              chatMode: resourceState.chatMode,
              nativeToolsOnly: true,
              expertSkillDirs: [],
              skillRoots: {},
            },
            {
              sessionId,
              isSubagent: true,
              isLocalModel:
                host.activeSessions.get(sessionId)?.isLocalModel ?? resolvedModel.isLocalModel,
              getRunId: () => host.activeSessions.get(sessionId)?.workbenchRunId ?? workbenchRunId,
              getApprovalMode: () =>
                host.activeSessions.get(sessionId)?.approvalMode ??
                options.approvalMode ??
                WorkbenchApprovalMode.Ask,
            },
          ),
      });
  if (subagentTool) {
    customTools.push(subagentTool);
  }
  if (!resourceState.nativeToolsOnly && !resourceState.chatMode) {
    customTools.push(...buildPiSkillDiscoveryTools(resourceState));
  }

  return { customTools: customTools as ToolDefinition[] };
}
