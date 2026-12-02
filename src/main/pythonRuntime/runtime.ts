import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  assertWindowsJobRunnerAvailable,
  type ProcessResult,
  runtimeNetworkEnvironment,
  runProcess,
} from './process';
import {
  type PythonExecuteInput,
  type PythonExecutionResult,
  type PythonRunnerRequest,
} from '../../shared/pythonRuntime';
import { PythonRuntimeOperation } from '../../shared/pythonRuntime/constants';
import { seedPythonBaseline } from './baseline';
import { packageName, validatePackages, resolveSkillRequirements } from './requirements';
import {
  buildWorkspaceExecutionEnv,
  missingRequirements,
  requirementsSatisfied,
} from './workspaceExecution';

const standaloneEnvironmentId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function exists(file: string) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

type PreinstalledRuntime = NonNullable<PythonRunnerRequest['preinstalledRuntime']>;

/**
 * The bundled managed runtime ships with the application (work package G);
 * there is no runtime download. Absolute paths only — the isolated
 * subprocess environment never carries the bundled roots on PATH.
 */
export async function resolvePreinstalledRuntime(
  request: PythonRunnerRequest,
): Promise<{ python: string; uv: string; runtimeId: string; sharedPython?: string }> {
  const preinstalled: PreinstalledRuntime | undefined = request.preinstalledRuntime;
  if (!preinstalled) {
    throw new Error(
      'The managed Python runtime is not bundled with this build. Reinstall the application.',
    );
  }
  for (const label of ['Python interpreter', 'uv'] as const) {
    const path = label === 'Python interpreter' ? preinstalled.pythonPath : preinstalled.uvPath;
    try {
      await access(path);
    } catch {
      throw new Error(`The bundled ${label} is missing (${path}). Reinstall the application.`);
    }
  }
  if (preinstalled.sharedPythonPath) {
    await access(preinstalled.sharedPythonPath);
  }
  return {
    python: preinstalled.pythonPath,
    uv: preinstalled.uvPath,
    runtimeId: preinstalled.runtimeId,
    ...(preinstalled.sharedPythonPath ? { sharedPython: preinstalled.sharedPythonPath } : {}),
  };
}

type EnvironmentRecord = {
  runtimeId: string;
  baselineId: string;
  environmentId: string;
  requirements: string[];
  userRequirements?: string[];
  skillLocks: Record<string, string>;
};

function parsePackageName(requirement: string): string | undefined {
  const trimmed = requirement.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('-')) return undefined;
  try {
    return packageName(trimmed);
  } catch {
    return undefined;
  }
}

function mergeRequirements(base: string[], added: string[]): string[] {
  if (added.length === 0) return [...base];
  const overridden = new Set(added.map(packageName));
  return [...base.filter(requirement => !overridden.has(packageName(requirement))), ...added];
}

async function nonBaselineRequirements(
  requirements: string[],
  uv: string,
  sharedPython: string | undefined,
  run: (command: string, args: string[]) => Promise<ProcessResult>,
): Promise<string[]> {
  if (!sharedPython || requirements.length === 0) return [...requirements];
  const baselineFrozen = await run(uv, ['pip', 'freeze', '--no-config', '--python', sharedPython]);
  if (baselineFrozen.exitCode !== 0)
    throw new Error(`Unable to inspect Python baseline packages: ${baselineFrozen.stderr}`);
  const baselineNames = new Set(
    baselineFrozen.stdout
      .split(/\r?\n/)
      .map(parsePackageName)
      .filter((name): name is string => name !== undefined),
  );
  return requirements.filter(requirement => {
    const name = parsePackageName(requirement);
    return name === undefined || !baselineNames.has(name);
  });
}

const MIN_OPERATION_TIMEOUT_MS = 100;
const DEFAULT_EXECUTION_TIMEOUT_MS = 60_000;
const DEFAULT_PROVISIONING_TIMEOUT_MS = 300_000;
const MAX_STANDARD_TIMEOUT_MS = 600_000;
const MAX_EXTENDED_TIMEOUT_MS = 900_000;

export function resolveOperationTimeouts(request: PythonRunnerRequest): {
  provisioningMs: number;
  executionMs: number;
} {
  const { operation, input } = request;
  const maxTimeoutMs =
    'scriptPath' in input || input.skill ? MAX_EXTENDED_TIMEOUT_MS : MAX_STANDARD_TIMEOUT_MS;
  const clamp = (value: number | undefined, fallback: number, max = maxTimeoutMs) => {
    const resolved = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    return Math.max(MIN_OPERATION_TIMEOUT_MS, Math.min(resolved, max));
  };

  const executionDefault = input.skill
    ? DEFAULT_PROVISIONING_TIMEOUT_MS
    : DEFAULT_EXECUTION_TIMEOUT_MS;
  const executionMs = clamp(input.timeoutMs, executionDefault);

  // For Execute, input.timeoutMs bounds user script execution only; workspace
  // provisioning/seeding/skill install gets its own generous budget (at least 5 min)
  // so cold NTFS seeding never starves or loops under a 60s script timeout.
  const provisioningMs =
    operation === PythonRuntimeOperation.Execute
      ? clamp(
          Math.max(DEFAULT_PROVISIONING_TIMEOUT_MS, executionMs),
          DEFAULT_PROVISIONING_TIMEOUT_MS,
          MAX_EXTENDED_TIMEOUT_MS,
        )
      : clamp(input.timeoutMs, DEFAULT_PROVISIONING_TIMEOUT_MS);

  return { provisioningMs, executionMs };
}

async function withPhaseTimeout<T>(
  parentSignal: AbortSignal,
  timeoutMs: number,
  timeoutMessage: string,
  fn: (phaseSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  parentSignal.throwIfAborted();
  const phaseController = new AbortController();
  const onParentAbort = () => {
    phaseController.abort(parentSignal.reason ?? new Error('Python operation cancelled.'));
  };
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => {
    phaseController.abort(new Error(timeoutMessage));
  }, timeoutMs);
  try {
    return await fn(phaseController.signal);
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

export async function runPythonOperation(
  request: PythonRunnerRequest,
  signal: AbortSignal,
  options?: { timeouts?: { provisioningMs?: number; executionMs?: number } },
): Promise<PythonExecutionResult> {
  const input = request.input;
  const resolvedTimeouts = resolveOperationTimeouts(request);
  const provisioningTimeoutMs =
    options?.timeouts?.provisioningMs ?? resolvedTimeouts.provisioningMs;
  const executionTimeoutMs = options?.timeouts?.executionMs ?? resolvedTimeouts.executionMs;

  await assertWindowsJobRunnerAvailable(request.jobRunnerPath);
  const runtime = await resolvePreinstalledRuntime(request);
  if (input.runtimeId !== undefined && input.runtimeId !== runtime.runtimeId)
    throw new Error('Unsupported Python runtime version.');
  const workspace = await realpath(input.workspace);
  const isWindows = process.platform === 'win32';
  const storageRoot = resolve(request.storageRoot);
  const key = createHash('sha256')
    .update(isWindows ? workspace.toLowerCase() : workspace)
    .digest('hex');
  // The former empty environments remain untouched; new workspaces start with
  // the packaged dependency baseline and never load the old environment layout.
  const stateRoot = join(storageRoot, 'workspaces-v2', key);
  const currentFile = join(stateRoot, 'current.json');
  const uvCacheDir = request.uvCacheDir ?? join(storageRoot, 'uv-cache');
  const env = buildWorkspaceExecutionEnv(uvCacheDir, 'env' in input ? input.env : undefined);
  const networkEnv = runtimeNetworkEnvironment(uvCacheDir);
  const runWithSignal = (phaseSignal: AbortSignal) => (cmd: string, args: string[]) =>
    runProcess(cmd, args, {
      cwd: workspace,
      env: cmd === runtime.uv ? networkEnv : env,
      signal: phaseSignal,
      jobRunnerPath: request.jobRunnerPath,
    });
  // Keep Windows DLL paths short by storing venvs outside the workspace hash directory.
  const environmentRoot = (record: EnvironmentRecord) =>
    isWindows && standaloneEnvironmentId.test(record.environmentId)
      ? join(storageRoot, 'venvs', record.environmentId)
      : join(stateRoot, record.environmentId);
  const pythonIn = (record: EnvironmentRecord) =>
    join(environmentRoot(record), isWindows ? 'Scripts/python.exe' : 'bin/python');

  const provisioned = await withPhaseTimeout(
    signal,
    provisioningTimeoutMs,
    'Python environment provisioning timed out.',
    async provisioningSignal => {
      const run = runWithSignal(provisioningSignal);
      let current: EnvironmentRecord | undefined;
      try {
        current = JSON.parse(await readFile(currentFile, 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (
        current &&
        (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,255}$/.test(current.environmentId) ||
          typeof current.runtimeId !== 'string')
      )
        throw new Error('Invalid Python environment record.');
      if (current) {
        if (!Array.isArray(current.requirements) || current.requirements.length > 4096)
          throw new Error('Invalid Python environment requirements.');
        for (const requirement of current.requirements) validatePackages([requirement]);
        if (current.userRequirements !== undefined) {
          if (!Array.isArray(current.userRequirements) || current.userRequirements.length > 4096)
            throw new Error('Invalid Python environment user requirements.');
          for (const requirement of current.userRequirements) validatePackages([requirement]);
        }
      }
      const baselineManifest = runtime.sharedPython
        ? join(dirname(dirname(runtime.sharedPython)), 'runtime.json')
        : undefined;
      if (baselineManifest && (await stat(baselineManifest)).size > 1024 * 1024)
        throw new Error('The Python dependency baseline manifest is too large.');
      const baselineId = baselineManifest
        ? createHash('sha256')
            .update(await readFile(baselineManifest, { signal: provisioningSignal }))
            .digest('hex')
        : '';
      const skill = input.skill
        ? await resolveSkillRequirements(
            runtime.sharedPython ?? '',
            input.skill,
            provisioningSignal,
          )
        : undefined;
      const explicitRebuild =
        request.operation === PythonRuntimeOperation.Install &&
        'rebuild' in input &&
        Boolean(input.rebuild);
      const versionChanged = Boolean(
        current && (current.runtimeId !== runtime.runtimeId || current.baselineId !== baselineId),
      );
      const rebuild = explicitRebuild || versionChanged;
      const packages =
        request.operation === PythonRuntimeOperation.Install && 'packages' in input
          ? validatePackages(input.packages)
          : [];
      if (
        request.operation === PythonRuntimeOperation.Install &&
        packages.length === 0 &&
        !explicitRebuild
      )
        throw new Error('At least one package or an explicit rebuild is required.');
      if (
        request.operation === PythonRuntimeOperation.Execute &&
        !('scriptPath' in input && typeof input.scriptPath === 'string') &&
        (!('code' in input) || typeof input.code !== 'string' || input.code.length > 1024 * 1024)
      )
        throw new Error('Python code must be at most 1 MiB.');

      const skillRequirements = skill
        ? [
            ...skill.requirements,
            ...(skill.lock &&
            (rebuild || current?.skillLocks?.[skill.skillId] !== skill.lock.sha256)
              ? (skill.lockedRequirements ?? [])
              : []),
          ]
        : [];
      // Skip pythonIn(current) when rebuilding so a stale/broken old interpreter
      // never blocks atomic replacement from runtime.sharedPython.
      const needsSkillInstall = Boolean(
        skill &&
        !rebuild &&
        (!current || !(await requirementsSatisfied(pythonIn(current), skillRequirements, run))),
      );
      if (
        needsSkillInstall &&
        skill?.confirmationPackages?.length &&
        !input.skill?.confirmDependencyInstall
      )
        throw new Error(
          `Skill dependencies require confirmation for ${skill.skillId}: ${skill.confirmationPackages.join(', ')}. Ask the user to confirm this download, then retry with confirmDependencyInstall=true.`,
        );
      let installOutput = { stdout: '', stderr: '', exitCode: 0, truncated: false };
      const install = request.operation === PythonRuntimeOperation.Install || needsSkillInstall;
      const relocate = isWindows && current && !standaloneEnvironmentId.test(current.environmentId);
      if (!current || install || relocate || rebuild) {
        const baseUserRequirements = !current
          ? []
          : current.userRequirements !== undefined
            ? current.userRequirements
            : rebuild || packages.length > 0
              ? await nonBaselineRequirements(
                  current.requirements,
                  runtime.uv,
                  runtime.sharedPython,
                  run,
                )
              : undefined;
        const nextUserRequirements =
          baseUserRequirements !== undefined
            ? mergeRequirements(baseUserRequirements, packages)
            : undefined;
        const candidate: EnvironmentRecord = {
          runtimeId: runtime.runtimeId,
          baselineId,
          environmentId: isWindows ? randomUUID() : `${runtime.runtimeId}-${randomUUID()}`,
          requirements: [],
          ...(nextUserRequirements !== undefined ? { userRequirements: nextUserRequirements } : {}),
          // An install or rebuild can change dependencies of previously used Skills.
          // Their locks must be revalidated before reuse, even when packages were copied.
          skillLocks: relocate && !install && !rebuild ? (current.skillLocks ?? {}) : {},
        };
        const candidateRoot = environmentRoot(candidate);
        await mkdir(stateRoot, { recursive: true });
        if (isWindows) await mkdir(dirname(candidateRoot), { recursive: true });
        let committed = false;
        try {
          const created = await run(runtime.uv, [
            'venv',
            '--no-config',
            '--no-python-downloads',
            '--python',
            runtime.python,
            candidateRoot,
          ]);
          if (created.exitCode !== 0)
            throw new Error(`Unable to create Python environment: ${created.stderr}`);
          const sourcePython = current && !rebuild ? pythonIn(current) : runtime.sharedPython;
          if (sourcePython) {
            await seedPythonBaseline({
              sourcePython,
              targetPython: pythonIn(candidate),
              run,
              signal: provisioningSignal,
            });
          }
          const requested =
            explicitRebuild && !versionChanged
              ? mergeRequirements(current?.requirements ?? [], packages)
              : versionChanged
                ? (nextUserRequirements ?? [])
                : packages;
          // The baseline already contains most frozen packages. Rebuilding must not
          // resolve or redownload those distributions just to restore a few extras.
          const desired = rebuild
            ? await missingRequirements(pythonIn(candidate), requested, run)
            : requested;
          if (desired.length) {
            const requestedFile = join(candidateRoot, 'workspace-requirements.txt');
            await writeFile(requestedFile, `${desired.join('\n')}\n`);
            installOutput = await run(runtime.uv, [
              'pip',
              'install',
              '--no-config',
              '--no-python-downloads',
              '--python',
              pythonIn(candidate),
              '--only-binary',
              ':all:',
              '--link-mode',
              'copy',
              '--requirement',
              requestedFile,
            ]);
            if (installOutput.exitCode !== 0)
              return {
                earlyReturn: {
                  ...installOutput,
                  runtimeId: runtime.runtimeId,
                  environmentId: current?.environmentId ?? '',
                },
              };
          }
          if (rebuild && !(await requirementsSatisfied(pythonIn(candidate), requested, run)))
            throw new Error(
              'The rebuilt Python environment does not match its locked requirements.',
            );
          const installSkill =
            skill &&
            (needsSkillInstall ||
              (rebuild &&
                !(await requirementsSatisfied(pythonIn(candidate), skillRequirements, run))));
          if (
            installSkill &&
            skill?.confirmationPackages?.length &&
            !input.skill?.confirmDependencyInstall &&
            (!skill.lock || current?.skillLocks?.[skill.skillId] !== skill.lock.sha256)
          )
            throw new Error(
              `Skill dependencies require confirmation for ${skill.skillId}: ${skill.confirmationPackages.join(', ')}. Ask the user to confirm this download, then retry with confirmDependencyInstall=true.`,
            );
          if (skill && installSkill) {
            if (skill.lock) {
              // Install a verified immutable snapshot, never a mutable requirements
              // path supplied by a model or changed after manifest verification.
              const lockPath = join(candidateRoot, 'skill-requirements.txt');
              await writeFile(lockPath, skill.lock.content);
              installOutput = await run(runtime.uv, [
                'pip',
                'install',
                '--no-config',
                '--no-python-downloads',
                '--python',
                pythonIn(candidate),
                '--only-binary',
                ':all:',
                '--link-mode',
                'copy',
                '--require-hashes',
                '--no-deps',
                '--requirement',
                lockPath,
              ]);
              if (installOutput.exitCode !== 0)
                return {
                  earlyReturn: {
                    ...installOutput,
                    runtimeId: runtime.runtimeId,
                    environmentId: current?.environmentId ?? '',
                  },
                };
              candidate.skillLocks[skill.skillId] = skill.lock.sha256;
            } else if (
              !(await requirementsSatisfied(pythonIn(candidate), skill.requirements, run))
            ) {
              installOutput = await run(runtime.uv, [
                'pip',
                'install',
                '--no-config',
                '--no-python-downloads',
                '--python',
                pythonIn(candidate),
                '--only-binary',
                ':all:',
                '--link-mode',
                'copy',
                ...skill.requirements,
              ]);
              if (installOutput.exitCode !== 0)
                return {
                  earlyReturn: {
                    ...installOutput,
                    runtimeId: runtime.runtimeId,
                    environmentId: current?.environmentId ?? '',
                  },
                };
            }
            if (!(await requirementsSatisfied(pythonIn(candidate), skill.requirements, run)))
              throw new Error('Skill dependencies do not satisfy the declared requirements.');
          }
          const checked = await run(runtime.uv, [
            'pip',
            'check',
            '--no-config',
            '--python',
            pythonIn(candidate),
          ]);
          if (checked.exitCode !== 0)
            return {
              earlyReturn: {
                ...checked,
                runtimeId: runtime.runtimeId,
                environmentId: current?.environmentId ?? '',
              },
            };
          const frozen = await run(runtime.uv, [
            'pip',
            'freeze',
            '--no-config',
            '--python',
            pythonIn(candidate),
          ]);
          if (frozen.exitCode !== 0)
            throw new Error(`Unable to record Python environment: ${frozen.stderr}`);
          // Freeze is host-generated and may exceed the model's 40-package limit.
          candidate.requirements = frozen.stdout.split(/\r?\n/).filter(Boolean);
          for (const requirement of candidate.requirements) validatePackages([requirement]);
          provisioningSignal.throwIfAborted();
          const next = `${currentFile}.${randomUUID()}.tmp`;
          await writeFile(next, JSON.stringify(candidate));
          await rename(next, currentFile);
          current = candidate;
          committed = true;
        } finally {
          if (!committed) await rm(candidateRoot, { recursive: true, force: true });
        }
      }
      if (!current || !(await exists(pythonIn(current))))
        throw new Error('Python environment is missing. Rebuild it explicitly.');
      return {
        current,
        result: {
          ...installOutput,
          runtimeId: runtime.runtimeId,
          environmentId: current.environmentId,
          pythonPath: pythonIn(current),
        },
      };
    },
  );

  if ('earlyReturn' in provisioned && provisioned.earlyReturn) return provisioned.earlyReturn;
  const { current, result } = provisioned;
  if (request.operation !== PythonRuntimeOperation.Execute) return result;
  env.VIRTUAL_ENV = environmentRoot(current);
  env.PATH = [dirname(pythonIn(current)), env.PATH]
    .filter(Boolean)
    .join(process.platform === 'win32' ? ';' : ':');
  env.UV_PYTHON = pythonIn(current);
  env.ZHIYUAN_PYTHON_BIN = pythonIn(current);
  env.ZHIYUAN_SKILL_PYTHON_BIN = pythonIn(current);
  const execution = input as PythonExecuteInput;
  // A host-validated Skill script keeps normal sibling imports, including in
  // nested Python processes. Ad-hoc code retains the existing safe-path policy.
  if (execution.scriptPath) delete env.PYTHONSAFEPATH;
  const args = execution.scriptPath
    ? ['-u', execution.scriptPath, ...(execution.args ?? [])]
    : ['-u', '-c', execution.code ?? ''];
  const executed = await withPhaseTimeout(
    signal,
    executionTimeoutMs,
    'Python operation timed out.',
    executionSignal => runWithSignal(executionSignal)(pythonIn(current), args),
  );
  return { ...result, ...executed };
}
