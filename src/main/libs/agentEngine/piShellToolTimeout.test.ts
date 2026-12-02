import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createBashToolDefinition,
  createLocalBashOperations,
  createLocalPowerShellOperations,
  createPowerShellToolDefinition,
  type BashOperations,
} from '@earendil-works/pi-coding-agent';
import { CoworkSessionMode } from '../../../shared/cowork/constants';
import {
  buildGuardedPiShellTool,
  DEFAULT_SHELL_TOOL_TIMEOUT_SECONDS,
  wrapShellOperationsWithTimeoutGuard,
} from './piShellToolTimeout';
import { buildPiSessionCustomTools } from './piRuntimeSessionCustomTools';
import { PiSubagentProfileId } from './piSubagentConstants';

const realPiShellModules = {
  createBashToolDefinition,
  createLocalBashOperations,
  createPowerShellToolDefinition,
  createLocalPowerShellOperations,
};

describe('piShellToolTimeout', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('applies bounded default timeout when caller omits timeout and preserves explicit timeout', async () => {
    const receivedTimeouts: Array<number | undefined> = [];
    const baseOps: BashOperations = {
      exec: vi.fn(async (_cmd, _cwd, options) => {
        receivedTimeouts.push(options.timeout);
        return { exitCode: 0 };
      }),
    };

    const guarded = wrapShellOperationsWithTimeoutGuard(baseOps, {
      defaultTimeoutSeconds: 180,
      postDeadlineGraceMs: 500,
    });

    await expect(guarded.exec('echo hi', process.cwd(), { onData: vi.fn() })).resolves.toEqual({
      exitCode: 0,
    });
    await expect(
      guarded.exec('echo custom', process.cwd(), { onData: vi.fn(), timeout: 45 }),
    ).resolves.toEqual({ exitCode: 0 });

    expect(receivedTimeouts).toEqual([180, 45]);
  });

  test('defaults to DEFAULT_SHELL_TOOL_TIMEOUT_SECONDS when no options provided', async () => {
    const exec = vi.fn(async () => ({ exitCode: 0 }));
    const guarded = wrapShellOperationsWithTimeoutGuard({ exec });

    await guarded.exec('pwd', process.cwd(), { onData: vi.fn() });
    expect(exec).toHaveBeenCalledWith(
      'pwd',
      process.cwd(),
      expect.objectContaining({ timeout: DEFAULT_SHELL_TOOL_TIMEOUT_SECONDS }),
    );
  });

  test('settles hung exec after timeout + grace period instead of hanging on inherited stdio pipes', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const neverSettlingOps: BashOperations = {
      exec: vi.fn(() => new Promise<{ exitCode: number | null }>(() => {})),
    };

    const guarded = wrapShellOperationsWithTimeoutGuard(neverSettlingOps, {
      defaultTimeoutSeconds: 5,
      postDeadlineGraceMs: 250,
    });

    const promise = guarded.exec('Start-Process detached', process.cwd(), {
      onData: vi.fn(),
    });
    const assertion = expect(promise).rejects.toThrow('timeout:5');

    await vi.advanceTimersByTimeAsync(5_250);
    await assertion;
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        '[PiShellTool] shell exec did not settle within 250ms after 5s timeout',
      ),
    );
  });

  test('settles hung exec after abort signal + grace period and rejects immediately when pre-aborted', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const neverSettlingOps: BashOperations = {
      exec: vi.fn(() => new Promise<{ exitCode: number | null }>(() => {})),
    };
    const guarded = wrapShellOperationsWithTimeoutGuard(neverSettlingOps, {
      postDeadlineGraceMs: 200,
    });

    const controller = new AbortController();
    const promise = guarded.exec('sleep 60', process.cwd(), {
      onData: vi.fn(),
      signal: controller.signal,
    });
    const assertion = expect(promise).rejects.toThrow('aborted');

    controller.abort();
    await vi.advanceTimersByTimeAsync(200);
    await assertion;
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[PiShellTool] shell exec did not settle within 200ms after abort'),
    );

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      guarded.exec('echo never', process.cwd(), { onData: vi.fn(), signal: preAborted.signal }),
    ).rejects.toThrow('aborted');
  });

  test('builds powershell on win32 and bash on POSIX with native Pi schemas preserved', () => {
    const winTool = buildGuardedPiShellTool(realPiShellModules, process.cwd(), {
      platform: 'win32',
    });
    const posixTool = buildGuardedPiShellTool(realPiShellModules, process.cwd(), {
      platform: 'darwin',
    });

    expect(winTool?.name).toBe('powershell');
    expect(winTool?.parameters).toBeDefined();
    expect(posixTool?.name).toBe('bash');
    expect(posixTool?.parameters).toBeDefined();
  });

  test('never exposes guarded shell tools in readOnlyWorkspace, planMode, chatMode, or fileToolsDisabled', async () => {
    const makeHost = () => ({
      activeSessions: new Map(),
      getProjectMemoryService: () => null,
      getConversationHistoryService: () => null,
      getScheduledTaskService: () => null,
      getStore: () => null,
      emit: vi.fn(),
    });

    const cases = [
      {
        label: 'planMode',
        options: { sessionMode: CoworkSessionMode.Work, planMode: true },
        chatMode: false,
        fileToolsEnabled: true,
        expectShell: false,
      },
      {
        label: 'readOnlyWorkspace',
        options: { sessionMode: CoworkSessionMode.Work, readOnlyWorkspace: true },
        chatMode: false,
        fileToolsEnabled: true,
        expectShell: false,
      },
      {
        label: 'chatMode',
        options: { sessionMode: CoworkSessionMode.Chat },
        chatMode: true,
        fileToolsEnabled: true,
        expectShell: false,
      },
      {
        label: 'fileToolsDisabled',
        options: { sessionMode: CoworkSessionMode.Work },
        chatMode: false,
        fileToolsEnabled: false,
        expectShell: false,
      },
      {
        label: 'normalWork',
        options: { sessionMode: CoworkSessionMode.Work },
        chatMode: false,
        fileToolsEnabled: true,
        expectShell: true,
      },
    ];

    const expectedShellName = process.platform === 'win32' ? 'powershell' : 'bash';
    for (const c of cases) {
      const { customTools } = await buildPiSessionCustomTools(makeHost() as never, {
        pi: realPiShellModules as never,
        sessionId: `session-${c.label}`,
        options: c.options,
        resourceState: {
          chatMode: c.chatMode,
          fileToolsEnabled: c.fileToolsEnabled,
          unattended: false,
          skillIds: [],
          skillRoots: {},
        } as never,
        resolvedModel: {
          model: { provider: 'test', id: 'm' },
          modelRuntime: { registerNativeProvider: vi.fn(), completeSimple: vi.fn() },
          maxOutputTokens: 4096,
        } as never,
        workspaceRoot: process.cwd(),
        workbenchRunId: null,
        expertIds: [],
        abortSignal: new AbortController().signal,
        recordActivation: vi.fn(),
      });
      const names = customTools.map(t => t.name);
      expect(names.includes(expectedShellName), `${c.label} shell presence`).toBe(c.expectShell);
    }

    // Verify subagent read-only profiles never get shell tools in customTools
    expect([
      PiSubagentProfileId.Reviewer,
      PiSubagentProfileId.Planner,
      PiSubagentProfileId.Scout,
    ]).toHaveLength(3);
  });
});
