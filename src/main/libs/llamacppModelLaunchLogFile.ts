import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';

import type {
  LlamaCppModelLaunchLogEvent,
  LlamaCppModelLaunchLogSession,
} from '../../shared/llamacpp';
import {
  LlamaCppModelLaunchLogLevel,
  LlamaCppModelLaunchLogPhase,
  LlamaCppModelLaunchLogSource,
  LlamaCppModelLaunchLogSessionStatus,
} from '../../shared/llamacpp';
import {
  getLlamaCppModelRuntimeLogDir,
  MODEL_LAUNCH_LOG_MAX_FILES,
  MODEL_LAUNCH_LOG_MAX_TOTAL_BYTES,
  pruneLlamaCppModelLaunchLogFiles,
} from './llamacppModelRuntimeLog';

const MODEL_LAUNCH_LOG_EXTENSION = '.txt';
const MODEL_LAUNCH_LOG_SAFE_NAME_MAX_LENGTH = 80;
const MODEL_LAUNCH_LOG_DETAIL_SEPARATOR = ' ';
export const MODEL_LAUNCH_LOG_MAX_READ_BYTES = 256 * 1024;
const DISK_STATUS_SCAN_BYTES = 64 * 1024;
const LlamaCppProcessLogMessage = {
  Stdout: 'llama-server stdout',
  Stderr: 'llama-server stderr',
} as const;
const MODEL_LAUNCH_LOG_DISK_SESSION_ID_PREFIX = 'file:';
const MODEL_LAUNCH_LOG_FILE_NAME_PATTERN =
  /^(.+)_(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})(?:_(\d+))?\.txt$/;

export type LlamaCppModelLaunchLogFileStoreOptions = {
  userDataPath: string;
  maxReadBytes?: number;
  maxFiles?: number;
  maxTotalBytes?: number;
};

export type LlamaCppModelLaunchLogFileStore = ReturnType<
  typeof createLlamaCppModelLaunchLogFileStore
>;

export function createLlamaCppModelLaunchLogFileStore(
  input: LlamaCppModelLaunchLogFileStoreOptions,
) {
  const rootDir = getLlamaCppModelRuntimeLogDir(input.userDataPath);
  const maxReadBytes = Math.max(1, input.maxReadBytes ?? MODEL_LAUNCH_LOG_MAX_READ_BYTES);
  const maxFiles = Math.max(1, input.maxFiles ?? MODEL_LAUNCH_LOG_MAX_FILES);
  const maxTotalBytes = Math.max(1, input.maxTotalBytes ?? MODEL_LAUNCH_LOG_MAX_TOTAL_BYTES);
  const sessionsById = new Map<string, LlamaCppModelLaunchLogSession>();
  const activeSessionIdByModel = new Map<string, string>();
  const clearedModelNames = new Set<string>();

  const allocateFileName = (modelName: string, createdAt: Date): string => {
    const base = `${sanitizeLogFileName(modelName)}_${formatLogFileTimestamp(createdAt)}`;
    const usedNames = new Set(Array.from(sessionsById.values(), session => session.fileName));
    for (let suffix = 0; ; suffix += 1) {
      const candidate =
        suffix === 0
          ? `${base}${MODEL_LAUNCH_LOG_EXTENSION}`
          : `${base}_${suffix}${MODEL_LAUNCH_LOG_EXTENSION}`;
      if (!usedNames.has(candidate) && !fs.existsSync(path.join(rootDir, candidate))) {
        return candidate;
      }
    }
  };

  const createSession = (params: {
    sessionId: string;
    modelName: string;
    createdAt: Date;
    status: LlamaCppModelLaunchLogSession['status'];
    sequence: number;
  }): LlamaCppModelLaunchLogSession => {
    const fileName = allocateFileName(params.modelName, params.createdAt);
    const iso = params.createdAt.toISOString();
    const session: LlamaCppModelLaunchLogSession = {
      sessionId: params.sessionId,
      modelName: params.modelName,
      fileName,
      filePath: path.join(rootDir, fileName),
      startedAt: iso,
      updatedAt: iso,
      status: params.status,
      sequence: params.sequence,
    };
    sessionsById.set(session.sessionId, session);
    activeSessionIdByModel.set(getLogModelKey(session.modelName), session.sessionId);
    return session;
  };

  const pruneAndEvict = (protectedFileName: string): void => {
    const deleted = pruneLlamaCppModelLaunchLogFiles({
      rootDir,
      protectedFileName,
      maxFiles,
      maxTotalBytes,
    });
    if (deleted.length === 0) return;
    const deletedSet = new Set(deleted);
    for (const [sessionId, session] of sessionsById.entries()) {
      if (!deletedSet.has(session.fileName)) continue;
      sessionsById.delete(sessionId);
      const key = getLogModelKey(session.modelName);
      if (activeSessionIdByModel.get(key) === sessionId) {
        activeSessionIdByModel.delete(key);
      }
    }
  };

  const resolveOrCreateSession = (
    event: LlamaCppModelLaunchLogEvent,
  ): { session: LlamaCppModelLaunchLogSession; isNew: boolean } => {
    const existing = sessionsById.get(event.sessionId);
    if (existing) return { session: existing, isNew: false };

    if (event.source === LlamaCppModelLaunchLogSource.ProcessOutput) {
      const activeId = activeSessionIdByModel.get(getLogModelKey(event.modelName));
      const active = activeId ? sessionsById.get(activeId) : undefined;
      if (active) return { session: active, isNew: false };
    }

    const createdAt = normalizeIsoDate(event.createdAt);
    const session = createSession({
      sessionId: event.sessionId,
      modelName: event.modelName,
      createdAt,
      status: getSessionStatus(event),
      sequence: event.sequence,
    });
    return { session, isNew: true };
  };

  const getDiskSession = async (
    sessionId: string,
  ): Promise<LlamaCppModelLaunchLogSession | null> => {
    const fileName = getDiskSessionFileName(sessionId);
    if (!fileName) return null;
    return await createDiskSessionFromFile(rootDir, fileName);
  };

  const getAllSessions = async (): Promise<LlamaCppModelLaunchLogSession[]> => {
    const sessionsByFileName = new Map<string, LlamaCppModelLaunchLogSession>();
    for (const session of sessionsById.values()) {
      sessionsByFileName.set(session.fileName, session);
    }
    for (const session of await getDiskSessions(rootDir, sessionsByFileName)) {
      if (!sessionsByFileName.has(session.fileName)) {
        sessionsByFileName.set(session.fileName, session);
      }
    }
    return Array.from(sessionsByFileName.values());
  };

  return {
    /**
     * Returns the current in-progress launch session for `modelName` (so router
     * stdout/stderr lands in the exact same file as the LaunchFlow events), or
     * allocates a fresh session for an autonomous respawn.
     */
    ensureActiveSessionForProcessOutput(
      modelName: string,
      now: Date = new Date(),
    ): LlamaCppModelLaunchLogSession {
      const normalized = modelName.trim() || 'model';
      const key = getLogModelKey(normalized);
      clearedModelNames.delete(key);
      const activeId = activeSessionIdByModel.get(key);
      const active = activeId ? sessionsById.get(activeId) : undefined;
      if (active && active.status === LlamaCppModelLaunchLogSessionStatus.Starting) {
        return active;
      }
      fs.mkdirSync(rootDir, { recursive: true });
      const session = createSession({
        sessionId: randomUUID(),
        modelName: normalized,
        createdAt: now,
        status: LlamaCppModelLaunchLogSessionStatus.Starting,
        sequence: 0,
      });
      pruneAndEvict(session.fileName);
      return session;
    },

    isModelCleared(modelName: string): boolean {
      return clearedModelNames.has(getLogModelKey(modelName));
    },

    hasSession(sessionId: string): boolean {
      return sessionsById.has(sessionId);
    },

    nextSequence(sessionId: string): number {
      const session = sessionsById.get(sessionId);
      return (session?.sequence ?? 0) + 1;
    },

    append(event: LlamaCppModelLaunchLogEvent): LlamaCppModelLaunchLogSession {
      fs.mkdirSync(rootDir, { recursive: true });
      clearedModelNames.delete(getLogModelKey(event.modelName));
      const { session, isNew } = resolveOrCreateSession(event);
      const eventTime = normalizeIsoDate(event.createdAt).getTime();
      const prevTime = new Date(session.updatedAt).getTime();
      const updatedAt = new Date(
        Number.isNaN(prevTime) ? eventTime : Math.max(eventTime, prevTime),
      ).toISOString();
      const nextSession: LlamaCppModelLaunchLogSession = {
        ...session,
        updatedAt,
        status: getSessionStatus(event, session.status),
        sequence: Math.max(session.sequence, event.sequence),
      };
      sessionsById.set(nextSession.sessionId, nextSession);
      fs.appendFileSync(nextSession.filePath, formatModelLaunchLogEvent(event), 'utf8');
      if (isNew) {
        pruneAndEvict(nextSession.fileName);
      }
      return nextSession;
    },

    async getSession(sessionId: string): Promise<LlamaCppModelLaunchLogSession | null> {
      const session = sessionsById.get(sessionId) ?? (await getDiskSession(sessionId));
      if (!session || clearedModelNames.has(getLogModelKey(session.modelName))) return null;
      return session;
    },

    async getLatestSession(modelName?: string): Promise<LlamaCppModelLaunchLogSession | null> {
      if (modelName && clearedModelNames.has(getLogModelKey(modelName))) return null;
      const sessions = (await getAllSessions())
        .filter(session => !clearedModelNames.has(getLogModelKey(session.modelName)))
        .filter(session => !modelName || isSameLogModelName(session.modelName, modelName));
      if (sessions.length === 0) return null;
      return sessions.reduce((latest, session) => {
        const sessionTime = new Date(session.updatedAt).getTime();
        const latestTime = new Date(latest.updatedAt).getTime();
        if (sessionTime !== latestTime) return sessionTime > latestTime ? session : latest;
        return session.fileName.localeCompare(latest.fileName) > 0 ? session : latest;
      });
    },

    async readSessionLog(
      sessionId: string,
      offset = 0,
    ): Promise<{
      session: LlamaCppModelLaunchLogSession;
      content: string;
      startOffset: number;
      nextOffset: number;
    } | null> {
      const session = sessionsById.get(sessionId) ?? (await getDiskSession(sessionId));
      if (!session || clearedModelNames.has(getLogModelKey(session.modelName))) return null;
      try {
        const handle = await fsPromises.open(session.filePath, 'r');
        try {
          const { size } = await handle.stat();
          const hasValidIncrementalOffset =
            Number.isSafeInteger(offset) && offset > 0 && offset <= size;
          const tailStart = Math.max(0, size - maxReadBytes);
          const startOffset =
            hasValidIncrementalOffset && size - offset <= maxReadBytes ? offset : tailStart;
          const readLength = size - startOffset;
          if (readLength <= 0) {
            return { session, content: '', startOffset: size, nextOffset: size };
          }
          const buffer = Buffer.allocUnsafe(readLength);
          const { bytesRead } = await handle.read(buffer, 0, readLength, startOffset);
          const jumpedToTail =
            startOffset > 0 && (!hasValidIncrementalOffset || startOffset !== offset);
          let trimLeading = 0;
          if (jumpedToTail) {
            while (trimLeading < Math.min(3, bytesRead) && (buffer[trimLeading] & 0xc0) === 0x80) {
              trimLeading += 1;
            }
          }
          return {
            session,
            content: buffer.toString('utf8', trimLeading, bytesRead),
            startOffset: startOffset + trimLeading,
            nextOffset: startOffset + bytesRead,
          };
        } finally {
          await handle.close();
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return { session, content: '', startOffset: 0, nextOffset: 0 };
        }
        return { session, content: '', startOffset: 0, nextOffset: 0 };
      }
    },

    clearModel(modelName: string): void {
      const normalizedModelName = modelName.trim();
      if (!normalizedModelName) return;
      const modelKey = getLogModelKey(normalizedModelName);
      clearedModelNames.add(modelKey);
      activeSessionIdByModel.delete(modelKey);

      const fileNamesToDelete = new Set<string>();
      for (const [sessionId, session] of sessionsById.entries()) {
        if (isSameLogModelName(session.modelName, normalizedModelName)) {
          fileNamesToDelete.add(session.fileName);
          sessionsById.delete(sessionId);
        }
      }
      if (fs.existsSync(rootDir)) {
        for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith(MODEL_LAUNCH_LOG_EXTENSION)) continue;
          const parsed = parseLogFileName(entry.name);
          const candidateName =
            parsed?.modelName ?? path.basename(entry.name, MODEL_LAUNCH_LOG_EXTENSION);
          if (isSameLogModelName(candidateName, normalizedModelName)) {
            fileNamesToDelete.add(entry.name);
          }
        }
      }
      for (const fileName of fileNamesToDelete) {
        deleteModelLaunchLogFile(rootDir, fileName);
      }
    },
  };
}

async function getDiskSessions(
  rootDir: string,
  knownByFileName: ReadonlyMap<string, LlamaCppModelLaunchLogSession>,
): Promise<LlamaCppModelLaunchLogSession[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fsPromises.readdir(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const results = await Promise.all(
    entries
      .filter(
        entry =>
          entry.isFile() &&
          entry.name.endsWith(MODEL_LAUNCH_LOG_EXTENSION) &&
          !knownByFileName.has(entry.name),
      )
      .map(entry => createDiskSessionFromFile(rootDir, entry.name)),
  );
  return results.filter((session): session is LlamaCppModelLaunchLogSession => Boolean(session));
}

function deleteModelLaunchLogFile(rootDir: string, unsafeFileName: string): void {
  const fileName = path.basename(unsafeFileName);
  if (!fileName.endsWith(MODEL_LAUNCH_LOG_EXTENSION)) return;
  const filePath = path.join(rootDir, fileName);
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Log cleanup is best-effort and should not block model unload.
  }
}

async function createDiskSessionFromFile(
  rootDir: string,
  unsafeFileName: string,
): Promise<LlamaCppModelLaunchLogSession | null> {
  const fileName = path.basename(unsafeFileName);
  if (!fileName.endsWith(MODEL_LAUNCH_LOG_EXTENSION)) return null;

  const filePath = path.join(rootDir, fileName);
  let stats: fs.Stats;
  try {
    stats = await fsPromises.stat(filePath);
  } catch {
    return null;
  }
  const parsed = parseLogFileName(fileName);
  const startedAt = parsed?.startedAt ?? stats.birthtime.toISOString();
  const modelName = parsed?.modelName ?? path.basename(fileName, MODEL_LAUNCH_LOG_EXTENSION);
  const status = await inferDiskSessionStatus(filePath, stats.size);

  return {
    sessionId: `${MODEL_LAUNCH_LOG_DISK_SESSION_ID_PREFIX}${fileName}`,
    modelName,
    fileName,
    filePath,
    startedAt,
    updatedAt: stats.mtime.toISOString(),
    status,
    sequence: 0,
  };
}

function detectDiskSessionStatus(text: string): LlamaCppModelLaunchLogSession['status'] | null {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line) continue;
    if (
      line.includes('local_inference.model - INFO - Model started successfully') ||
      line.includes('cmd_child_to_router:ready')
    ) {
      return LlamaCppModelLaunchLogSessionStatus.Succeeded;
    }
    if (
      line.includes('local_inference.model - ERROR - Model startup failed') ||
      line.includes('local_inference.model - INFO - Model startup cancelled') ||
      line.includes('exiting due to model loading error')
    ) {
      return LlamaCppModelLaunchLogSessionStatus.Failed;
    }
  }
  return null;
}

async function inferDiskSessionStatus(
  filePath: string,
  size: number,
): Promise<LlamaCppModelLaunchLogSession['status']> {
  if (size <= 0) return LlamaCppModelLaunchLogSessionStatus.Starting;
  try {
    const handle = await fsPromises.open(filePath, 'r');
    try {
      const tailLen = Math.min(size, DISK_STATUS_SCAN_BYTES);
      const buffer = Buffer.allocUnsafe(tailLen);
      const { bytesRead } = await handle.read(buffer, 0, tailLen, size - tailLen);
      const tailStatus = detectDiskSessionStatus(buffer.toString('utf8', 0, bytesRead));
      if (tailStatus) return tailStatus;
      if (size > DISK_STATUS_SCAN_BYTES) {
        const { bytesRead: headBytesRead } = await handle.read(
          buffer,
          0,
          DISK_STATUS_SCAN_BYTES,
          0,
        );
        const headStatus = detectDiskSessionStatus(buffer.toString('utf8', 0, headBytesRead));
        if (headStatus) return headStatus;
      }
      return LlamaCppModelLaunchLogSessionStatus.Starting;
    } finally {
      await handle.close();
    }
  } catch {
    return LlamaCppModelLaunchLogSessionStatus.Starting;
  }
}

function getDiskSessionFileName(sessionId: string): string | null {
  if (!sessionId.startsWith(MODEL_LAUNCH_LOG_DISK_SESSION_ID_PREFIX)) return null;
  const fileName = path.basename(sessionId.slice(MODEL_LAUNCH_LOG_DISK_SESSION_ID_PREFIX.length));
  return fileName.endsWith(MODEL_LAUNCH_LOG_EXTENSION) ? fileName : null;
}

function parseLogFileName(fileName: string): {
  modelName: string;
  startedAt: string;
} | null {
  const match = MODEL_LAUNCH_LOG_FILE_NAME_PATTERN.exec(fileName);
  if (!match) return null;
  const [, modelName, year, month, day, hour, minute, second] = match;
  const startedAt = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  return {
    modelName,
    startedAt: Number.isNaN(startedAt.getTime())
      ? new Date().toISOString()
      : startedAt.toISOString(),
  };
}

function isSameLogModelName(left: string, right: string): boolean {
  return left === right || getLogModelKey(left) === getLogModelKey(right);
}

function getLogModelKey(modelName: string): string {
  return sanitizeLogFileName(modelName);
}

export function formatModelLaunchLogEvent(event: LlamaCppModelLaunchLogEvent): string {
  if (event.source === LlamaCppModelLaunchLogSource.ProcessOutput) {
    return event.detail ?? '';
  }
  const date = normalizeIsoDate(event.createdAt);
  const processOutputText = getProcessOutputText(event);
  const moduleName = processOutputText
    ? getProcessOutputLogModuleName(event.message)
    : getLogModuleName(event.phase);
  const level = getLogLevelName(event.level);
  const message = processOutputText ?? event.message?.trim() ?? getDefaultLogMessage(event.phase);
  const detail = processOutputText ? undefined : event.detail?.trim();
  const body = detail ? `${message}${MODEL_LAUNCH_LOG_DETAIL_SEPARATOR}${detail}` : message;
  return `${formatLogTimestamp(date)} - ${moduleName} - ${level} - ${body}\n`;
}

function normalizeIsoDate(value: string): Date {
  const date = new Date(value);
  if (!Number.isNaN(date.getTime())) return date;
  return new Date();
}

function sanitizeLogFileName(value: string): string {
  const normalized = value
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, MODEL_LAUNCH_LOG_SAFE_NAME_MAX_LENGTH)
    .replace(/[.\s_]+$/g, '');
  return normalized || 'model';
}

function formatLogFileTimestamp(date: Date): string {
  const parts = getDateParts(date);
  return `${parts.year}-${parts.month}-${parts.day}_${parts.hour}-${parts.minute}-${parts.second}`;
}

function formatLogTimestamp(date: Date): string {
  const parts = getDateParts(date);
  const millisecond = String(date.getMilliseconds()).padStart(3, '0');
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}.${millisecond}000${formatTimezoneOffset(date)}`;
}

function getDateParts(date: Date): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
} {
  return {
    year: String(date.getFullYear()),
    month: String(date.getMonth() + 1).padStart(2, '0'),
    day: String(date.getDate()).padStart(2, '0'),
    hour: String(date.getHours()).padStart(2, '0'),
    minute: String(date.getMinutes()).padStart(2, '0'),
    second: String(date.getSeconds()).padStart(2, '0'),
  };
}

function formatTimezoneOffset(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absolute = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, '0');
  const minutes = String(absolute % 60).padStart(2, '0');
  return `${sign}${hours}:${minutes}`;
}

function getSessionStatus(
  event: Pick<LlamaCppModelLaunchLogEvent, 'phase'>,
  current: LlamaCppModelLaunchLogSession['status'] = LlamaCppModelLaunchLogSessionStatus.Starting,
): LlamaCppModelLaunchLogSession['status'] {
  if (event.phase === LlamaCppModelLaunchLogPhase.Succeeded)
    return LlamaCppModelLaunchLogSessionStatus.Succeeded;
  if (event.phase === LlamaCppModelLaunchLogPhase.Failed)
    return LlamaCppModelLaunchLogSessionStatus.Failed;
  return current;
}

function getLogLevelName(level: LlamaCppModelLaunchLogEvent['level']): string {
  switch (level) {
    case LlamaCppModelLaunchLogLevel.Error:
      return 'ERROR';
    case LlamaCppModelLaunchLogLevel.Warn:
      return 'WARNING';
    case LlamaCppModelLaunchLogLevel.Debug:
      return 'DEBUG';
    case LlamaCppModelLaunchLogLevel.Info:
      return 'INFO';
  }
}

function getProcessOutputText(event: LlamaCppModelLaunchLogEvent): string | null {
  if (!isProcessOutputLogMessage(event.message)) return null;
  const detail = event.detail?.trim();
  if (!detail) return null;

  try {
    const parsed: unknown = JSON.parse(detail);
    if (!parsed || typeof parsed !== 'object') return detail;
    const text = (parsed as Record<string, unknown>).text;
    return typeof text === 'string' && text.trim() ? text.trim() : detail;
  } catch {
    return detail;
  }
}

function isProcessOutputLogMessage(message: string | undefined): boolean {
  return (
    message === LlamaCppProcessLogMessage.Stdout || message === LlamaCppProcessLogMessage.Stderr
  );
}

function getProcessOutputLogModuleName(message: string | undefined): string {
  if (message === LlamaCppProcessLogMessage.Stderr) return 'local_inference.server.stderr';
  return 'local_inference.server.stdout';
}

function getLogModuleName(phase: LlamaCppModelLaunchLogEvent['phase']): string {
  switch (phase) {
    case LlamaCppModelLaunchLogPhase.CheckingService:
    case LlamaCppModelLaunchLogPhase.StartingService:
    case LlamaCppModelLaunchLogPhase.ServiceReady:
      return 'local_inference.service';
    case LlamaCppModelLaunchLogPhase.CheckingRuntime:
      return 'local_inference.runtime';
    case LlamaCppModelLaunchLogPhase.Requested:
      return 'local_inference.launch';
    case LlamaCppModelLaunchLogPhase.PreparingModel:
    case LlamaCppModelLaunchLogPhase.LoadingModel:
    case LlamaCppModelLaunchLogPhase.WaitingReady:
    case LlamaCppModelLaunchLogPhase.ProbingModel:
    case LlamaCppModelLaunchLogPhase.Retrying:
    case LlamaCppModelLaunchLogPhase.Succeeded:
    case LlamaCppModelLaunchLogPhase.Failed:
      return 'local_inference.model';
  }
}

function getDefaultLogMessage(phase: LlamaCppModelLaunchLogEvent['phase']): string {
  switch (phase) {
    case LlamaCppModelLaunchLogPhase.Requested:
      return 'Startup request received';
    case LlamaCppModelLaunchLogPhase.CheckingService:
      return 'Checking local inference service';
    case LlamaCppModelLaunchLogPhase.StartingService:
      return 'Starting local inference service';
    case LlamaCppModelLaunchLogPhase.ServiceReady:
      return 'Local inference service is ready';
    case LlamaCppModelLaunchLogPhase.PreparingModel:
      return 'Preparing model configuration';
    case LlamaCppModelLaunchLogPhase.CheckingRuntime:
      return 'Checking runtime environment';
    case LlamaCppModelLaunchLogPhase.LoadingModel:
      return 'Loading model';
    case LlamaCppModelLaunchLogPhase.WaitingReady:
      return 'Waiting for model readiness';
    case LlamaCppModelLaunchLogPhase.ProbingModel:
      return 'Testing model response';
    case LlamaCppModelLaunchLogPhase.Retrying:
      return 'Retrying model startup';
    case LlamaCppModelLaunchLogPhase.Succeeded:
      return 'Model started successfully';
    case LlamaCppModelLaunchLogPhase.Failed:
      return 'Model startup failed';
  }
}
