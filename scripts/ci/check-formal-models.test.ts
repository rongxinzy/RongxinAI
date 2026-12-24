import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  discoverFormalModels,
  parseTlcOutput,
  resolveFormalRuntime,
  resolveJavaBinary,
  validateTlaModuleStructure,
} from './check-formal-models.mjs';

const VALID_TLA = `---- MODULE Sample ----
EXTENDS Naturals
CONSTANTS MaxSteps
VARIABLES x
Init == x = 0
Next == x' = IF x < MaxSteps THEN x + 1 ELSE x
Spec == Init /\\ [][Next]_x
TypeInvariant == x \\in 0..MaxSteps
EventuallyDone == <>(x = MaxSteps)
====
`;

const VALID_CFG = `SPECIFICATION Spec
CONSTANTS
  MaxSteps = 2
INVARIANTS
  TypeInvariant
PROPERTY EventuallyDone
`;

describe('discoverFormalModels', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'formal-models-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('discovers sorted .tla/.cfg pairs cleanly', () => {
    writeFileSync(path.join(root, 'Beta.tla'), VALID_TLA);
    writeFileSync(path.join(root, 'Beta.cfg'), VALID_CFG);
    writeFileSync(path.join(root, 'Alpha.tla'), VALID_TLA);
    writeFileSync(path.join(root, 'Alpha.cfg'), VALID_CFG);

    const { models, errors } = discoverFormalModels(root);
    expect(errors).toEqual([]);
    expect(models.map(model => model.name)).toEqual(['Alpha', 'Beta']);
  });

  test('reports missing .cfg, orphaned .cfg, and empty directory', () => {
    expect(discoverFormalModels(root).errors[0]).toContain('No .tla models found');

    writeFileSync(path.join(root, 'Lonely.tla'), VALID_TLA);
    writeFileSync(path.join(root, 'Orphan.cfg'), VALID_CFG);

    const { models, errors } = discoverFormalModels(root);
    expect(models).toEqual([]);
    expect(errors).toEqual([
      'Lonely.tla: missing matching Lonely.cfg',
      'Orphan.cfg: orphaned .cfg without matching .tla module',
    ]);
  });

  test('discovers all repository formal models in tests/formal', () => {
    const formalDir = path.resolve('tests/formal');
    const { models, errors } = discoverFormalModels(formalDir);
    expect(errors).toEqual([]);
    expect(models.map(model => model.name)).toEqual([
      'LocalLlmResidency',
      'MemoryOutboxLifecycle',
      'ModelTurnRecovery',
      'SessionLifecycle',
      'SessionQueueApproval',
      'Streaming',
      'Updater',
    ]);
    for (const model of models) {
      const tla = readFileSync(model.tlaPath, 'utf8');
      const cfg = readFileSync(model.cfgPath, 'utf8');
      expect(validateTlaModuleStructure(model.name, tla, cfg), model.name).toEqual([]);
    }
  });
});

describe('validateTlaModuleStructure', () => {
  test('accepts valid SPECIFICATION and INIT/NEXT configurations', () => {
    expect(validateTlaModuleStructure('Sample', VALID_TLA, VALID_CFG)).toEqual([]);
    expect(
      validateTlaModuleStructure(
        'Sample',
        VALID_TLA,
        'INIT Init\nNEXT Next\nINVARIANT TypeInvariant\n',
      ),
    ).toEqual([]);
  });

  test('detects mismatched header, missing terminator, and undefined cfg symbols', () => {
    const brokenTla = `---- MODULE WrongName ----
VARIABLES x
Init == x = 0
`;
    const brokenCfg = `SPECIFICATION MissingSpec
CONSTANTS
  UndeclaredConst = 1
INVARIANTS
  MissingInv
PROPERTY MissingProp
`;
    const errors = validateTlaModuleStructure('Sample', brokenTla, brokenCfg);
    expect(errors).toEqual([
      'Sample.tla: module name "WrongName" does not match filename "Sample"',
      'Sample.tla: missing "====" module terminator',
      'Sample.cfg: SPECIFICATION "MissingSpec" not defined in Sample.tla',
      'Sample.cfg: CONSTANT "UndeclaredConst" not declared in Sample.tla',
      'Sample.cfg: INVARIANT "MissingInv" not defined in Sample.tla',
      'Sample.cfg: PROPERTY "MissingProp" not defined in Sample.tla',
    ]);
  });
});

describe('parseTlcOutput', () => {
  test('parses successful TLC output and state counts', () => {
    const output = `TLC2 Version 2.20
Model checking completed. No error has been found.
182 states generated, 64 distinct states found, 0 states left on queue.
Finished in 00s at (2026-12-23 15:00:00)
`;
    expect(parseTlcOutput(output)).toEqual({
      ok: true,
      statesGenerated: 182,
      distinctStates: 64,
      errors: [],
    });
  });

  test('detects invariant violations, deadlocks, and incomplete runs', () => {
    const violated = `Error: Invariant BudgetSynced is violated.
42 states generated, 18 distinct states found, 0 states left on queue.
`;
    const parsedViolation = parseTlcOutput(violated);
    expect(parsedViolation.ok).toBe(false);
    expect(parsedViolation.errors[0]).toContain('BudgetSynced is violated');

    const deadlock = 'Error: Deadlock reached.';
    expect(parseTlcOutput(deadlock).ok).toBe(false);

    const truncated = 'TLC2 Version 2.20\nComputing initial states...';
    const parsedTruncated = parseTlcOutput(truncated);
    expect(parsedTruncated.ok).toBe(false);
    expect(parsedTruncated.errors[0]).toContain('Model checking completed');
  });
});

describe('resolveFormalRuntime', () => {
  test('returns ready when Java and tla2tools.jar exist', () => {
    const result = resolveFormalRuntime({
      env: { TLA2TOOLS_JAR: '/opt/tla/tla2tools.jar' },
      checkJava: () => true,
      fileExists: candidate => candidate === '/opt/tla/tla2tools.jar',
    });
    expect(result).toEqual({
      status: 'ready',
      jarPath: '/opt/tla/tla2tools.jar',
      javaBin: resolveJavaBinary({}, () => false),
    });
    expect(
      resolveJavaBinary({ JAVA_HOME: '/usr/lib/jvm/java-21' }, p =>
        p.startsWith('/usr/lib/jvm/java-21'),
      ),
    ).toContain(path.join('/usr/lib/jvm/java-21', 'bin', 'java'));
  });

  test('fails closed by default and always fails closed in CI even with --allow-missing-runtime', () => {
    const defaultLocal = resolveFormalRuntime({
      env: {},
      homeDir: '/home/dev',
      allowMissingRuntime: false,
      checkJava: () => false,
      fileExists: () => false,
    });
    expect(defaultLocal.status).toBe('fail');

    const skippedLocal = resolveFormalRuntime({
      env: {},
      homeDir: '/home/dev',
      allowMissingRuntime: true,
      checkJava: () => false,
      fileExists: () => false,
    });
    expect(skippedLocal.status).toBe('skip');

    const ciFail = resolveFormalRuntime({
      env: { CI: 'true' },
      homeDir: '/home/runner',
      allowMissingRuntime: true,
      checkJava: () => true,
      fileExists: () => false,
    });
    expect(ciFail.status).toBe('fail');
    expect(ciFail.jarPath).toBe(path.join('/home/runner', '.cache', 'tla2tools', 'tla2tools.jar'));
  });
});

describe('CLI execution', () => {
  test('fails closed in CI when tla2tools.jar is missing even with --allow-missing-runtime', () => {
    const fakeHome = mkdtempSync(path.join(tmpdir(), 'formal-cli-home-'));
    mkdirSync(fakeHome, { recursive: true });
    try {
      const result = spawnSync(
        process.execPath,
        ['scripts/ci/check-formal-models.mjs', '--allow-missing-runtime'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            CI: 'true',
            HOME: fakeHome,
            TLA2TOOLS_JAR: path.join(fakeHome, 'missing.jar'),
          },
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Missing TLC runtime');
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});
