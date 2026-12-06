/**
 * Template expansion and stdio command resolution for MCP servers.
 */
import { app } from 'electron';
import fs from 'fs';
import path from 'path';

import type { McpServerRecord } from '../mcpStore';
import { runCommandCapture } from '../skills/processRunner';
import { getElectronNodeRuntimePath, getEnhancedEnv } from './coworkUtil';
import { NpmCli, resolveBundledNpmRuntime } from './npmRuntime';
import { appendPythonRuntimeToEnv, getBundledPythonRoot, getUserPythonRoot } from './pythonRuntime';
import {
  appendUvRuntimeToEnv,
  configureUvForManagedPython,
  findBundledUvExecutable,
} from './uvRuntime';

const log = (level: string, msg: string) => {
  const formatted = `[McpBridge:SDK][${level}] ${msg}`;
  if (level === 'ERROR') {
    console.error(formatted);
  } else if (level === 'WARN') {
    console.warn(formatted);
  } else {
    console.log(formatted);
  }
};

/** Expand connector placeholders such as ${TOKEN} from the server's stored env. */
export function expandMcpTemplate(value: string, env?: Record<string, string>): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, key: string) => {
    const replacement = env?.[key];
    return replacement === undefined ? `\${${key}}` : replacement;
  });
}

export function unresolvedMcpTemplateKeys(values: Array<string | undefined>): string[] {
  const keys = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
      keys.add(match[1]);
    }
  }
  return [...keys].sort();
}

// ── Windows hidden-subprocess init script ────────────────────────
const WINDOWS_HIDE_INIT_SCRIPT_NAME = 'mcp-bridge-windows-hide-init.js';
const WINDOWS_HIDE_INIT_SCRIPT_CONTENT = [
  '// Auto-generated: hide subprocess console windows on Windows',
  'const cp = require("child_process");',
  'for (const fn of ["spawn", "execFile"]) {',
  '  const original = cp[fn];',
  '  cp[fn] = function(file, args, options) {',
  '    const addWindowsHide = (o) => ({ ...(o || {}), windowsHide: true });',
  '    if (typeof args === "function" || args === undefined) {',
  '      return original.call(this, file, addWindowsHide(undefined), args);',
  '    }',
  '    return original.call(this, file, addWindowsHide(args), options);',
  '  };',
  '}',
  '',
].join('\n');

function ensureWindowsHideInitScript(): string | null {
  if (process.platform !== 'win32') return null;
  try {
    const dir = path.join(app.getPath('userData'), 'mcp-bridge', 'bin');
    fs.mkdirSync(dir, { recursive: true });
    const scriptPath = path.join(dir, WINDOWS_HIDE_INIT_SCRIPT_NAME);
    const existing = fs.existsSync(scriptPath) ? fs.readFileSync(scriptPath, 'utf8') : '';
    if (existing !== WINDOWS_HIDE_INIT_SCRIPT_CONTENT) {
      fs.writeFileSync(scriptPath, WINDOWS_HIDE_INIT_SCRIPT_CONTENT, 'utf8');
    }
    return scriptPath;
  } catch (e) {
    log(
      'WARN',
      `Failed to create Windows hide init script: ${e instanceof Error ? e.message : String(e)}`,
    );
    return null;
  }
}

function prependRequireArg(args: string[], scriptPath: string): string[] {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '--require' && args[i + 1] === scriptPath) return args;
  }
  return ['--require', scriptPath, ...args];
}

// ── Command resolution ────────────────────────────────────────────

export interface ResolvedStdioCommand {
  command: string;
  args: string[];
  env: Record<string, string> | undefined;
}

/**
 * Check whether a system-installed Node.js runtime is available on the PATH.
 * Caches the in-flight promise for the lifetime of the process to avoid
 * repeated lookups; the lookup itself never blocks the main thread.
 */
let _systemNodePathPromise: Promise<string | null> | undefined;

function findSystemNodePathAsync(): Promise<string | null> {
  _systemNodePathPromise ??= (async () => {
    try {
      const whichCmd = process.platform === 'win32' ? 'where' : 'which';
      const { stdout } = await runCommandCapture(whichCmd, ['node'], { timeoutMs: 5000 });
      const resolved = stdout.trim().split(/\r?\n/)[0]?.trim();
      if (resolved) {
        log('INFO', `System Node.js found: ${resolved}`);
        return resolved;
      }
    } catch {
      /* ignore */
    }
    log('INFO', 'System Node.js not found on PATH');
    return null;
  })();
  return _systemNodePathPromise;
}

/**
 * Check if a command is a node/npx/npm variant.
 */
function isNodeCommand(normalized: string): 'node' | 'npx' | 'npm' | null {
  if (
    normalized === 'node' ||
    normalized === 'node.exe' ||
    normalized.endsWith('\\node.cmd') ||
    normalized.endsWith('/node.cmd')
  ) {
    return 'node';
  }
  if (
    normalized === 'npx' ||
    normalized === 'npx.cmd' ||
    normalized.endsWith('\\npx.cmd') ||
    normalized.endsWith('/npx.cmd')
  ) {
    return 'npx';
  }
  if (
    normalized === 'npm' ||
    normalized === 'npm.cmd' ||
    normalized.endsWith('\\npm.cmd') ||
    normalized.endsWith('/npm.cmd')
  ) {
    return 'npm';
  }
  return null;
}

function isPythonCommand(normalized: string): boolean {
  return (
    normalized === 'python' ||
    normalized === 'python.exe' ||
    normalized === 'python3' ||
    normalized === 'python3.exe'
  );
}

function isUvCommand(normalized: string): 'uv' | 'uvx' | null {
  if (normalized === 'uv' || normalized === 'uv.exe') {
    return 'uv';
  }
  if (normalized === 'uvx' || normalized === 'uvx.exe') {
    return 'uvx';
  }
  return null;
}

/**
 * Resolve a stdio MCP server command/args/env for the current platform.
 *
 * node/npx/npm commands use the app-bundled runtime. npm/npx never depend on
 * a user-installed Node.js environment.
 */
export async function resolveStdioCommand(server: McpServerRecord): Promise<ResolvedStdioCommand> {
  const stdioCommand = server.command || '';
  let effectiveCommand = stdioCommand;
  const stdioArgs = server.args || [];
  let effectiveArgs = [...stdioArgs];
  let stdioEnv = server.env && Object.keys(server.env).length > 0 ? { ...server.env } : undefined;
  let shouldInjectWindowsHide = false;

  const electronNodeRuntimePath = getElectronNodeRuntimePath();

  if (['win32', 'darwin', 'linux'].includes(process.platform) && effectiveCommand) {
    const managedRuntimeEnv = configureUvForManagedPython(
      appendUvRuntimeToEnv(appendPythonRuntimeToEnv({ ...(stdioEnv || {}) })),
    );
    stdioEnv = { ...(stdioEnv || {}), ...managedRuntimeEnv };
    const normalized = effectiveCommand.trim().toLowerCase();
    const nodeCommandType = isNodeCommand(normalized);
    const uvCommandType = isUvCommand(normalized);

    if (isPythonCommand(normalized)) {
      const pythonRoots = [getUserPythonRoot(), getBundledPythonRoot()].filter(
        (value): value is string => Boolean(value),
      );
      const bundledPythonPath = pythonRoots
        .map(root =>
          process.platform === 'win32'
            ? path.join(root, 'python.exe')
            : path.join(root, 'bin', 'python3'),
        )
        .find(candidate => fs.existsSync(candidate));
      if (bundledPythonPath) {
        effectiveCommand = bundledPythonPath;
        log('INFO', `"${server.name}": using bundled Python runtime "${bundledPythonPath}"`);
      }
    }

    if (uvCommandType) {
      const bundledUvPath = findBundledUvExecutable(
        process.platform === 'win32'
          ? uvCommandType === 'uv'
            ? 'uv.exe'
            : 'uvx.exe'
          : uvCommandType === 'uv'
            ? 'uv'
            : 'uvx',
      );
      if (bundledUvPath) {
        effectiveCommand = bundledUvPath;
        log('INFO', `"${server.name}": using bundled ${uvCommandType} runtime "${bundledUvPath}"`);
      }
    }

    if (nodeCommandType) {
      const enhancedEnv = await getEnhancedEnv({ includePackageMirrors: true });
      const bundledNpm = resolveBundledNpmRuntime(
        nodeCommandType === 'npx' ? NpmCli.Npx : NpmCli.Npm,
        stdioArgs,
        { ...(stdioEnv || {}), ...enhancedEnv },
      );

      const withElectronNodeEnv = (
        base: Record<string, string> | undefined,
      ): Record<string, string> => ({
        ...(base || {}),
        ELECTRON_RUN_AS_NODE: '1',
        ZHIYUAN_ELECTRON_PATH: electronNodeRuntimePath,
      });

      if (nodeCommandType === 'node') {
        effectiveCommand = electronNodeRuntimePath;
        stdioEnv = withElectronNodeEnv(stdioEnv);
        shouldInjectWindowsHide = true;
        log('INFO', `"${server.name}": using bundled Electron Node runtime`);
      } else if (nodeCommandType === 'npx' && bundledNpm) {
        effectiveCommand = bundledNpm.command;
        effectiveArgs = bundledNpm.args;
        stdioEnv = withElectronNodeEnv(bundledNpm.env);
        shouldInjectWindowsHide = true;
        log('INFO', `"${server.name}": using bundled Electron + npx-cli.js`);
      } else if (nodeCommandType === 'npm' && bundledNpm) {
        effectiveCommand = bundledNpm.command;
        effectiveArgs = bundledNpm.args;
        stdioEnv = withElectronNodeEnv(bundledNpm.env);
        shouldInjectWindowsHide = true;
        log('INFO', `"${server.name}": using bundled Electron + npm-cli.js`);
      } else {
        if (nodeCommandType === 'npm' || nodeCommandType === 'npx') {
          throw new Error(
            'The bundled npm runtime is unavailable. Please reinstall the application.',
          );
        } else {
          const systemNode = await findSystemNodePathAsync();
          if (systemNode) {
            effectiveCommand = systemNode;
            log(
              'WARN',
              `"${server.name}": bundled ${nodeCommandType} shim is unavailable, falling back to system Node.js "${systemNode}"`,
            );
          }
        }
      }
    }
  }

  // macOS packaged: rewrite absolute command pointing to app executable
  if (
    app.isPackaged &&
    process.platform === 'darwin' &&
    stdioCommand &&
    path.isAbsolute(stdioCommand)
  ) {
    const commandCandidates = new Set([stdioCommand, path.resolve(stdioCommand)]);
    const appExecCandidates = new Set([
      process.execPath,
      path.resolve(process.execPath),
      electronNodeRuntimePath,
      path.resolve(electronNodeRuntimePath),
    ]);
    try {
      commandCandidates.add(fs.realpathSync.native(stdioCommand));
    } catch {
      /* ignore */
    }
    try {
      appExecCandidates.add(fs.realpathSync.native(process.execPath));
    } catch {
      /* ignore */
    }
    try {
      appExecCandidates.add(fs.realpathSync.native(electronNodeRuntimePath));
    } catch {
      /* ignore */
    }

    if (Array.from(commandCandidates).some(c => appExecCandidates.has(c))) {
      effectiveCommand = electronNodeRuntimePath;
      stdioEnv = {
        ...(stdioEnv || {}),
        ELECTRON_RUN_AS_NODE: '1',
        ZHIYUAN_ELECTRON_PATH: electronNodeRuntimePath,
      };
      log('INFO', `"${server.name}": rewrote macOS command → Electron helper`);
    }
  }

  // Inject Windows hidden-subprocess preload
  if (process.platform === 'win32' && shouldInjectWindowsHide) {
    const initScript = ensureWindowsHideInitScript();
    if (initScript) {
      effectiveArgs = prependRequireArg(effectiveArgs, initScript);
    }
  }

  return { command: effectiveCommand, args: effectiveArgs, env: stdioEnv };
}
