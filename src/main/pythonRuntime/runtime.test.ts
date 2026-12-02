import { createHash } from 'node:crypto';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { bundledRuntimeId } from './bundledRuntime';
import {
  resolveOperationTimeouts,
  resolvePreinstalledRuntime,
  runPythonOperation,
} from './runtime';
import { assertWindowsJobRunnerAvailable, isolatedEnvironment, runProcess } from './process';
import type { PythonRunnerRequest } from '../../shared/pythonRuntime';
import { PythonRuntimeOperation } from '../../shared/pythonRuntime/constants';

const requestWith = (preinstalled?: PythonRunnerRequest['preinstalledRuntime']) =>
  ({ preinstalledRuntime: preinstalled }) as PythonRunnerRequest;

test('the bundled runtime id pins the packaged interpreter and uv versions', () => {
  expect(bundledRuntimeId()).toBe('bundled-cpython-3.14.6-uv-0.11.32');
});

test('subprocess environment does not forward application credentials or Python path injection', () => {
  process.env.ZHIYUAN_TEST_SECRET = 'no';
  process.env.PYTHONPATH = '/not-allowed';
  try {
    const env = isolatedEnvironment('/cache');
    expect(env.ZHIYUAN_TEST_SECRET).toBeUndefined();
    expect(env.PYTHONPATH).toBeUndefined();
    expect(env.UV_PYTHON_DOWNLOADS).toBe('never');
  } finally {
    delete process.env.ZHIYUAN_TEST_SECRET;
    delete process.env.PYTHONPATH;
  }
});
test('no-shell process returns both streams and the actual failure exit code', async () => {
  if (process.platform === 'win32') return;
  const result = await runProcess(
    process.execPath,
    ['-e', 'console.log("out");console.error("err");process.exit(7)'],
    {
      cwd: process.cwd(),
      env: isolatedEnvironment('/tmp/cache'),
      signal: new AbortController().signal,
    },
  );
  expect(result).toMatchObject({ stdout: 'out\n', stderr: 'err\n', exitCode: 7, truncated: false });
});

test('a build without the bundled runtime rejects operations with a reinstall hint', async () => {
  await expect(resolvePreinstalledRuntime(requestWith())).rejects.toThrow(
    'Reinstall the application',
  );
});

test('a missing bundled executable is named explicitly instead of falling back to a download', async () => {
  const root = await mkdtemp(join(tmpdir(), 'python-bundled-'));
  const pythonPath = join(root, 'python3');
  await writeFile(pythonPath, '', { mode: 0o755 });
  try {
    await expect(
      resolvePreinstalledRuntime(
        requestWith({ pythonPath, uvPath: join(root, 'uv'), runtimeId: bundledRuntimeId() }),
      ),
    ).rejects.toThrow('bundled uv is missing');
    await expect(
      resolvePreinstalledRuntime(
        requestWith({
          pythonPath: join(root, 'missing'),
          uvPath: join(root, 'uv'),
          runtimeId: bundledRuntimeId(),
        }),
      ),
    ).rejects.toThrow('bundled Python interpreter is missing');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('present bundled executables resolve as absolute paths with their runtime id', async () => {
  const root = await mkdtemp(join(tmpdir(), 'python-bundled-'));
  const pythonPath = join(root, 'python3');
  const uvPath = join(root, 'uv');
  await writeFile(pythonPath, '', { mode: 0o755 });
  await writeFile(uvPath, '', { mode: 0o755 });
  try {
    const runtime = await resolvePreinstalledRuntime(
      requestWith({ pythonPath, uvPath, runtimeId: bundledRuntimeId() }),
    );
    expect(runtime).toEqual({ python: pythonPath, uv: uvPath, runtimeId: bundledRuntimeId() });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('missing Windows job-runner helper fails closed with a build hint', async () => {
  await expect(assertWindowsJobRunnerAvailable(undefined, 'win32')).rejects.toThrow(
    'Windows Python Job Object helper is missing',
  );
  await expect(
    assertWindowsJobRunnerAvailable(
      '/nonexistent/resources/python-runtime/job-runner.exe',
      'win32',
    ),
  ).rejects.toThrow('bun run python:build:job-runner');
});

test('decouples provisioning timeout budget from execute script timeout', () => {
  const base = { storageRoot: '/storage' };
  expect(
    resolveOperationTimeouts({
      ...base,
      operation: PythonRuntimeOperation.Execute,
      input: { workspace: '/ws', code: 'print(1)' },
    }),
  ).toEqual({ provisioningMs: 300_000, executionMs: 60_000 });

  expect(
    resolveOperationTimeouts({
      ...base,
      operation: PythonRuntimeOperation.Execute,
      input: { workspace: '/ws', code: 'print(1)', timeoutMs: 5_000 },
    }),
  ).toEqual({ provisioningMs: 300_000, executionMs: 5_000 });

  expect(
    resolveOperationTimeouts({
      ...base,
      operation: PythonRuntimeOperation.Execute,
      input: {
        workspace: '/ws',
        scriptPath: '/skills/a/run.py',
        skill: { skillId: 'a', requirementsPath: '/skills/a/requirements.txt' },
      },
    }),
  ).toEqual({ provisioningMs: 300_000, executionMs: 300_000 });

  expect(
    resolveOperationTimeouts({
      ...base,
      operation: PythonRuntimeOperation.Execute,
      input: { workspace: '/ws', scriptPath: '/skills/a/run.py', timeoutMs: 1_500_000 },
    }),
  ).toEqual({ provisioningMs: 900_000, executionMs: 900_000 });

  expect(
    resolveOperationTimeouts({
      ...base,
      operation: PythonRuntimeOperation.Install,
      input: { workspace: '/ws', packages: ['packaging'] },
    }),
  ).toEqual({ provisioningMs: 300_000, executionMs: 60_000 });

  expect(
    resolveOperationTimeouts({
      ...base,
      operation: PythonRuntimeOperation.Prepare,
      input: { workspace: '/ws', timeoutMs: 12_000 },
    }),
  ).toEqual({ provisioningMs: 12_000, executionMs: 12_000 });

  for (const invalidTimeout of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    expect(
      resolveOperationTimeouts({
        ...base,
        operation: PythonRuntimeOperation.Execute,
        input: { workspace: '/ws', code: 'print(1)', timeoutMs: invalidTimeout },
      }),
    ).toEqual({ provisioningMs: 300_000, executionMs: 60_000 });

    expect(
      resolveOperationTimeouts({
        ...base,
        operation: PythonRuntimeOperation.Prepare,
        input: { workspace: '/ws', timeoutMs: invalidTimeout },
      }),
    ).toEqual({ provisioningMs: 300_000, executionMs: 60_000 });
  }
});

async function createFakeRuntimeFixture(options: {
  venvDelaySec?: number;
  scriptDelaySec?: number;
}) {
  const root = await mkdtemp(join(tmpdir(), 'python-phase-timeout-'));
  const workspace = join(root, 'workspace');
  const storageRoot = join(root, 'storage');
  await mkdir(workspace, { recursive: true });
  await mkdir(storageRoot, { recursive: true });
  const fakePython = join(root, 'python3');
  const fakeUv = join(root, 'uv');
  const scriptDelay = options.scriptDelaySec ?? 0;
  const venvDelay = options.venvDelaySec ?? 0;

  const pythonSetup = [
    '  cat > "$target/bin/python" << \'EOF\'',
    '#!/bin/sh',
    ...(scriptDelay > 0 ? [`sleep ${scriptDelay}`] : []),
    'echo "$*"',
    'EOF',
    '  chmod +x "$target/bin/python"',
  ];

  await writeFile(fakePython, '#!/bin/sh\necho "base"\n', { mode: 0o755 });
  await writeFile(
    fakeUv,
    [
      '#!/bin/sh',
      'set -eu',
      'if [ "$1" = "venv" ]; then',
      `  ${venvDelay > 0 ? `sleep ${venvDelay}` : ':'}`,
      '  eval "target=\\${$#}"',
      '  mkdir -p "$target/bin"',
      ...pythonSetup,
      '  exit 0',
      'fi',
      'if [ "$1" = "pip" ] && [ "$2" = "check" ]; then',
      '  exit 0',
      'fi',
      'if [ "$1" = "pip" ] && [ "$2" = "freeze" ]; then',
      '  echo "packaging==24.0"',
      '  exit 0',
      'fi',
      'exit 0',
    ].join('\n'),
    { mode: 0o755 },
  );

  const realWorkspace = await realpath(workspace);
  const key = createHash('sha256').update(realWorkspace).digest('hex');
  const stateRoot = join(storageRoot, 'workspaces-v2', key);
  const request: PythonRunnerRequest = {
    operation: PythonRuntimeOperation.Execute,
    storageRoot,
    preinstalledRuntime: {
      pythonPath: fakePython,
      uvPath: fakeUv,
      runtimeId: bundledRuntimeId(),
    },
    input: { workspace, code: 'print("ok")' },
  };
  return { root, stateRoot, request };
}

test.skipIf(process.platform === 'win32')(
  'cold provisioning exceeding execution timeout still commits environment and runs user script',
  async () => {
    const f = await createFakeRuntimeFixture({ venvDelaySec: 1.2, scriptDelaySec: 0 });
    try {
      const result = await runPythonOperation(f.request, new AbortController().signal, {
        timeouts: { provisioningMs: 10_000, executionMs: 1000 },
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('print("ok")');
      await expect(access(join(f.stateRoot, 'current.json'))).resolves.toBeUndefined();
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'execution timeout aborts user script without discarding the committed workspace environment',
  async () => {
    const f = await createFakeRuntimeFixture({ venvDelaySec: 0.05, scriptDelaySec: 5 });
    try {
      await expect(
        runPythonOperation(f.request, new AbortController().signal, {
          timeouts: { provisioningMs: 5000, executionMs: 200 },
        }),
      ).rejects.toThrow('Python operation timed out.');
      // Provisioning committed current.json before user script timed out.
      await expect(access(join(f.stateRoot, 'current.json'))).resolves.toBeUndefined();
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'provisioning timeout and parent cancellation abort promptly and clean up uncommitted candidate',
  async () => {
    const timedOut = await createFakeRuntimeFixture({ venvDelaySec: 5 });
    try {
      await expect(
        runPythonOperation(timedOut.request, new AbortController().signal, {
          timeouts: { provisioningMs: 200, executionMs: 1000 },
        }),
      ).rejects.toThrow('Python environment provisioning timed out.');
      expect(await readdir(timedOut.stateRoot)).toEqual([]);
    } finally {
      await rm(timedOut.root, { recursive: true, force: true });
    }

    const cancelled = await createFakeRuntimeFixture({ venvDelaySec: 5 });
    try {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error('Parent cancelled.')), 150);
      await expect(
        runPythonOperation(cancelled.request, controller.signal, {
          timeouts: { provisioningMs: 5000, executionMs: 5000 },
        }),
      ).rejects.toThrow('Parent cancelled.');
      expect(await readdir(cancelled.stateRoot)).toEqual([]);
    } finally {
      await rm(cancelled.root, { recursive: true, force: true });
    }
  },
);

async function createBaselineUpgradeFixture(initialBaseline: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'python-upgrade-'));
  const workspace = join(root, 'workspace');
  const storageRoot = join(root, 'storage');
  const skillPythonRoot = join(root, 'skill-python');
  const sharedRoot = join(skillPythonRoot, 'layers', 'shared');
  const sharedPurelib = join(sharedRoot, 'lib', 'python', 'site-packages');
  const sharedScripts = join(sharedRoot, 'bin');
  const sharedPython = join(sharedScripts, 'python');
  const fakePython = join(root, 'python3');
  const fakeUv = join(root, 'uv');
  const uvInstallLog = join(root, 'uv-installs.json');
  const helperScript = join(root, 'fake-runtime-tool.mjs');

  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(storageRoot, { recursive: true }),
    mkdir(sharedPurelib, { recursive: true }),
    mkdir(sharedScripts, { recursive: true }),
  ]);
  await writeFile(uvInstallLog, '[]');

  await writeFile(
    helperScript,
    [
      'import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";',
      'import { dirname, join, resolve } from "node:path";',
      'const [mode, ...args] = process.argv.slice(2);',
      'const rootFromPython = py => dirname(dirname(resolve(py)));',
      'const installedFile = py => join(rootFromPython(py), "lib", "python", "site-packages", "installed.json");',
      'const readInstalled = py => existsSync(installedFile(py)) ? JSON.parse(readFileSync(installedFile(py), "utf8")) : {};',
      'const writeInstalled = (py, data) => {',
      '  const file = installedFile(py);',
      '  mkdirSync(dirname(file), { recursive: true });',
      '  writeFileSync(file, JSON.stringify(data));',
      '};',
      'if (mode === "python") {',
      '  const selfPy = args[0];',
      '  const pyArgs = args.slice(1);',
      '  const venvRoot = rootFromPython(selfPy);',
      '  if (pyArgs[0] === "-I" && pyArgs[1] === "-c") {',
      '    const lib = join(venvRoot, "lib", "python", "site-packages");',
      '    console.log(JSON.stringify({ purelib: lib, platlib: lib, scripts: join(venvRoot, "bin"), abi: "cpython-314:x86_64" }));',
      '    process.exit(0);',
      '  }',
      '  if (pyArgs[0] === "-c" && pyArgs.length >= 3 && pyArgs[1].includes("importlib.metadata")) {',
      '    const installed = readInstalled(selfPy);',
      '    const reqs = JSON.parse(pyArgs[2]);',
      '    const missing = reqs.filter(req => {',
      '      const eq = req.match(/^([A-Za-z0-9._-]+)==([^,\\s]+)$/);',
      '      if (eq) return installed[eq[1].toLowerCase()] !== eq[2];',
      '      const name = req.split(/[\\[<>=!~]/)[0].trim().toLowerCase();',
      '      return !(name in installed);',
      '    });',
      '    console.log(JSON.stringify(missing));',
      '    process.exit(0);',
      '  }',
      '  console.log(JSON.stringify({ python: selfPy, installed: readInstalled(selfPy), args: pyArgs }));',
      '  process.exit(0);',
      '}',
      'if (mode === "uv") {',
      '  if (args[0] === "venv") {',
      '    const target = args[args.length - 1];',
      '    mkdirSync(join(target, "bin"), { recursive: true });',
      '    mkdirSync(join(target, "lib", "python", "site-packages"), { recursive: true });',
      '    const targetPy = join(target, "bin", "python");',
      '    writeFileSync(targetPy, `#!/bin/sh\\nexec "${process.execPath}" "${import.meta.filename}" python "${targetPy}" "$@"\\n`, { mode: 0o755 });',
      '    process.exit(0);',
      '  }',
      '  if (args[0] === "pip" && args[1] === "install") {',
      '    const py = args[args.indexOf("--python") + 1];',
      '    const reqFile = args[args.indexOf("--requirement") + 1];',
      '    const specs = readFileSync(reqFile, "utf8").split(/\\r?\\n/).filter(Boolean);',
      '    const log = JSON.parse(readFileSync(' + JSON.stringify(uvInstallLog) + ', "utf8"));',
      '    log.push(specs);',
      '    writeFileSync(' + JSON.stringify(uvInstallLog) + ', JSON.stringify(log));',
      '    if (specs.some(s => s.startsWith("fail-pkg"))) {',
      '      console.error("simulated offline install failure");',
      '      process.exit(1);',
      '    }',
      '    const installed = readInstalled(py);',
      '    for (const spec of specs) {',
      '      const eq = spec.match(/^([A-Za-z0-9._-]+)==([^,\\s]+)$/);',
      '      if (eq) installed[eq[1].toLowerCase()] = eq[2];',
      '      else installed[spec.split(/[\\[<>=!~]/)[0].trim().toLowerCase()] = "1.0.2";',
      '    }',
      '    writeInstalled(py, installed);',
      '    process.exit(0);',
      '  }',
      '  if (args[0] === "pip" && args[1] === "check") process.exit(0);',
      '  if (args[0] === "pip" && args[1] === "freeze") {',
      '    const py = args[args.indexOf("--python") + 1];',
      '    const installed = readInstalled(py);',
      '    for (const [k, v] of Object.entries(installed)) console.log(`${k}==${v}`);',
      '    process.exit(0);',
      '  }',
      '}',
    ].join('\n'),
  );

  await writeFile(
    sharedPython,
    `#!/bin/sh\nexec "${process.execPath}" "${helperScript}" python "${sharedPython}" "$@"\n`,
    { mode: 0o755 },
  );
  await writeFile(fakePython, '#!/bin/sh\necho "base"\n', { mode: 0o755 });
  await writeFile(fakeUv, `#!/bin/sh\nexec "${process.execPath}" "${helperScript}" uv "$@"\n`, {
    mode: 0o755,
  });

  const setBaseline = async (packages: Record<string, string>, manifestTag: string) => {
    await writeFile(join(sharedPurelib, 'installed.json'), JSON.stringify(packages));
    await writeFile(
      join(sharedRoot, 'runtime.json'),
      JSON.stringify({
        version: 3,
        kind: 'shared-layer',
        tag: manifestTag,
        requirementsSha256: {},
      }),
    );
  };
  await setBaseline(initialBaseline, 'v1');

  const realWorkspace = await realpath(workspace);
  const key = createHash('sha256').update(realWorkspace).digest('hex');
  const stateRoot = join(storageRoot, 'workspaces-v2', key);

  const makeRequest = (
    operation: PythonRunnerRequest['operation'],
    extraInput: Record<string, unknown> = {},
    runtimeId = bundledRuntimeId(),
  ): PythonRunnerRequest =>
    ({
      operation,
      storageRoot,
      preinstalledRuntime: {
        pythonPath: fakePython,
        uvPath: fakeUv,
        sharedPythonPath: sharedPython,
        runtimeId,
      },
      input: { workspace, ...extraInput },
    }) as PythonRunnerRequest;

  const readCurrent = async () =>
    JSON.parse(await readFile(join(stateRoot, 'current.json'), 'utf8')) as {
      runtimeId: string;
      baselineId: string;
      environmentId: string;
      requirements: string[];
      userRequirements?: string[];
      skillLocks: Record<string, string>;
    };

  const readInstallLog = async () => JSON.parse(await readFile(uvInstallLog, 'utf8')) as string[][];

  return {
    root,
    workspace,
    storageRoot,
    stateRoot,
    skillPythonRoot,
    setBaseline,
    makeRequest,
    readCurrent,
    readInstallLog,
  };
}

test.skipIf(process.platform === 'win32')(
  'transparently rebuilds workspace on baselineId change during prepare and execute without downgrading baseline packages',
  async () => {
    const f = await createBaselineUpgradeFixture({ pandas: '2.3.0', numpy: '2.3.0' });
    try {
      const initial = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Prepare),
        new AbortController().signal,
      );
      expect(initial.exitCode).toBe(0);
      const firstRecord = await f.readCurrent();
      expect(firstRecord.requirements).toEqual(['pandas==2.3.0', 'numpy==2.3.0']);

      // Simulate app upgrade: sharedPython baseline bumped pandas 2.3.0 -> 2.3.1
      await f.setBaseline({ pandas: '2.3.1', numpy: '2.3.4' }, 'v2');

      const prepared = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Prepare),
        new AbortController().signal,
      );
      expect(prepared.exitCode).toBe(0);
      expect(prepared.environmentId).not.toBe(firstRecord.environmentId);
      const secondRecord = await f.readCurrent();
      expect(secondRecord.baselineId).not.toBe(firstRecord.baselineId);
      expect(secondRecord.requirements).toEqual(['pandas==2.3.1', 'numpy==2.3.4']);
      expect(await f.readInstallLog()).toEqual([]);

      // Upgrade again and trigger via execute
      await f.setBaseline({ pandas: '2.3.2', numpy: '2.3.5' }, 'v3');
      const executed = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Execute, { code: 'print("upgraded")' }),
        new AbortController().signal,
      );
      expect(executed.exitCode).toBe(0);
      expect(executed.environmentId).not.toBe(secondRecord.environmentId);
      expect(JSON.parse(executed.stdout).installed).toEqual({ pandas: '2.3.2', numpy: '2.3.5' });
      expect(await f.readInstallLog()).toEqual([]);
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'rebuilds transparently on runtimeId change without executing broken old workspace python',
  async () => {
    const f = await createBaselineUpgradeFixture({ pandas: '2.3.1', packaging: '25.0' });
    try {
      const oldRuntimeId = 'bundled-cpython-3.13.0-uv-0.10.0';
      const oldEnvId = `${oldRuntimeId}-old-env`;
      const oldEnvBin = join(f.stateRoot, oldEnvId, 'bin');
      await mkdir(oldEnvBin, { recursive: true });
      // Broken old python: fails loudly if anything tries to execute pythonIn(current).
      await writeFile(
        join(oldEnvBin, 'python'),
        '#!/bin/sh\necho "OLD PYTHON MUST NOT RUN" >&2\nexit 99\n',
        { mode: 0o755 },
      );
      await writeFile(
        join(f.stateRoot, 'current.json'),
        JSON.stringify({
          runtimeId: oldRuntimeId,
          baselineId: 'stale-baseline',
          environmentId: oldEnvId,
          requirements: ['pandas==2.3.0'],
          userRequirements: [],
          skillLocks: {},
        }),
      );

      // Prepare with new runtimeId
      const prepared = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Prepare),
        new AbortController().signal,
      );
      expect(prepared.exitCode).toBe(0);
      expect(prepared.runtimeId).toBe(bundledRuntimeId());
      expect(prepared.environmentId).not.toBe(oldEnvId);

      // Now reset current.json to broken old runtimeId and test Execute with a v2 skill manifest
      const skillDir = join(f.root, 'skills', 'xlsx');
      const reqPath = join(skillDir, 'requirements.txt');
      const manifestDir = join(f.skillPythonRoot, 'skills', 'xlsx');
      await Promise.all([
        mkdir(skillDir, { recursive: true }),
        mkdir(manifestDir, { recursive: true }),
      ]);
      const reqContent = 'pandas>=2.0\n';
      await writeFile(reqPath, reqContent);
      await writeFile(
        join(manifestDir, 'runtime.json'),
        JSON.stringify({
          version: 2,
          skillId: 'xlsx',
          requirementsSha256: createHash('sha256').update(reqContent).digest('hex'),
          coverage: 'core',
        }),
      );
      await writeFile(
        join(f.stateRoot, 'current.json'),
        JSON.stringify({
          runtimeId: oldRuntimeId,
          baselineId: 'stale-baseline',
          environmentId: oldEnvId,
          requirements: ['pandas==2.3.0'],
          userRequirements: [],
          skillLocks: {},
        }),
      );

      const executed = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Execute, {
          code: 'print("skill-ok")',
          skill: { skillId: 'xlsx', requirementsPath: reqPath },
        }),
        new AbortController().signal,
      );
      expect(executed.exitCode).toBe(0);
      expect(executed.runtimeId).toBe(bundledRuntimeId());
      expect(executed.environmentId).not.toBe(oldEnvId);
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'preserves user-installed packages and legacy non-baseline packages across version change and rolls back on failure',
  async () => {
    const f = await createBaselineUpgradeFixture({ pandas: '2.3.0' });
    try {
      // 1. Fresh install tracks userRequirements separately from baseline
      const installed = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Install, { packages: ['pyfiglet>=1.0.2,<2'] }),
        new AbortController().signal,
      );
      expect(installed.exitCode).toBe(0);
      const record1 = await f.readCurrent();
      expect(record1.userRequirements).toEqual(['pyfiglet>=1.0.2,<2']);

      // Upgrade baseline and execute: restores pyfiglet without downgrading pandas
      await f.setBaseline({ pandas: '2.3.1' }, 'v2');
      const executed = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Execute, { code: 'print("with-extra")' }),
        new AbortController().signal,
      );
      expect(executed.exitCode).toBe(0);
      expect(JSON.parse(executed.stdout).installed).toEqual({
        pandas: '2.3.1',
        pyfiglet: '1.0.2',
      });
      const installLog = await f.readInstallLog();
      expect(installLog[installLog.length - 1]).toEqual(['pyfiglet>=1.0.2,<2']);

      // 2. Legacy current.json (without userRequirements) preserves non-baseline extras only
      const record2 = await f.readCurrent();
      await writeFile(
        join(f.stateRoot, 'current.json'),
        JSON.stringify({
          runtimeId: record2.runtimeId,
          baselineId: 'legacy-baseline',
          environmentId: record2.environmentId,
          requirements: ['pandas==2.3.0', 'tablib==3.10.0'],
          skillLocks: {},
        }),
      );
      await f.setBaseline({ pandas: '2.3.2' }, 'v3');
      const legacyPrepared = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Prepare),
        new AbortController().signal,
      );
      expect(legacyPrepared.exitCode).toBe(0);
      const record3 = await f.readCurrent();
      expect(record3.userRequirements).toEqual(['tablib==3.10.0']);
      expect(record3.requirements).toEqual(['pandas==2.3.2', 'tablib==3.10.0']);

      // 3. Failed rebuild cleans up candidateRoot and preserves existing current.json
      await writeFile(
        join(f.stateRoot, 'current.json'),
        JSON.stringify({
          ...record3,
          userRequirements: ['fail-pkg==1.0.0'],
        }),
      );
      await f.setBaseline({ pandas: '2.3.3' }, 'v4');
      const entriesBefore = new Set(await readdir(f.stateRoot));
      const failed = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Execute, { code: 'print("should-not-run")' }),
        new AbortController().signal,
      );
      expect(failed.exitCode).toBe(1);
      expect(failed.stderr).toContain('simulated offline install failure');
      expect((await f.readCurrent()).environmentId).toBe(record3.environmentId);
      expect(new Set(await readdir(f.stateRoot))).toEqual(entriesBefore);
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'install with rebuild=true across baselineId change preserves upgraded baseline packages and user extras',
  async () => {
    const f = await createBaselineUpgradeFixture({ pandas: '2.3.0', numpy: '1.26.0' });
    try {
      const installed = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Install, { packages: ['pyfiglet>=1.0.2,<2'] }),
        new AbortController().signal,
      );
      expect(installed.exitCode).toBe(0);
      const firstRecord = await f.readCurrent();
      expect(firstRecord.requirements).toEqual([
        'pandas==2.3.0',
        'numpy==1.26.0',
        'pyfiglet==1.0.2',
      ]);

      // Simulate app upgrade bumping sharedPython baseline packages, followed immediately by explicit rebuild.
      await f.setBaseline({ pandas: '2.3.1', numpy: '2.0.0' }, 'v2');
      const rebuilt = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Install, { packages: [], rebuild: true }),
        new AbortController().signal,
      );
      expect(rebuilt.exitCode).toBe(0);
      expect(rebuilt.environmentId).not.toBe(firstRecord.environmentId);
      const secondRecord = await f.readCurrent();
      expect(secondRecord.baselineId).not.toBe(firstRecord.baselineId);
      expect(secondRecord.userRequirements).toEqual(['pyfiglet>=1.0.2,<2']);
      expect(secondRecord.requirements).toEqual([
        'pandas==2.3.1',
        'numpy==2.0.0',
        'pyfiglet==1.0.2',
      ]);
      const installLogAfterEmptyRebuild = await f.readInstallLog();
      expect(installLogAfterEmptyRebuild[installLogAfterEmptyRebuild.length - 1]).toEqual([
        'pyfiglet>=1.0.2,<2',
      ]);

      // Explicit rebuild with additional packages across another baseline upgrade preserves both old and new extras.
      await f.setBaseline({ pandas: '2.3.2', numpy: '2.0.1' }, 'v3');
      const rebuiltWithExtra = await runPythonOperation(
        f.makeRequest(PythonRuntimeOperation.Install, {
          packages: ['tablib==3.10.0'],
          rebuild: true,
        }),
        new AbortController().signal,
      );
      expect(rebuiltWithExtra.exitCode).toBe(0);
      const thirdRecord = await f.readCurrent();
      expect(thirdRecord.userRequirements).toEqual(['pyfiglet>=1.0.2,<2', 'tablib==3.10.0']);
      expect(thirdRecord.requirements).toEqual([
        'pandas==2.3.2',
        'numpy==2.0.1',
        'pyfiglet==1.0.2',
        'tablib==3.10.0',
      ]);
      const installLogAfterExtraRebuild = await f.readInstallLog();
      expect(installLogAfterExtraRebuild[installLogAfterExtraRebuild.length - 1]).toEqual([
        'pyfiglet>=1.0.2,<2',
        'tablib==3.10.0',
      ]);
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);
