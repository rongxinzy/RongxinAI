import type {
  BashOperations,
  createBashToolDefinition,
  createLocalBashOperations,
  createLocalPowerShellOperations,
  createPowerShellToolDefinition,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent';

/** Default bounded timeout (in seconds) when the caller omits `timeout`. */
export const DEFAULT_SHELL_TOOL_TIMEOUT_SECONDS = 300;

/**
 * Extra grace period (ms) after timeout or abort before forcing settlement if
 * `waitForChildProcess` hangs on Windows inherited stdout/stderr pipes held open
 * by detached descendants.
 */
export const SHELL_POST_DEADLINE_GRACE_MS = 2_000;

const MAX_SET_TIMEOUT_MS = 2_147_483_647;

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
    const operations = wrapShellOperationsWithTimeoutGuard(
      pi.createLocalPowerShellOperations(),
      options,
    );
    return pi.createPowerShellToolDefinition(cwd, { operations }) as unknown as ToolDefinition;
  }

  if (!pi.createBashToolDefinition || !pi.createLocalBashOperations) {
    return null;
  }
  const operations = wrapShellOperationsWithTimeoutGuard(
    pi.createLocalBashOperations(options?.shellPath ? { shellPath: options.shellPath } : undefined),
    options,
  );
  return pi.createBashToolDefinition(cwd, { operations }) as unknown as ToolDefinition;
}
