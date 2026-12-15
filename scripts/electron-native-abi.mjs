#!/usr/bin/env node
/**
 * Guard for the Electron dev launch: `npm test` rebuilds better-sqlite3 against
 * Node's ABI and restores Electron's ABI afterwards, so launching the app inside
 * that window dies later with an opaque `ERR_DLOPEN_FAILED` inside `initStore`.
 *
 * CLI: `node scripts/electron-native-abi.mjs [projectRoot]` — exits non-zero with
 * the fix command when the native module is built for the wrong ABI.
 */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const NATIVE_MODULE = 'better-sqlite3';
export const NativeAbiStatus = {
  Compatible: 'electron-abi',
  Incompatible: 'incompatible-abi',
  Unavailable: 'unavailable',
};
export const NativeAbiProbeExitCode = { Compatible: 0, Unavailable: 1, Incompatible: 2 };
const NATIVE_ABI_PROBE_TIMEOUT_MS = 10_000;
const probePath = fileURLToPath(new URL('./electron-native-abi-probe.cjs', import.meta.url));

/** Classify errors from the target Electron process, never from the host Node. */
export const classifyNativeAbi = error => {
  if (!error) {
    return NativeAbiStatus.Compatible;
  }
  const message = String(error?.message ?? error);
  return /NODE_MODULE_VERSION/.test(message)
    ? NativeAbiStatus.Incompatible
    : NativeAbiStatus.Unavailable;
};

export const inspectNativeAbi = async projectRoot => {
  try {
    const requireFromProject = createRequire(path.join(projectRoot, 'package.json'));
    const electronBinary = requireFromProject('electron');
    // A mismatch under host Node does not prove compatibility with Electron.
    // Load the addon in the actual installed Electron, without booting the app.
    const { NODE_OPTIONS: _nodeOptions, NODE_PATH: _nodePath, ...env } = process.env;
    return await new Promise(resolve => {
      const child = spawn(electronBinary, [probePath, path.resolve(projectRoot)], {
        cwd: projectRoot,
        env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: 'ignore',
        windowsHide: true,
      });
      let settled = false;
      let timedOut = false;
      let forceKillTimer;
      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill();
        forceKillTimer = setTimeout(() => child.kill('SIGKILL'), 1_000);
      }, NATIVE_ABI_PROBE_TIMEOUT_MS);
      const finish = status => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearTimeout(forceKillTimer);
        resolve(status);
      };
      child.once('error', () => finish(NativeAbiStatus.Unavailable));
      child.once('close', (code, signal) => {
        if (timedOut || signal) return finish(NativeAbiStatus.Unavailable);
        if (code === NativeAbiProbeExitCode.Compatible) return finish(NativeAbiStatus.Compatible);
        if (code === NativeAbiProbeExitCode.Incompatible) {
          return finish(NativeAbiStatus.Incompatible);
        }
        finish(NativeAbiStatus.Unavailable);
      });
    });
  } catch {
    return NativeAbiStatus.Unavailable;
  }
};

const FIX_COMMAND = 'npm run rebuild:electron-native';

export const describeNativeAbi = status => {
  if (status === NativeAbiStatus.Incompatible) {
    return [
      `[native-abi] ${NATIVE_MODULE} does not match the installed Electron's ABI.`,
      `[native-abi] The app would crash in initStore with ERR_DLOPEN_FAILED.`,
      `[native-abi] Run: ${FIX_COMMAND}`,
    ].join('\n');
  }
  if (status === NativeAbiStatus.Unavailable) {
    return [
      `[native-abi] Electron could not verify ${NATIVE_MODULE}.`,
      `[native-abi] Run: bun install  (then ${FIX_COMMAND} if the app still fails)`,
    ].join('\n');
  }
  return `[native-abi] ${NATIVE_MODULE} is built for Electron.`;
};

const scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (scriptPath === fileURLToPath(import.meta.url)) {
  const projectRoot = path.resolve(process.argv[2] ?? path.join(path.dirname(scriptPath), '..'));
  inspectNativeAbi(projectRoot).then(status => {
    console.log(describeNativeAbi(status));
    process.exitCode = status === NativeAbiStatus.Compatible ? 0 : 1;
  });
}
