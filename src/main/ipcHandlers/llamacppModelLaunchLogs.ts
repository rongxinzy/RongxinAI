import { app } from 'electron';

import type {
  LlamaCppLatestModelLaunchLogSessionInput,
  LlamaCppModelLaunchLogClearedEvent,
  LlamaCppModelLaunchLogEvent,
  LlamaCppReadModelLaunchLogFileInput,
} from '../../shared/llamacpp';
import {
  LlamaCppIpcChannel,
  LlamaCppModelLaunchLogLevel,
  LlamaCppModelLaunchLogPhase,
  LlamaCppModelLaunchLogSource,
} from '../../shared/llamacpp';
import {
  createLlamaCppModelLaunchLogFileStore,
  type LlamaCppModelLaunchLogFileStoreOptions,
} from '../libs/llamacppModelLaunchLogFile';
import type {
  LlamaCppRouterLogStream,
  LlamaCppRouterModelLogWriter,
} from '../libs/llamacppRouterLogSplitter';
import { llamacppContract } from '../../shared/ipc/llamacppContract';
import { handleIpcContractSubset } from '../ipc/handleIpcContract';

export function registerLlamaCppModelLaunchLogIpcHandlers(
  input: {
    broadcast: (channel: string, payload: unknown) => void;
    userDataPath?: string;
  } & Omit<LlamaCppModelLaunchLogFileStoreOptions, 'userDataPath'>,
): {
  clearModelLaunchLog: (modelName: string) => void;
  sendModelLaunchLog: (event: LlamaCppModelLaunchLogEvent) => void;
  createRouterLogWriter: (input: { modelName: string }) => LlamaCppRouterModelLogWriter;
} {
  const modelLaunchLogFiles = createLlamaCppModelLaunchLogFileStore({
    userDataPath: input.userDataPath ?? app.getPath('userData'),
    ...(input.maxReadBytes !== undefined ? { maxReadBytes: input.maxReadBytes } : {}),
    ...(input.maxFiles !== undefined ? { maxFiles: input.maxFiles } : {}),
    ...(input.maxTotalBytes !== undefined ? { maxTotalBytes: input.maxTotalBytes } : {}),
  });
  const impls: Record<string, unknown> = {};
  const registerImpl = (method: string, fn: unknown): void => {
    impls[method] = fn;
  };

  registerImpl(
    'getLatestModelLaunchLogSession',
    async (_event: unknown, request?: LlamaCppLatestModelLaunchLogSessionInput) =>
      await modelLaunchLogFiles.getLatestSession(request?.modelName),
  );

  registerImpl(
    'readModelLaunchLogFile',
    async (_event: unknown, request?: LlamaCppReadModelLaunchLogFileInput) => {
      const sessionId = request?.sessionId?.trim();
      if (!sessionId) {
        return {
          success: false,
          error: 'Model launch log session id is required.',
        };
      }

      const result = await modelLaunchLogFiles.readSessionLog(sessionId, request?.offset);
      if (!result) {
        return {
          success: false,
          error: 'Model launch log session was not found.',
        };
      }

      return {
        success: true,
        session: result.session,
        content: result.content,
        startOffset: result.startOffset,
        nextOffset: result.nextOffset,
      };
    },
  );

  // The subset signature cannot name K here; keys drive registration and the
  // values are the closures collected above.
  handleIpcContractSubset(
    llamacppContract,
    impls as {
      getLatestModelLaunchLogSession: never;
      readModelLaunchLogFile: never;
    },
  );

  const sendModelLaunchLog = (event: LlamaCppModelLaunchLogEvent): void => {
    try {
      modelLaunchLogFiles.append(event);
    } catch (error) {
      console.warn('[LlamaCpp] Failed to write model launch log file:', error);
    }
    input.broadcast(LlamaCppIpcChannel.ModelLaunchLog, event);
  };

  return {
    clearModelLaunchLog: (modelName: string) => {
      const normalizedModelName = modelName.trim();
      if (!normalizedModelName) return;
      modelLaunchLogFiles.clearModel(normalizedModelName);
      const event: LlamaCppModelLaunchLogClearedEvent = { modelName: normalizedModelName };
      input.broadcast(LlamaCppIpcChannel.ModelLaunchLogCleared, event);
    },

    sendModelLaunchLog,

    createRouterLogWriter: ({ modelName }: { modelName: string }): LlamaCppRouterModelLogWriter => {
      const session = modelLaunchLogFiles.ensureActiveSessionForProcessOutput(modelName);
      return {
        filePath: session.filePath,
        append: async (text: string, stream: LlamaCppRouterLogStream = 'stdout') => {
          if (!text) return;
          if (!modelLaunchLogFiles.hasSession(session.sessionId)) return;
          const event: LlamaCppModelLaunchLogEvent = {
            sessionId: session.sessionId,
            modelName: session.modelName,
            sequence: modelLaunchLogFiles.nextSequence(session.sessionId),
            createdAt: new Date().toISOString(),
            level:
              stream === 'stderr'
                ? LlamaCppModelLaunchLogLevel.Warn
                : LlamaCppModelLaunchLogLevel.Info,
            phase: LlamaCppModelLaunchLogPhase.LoadingModel,
            source: LlamaCppModelLaunchLogSource.ProcessOutput,
            message: stream === 'stderr' ? 'llama-server stderr' : 'llama-server stdout',
            detail: text,
          };
          sendModelLaunchLog(event);
        },
      };
    },
  };
}
