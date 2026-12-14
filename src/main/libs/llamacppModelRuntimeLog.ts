import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const MODEL_LOG_DIR_SEGMENTS = ['logs', 'llamacpp', 'model-launch'] as const;
const MODEL_LOG_EXTENSION = '.txt';
const MODEL_LOG_SAFE_NAME_MAX_LENGTH = 80;

export const MODEL_LAUNCH_LOG_MAX_FILES = 20;
export const MODEL_LAUNCH_LOG_MAX_TOTAL_BYTES = 50 * 1024 * 1024;

export function getLlamaCppModelRuntimeLogDir(userDataPath: string): string {
  return path.join(userDataPath, ...MODEL_LOG_DIR_SEGMENTS);
}

/**
 * Prunes oldest launch log files so the directory stays within both maxFiles
 * and maxTotalBytes, never removing the active/protected file.
 */
export function pruneLlamaCppModelLaunchLogFiles(input: {
  rootDir: string;
  protectedFileName?: string;
  maxFiles?: number;
  maxTotalBytes?: number;
}): string[] {
  const maxFiles = Math.max(1, input.maxFiles ?? MODEL_LAUNCH_LOG_MAX_FILES);
  const maxTotalBytes = Math.max(1, input.maxTotalBytes ?? MODEL_LAUNCH_LOG_MAX_TOTAL_BYTES);
  if (!fsSync.existsSync(input.rootDir)) return [];

  const entries: Array<{ name: string; filePath: string; mtimeMs: number; size: number }> = [];
  for (const entry of fsSync.readdirSync(input.rootDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(MODEL_LOG_EXTENSION)) continue;
    const filePath = path.join(input.rootDir, entry.name);
    try {
      const stats = fsSync.statSync(filePath);
      entries.push({ name: entry.name, filePath, mtimeMs: stats.mtimeMs, size: stats.size });
    } catch {
      // Ignore files deleted concurrently.
    }
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));

  const protectedName = input.protectedFileName ? path.basename(input.protectedFileName) : null;
  const protectedEntry = protectedName ? entries.find(entry => entry.name === protectedName) : null;
  let keptCount = protectedEntry ? 1 : protectedName ? 1 : 0;
  let keptBytes = protectedEntry ? protectedEntry.size : 0;
  const deleted: string[] = [];

  for (const entry of entries) {
    if (protectedName && entry.name === protectedName) continue;
    if (keptCount < maxFiles && keptBytes + entry.size <= maxTotalBytes) {
      keptCount += 1;
      keptBytes += entry.size;
      continue;
    }
    try {
      fsSync.unlinkSync(entry.filePath);
      deleted.push(entry.name);
    } catch {
      // Best-effort log pruning should never block model startup.
    }
  }
  return deleted;
}

export function createLlamaCppModelRuntimeLogWriter(input: {
  userDataPath: string;
  modelName: string;
  startedAt?: Date;
}): { filePath: string; append: (text: string) => Promise<void> } {
  const startedAt = input.startedAt ?? new Date();
  const rootDir = getLlamaCppModelRuntimeLogDir(input.userDataPath);
  const fileName = `${sanitizeModelName(input.modelName)}_${formatTimestamp(startedAt)}${MODEL_LOG_EXTENSION}`;
  const filePath = path.join(rootDir, fileName);
  let pendingWrite = Promise.resolve();
  let pruned = false;

  return {
    filePath,
    append: async text => {
      if (!text) return;
      pendingWrite = pendingWrite.then(async () => {
        await fs.mkdir(rootDir, { recursive: true });
        await fs.appendFile(filePath, text, 'utf8');
        if (!pruned) {
          pruned = true;
          pruneLlamaCppModelLaunchLogFiles({ rootDir, protectedFileName: fileName });
        }
      });
      await pendingWrite;
    },
  };
}

function sanitizeModelName(value: string): string {
  const normalized = value
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, MODEL_LOG_SAFE_NAME_MAX_LENGTH)
    .replace(/[.\s_]+$/g, '');
  return normalized || 'model';
}

function formatTimestamp(date: Date): string {
  const parts = [
    String(date.getFullYear()),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ];
  const time = [
    String(date.getHours()).padStart(2, '0'),
    String(date.getMinutes()).padStart(2, '0'),
    String(date.getSeconds()).padStart(2, '0'),
  ];
  return `${parts.join('-')}_${time.join('-')}`;
}
