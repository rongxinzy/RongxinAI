import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ToolAnnotations } from '@earendil-works/pi-coding-agent';

import { WorkbenchApprovalRiskLevel } from '../../shared/workbenchTask';
import { isPathInside } from '../pathContainment';

export const NATIVE_READ_ONLY_TOOLS = new Set(['read', 'grep', 'find', 'ls']);
export const NATIVE_REVERSIBLE_TOOLS = new Set(['write', 'edit']);

// Legacy set preserved for standalone / backward-compatible callers that do not supply annotations
const LEGACY_READ_ONLY_TOOLS = new Set([
  'skill_runtime_capabilities',
  'read_document',
  'conversation_history',
  'web_search',
  'askuserquestion',
  'session_summary',
  'artifact_stage',
  'plan_write',
  // Delegation itself is internal; every child tool retains its own authorization.
  'subagent',
  'codemode',
]);
const irreversibleShellPattern =
  /(?:\brm\b|\brmdir\b|\bdel\b|\bremove-item\b|\bformat\b|\bshutdown\b|\bgit\s+push\b|\bgit\s+reset\s+--hard\b|\bdrop\s+(?:table|database)\b)/i;
// Read-only shell commands, validated segment by segment instead of with one
// permissive pattern: a pattern that allows arbitrary arguments also allows
// `sort -o out.txt` or `find . -fprint out.txt`, which write files while looking
// read-only (a ReadOnly classification bypasses the per-tool approval prompt).
const unsafeShellSegmentPattern = /[;&<>`$()\r\n]/;
const readOnlyCdPrefixPattern =
  /^cd\s+(?:"[^"$`;&|<>()\r\n]+"|'[^'$`;&|<>()\r\n]+'|[-\w./~:@\\]+)\s*&&/;
const READ_ONLY_SHELL_COMMANDS: Record<string, RegExp> = {
  pwd: /^pwd$/,
  ls: /^ls(?:\s+[-\w./~:@\\'"]+)*$/,
  find: /^find\s+[-\w./~:@\\'"]+(?:\s+(?:-(?:maxdepth|mindepth|name|iname|path|ipath|size|mtime|mmin|user|group)\s+[-\w.*?/\\'"]+|-type\s+[bcdpfls]))*$/,
  grep: /^grep(?:\s+[-\w./~:@\\'"*?^[\]|]+)*$/,
  rg: /^rg(?:\s+[-\w./~:@\\'"*?^[\]|]+)*$/,
  node: /^node\s+--version$/,
  python: /^python(?:3)?\s+--version$/,
};
const RG_EXEC_FLAG_PATTERN = /^--(?:pre|pre-glob|hostname-bin)(?:=|$)/i;
/** Pipes are allowed only into filters that cannot write to disk. A position
 * cannot start with `-` (even quoted/escaped), otherwise `sort -o out.txt` or
 * `sort "--compress-program" sh` would pass as a path. */
const READ_ONLY_SHELL_FILTERS: Record<string, RegExp> = {
  head: /^head(?:\s+(?:-n\s+\d+|-\d+))?(?:\s+(?!['"\\]*-)[-\w./~:@\\'"]+)*$/,
  tail: /^tail(?:\s+(?:-n\s+\d+|-\d+))?(?:\s+(?!['"\\]*-)[-\w./~:@\\'"]+)*$/,
  wc: /^wc(?:\s+-[lmwc])?(?:\s+(?!['"\\]*-)[-\w./~:@\\'"]+)*$/,
  sort: /^sort(?:\s+(?:-u|-r|-n|-f|-k\s*\d+(?:,\d+)?))*(?:\s+(?!['"\\]*-)[-\w./~:@\\'"]+)*$/,
  uniq: /^uniq(?:\s+(?:-c|-d|-u))*(?:\s+(?!['"\\]*-)[-\w./~:@\\'"]+)*$/,
  cat: /^cat(?:\s+(?!['"\\]*-)[-\w./~:@\\'"]+)*$/,
  nl: /^nl(?:\s+(?!['"\\]*-)[-\w./~:@\\'"]+)*$/,
};
/**
 * Every segment of a pipeline must be read-only, including the first one
 * (`head -n 5 a.txt | tail -1` is a legitimate look-around too). Argument
 * patterns, not the segment position, are what keep writes out: `sort -o`,
 * `find -fprint/-exec/-delete` and any redirection are rejected above.
 */
const READ_ONLY_SHELL_SEGMENTS: Record<string, RegExp> = {
  ...READ_ONLY_SHELL_COMMANDS,
  ...READ_ONLY_SHELL_FILTERS,
};

function extractMutationTargetPath(input: Record<string, unknown>): string | null {
  const candidate =
    typeof input.path === 'string'
      ? input.path
      : typeof input.file_path === 'string'
        ? input.file_path
        : null;
  const trimmed = candidate?.trim();
  return trimmed ? trimmed : null;
}

function resolveToolTargetPath(rawPath: string, workspaceRoot: string): string {
  let normalized = rawPath.startsWith('@') ? rawPath.slice(1) : rawPath;
  if (normalized === '~') {
    normalized = homedir();
  } else if (
    normalized.startsWith('~/') ||
    (process.platform === 'win32' && normalized.startsWith('~\\'))
  ) {
    normalized = path.join(homedir(), normalized.slice(2));
  } else if (normalized.startsWith('file://')) {
    try {
      normalized = fileURLToPath(normalized);
    } catch {
      // Fall back to lexical resolution when a file:// string is malformed.
    }
  }
  return path.resolve(workspaceRoot, normalized);
}

function resolveCanonicalPath(targetPath: string): string {
  const trailing: string[] = [];
  let current = targetPath;
  while (true) {
    try {
      const resolved = realpathSync(current);
      return trailing.length > 0 ? path.join(resolved, ...trailing.reverse()) : resolved;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return targetPath;
      trailing.push(path.basename(current));
      current = parent;
    }
  }
}

function isFileMutationInsideWorkspace(
  input: Record<string, unknown>,
  workspaceRoot: string,
): boolean {
  const rawPath = extractMutationTargetPath(input);
  if (!rawPath) return false;
  const resolvedRoot = path.resolve(workspaceRoot);
  const resolvedTarget = resolveToolTargetPath(rawPath, resolvedRoot);
  try {
    const canonicalRoot = realpathSync(resolvedRoot);
    return isPathInside(resolveCanonicalPath(resolvedTarget), canonicalRoot);
  } catch {
    return isPathInside(resolvedTarget, resolvedRoot);
  }
}

export function classifyWorkbenchToolRisk(
  toolName: string,
  input: Record<string, unknown>,
  annotations?: ToolAnnotations,
  workspaceRoot?: string,
): WorkbenchApprovalRiskLevel {
  const normalizedName = toolName.trim().toLowerCase();

  // 0. Arbitrary Python execution / package installation stays sensitive (Ask/Auto prompt).
  if (normalizedName === 'python_execute' || normalizedName === 'python_install') {
    return WorkbenchApprovalRiskLevel.Unknown;
  }

  // Action-scoped risk for memory: read-only recall/list vs state-mutating save/propose_personal.
  if (normalizedName === 'memory') {
    const action = typeof input.action === 'string' ? input.action.trim().toLowerCase() : '';
    return action === 'recall' || action === 'list'
      ? WorkbenchApprovalRiskLevel.ReadOnly
      : WorkbenchApprovalRiskLevel.Reversible;
  }

  // Out-of-workspace file writes/edits are external side effects (prompt in Ask & Auto).
  if (NATIVE_REVERSIBLE_TOOLS.has(normalizedName)) {
    if (annotations?.destructiveHint === true) {
      return WorkbenchApprovalRiskLevel.Irreversible;
    }
    if (workspaceRoot && !isFileMutationInsideWorkspace(input, workspaceRoot)) {
      return WorkbenchApprovalRiskLevel.Unknown;
    }
    return WorkbenchApprovalRiskLevel.Reversible;
  }

  // 1. Direct evaluation from ToolAnnotations
  if (annotations) {
    if (annotations.readOnlyHint === true) {
      return WorkbenchApprovalRiskLevel.ReadOnly;
    }
    if (annotations.destructiveHint === true) {
      return WorkbenchApprovalRiskLevel.Irreversible;
    }
    if (annotations.readOnlyHint === false) {
      if (
        workspaceRoot &&
        (typeof input.path === 'string' || typeof input.file_path === 'string') &&
        !isFileMutationInsideWorkspace(input, workspaceRoot)
      ) {
        return WorkbenchApprovalRiskLevel.Unknown;
      }
      return WorkbenchApprovalRiskLevel.Reversible;
    }
  }

  // 2. Built-in native Pi tools fallback
  if (NATIVE_READ_ONLY_TOOLS.has(normalizedName)) {
    return WorkbenchApprovalRiskLevel.ReadOnly;
  }

  // 3. Shell execution analysis
  if (normalizedName === 'bash' || normalizedName === 'powershell' || normalizedName === 'shell') {
    const command = typeof input.command === 'string' ? input.command : JSON.stringify(input);
    if (isSafeShellCommand(command)) return WorkbenchApprovalRiskLevel.ReadOnly;
    return irreversibleShellPattern.test(command)
      ? WorkbenchApprovalRiskLevel.Irreversible
      : WorkbenchApprovalRiskLevel.Unknown;
  }

  // 4. Legacy backward compatibility fallback
  if (LEGACY_READ_ONLY_TOOLS.has(normalizedName)) {
    return WorkbenchApprovalRiskLevel.ReadOnly;
  }

  return WorkbenchApprovalRiskLevel.Unknown;
}

export function isSafeShellCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed || irreversibleShellPattern.test(trimmed)) return false;
  const body = trimmed.replace(readOnlyCdPrefixPattern, '').trim();
  if (!body) return false;
  const segments = body.split('|').map(segment => segment.trim());
  if (segments.some(segment => !segment || unsafeShellSegmentPattern.test(segment))) return false;
  return segments.every(segment => isReadOnlyShellSegment(segment, READ_ONLY_SHELL_SEGMENTS));
}

function isReadOnlyShellSegment(segment: string, allowed: Record<string, RegExp>): boolean {
  const tokens = segment.split(/\s+/);
  const name = tokens[0];
  const pattern = allowed[name];
  if (pattern === undefined || !pattern.test(segment)) return false;
  if (name === 'rg') {
    // Strip quotes/escapes so `rg "--pre" sh` cannot bypass the exec-flag check.
    return tokens.slice(1).every(token => !RG_EXEC_FLAG_PATTERN.test(token.replace(/['"\\]/g, '')));
  }
  return true;
}
