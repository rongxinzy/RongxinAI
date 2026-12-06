import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { constants as fsConstants, existsSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { constants as osConstants } from 'node:os';
import path from 'node:path';
import type {
  BashOperations,
  createBashToolDefinition,
  createLocalBashOperations,
  createLocalPowerShellOperations,
  createPowerShellToolDefinition,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import {
  resolveSupervisedSpawnArgs,
  terminateSupervisedProcess,
} from '../../pythonRuntime/process';

/** Default bounded timeout (in seconds) when the caller omits `timeout`. */
export const DEFAULT_SHELL_TOOL_TIMEOUT_SECONDS = 300;

/**
 * Extra grace period (ms) after timeout or abort before forcing settlement if
 * `waitForChildProcess` hangs on Windows inherited stdout/stderr pipes held open
 * by detached descendants.
 */
const SHELL_POST_DEADLINE_GRACE_MS = 2_000;

const MAX_SET_TIMEOUT_MS = 2_147_483_647;

const POWERSHELL_ARGS = [
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy',
  'Bypass',
  '-Command',
] as const;
const POWERSHELL_UTF8_PREFIX =
  'try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n';
const WINDOWS_POWERSHELL_EXIT_SUFFIX =
  '\n;\nif ($?) { exit 0 }\nif (($LASTEXITCODE -eq 0) -and ("$($Error[0].FullyQualifiedErrorId)" -like "NativeCommandError*")) { exit 0 }\nexit 1';

export interface PiShellToolFactoryModules {
  createPowerShellToolDefinition?: typeof createPowerShellToolDefinition;
  createLocalPowerShellOperations?: typeof createLocalPowerShellOperations;
  createBashToolDefinition?: typeof createBashToolDefinition;
  createLocalBashOperations?: typeof createLocalBashOperations;
}

export interface GuardedShellToolOptions {
  platform?: NodeJS.Platform;
  shellPath?: string;
  defaultTimeoutSeconds?: number;
  postDeadlineGraceMs?: number;
  jobRunnerPath?: string;
}

export interface SupervisedShellOperationsOptions {
  platform?: NodeJS.Platform;
  shellPath?: string;
  jobRunnerPath?: string;
  spawnFn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
}

function resolveDefaultWindowsJobRunnerPath(): string | undefined {
  const candidates: string[] = [];
  if (typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0) {
    candidates.push(path.join(process.resourcesPath, 'python-runtime', 'job-runner.exe'));
  }
  candidates.push(path.join(process.cwd(), 'resources', 'python-runtime', 'job-runner.exe'));
  return candidates.find(candidate => existsSync(candidate));
}

function resolvePosixShell(customShellPath?: string): { shell: string; args: string[] } {
  if (customShellPath) return { shell: customShellPath, args: ['-c'] };
  if (existsSync('/bin/bash')) return { shell: '/bin/bash', args: ['-c'] };
  return { shell: '/bin/sh', args: ['-c'] };
}

function resolveWindowsPowerShell(customShellPath?: string): { shell: string; args: string[] } {
  if (customShellPath) return { shell: customShellPath, args: [...POWERSHELL_ARGS] };
  const programFiles = process.env.ProgramFiles;
  if (programFiles) {
    const pwsh7 = path.win32.join(programFiles, 'PowerShell', '7', 'pwsh.exe');
    if (existsSync(pwsh7)) return { shell: pwsh7, args: [...POWERSHELL_ARGS] };
  }
  const systemRoot = process.env.SystemRoot;
  if (systemRoot) {
    const winPs = path.win32.join(
      systemRoot,
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    if (existsSync(winPs)) return { shell: winPs, args: [...POWERSHELL_ARGS] };
  }
  return { shell: 'powershell.exe', args: [...POWERSHELL_ARGS] };
}

/**
 * Creates `BashOperations` that supervise the entire descendant process tree:
 * - POSIX: spawns in a dedicated process group (`detached: true`) and SIGKILLs
 *   the process group (`-pid`) on timeout, abort, and exit/close.
 * - Windows: spawns through `job-runner.exe` (Job Object with
 *   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) and kills the helper handle on
 *   timeout, abort, and exit/close so detached descendants cannot leak.
 */
export function createSupervisedShellOperations(
  options: SupervisedShellOperationsOptions = {},
): BashOperations {
  const platform = options.platform ?? process.platform;
  const spawnImpl = options.spawnFn ?? spawn;

  return {
    exec: async (command, cwd, execOptions) => {
      if (execOptions.signal?.aborted) {
        throw new Error('aborted');
      }
      try {
        await access(cwd, fsConstants.F_OK);
      } catch {
        throw new Error(`Working directory does not exist: ${cwd}\nCannot execute shell commands.`);
      }

      const shellConfig =
        platform === 'win32'
          ? resolveWindowsPowerShell(options.shellPath)
          : resolvePosixShell(options.shellPath);
      const effectiveCommand =
        platform === 'win32'
          ? `${POWERSHELL_UTF8_PREFIX}${command}${
              path.win32.basename(shellConfig.shell).toLowerCase() === 'powershell.exe' &&
              !command.endsWith('`')
                ? WINDOWS_POWERSHELL_EXIT_SUFFIX
                : ''
            }`
          : command;

      const spawnSpec = resolveSupervisedSpawnArgs(
        shellConfig.shell,
        [...shellConfig.args, effectiveCommand],
        {
          platform,
          jobRunnerPath: options.jobRunnerPath,
        },
      );

      const timeoutSec = execOptions.timeout;
      const timeoutMs =
        timeoutSec !== undefined &&
        Number.isFinite(timeoutSec) &&
        timeoutSec > 0 &&
        timeoutSec * 1000 <= MAX_SET_TIMEOUT_MS
          ? timeoutSec * 1000
          : undefined;

      return await new Promise<{ exitCode: number | null }>((resolve, reject) => {
        const child = spawnImpl(spawnSpec.command, spawnSpec.args, {
          cwd,
          env: execOptions.env ?? process.env,
          shell: false,
          detached: spawnSpec.detached,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        let settled = false;
        let timedOut = false;
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

        const terminateTree = () => {
          try {
            terminateSupervisedProcess(child, platform);
          } catch {
            // Best-effort cleanup; process group may already be gone.
          }
        };

        const cleanup = () => {
          if (timeoutHandle) {
            clearTimeout(timeoutHandle);
            timeoutHandle = undefined;
          }
          execOptions.signal?.removeEventListener('abort', onAbort);
        };

        const onAbort = () => {
          terminateTree();
        };

        if (timeoutMs !== undefined) {
          timeoutHandle = setTimeout(() => {
            timedOut = true;
            terminateTree();
          }, timeoutMs);
          timeoutHandle.unref?.();
        }

        if (execOptions.signal) {
          if (execOptions.signal.aborted) {
            onAbort();
          } else {
            execOptions.signal.addEventListener('abort', onAbort, { once: true });
          }
        }

        child.stdout?.on('data', chunk => {
          execOptions.onData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        child.stderr?.on('data', chunk => {
          execOptions.onData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });

        child.once('exit', () => {
          // Ensure background descendants started by the command do not outlive it.
          terminateTree();
        });

        child.once('error', error => {
          if (settled) return;
          settled = true;
          cleanup();
          terminateTree();
          reject(error);
        });

        child.once('close', (code, signal) => {
          if (settled) return;
          settled = true;
          cleanup();
          terminateTree();
          if (execOptions.signal?.aborted) {
            reject(new Error('aborted'));
            return;
          }
          if (timedOut) {
            reject(new Error(`timeout:${timeoutSec}`));
            return;
          }
          const resolvedSignal = signal ?? child.signalCode;
          const resolvedExitCode =
            code ?? (resolvedSignal ? 128 + (osConstants.signals[resolvedSignal] ?? 0) : 1);
          resolve({ exitCode: resolvedExitCode });
        });
      });
    },
  };
}

/**
 * Wraps Pi's shell `BashOperations` with:
 * 1. A bounded default timeout when the tool caller omits `timeout`.
 * 2. A hard post-timeout / post-abort settlement guard so inherited stdio pipes
 *    held open by detached Windows descendants cannot hang `exec()` forever.
 */
export function wrapShellOperationsWithTimeoutGuard(
  baseOps: BashOperations,
  options?: Pick<GuardedShellToolOptions, 'defaultTimeoutSeconds' | 'postDeadlineGraceMs'>,
): BashOperations {
  const defaultTimeoutSeconds =
    options?.defaultTimeoutSeconds ?? DEFAULT_SHELL_TOOL_TIMEOUT_SECONDS;
  const graceMs = Math.max(0, options?.postDeadlineGraceMs ?? SHELL_POST_DEADLINE_GRACE_MS);

  return {
    exec: async (command, cwd, execOptions) => {
      if (execOptions.signal?.aborted) {
        throw new Error('aborted');
      }

      const effectiveTimeout = execOptions.timeout ?? defaultTimeoutSeconds;
      const timeoutMs =
        Number.isFinite(effectiveTimeout) &&
        effectiveTimeout > 0 &&
        effectiveTimeout * 1000 <= MAX_SET_TIMEOUT_MS
          ? effectiveTimeout * 1000
          : undefined;

      return await new Promise<{ exitCode: number | null }>((resolve, reject) => {
        let settled = false;
        let hardTimeoutTimer: ReturnType<typeof setTimeout> | undefined;
        let abortGraceTimer: ReturnType<typeof setTimeout> | undefined;

        const cleanup = () => {
          if (hardTimeoutTimer) {
            clearTimeout(hardTimeoutTimer);
            hardTimeoutTimer = undefined;
          }
          if (abortGraceTimer) {
            clearTimeout(abortGraceTimer);
            abortGraceTimer = undefined;
          }
          execOptions.signal?.removeEventListener('abort', onAbort);
        };

        const settleResolve = (value: { exitCode: number | null }) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(value);
        };

        const settleReject = (error: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        };

        const onAbort = () => {
          if (settled || abortGraceTimer) return;
          abortGraceTimer = setTimeout(() => {
            console.warn(
              `[PiShellTool] shell exec did not settle within ${graceMs}ms after abort; forcing settlement`,
            );
            settleReject(new Error('aborted'));
          }, graceMs);
          abortGraceTimer.unref?.();
        };

        if (execOptions.signal) {
          execOptions.signal.addEventListener('abort', onAbort, { once: true });
        }

        if (timeoutMs !== undefined) {
          const hardDeadlineMs = Math.min(MAX_SET_TIMEOUT_MS, timeoutMs + graceMs);
          hardTimeoutTimer = setTimeout(() => {
            console.warn(
              `[PiShellTool] shell exec did not settle within ${graceMs}ms after ${effectiveTimeout}s timeout; forcing settlement`,
            );
            settleReject(new Error(`timeout:${effectiveTimeout}`));
          }, hardDeadlineMs);
          hardTimeoutTimer.unref?.();
        }

        void Promise.try(() =>
          baseOps.exec(command, cwd, {
            ...execOptions,
            timeout: effectiveTimeout,
          }),
        ).then(settleResolve, settleReject);
      });
    },
  };
}

/**
 * Builds a Pi-First `powershell` (win32) or `bash` (POSIX) tool definition
 * whose operations enforce bounded timeouts and post-deadline handle-hang
 * settlement, preserving Pi's native schemas and `tool_call` extension hooks.
 */
export function buildGuardedPiShellTool(
  pi: PiShellToolFactoryModules,
  cwd: string,
  options?: GuardedShellToolOptions,
): ToolDefinition | null {
  const platform = options?.platform ?? process.platform;
  if (platform === 'win32') {
    if (!pi.createPowerShellToolDefinition || !pi.createLocalPowerShellOperations) {
      return null;
    }
    const jobRunnerPath = options?.jobRunnerPath ?? resolveDefaultWindowsJobRunnerPath();
    const baseOps = jobRunnerPath
      ? createSupervisedShellOperations({
          platform,
          shellPath: options?.shellPath,
          jobRunnerPath,
        })
      : pi.createLocalPowerShellOperations();
    const operations = wrapShellOperationsWithTimeoutGuard(baseOps, options);
    return pi.createPowerShellToolDefinition(cwd, { operations }) as unknown as ToolDefinition;
  }

  if (!pi.createBashToolDefinition || !pi.createLocalBashOperations) {
    return null;
  }
  const operations = wrapShellOperationsWithTimeoutGuard(
    createSupervisedShellOperations({
      platform,
      shellPath: options?.shellPath,
    }),
    options,
  );
  return pi.createBashToolDefinition(cwd, { operations }) as unknown as ToolDefinition;
}
