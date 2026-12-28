import { execFile } from 'child_process';
import { promisify } from 'util';

import type { LlamaCppRuntimeListDevicesResult } from '../../shared/llamacpp';
import { resolveLlamaCppRuntimeMetadata } from './llamacppRuntimePaths';
import { buildLlamaCppServeEnv, parseLlamaCppListDevicesOutput } from './llamacppServe';

// A newly unpacked CUDA runtime can take more than ten seconds to enumerate devices.
const WINDOWS_DEVICE_PROBE_TIMEOUT_MS = 30_000;
const DEVICE_PROBE_TIMEOUT_MS = 10_000;

type ExecFileRunner = (
  file: string,
  args: string[],
  options: {
    env: NodeJS.ProcessEnv;
    encoding: 'utf8';
    maxBuffer: number;
    timeout: number;
    signal?: AbortSignal;
    windowsHide: boolean;
  },
) => Promise<{ stdout: string; stderr: string }>;

const execFileAsync = promisify(execFile);
const defaultExecFileRunner: ExecFileRunner = (file, args, options) =>
  execFileAsync(file, args, options);

export async function listLlamaCppRuntimeDevices(input: {
  executablePath: string;
  platform: NodeJS.Platform;
  baseEnv?: NodeJS.ProcessEnv;
  runner?: ExecFileRunner;
  signal?: AbortSignal;
}): Promise<LlamaCppRuntimeListDevicesResult> {
  const runner = input.runner ?? defaultExecFileRunner;
  const metadata = resolveLlamaCppRuntimeMetadata(input.executablePath);
  const windows = input.platform === 'win32';
  const timeout = windows ? WINDOWS_DEVICE_PROBE_TIMEOUT_MS : DEVICE_PROBE_TIMEOUT_MS;
  for (let attempt = 1; ; attempt++) {
    input.signal?.throwIfAborted();
    const start = performance.now();
    try {
      const { stdout, stderr } = await runner(input.executablePath, ['--list-devices'], {
        env: buildLlamaCppServeEnv(
          input.baseEnv ?? process.env,
          input.executablePath,
          input.platform,
        ),
        encoding: 'utf8',
        maxBuffer: 256 * 1024,
        timeout,
        signal: input.signal,
        windowsHide: true,
      });
      const rawOutput = [stdout, stderr].filter(Boolean).join(stderr ? '\n' : '');
      return {
        success: true,
        executablePath: input.executablePath,
        runtimeTargetId: metadata.runtimeTargetId,
        rawOutput,
        devices: parseLlamaCppListDevicesOutput(rawOutput),
      };
    } catch (error) {
      input.signal?.throwIfAborted();
      const failure = error as
        | (NodeJS.ErrnoException & { killed?: boolean; signal?: string })
        | null;
      const elapsed = Math.round(performance.now() - start);
      const timedOut =
        failure?.code === 'ETIMEDOUT' ||
        (failure?.killed === true && failure.signal === 'SIGTERM' && elapsed >= timeout - 1);
      const message = error instanceof Error ? error.message : String(error);
      const detail = `Device probe attempt ${attempt} failed after ${elapsed} ms (code=${failure?.code ?? 'none'}, signal=${failure?.signal ?? 'none'}, timeout=${timedOut}): ${message.slice(0, 1024)}`;
      console.warn('[LocalInference]', detail);
      if (windows && attempt === 1 && timedOut) continue;
      return {
        success: false,
        executablePath: input.executablePath,
        runtimeTargetId: metadata.runtimeTargetId,
        devices: [],
        ...(timedOut ? { timedOut: true } : {}),
        error: detail,
      };
    }
  }
}
