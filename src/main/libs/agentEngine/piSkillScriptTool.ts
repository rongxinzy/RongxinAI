import { runManagedSkillScript, type SkillScriptRunResult } from '../skillRuntimeRunner';

export const PiSkillScriptToolName = 'run_skill_script';

type SkillScriptToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  details: Record<string, unknown>;
};

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const resultText = (result: SkillScriptRunResult): string => {
  const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
  const truncationWarning =
    result.stdoutTruncated || result.stderrTruncated
      ? 'Skill script output was truncated at 1 MiB per stream.'
      : '';
  if (result.ok) {
    return [output || `Skill script completed successfully (${result.runtime}).`, truncationWarning]
      .filter(Boolean)
      .join('\n');
  }
  return [
    `Skill script failed [${result.errorCode || 'SKILL_SCRIPT_FAILED'}].`,
    result.error,
    output,
    truncationWarning,
  ]
    .filter(Boolean)
    .join('\n');
};

export function buildPiSkillScriptTool(options: {
  workspaceRoot: string;
  allowedSkillIds: string[];
  skillRoots?: Readonly<Record<string, string>>;
  getSkillSelection?: () => {
    skillIds: readonly string[] | undefined;
    skillRoots: Readonly<Record<string, string>>;
  };
}): Record<string, unknown> {
  return {
    name: PiSkillScriptToolName,
    label: 'Run Skill Script',
    description:
      'Run a bundled Skill script with the application-managed runtime. ' +
      'Use this for Python, Node, PowerShell, or Bash scripts from a selected Skill; ' +
      'do not invoke python3, node, npm, or bash directly for a bundled Skill script. ' +
      'The script path must be relative to the selected Skill directory.',
    promptSnippet: 'Run a bundled Skill script with the application-managed runtime.',
    promptGuidelines: [
      'Bundled Skill scripts run through the `run_skill_script` tool; check `skill_runtime_capabilities` for environment readiness first, and never invoke them with `python`/`python3` on a Skills directory path.',
    ],
    parameters: {
      type: 'object',
      properties: {
        skillId: {
          type: 'string',
          description: 'The selected Skill id, such as xlsx, docx, pdf, or presentation-studio.',
        },
        script: {
          type: 'string',
          description: 'A relative script path inside that Skill, such as scripts/xlsx_reader.py.',
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: 'Arguments passed as an argv array; do not build a shell command string.',
        },
        timeoutMs: { type: 'number', minimum: 1000, maximum: 900000 },
        confirmDependencyInstall: {
          type: 'boolean',
          description:
            'Set to true only after the user agreed to download a large missing dependency set ' +
            '(for example the CAD or statistics packages). Small dependency sets install automatically.',
        },
      },
      required: ['skillId', 'script'],
      additionalProperties: false,
    },
    execute: async (
      _toolCallId: string,
      params: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<SkillScriptToolResult> => {
      const skillId = text(params.skillId);
      const selection = options.getSkillSelection?.();
      const allowedSkillIds = selection?.skillIds ?? options.allowedSkillIds;
      const script = text(params.script);
      const args = Array.isArray(params.args)
        ? params.args.filter((value): value is string => typeof value === 'string')
        : [];
      const selectedSkillIds = allowedSkillIds.map(value => value.trim()).filter(Boolean);
      if (!skillId || !selectedSkillIds.includes(skillId)) {
        const requested = skillId || '(missing skillId)';
        if (selectedSkillIds.length === 0) {
          throw new Error(
            `Skill script denied [SKILL_NOT_SELECTED]: ${requested}. ` +
              'No skills are currently selected in this session. ' +
              'For general Python or office-file tasks (such as Excel, PDF, or Word), ' +
              'use `python_execute` directly (the bundled office/PDF core is already available).',
          );
        }
        throw new Error(
          `Skill script denied [SKILL_NOT_SELECTED]: ${requested} is not selected in this session. ` +
            `Currently selected skills: ${selectedSkillIds.join(', ')}.`,
        );
      }

      const result = await runManagedSkillScript({
        skillId,
        script,
        args,
        workspaceRoot: options.workspaceRoot,
        skillsRoot: (selection?.skillRoots ?? options.skillRoots)?.[skillId],
        timeoutMs: typeof params.timeoutMs === 'number' ? params.timeoutMs : undefined,
        confirmDependencyInstall: params.confirmDependencyInstall === true,
        signal,
      });
      // Pi marks a normally resolved custom tool as successful, even with ok:false.
      if (!result.ok) throw new Error(resultText(result));
      return {
        content: [{ type: 'text', text: resultText(result) }],
        details: {
          ...result,
          command: result.command,
          args: result.args,
        },
      };
    },
  };
}
