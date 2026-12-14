import fs from 'fs';
import path from 'path';

import type { LlamaCppModelLaunchInput, LlamaCppServiceConfig } from '../../../shared/llamacpp';

export type LlamaCppLoadMode = 'mlock' | 'none' | 'mmap+mlock' | 'mmap';

/**
 * Maps legacy noMmap/mlock/mmap flags to llama.cpp b12977 `--load-mode`.
 */
export function resolveLlamaCppLoadMode(input: {
  noMmap?: boolean;
  mlock?: boolean;
  mmap?: boolean;
}): LlamaCppLoadMode | undefined {
  if (typeof input.mmap === 'boolean') {
    if (!input.mmap) return input.mlock ? 'mlock' : 'none';
    return input.mlock ? 'mmap+mlock' : 'mmap';
  }
  if (input.noMmap && input.mlock) return 'mlock';
  if (input.noMmap) return 'none';
  if (input.mlock) return 'mmap+mlock';
  return undefined;
}

/**
 * Model-inheritable defaults for the router preset's global `[*]` section.
 * Keys mirror per-model sections so `[modelName]` entries override them one by one
 * instead of being clobbered by router CLI args. Unset values are omitted so stale
 * entries are removed on upsert.
 */
export const LLAMACPP_PRESET_GLOBAL_GPU_KEYS = [
  'n-gpu-layers',
  'device',
  'main-gpu',
  'split-mode',
  'tensor-split',
  'moe-cache-mib',
  'moe-cache-cpu-share',
  'parallel',
  'batch-size',
  'ubatch-size',
  'threads',
  'threads-batch',
  'flash-attn',
  'cache-type-k',
  'cache-type-v',
  'jinja',
  'reasoning',
  'reasoning-format',
  'reasoning-budget',
  'reasoning-budget-message',
  'chat-template',
  'chat-template-file',
  'skip-chat-parsing',
  'prefill-assistant',
  'load-mode',
] as const;

export function buildLlamaCppPresetGlobalGpuSection(
  config: LlamaCppServiceConfig,
): Record<string, string> {
  const values: Record<string, string> = {};
  const setTrimmed = (key: string, value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed) values[key] = trimmed;
  };
  setTrimmed('ctx-size', config.ctxSize);
  setTrimmed('n-gpu-layers', config.gpuLayers);
  setTrimmed('device', config.device);
  setTrimmed('main-gpu', config.mainGpu);
  setTrimmed('split-mode', config.splitMode);
  setTrimmed('tensor-split', config.tensorSplit);
  setTrimmed('moe-cache-mib', config.moeCacheMib);
  setTrimmed('moe-cache-cpu-share', config.moeCacheCpuShare);
  setTrimmed('parallel', config.parallel);
  setTrimmed('batch-size', config.batchSize);
  setTrimmed('ubatch-size', config.ubatchSize);
  setTrimmed('threads', config.threads);
  setTrimmed('threads-batch', config.threadsBatch);
  setTrimmed('flash-attn', config.flashAttn);
  setTrimmed('cache-type-k', config.cacheTypeK);
  setTrimmed('cache-type-v', config.cacheTypeV);
  if (config.jinja === 'on') values.jinja = 'true';
  if (config.jinja === 'off') values.jinja = 'false';
  setTrimmed('reasoning', config.reasoning);
  if (config.reasoningFormat && config.reasoningFormat !== 'auto') {
    setTrimmed('reasoning-format', config.reasoningFormat);
  }
  setTrimmed('reasoning-budget', config.reasoningBudget);
  setTrimmed('reasoning-budget-message', config.reasoningBudgetMessage);
  setTrimmed('chat-template', config.chatTemplate);
  setTrimmed('chat-template-file', config.chatTemplateFile);
  if (typeof config.skipChatParsing === 'boolean') {
    values['skip-chat-parsing'] = String(config.skipChatParsing);
  }
  if (typeof config.prefillAssistant === 'boolean') {
    values['prefill-assistant'] = String(config.prefillAssistant);
  }
  const loadMode = resolveLlamaCppLoadMode({ noMmap: config.noMmap, mlock: config.mlock });
  if (loadMode) values['load-mode'] = loadMode;
  return values;
}

export function resolveImportedModelTargetPath(importDir: string, sourcePath: string): string {
  const extension = path.extname(sourcePath) || '.gguf';
  const baseName = path.basename(sourcePath, extension);
  let attempt = 0;

  while (true) {
    const suffix = attempt === 0 ? '' : `-${attempt + 1}`;
    const candidate = path.join(importDir, `${baseName}${suffix}${extension}`);
    if (!fs.lstatSync(candidate, { throwIfNoEntry: false })) {
      return candidate;
    }
    attempt += 1;
  }
}

export function modelLaunchOptionsToPreset(
  options: NonNullable<LlamaCppModelLaunchInput['options']>,
): Record<string, string | number | boolean> {
  const loadMode = resolveLlamaCppLoadMode({ mmap: options.mmap });
  return {
    ...(options.ctxSize !== undefined ? { 'ctx-size': options.ctxSize } : {}),
    ...(options.batchSize !== undefined ? { 'batch-size': options.batchSize } : {}),
    ...(options.ubatchSize !== undefined ? { 'ubatch-size': options.ubatchSize } : {}),
    ...(options.gpuLayers !== undefined ? { 'n-gpu-layers': options.gpuLayers } : {}),
    // n-cpu-moe is a tensor override, so writing it intentionally disables
    // llama.cpp's automatic VRAM fitting (--fit) for this model.
    ...(options.nCpuMoe !== undefined ? { 'n-cpu-moe': options.nCpuMoe } : {}),
    // moe-cache-mib / moe-cache-cpu-share are context params (not tensor overrides),
    // so they work alongside --fit on MoE models (llama.cpp b12977).
    ...(options.moeCacheMib !== undefined ? { 'moe-cache-mib': options.moeCacheMib } : {}),
    ...(options.moeCacheCpuShare !== undefined
      ? { 'moe-cache-cpu-share': options.moeCacheCpuShare }
      : {}),
    ...(options.threads !== undefined ? { threads: options.threads } : {}),
    ...(options.device ? { device: options.device } : {}),
    ...(options.mainGpu !== undefined ? { 'main-gpu': options.mainGpu } : {}),
    ...(options.splitMode ? { 'split-mode': options.splitMode } : {}),
    ...(options.tensorSplit ? { 'tensor-split': options.tensorSplit } : {}),
    ...(loadMode ? { 'load-mode': loadMode } : {}),
    ...(options.flashAttn ? { 'flash-attn': options.flashAttn } : {}),
    ...(options.parallel !== undefined ? { parallel: options.parallel } : {}),
    ...(options.reasoning ? { reasoning: options.reasoning } : {}),
    ...(options.reasoningFormat && options.reasoningFormat !== 'auto'
      ? { 'reasoning-format': options.reasoningFormat }
      : {}),
    ...(options.chatTemplate ? { 'chat-template': options.chatTemplate } : {}),
  };
}

const INVALID_INI_SECTION_CHARS = /[\]\r\n:]/;
const INVALID_INI_VALUE_CHARS = /[;#\r\n]/;

function assertValidIniSection(section: string): void {
  if (!section.trim() || INVALID_INI_SECTION_CHARS.test(section)) {
    throw new Error(
      `Invalid local inference preset INI section "${section}": must be non-empty and cannot contain ], :, CR, or LF.`,
    );
  }
}

function assertValidIniValue(key: string, value: string): void {
  if (INVALID_INI_VALUE_CHARS.test(value)) {
    throw new Error(
      `Invalid local inference preset INI value for "${key}": cannot contain ;, #, CR, or LF.`,
    );
  }
}

export function upsertIniSection(
  source: string,
  section: string,
  values: Record<string, string | number | boolean>,
): string {
  assertValidIniSection(section);
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex(line => line.trim() === `[${section}]`);
  const rendered = [
    `[${section}]`,
    ...Object.entries(values).map(([key, value]) => {
      const renderedValue = String(value);
      assertValidIniValue(key, renderedValue);
      return `${key} = ${renderedValue}`;
    }),
    '',
  ];
  if (start === -1) {
    return `${source.trimEnd()}\n\n${rendered.join('\n')}`;
  }
  let end = start + 1;
  while (end < lines.length && !/^\s*\[.+\]\s*$/.test(lines[end])) end += 1;
  return [...lines.slice(0, start), ...rendered, ...lines.slice(end)].join('\n').trimEnd() + '\n';
}

/**
 * Replaces only `managedKeys` within an INI section: keys the caller owns are
 * set from `values` (or removed when unset), while other keys in the section
 * are preserved. Used for the preset's global `[*]` GPU section, where the
 * service config owns GPU placement keys but must not clobber user or
 * future keys such as ctx-size.
 */
export function replaceIniSectionKeys(
  source: string,
  section: string,
  managedKeys: readonly string[],
  values: Record<string, string | number | boolean>,
): string {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex(line => line.trim() === `[${section}]`);
  const preserved: Record<string, string> = {};
  if (start !== -1) {
    let end = start + 1;
    while (end < lines.length && !/^\s*\[.+\]\s*$/.test(lines[end])) end += 1;
    const managedKeySet = new Set(managedKeys);
    for (const line of lines.slice(start + 1, end)) {
      const match = line.match(/^([^=]+?)\s*=\s*(.*)$/);
      if (!match) continue;
      const key = match[1].trim();
      if (managedKeySet.has(key)) continue;
      preserved[key] = match[2].trim();
    }
  }
  return upsertIniSection(source, section, { ...preserved, ...values });
}

export async function removeEmptyParentDirs(startDir: string, stopDir: string): Promise<void> {
  let currentDir = path.resolve(startDir);
  const resolvedStopDir = path.resolve(stopDir);

  while (currentDir.startsWith(resolvedStopDir + path.sep)) {
    try {
      await fs.promises.rmdir(currentDir);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EEXIST') return;
      throw error;
    }
    currentDir = path.dirname(currentDir);
  }
}

export function isGgufPath(value: string): boolean {
  const pathname = /^https?:\/\//i.test(value) ? new URL(value).pathname : value;
  return pathname.toLowerCase().endsWith('.gguf');
}
