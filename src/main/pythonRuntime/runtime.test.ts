import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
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

  const pythonSetup =
    scriptDelay > 0
      ? [
          '  cat > "$target/bin/python" << \'EOF\'',
          '#!/bin/sh',
          `  sleep ${scriptDelay}`,
          '  echo "executed-ok"',
          'EOF',
          '  chmod +x "$target/bin/python"',
        ]
      : ['  ln -s /bin/echo "$target/bin/python"'];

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
    const f = await createFakeRuntimeFixture({ venvDelaySec: 0.5, scriptDelaySec: 0 });
    try {
      const result = await runPythonOperation(f.request, new AbortController().signal, {
        timeouts: { provisioningMs: 5000, executionMs: 350 },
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
