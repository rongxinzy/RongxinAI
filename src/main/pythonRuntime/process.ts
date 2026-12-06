import { fork, spawn, type ChildProcess } from 'node:child_process';
import { access } from 'node:fs/promises';
import { PythonPackageIndexUrl } from '../libs/pythonPackageIndexes';

export type ProcessResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
  truncated: boolean;
};
const MAX_OUTPUT = 1024 * 1024;

/** Fails closed on Windows when `job-runner.exe` is missing or inaccessible. */
export async function assertWindowsJobRunnerAvailable(
  jobRunnerPath: string | undefined,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (platform !== 'win32') return;
  if (!jobRunnerPath) {
    throw new Error('The Windows Python Job Object helper is missing.');
  }
  try {
    await access(jobRunnerPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new Error(
        `The Windows Python Job Object helper is missing (${jobRunnerPath}). Run "bun run python:build:job-runner" in development or reinstall the application.`,
      );
    }
    throw error;
  }
}

/**
 * Resolves the executable, arguments, and `detached` flag for supervised child
 * execution: Job Object wrapper on Windows, dedicated process group on POSIX.
 */
export function resolveSupervisedSpawnArgs(
  command: string,
  args: string[],
  options: {
    platform?: NodeJS.Platform;
    jobRunnerPath?: string;
    parentPid?: number;
  } = {},
): { command: string; args: string[]; detached: boolean } {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32' && options.jobRunnerPath) {
    return {
      command: options.jobRunnerPath,
      args: [String(options.parentPid ?? process.pid), command, ...args],
      detached: false,
    };
  }
  return {
    command,
    args,
    detached: platform !== 'win32',
  };
}

/**
 * Terminates a supervised child and its entire descendant tree:
 * - Windows: kills the `job-runner.exe` helper so its Job Object closes and terminates all descendants.
 * - POSIX: sends SIGKILL to the child's process group (`-pid`), stopping the group first on macOS.
 */
export function terminateSupervisedProcess(
  child: Pick<ChildProcess, 'pid' | 'kill'>,
  platform: NodeJS.Platform = process.platform,
): void {
  if (!child.pid) return;
  if (platform === 'win32') {
    try {
      child.kill(); // Closing the helper's handle kills its Job.
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
    return;
  }
  if (platform === 'darwin') {
    try {
      process.kill(-child.pid, 'SIGSTOP');
    } catch {
      // Best-effort stop to reduce macOS group-signalling race; SIGKILL still follows.
    }
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    try {
      process.kill(child.pid, 'SIGKILL');
    } catch (fallbackError) {
      if ((fallbackError as NodeJS.ErrnoException).code !== 'ESRCH') throw fallbackError;
    }
  }
}

/** No shell. Windows cannot execute without the real Job Object owner. */
export async function runProcess(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    jobRunnerPath?: string;
  },
): Promise<ProcessResult> {
  options.signal.throwIfAborted();
  await assertWindowsJobRunnerAvailable(options.jobRunnerPath);
  return new Promise((resolve, reject) => {
    const supervisorPath =
      process.platform !== 'win32' ? process.env.ZHIYUAN_PYTHON_RUNNER_ENTRY : undefined;
    const spawnSpec = resolveSupervisedSpawnArgs(command, args, {
      jobRunnerPath: options.jobRunnerPath,
    });
    const child = supervisorPath
      ? fork(supervisorPath, ['--python-process-supervisor'], {
          cwd: options.cwd,
          env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' },
          execArgv: [],
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        })
      : spawn(spawnSpec.command, spawnSpec.args, {
          cwd: options.cwd,
          env: options.env,
          shell: false,
          windowsHide: true,
          detached: spawnSpec.detached,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
    let supervisedExitCode: number | undefined;
    if (supervisorPath) {
      child.on('message', (message: { supervisedExitCode?: number }) => {
        if (typeof message.supervisedExitCode === 'number')
          supervisedExitCode = message.supervisedExitCode;
      });
      child.send?.({ command, args }, () => {});
    }
    let stdout = '',
      stderr = '',
      bytes = 0,
      truncated = false;
    const append = (target: 'stdout' | 'stderr', chunk: Buffer) => {
      const available = Math.max(0, MAX_OUTPUT - bytes);
      bytes += chunk.length;
      if (chunk.length > available) truncated = true;
      const value = chunk.subarray(0, available).toString('utf8');
      if (target === 'stdout') stdout += value;
      else stderr += value;
    };
    child.stdout!.on('data', chunk => append('stdout', chunk));
    child.stderr!.on('data', chunk => append('stderr', chunk));
    const terminate = () => {
      if (!child.pid) return;
      if (supervisorPath) {
        if (child.connected) child.send?.({ cancel: true }, () => {});
        return;
      }
      terminateSupervisedProcess(child);
    };
    const abort = () => {
      terminate();
    };
    options.signal.addEventListener('abort', abort, { once: true });
    if (options.signal.aborted) abort();
    child.once('exit', () => {
      if (process.platform !== 'win32') terminate();
    });
    child.once('error', error => {
      options.signal.removeEventListener('abort', abort);
      reject(error);
    });
    child.once('close', code => {
      options.signal.removeEventListener('abort', abort);
      // A completed script must not leave detached descendants running.
      terminate();
      if (options.signal.aborted)
        reject(options.signal.reason ?? new Error('Python execution cancelled.'));
      else resolve({ stdout, stderr, exitCode: supervisedExitCode ?? code ?? 1, truncated });
    });
  });
}

export function isolatedEnvironment(root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'PATH',
    'Path',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'COMSPEC',
    'PATHEXT',
    'ZHIYUAN_ELECTRON_PATH',
    'ZHIYUAN_NPM_BIN_DIR',
    'ZHIYUAN_NODE_SHIM_ACTIVE',
    'NODE_PATH',
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return {
    ...env,
    UV_CACHE_DIR: root,
    UV_NO_CONFIG: '1',
    UV_PYTHON_DOWNLOADS: 'never',
    UV_NO_PROGRESS: '1',
    PYTHONNOUSERSITE: '1',
    PYTHONSAFEPATH: '1',
    PYTHONUTF8: '1',
  };
}

/** Network transport settings reach the trusted downloader/uv only, not user scripts. */
export function runtimeNetworkEnvironment(root: string): NodeJS.ProcessEnv {
  const env = isolatedEnvironment(root);
  for (const key of [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
    'no_proxy',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'NODE_EXTRA_CA_CERTS',
    'UV_INDEX',
    'UV_DEFAULT_INDEX',
  ])
    if (process.env[key]) env[key] = process.env[key];
  env.NODE_USE_ENV_PROXY = '1';
  // A timeout on an additional index aborts uv's resolution, even with a default index.
  env.UV_DEFAULT_INDEX ||= PythonPackageIndexUrl.Official;
  return env;
}

/** The supervisor survives a killed Runner and owns the command's process group. */
export function startPosixProcessSupervisor(): void {
  if (process.platform === 'win32') throw new Error('Windows must use its Job Object helper.');
  let command: ChildProcess | undefined;
  let started = false;
  let finished = false;
  const terminateGroup = () => {
    if (!command?.pid) return;
    try {
      process.kill(-command.pid, 'SIGKILL');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  };
  const finish = (code: number) => {
    if (finished) return;
    finished = true;
    terminateGroup();
    if (process.connected) process.send?.({ supervisedExitCode: code }, () => process.exit(0));
    else process.exit(0);
  };
  process.once('disconnect', () => finish(125));
  process.once('SIGTERM', () => finish(125));
  process.once('SIGINT', () => finish(125));
  process.on('message', (message: { cancel?: boolean; command?: string; args?: string[] }) => {
    if (message.cancel) {
      finish(125);
      return;
    }
    if (started || finished) return;
    started = true;
    if (typeof message.command !== 'string' || !Array.isArray(message.args)) {
      finish(125);
      return;
    }
    command = spawn(message.command, message.args, {
      cwd: process.cwd(),
      env: process.env,
      shell: false,
      detached: true,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    command.once('error', () => finish(125));
    command.once('exit', code => finish(code ?? 1));
  });
}
