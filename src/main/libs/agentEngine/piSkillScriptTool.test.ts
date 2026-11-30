import { runAgentLoop, type AgentEvent, type AgentTool } from '@earendil-works/pi-agent-core';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Model,
} from '@earendil-works/pi-ai';
import { beforeEach, expect, test, vi } from 'vitest';

vi.mock('../skillRuntimeRunner', () => ({ runManagedSkillScript: vi.fn() }));
import { runManagedSkillScript, type SkillScriptRunResult } from '../skillRuntimeRunner';
import {
  buildPiSkillScriptTool,
  PI_SKILL_SCRIPT_MAX_OUTPUT_CHARS,
  PiSkillScriptToolName,
} from './piSkillScriptTool';
import { PiToolEventType } from './constants';
import { PiMessageRole } from './piSubagentExecution';
import { PiAssistantStopReason, PiContentBlockType } from './piToolConstants';

const model: Model<'openai-completions'> = {
  id: 'test',
  name: 'Test',
  api: 'openai-completions',
  provider: 'openai',
  baseUrl: 'http://unused.invalid',
  reasoning: false,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32768,
  maxTokens: 4096,
};
const result: SkillScriptRunResult = {
  ok: false,
  status: 'failed',
  errorCode: 'SKILL_SCRIPT_FAILED',
  error: 'exit code 1',
  runtime: 'python',
  command: '/managed/python',
  args: [],
  scriptPath: '/skills/pdf/check.py',
  exitCode: 1,
  stdout: 'partial output',
  stderr: 'ModuleNotFoundError: missing library',
  durationMs: 1,
  timedOut: false,
};

beforeEach(() => {
  vi.mocked(runManagedSkillScript).mockReset();
});

async function runTool(
  allowedSkillIds: string[],
  skillRoots?: Readonly<Record<string, string>>,
): Promise<AgentEvent[]> {
  const tool = buildPiSkillScriptTool({
    workspaceRoot: '/workspace',
    allowedSkillIds,
    skillRoots,
  }) as unknown as AgentTool;
  const events: AgentEvent[] = [];
  const assistant: AssistantMessage = {
    role: PiMessageRole.Assistant,
    api: model.api,
    provider: model.provider,
    model: model.id,
    content: [
      {
        type: PiContentBlockType.ToolCall,
        id: 'call',
        name: PiSkillScriptToolName,
        arguments: { skillId: 'pdf', script: 'check.py' },
      },
    ],
    stopReason: PiAssistantStopReason.ToolUse,
    timestamp: 1,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  await runAgentLoop(
    [],
    { systemPrompt: '', messages: [], tools: [tool] },
    {
      model,
      convertToLlm: () => [],
      // pi 0.87 removed shouldStopAfterTurn; finishTurn with action "end"
      // preserves this harness's single-turn semantics.
      finishTurn: () => ({ action: 'end' }),
    },
    event => {
      events.push(event);
    },
    undefined,
    () => {
      const stream = createAssistantMessageEventStream();
      stream.push({ type: 'done', reason: PiAssistantStopReason.ToolUse, message: assistant });
      return stream;
    },
  );
  return events;
}

test('Pi emits an error tool result for failed scripts and retains diagnostics', async () => {
  vi.mocked(runManagedSkillScript).mockResolvedValue(result);
  const events = await runTool(['pdf']);
  const end = events.find(event => event.type === PiToolEventType.ExecutionEnd);
  expect(end).toMatchObject({ isError: true });
  const encoded = JSON.stringify(end);
  expect(encoded).toContain(result.errorCode);
  expect(encoded).toContain(result.stderr);
  expect(encoded).toContain(result.stdout);
});

test('Pi emits an error without executing an unselected skill', async () => {
  const events = await runTool([]);
  const end = events.find(event => event.type === PiToolEventType.ExecutionEnd);
  expect(end).toMatchObject({
    isError: true,
  });
  const encoded = JSON.stringify(end);
  expect(encoded).toContain('SKILL_NOT_SELECTED');
  expect(encoded).toContain('No skills are currently selected');
  expect(encoded).toContain('python_execute');
  expect(runManagedSkillScript).not.toHaveBeenCalled();
});

test('SKILL_NOT_SELECTED lists selected skills when other skills are active', async () => {
  const tool = buildPiSkillScriptTool({
    workspaceRoot: '/workspace',
    allowedSkillIds: ['docx', 'pptx'],
  }) as unknown as AgentTool;
  await expect(
    tool.execute('other', { skillId: 'xlsx', script: 'scripts/xlsx_reader.py' }),
  ).rejects.toThrow(
    /SKILL_NOT_SELECTED.*xlsx is not selected.*Currently selected skills: docx, pptx/,
  );
  expect(runManagedSkillScript).not.toHaveBeenCalled();
});

test('SKILL_NOT_SELECTED directs to python_execute when no skills are selected', async () => {
  const tool = buildPiSkillScriptTool({
    workspaceRoot: '/workspace',
    allowedSkillIds: [],
  }) as unknown as AgentTool;
  await expect(
    tool.execute('empty', { skillId: 'xlsx', script: 'scripts/xlsx_reader.py' }),
  ).rejects.toThrow(/SKILL_NOT_SELECTED.*No skills are currently selected.*python_execute/);
  expect(runManagedSkillScript).not.toHaveBeenCalled();
});

test('Pi reports successful scripts normally', async () => {
  vi.mocked(runManagedSkillScript).mockResolvedValue({
    ...result,
    ok: true,
    status: 'completed',
    exitCode: 0,
    error: undefined,
    errorCode: undefined,
    stderr: '',
  });
  const events = await runTool(['pdf']);
  expect(events.find(event => event.type === PiToolEventType.ExecutionEnd)).toMatchObject({
    isError: false,
  });
});

test('passes the trusted root for nested expert skills to the runner', async () => {
  vi.mocked(runManagedSkillScript).mockResolvedValue({
    ...result,
    ok: true,
    status: 'completed',
    exitCode: 0,
    error: undefined,
    errorCode: undefined,
    stderr: '',
  });
  await runTool(['pdf'], { pdf: '/skills' });
  expect(runManagedSkillScript).toHaveBeenCalledWith(
    expect.objectContaining({ skillsRoot: '/skills' }),
  );
});

test('reads the current selection and root when a skill is added during execution', async () => {
  let selection: { skillIds: string[]; skillRoots: Record<string, string> } = {
    skillIds: [],
    skillRoots: {},
  };
  const tool = buildPiSkillScriptTool({
    workspaceRoot: '/workspace',
    allowedSkillIds: [],
    getSkillSelection: () => selection,
  }) as unknown as AgentTool;
  await expect(tool.execute('before', { skillId: 'pdf', script: 'check.py' })).rejects.toThrow(
    'SKILL_NOT_SELECTED',
  );
  selection = { skillIds: ['pdf'], skillRoots: { pdf: '/expert' } };
  vi.mocked(runManagedSkillScript).mockResolvedValue({
    ...result,
    ok: true,
    status: 'completed',
    exitCode: 0,
  });
  await tool.execute('after', { skillId: 'pdf', script: 'check.py' });
  expect(runManagedSkillScript).toHaveBeenCalledWith(
    expect.objectContaining({ skillsRoot: '/expert' }),
  );
  selection = { skillIds: [], skillRoots: {} };
  await expect(tool.execute('removed', { skillId: 'pdf', script: 'check.py' })).rejects.toThrow(
    'SKILL_NOT_SELECTED',
  );
});

test('caps oversized stdout/stderr within PI_SKILL_SCRIPT_MAX_OUTPUT_CHARS on success and failure', async () => {
  const bigStdout = 'STDOUT-HEAD-' + 'x'.repeat(200_000) + '-STDOUT-TAIL';
  const bigStderr = 'STDERR-HEAD-' + 'y'.repeat(200_000) + '-TRACEBACK-END';

  const tool = buildPiSkillScriptTool({
    workspaceRoot: '/workspace',
    allowedSkillIds: ['pdf'],
  }) as unknown as AgentTool;

  vi.mocked(runManagedSkillScript).mockResolvedValue({
    ...result,
    ok: true,
    status: 'completed',
    exitCode: 0,
    error: undefined,
    errorCode: undefined,
    stdout: bigStdout,
    stderr: '',
  });
  const okResult = await tool.execute('ok-large', { skillId: 'pdf', script: 'check.py' });
  const okText = (okResult.content[0] as { text: string }).text;
  expect(okText.length).toBeLessThanOrEqual(PI_SKILL_SCRIPT_MAX_OUTPUT_CHARS);
  expect(okText).toContain('STDOUT-HEAD-');
  expect(okText).toContain('-STDOUT-TAIL');

  vi.mocked(runManagedSkillScript).mockResolvedValue({
    ...result,
    ok: false,
    status: 'failed',
    errorCode: 'SKILL_SCRIPT_FAILED',
    error: 'exit code 1',
    stdout: bigStdout,
    stderr: bigStderr,
  });
  let errMessage = '';
  try {
    await tool.execute('err-large', { skillId: 'pdf', script: 'check.py' });
  } catch (err) {
    errMessage = err instanceof Error ? err.message : String(err);
  }
  expect(errMessage.length).toBeLessThanOrEqual(PI_SKILL_SCRIPT_MAX_OUTPUT_CHARS);
  expect(errMessage).toContain('SKILL_SCRIPT_FAILED');
  expect(errMessage).toContain('-TRACEBACK-END');
});
