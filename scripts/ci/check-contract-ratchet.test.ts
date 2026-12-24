import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  analyzeContractTestSource,
  checkContractRatchet,
  isProtectedContractFile,
} from './check-contract-ratchet.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('isProtectedContractFile', () => {
  test('matches modelChain*.test.ts, memory*Contract.test.ts, streaming*Contract.test.ts, streamingGuards.test.ts, localLlm*Contract.test.ts, and updater*Contract.test.ts with POSIX and Windows separators', () => {
    expect(isProtectedContractFile('tests/modelChainContractMatrix.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests/modelChainAdaptiveCeiling.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests/memoryOutboxContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests/memoryLifecycleContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests/memoryContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests/streamingMainContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests/streamingRendererContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests/streamingGuards.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests/localLlmResidencyContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests/updaterContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests\\modelChainAdaptiveCeiling.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests\\memoryOutboxContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests\\streamingMainContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests\\streamingRendererContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests\\streamingGuards.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests\\localLlmResidencyContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('tests\\updaterContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('./tests/modelChainNew.test.ts')).toBe(true);
    expect(isProtectedContractFile('./tests/memoryRecallContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('./tests/streamingMainContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('./tests/localLlmResidencyContract.test.ts')).toBe(true);
    expect(isProtectedContractFile('./tests/updaterContract.test.ts')).toBe(true);

    expect(isProtectedContractFile('tests/other.test.ts')).toBe(false);
    expect(isProtectedContractFile('tests/memoryHelper.test.ts')).toBe(false);
    expect(isProtectedContractFile('tests/streamingHelper.test.ts')).toBe(false);
    expect(isProtectedContractFile('tests/localLlmHelper.test.ts')).toBe(false);
    expect(isProtectedContractFile('tests/updaterHelper.test.ts')).toBe(false);
    expect(isProtectedContractFile('tests/nested/modelChainFoo.test.ts')).toBe(false);
    expect(isProtectedContractFile('tests/nested/memoryOutboxContract.test.ts')).toBe(false);
    expect(isProtectedContractFile('tests/nested/streamingMainContract.test.ts')).toBe(false);
    expect(isProtectedContractFile('tests/nested/localLlmResidencyContract.test.ts')).toBe(false);
    expect(isProtectedContractFile('tests/nested/updaterContract.test.ts')).toBe(false);
    expect(isProtectedContractFile('src/tests/modelChainFoo.test.ts')).toBe(false);
    expect(isProtectedContractFile('src/tests/memoryOutboxContract.test.ts')).toBe(false);
    expect(isProtectedContractFile('src/tests/streamingRendererContract.test.ts')).toBe(false);
    expect(isProtectedContractFile('src/tests/localLlmResidencyContract.test.ts')).toBe(false);
    expect(isProtectedContractFile('src/tests/updaterContract.test.ts')).toBe(false);
  });
});

describe('analyzeContractTestSource', () => {
  test('counts test, it, test.each, and it.each calls while ignoring comments and strings', () => {
    const source = [
      "import { describe, expect, it, test } from 'vitest';",
      '// vi.mock("./fake"); test.skip("commented", () => {});',
      'const doc = "it.only(\'in string\', () => {}); describe.skipIf(true)";',
      "describe('contracts', () => {",
      "  test('case 1', () => { expect(1).toBe(1); });",
      "  it('case 2', () => { expect(2).toBe(2); });",
      "  test.each([1, 2])('case %i', n => { expect(n).toBeGreaterThan(0); });",
      "  it.each(['a', 'b'])('str %s', s => { expect(s.length).toBe(1); });",
      "  test.each`a | b`('table $a', () => {});",
      '});',
    ].join('\n');

    const result = analyzeContractTestSource(source, 'tests/modelChainContractMatrix.test.ts');
    expect(result.violations).toEqual([]);
    expect(result.testCount).toBe(5);
  });

  test('flags .skip, .only, and skipIf across test, it, and describe', () => {
    const source = [
      "describe.skip('s1', () => {});",
      "describe.only('s2', () => {});",
      "test.skip('t1', () => {});",
      "it.skip('t2', () => {});",
      "test.only('t3', () => {});",
      "it.only('t4', () => {});",
      "test.skipIf(process.platform === 'win32')('t5', () => {});",
      "it.skipIf(true)('t6', () => {});",
      "describe.skipIf(true)('s3', () => {});",
      "test.concurrent.skip('t7', () => {});",
    ].join('\n');

    const result = analyzeContractTestSource(source, 'tests\\streamingGuards.test.ts');
    expect(result.testCount).toBe(0);
    expect(result.violations).toHaveLength(10);
    expect(result.violations[0]).toContain('tests/streamingGuards.test.ts:1');
    expect(result.violations[0]).toContain('describe.skip');
    expect(result.violations[6]).toContain('test.skipIf');
    expect(result.violations[9]).toContain('test.concurrent.skip');
  });

  test('forbids vi.mock in tests/modelChain*.test.ts, tests/memory*Contract.test.ts, and tests/streaming*Contract.test.ts but allows it outside those contracts', () => {
    const source = [
      "import { test, vi } from 'vitest';",
      "vi.mock('../src/main/magpie/client', () => ({}));",
      "vi.doMock('../src/main/other', () => ({}));",
      "test('a', () => {});",
    ].join('\n');

    const modelChainResult = analyzeContractTestSource(
      source,
      'tests\\modelChainAdaptiveCeiling.test.ts',
    );
    expect(modelChainResult.testCount).toBe(1);
    expect(modelChainResult.violations).toHaveLength(2);
    expect(modelChainResult.violations[0]).toContain(
      'tests/modelChainAdaptiveCeiling.test.ts:2 forbidden "vi.mock()"',
    );
    expect(modelChainResult.violations[1]).toContain(
      'tests/modelChainAdaptiveCeiling.test.ts:3 forbidden "vi.doMock()"',
    );

    const memoryContractResult = analyzeContractTestSource(
      source,
      'tests\\memoryOutboxContract.test.ts',
    );
    expect(memoryContractResult.testCount).toBe(1);
    expect(memoryContractResult.violations).toHaveLength(2);
    expect(memoryContractResult.violations[0]).toContain(
      'tests/memoryOutboxContract.test.ts:2 forbidden "vi.mock()"',
    );
    expect(memoryContractResult.violations[1]).toContain(
      'tests/memoryOutboxContract.test.ts:3 forbidden "vi.doMock()"',
    );

    for (const streamingContractPath of [
      'tests\\streamingMainContract.test.ts',
      'tests/streamingRendererContract.test.ts',
    ]) {
      const streamingContractResult = analyzeContractTestSource(source, streamingContractPath);
      const normalized = streamingContractPath.replace(/\\/g, '/');
      expect(streamingContractResult.testCount).toBe(1);
      expect(streamingContractResult.violations).toHaveLength(2);
      expect(streamingContractResult.violations[0]).toContain(
        `${normalized}:2 forbidden "vi.mock()" in streaming contract test`,
      );
      expect(streamingContractResult.violations[1]).toContain(
        `${normalized}:3 forbidden "vi.doMock()" in streaming contract test`,
      );
    }

    const localLlmResult = analyzeContractTestSource(
      source,
      'tests\\localLlmResidencyContract.test.ts',
    );
    expect(localLlmResult.testCount).toBe(1);
    expect(localLlmResult.violations).toHaveLength(2);
    expect(localLlmResult.violations[0]).toContain(
      'tests/localLlmResidencyContract.test.ts:2 forbidden "vi.mock()" in local-llm-residency contract test',
    );
    expect(localLlmResult.violations[1]).toContain(
      'tests/localLlmResidencyContract.test.ts:3 forbidden "vi.doMock()" in local-llm-residency contract test',
    );

    const updaterResult = analyzeContractTestSource(source, 'tests/updaterContract.test.ts');
    expect(updaterResult.testCount).toBe(1);
    expect(updaterResult.violations).toHaveLength(2);
    expect(updaterResult.violations[0]).toContain(
      'tests/updaterContract.test.ts:2 forbidden "vi.mock()" in updater contract test',
    );
    expect(updaterResult.violations[1]).toContain(
      'tests/updaterContract.test.ts:3 forbidden "vi.doMock()" in updater contract test',
    );

    const streamingResult = analyzeContractTestSource(source, 'tests/streamingGuards.test.ts');
    expect(streamingResult.violations).toEqual([]);
    expect(streamingResult.testCount).toBe(1);

    const otherResult = analyzeContractTestSource(source, 'tests/unitHelper.test.ts');
    expect(otherResult.violations).toEqual([]);
  });
});

describe('checkContractRatchet', () => {
  let repoDir: string;

  function git(...args: string[]) {
    return execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', stdio: 'pipe' }).trim();
  }

  function commitAll(message: string) {
    git('add', '-A');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      message,
    );
  }

  beforeEach(() => {
    repoDir = mkdtempSync(path.join(tmpdir(), 'contract-ratchet-'));
    mkdirSync(path.join(repoDir, 'tests'), { recursive: true });
    git('init', '-q');
    writeFileSync(
      path.join(repoDir, 'tests/modelChainSample.test.ts'),
      [
        "test('one', () => {});",
        "test('two', () => {});",
        "test.each([1])('three', () => {});",
      ].join('\n') + '\n',
    );
    writeFileSync(
      path.join(repoDir, 'tests/streamingGuards.test.ts'),
      ["it('g1', () => {});", "it('g2', () => {});"].join('\n') + '\n',
    );
    commitAll('base contracts');
  });

  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true });
  });

  test('passes on the current repository and CLI exits 0', () => {
    const result = checkContractRatchet(REPO_ROOT);
    expect(result.violations).toEqual([]);
    expect(result.checkedFiles).toContain('tests/modelChainContractMatrix.test.ts');
    expect(result.checkedFiles).toContain('tests/streamingGuards.test.ts');

    const cli = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/ci/check-contract-ratchet.mjs')],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain('check-contract-ratchet: ok');
  });

  test('detects decreased test count against base ref and honors ALLOW_CONTRACT_REDUCTION=1', () => {
    const baseSha = git('rev-parse', 'HEAD');
    writeFileSync(
      path.join(repoDir, 'tests/modelChainSample.test.ts'),
      ["test('one', () => {});", "test('two', () => {});"].join('\n') + '\n',
    );

    const blocked = checkContractRatchet(repoDir, { baseRef: baseSha });
    expect(blocked.baseRef).toBe(baseSha);
    expect(blocked.violations).toHaveLength(1);
    expect(blocked.violations[0]).toContain(
      'tests/modelChainSample.test.ts: contract test count decreased from 3',
    );

    const allowed = checkContractRatchet(repoDir, { baseRef: baseSha, allowReduction: true });
    expect(allowed.violations).toEqual([]);
  });

  test('fails when a protected contract file from base is deleted', () => {
    const baseSha = git('rev-parse', 'HEAD');
    rmSync(path.join(repoDir, 'tests/streamingGuards.test.ts'));

    const result = checkContractRatchet(repoDir, { baseRef: baseSha });
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toContain(
      'tests/streamingGuards.test.ts: protected contract test file was deleted',
    );
  });

  test('protects tests/memory*Contract.test.ts against count reduction, deletion, skip/only, and vi.mock', () => {
    writeFileSync(
      path.join(repoDir, 'tests/memoryOutboxContract.test.ts'),
      ["test('m1', () => {});", "test('m2', () => {});"].join('\n') + '\n',
    );
    commitAll('add memory contract');
    const baseSha = git('rev-parse', 'HEAD');

    writeFileSync(
      path.join(repoDir, 'tests/memoryOutboxContract.test.ts'),
      ["vi.mock('../src/main/memory/repository', () => ({}));", "test.skip('m1', () => {});"].join(
        '\n',
      ) + '\n',
    );
    const reducedAndMocked = checkContractRatchet(repoDir, { baseRef: baseSha });
    expect(reducedAndMocked.violations).toHaveLength(3);
    expect(reducedAndMocked.violations.some(v => v.includes('vi.mock()'))).toBe(true);
    expect(reducedAndMocked.violations.some(v => v.includes('test.skip'))).toBe(true);
    expect(
      reducedAndMocked.violations.some(v =>
        v.includes('tests/memoryOutboxContract.test.ts: contract test count decreased from 2'),
      ),
    ).toBe(true);

    rmSync(path.join(repoDir, 'tests/memoryOutboxContract.test.ts'));
    const deleted = checkContractRatchet(repoDir, { baseRef: baseSha });
    expect(deleted.violations).toHaveLength(1);
    expect(deleted.violations[0]).toContain(
      'tests/memoryOutboxContract.test.ts: protected contract test file was deleted',
    );
  });

  test('protects tests/streaming*Contract.test.ts against count reduction, deletion, skip/only, and vi.mock', () => {
    writeFileSync(
      path.join(repoDir, 'tests/streamingMainContract.test.ts'),
      ["test('s1', () => {});", "test('s2', () => {});"].join('\n') + '\n',
    );
    writeFileSync(
      path.join(repoDir, 'tests/streamingRendererContract.test.ts'),
      ["test('r1', () => {});", "test('r2', () => {});"].join('\n') + '\n',
    );
    commitAll('add streaming contracts');
    const baseSha = git('rev-parse', 'HEAD');

    writeFileSync(
      path.join(repoDir, 'tests/streamingMainContract.test.ts'),
      [
        "vi.mock('../src/main/appBootstrap/piUiForwarder', () => ({}));",
        "test.only('s1', () => {});",
      ].join('\n') + '\n',
    );
    writeFileSync(
      path.join(repoDir, 'tests/streamingRendererContract.test.ts'),
      [
        "vi.doMock('../src/renderer/services/liveTextStore', () => ({}));",
        "test.skipIf(true)('r1', () => {});",
      ].join('\n') + '\n',
    );
    const violated = checkContractRatchet(repoDir, { baseRef: baseSha });
    expect(violated.violations).toHaveLength(6);
    expect(
      violated.violations.some(v =>
        v.includes('streamingMainContract.test.ts:1 forbidden "vi.mock()"'),
      ),
    ).toBe(true);
    expect(
      violated.violations.some(v =>
        v.includes('streamingMainContract.test.ts:2 forbidden "test.only"'),
      ),
    ).toBe(true);
    expect(
      violated.violations.some(v =>
        v.includes('streamingMainContract.test.ts: contract test count decreased from 2'),
      ),
    ).toBe(true);
    expect(
      violated.violations.some(v =>
        v.includes('streamingRendererContract.test.ts:1 forbidden "vi.doMock()"'),
      ),
    ).toBe(true);
    expect(
      violated.violations.some(v =>
        v.includes('streamingRendererContract.test.ts:2 forbidden "test.skipIf"'),
      ),
    ).toBe(true);
    expect(
      violated.violations.some(v =>
        v.includes('streamingRendererContract.test.ts: contract test count decreased from 2'),
      ),
    ).toBe(true);

    rmSync(path.join(repoDir, 'tests/streamingMainContract.test.ts'));
    rmSync(path.join(repoDir, 'tests/streamingRendererContract.test.ts'));
    const deleted = checkContractRatchet(repoDir, { baseRef: baseSha });
    expect(deleted.violations).toHaveLength(2);
    expect(deleted.violations[0]).toContain(
      'tests/streamingMainContract.test.ts: protected contract test file was deleted',
    );
    expect(deleted.violations[1]).toContain(
      'tests/streamingRendererContract.test.ts: protected contract test file was deleted',
    );
  });

  test('protects tests/localLlmResidencyContract.test.ts and tests/updaterContract.test.ts against count reduction, deletion, skip/only, and vi.mock', () => {
    writeFileSync(
      path.join(repoDir, 'tests/localLlmResidencyContract.test.ts'),
      ["test('g1', () => {});", "test('g2', () => {});"].join('\n') + '\n',
    );
    writeFileSync(
      path.join(repoDir, 'tests/updaterContract.test.ts'),
      ["test('u1', () => {});", "test('u2', () => {});"].join('\n') + '\n',
    );
    commitAll('add localLlm and updater contracts');
    const baseSha = git('rev-parse', 'HEAD');

    writeFileSync(
      path.join(repoDir, 'tests/localLlmResidencyContract.test.ts'),
      [
        "vi.mock('../src/main/libs/llamacppModelResidencyManager', () => ({}));",
        "test.skip('g1', () => {});",
      ].join('\n') + '\n',
    );
    writeFileSync(
      path.join(repoDir, 'tests/updaterContract.test.ts'),
      [
        "vi.doMock('../src/main/updater/velopackUpdater', () => ({}));",
        "test.skipIf(true)('u1', () => {});",
      ].join('\n') + '\n',
    );
    const violated = checkContractRatchet(repoDir, { baseRef: baseSha });
    expect(violated.violations).toHaveLength(6);
    expect(
      violated.violations.some(v =>
        v.includes('localLlmResidencyContract.test.ts:1 forbidden "vi.mock()"'),
      ),
    ).toBe(true);
    expect(
      violated.violations.some(v =>
        v.includes('localLlmResidencyContract.test.ts:2 forbidden "test.skip"'),
      ),
    ).toBe(true);
    expect(
      violated.violations.some(v =>
        v.includes('localLlmResidencyContract.test.ts: contract test count decreased from 2'),
      ),
    ).toBe(true);
    expect(
      violated.violations.some(v =>
        v.includes('updaterContract.test.ts:1 forbidden "vi.doMock()"'),
      ),
    ).toBe(true);
    expect(
      violated.violations.some(v =>
        v.includes('updaterContract.test.ts:2 forbidden "test.skipIf"'),
      ),
    ).toBe(true);
    expect(
      violated.violations.some(v =>
        v.includes('updaterContract.test.ts: contract test count decreased from 2'),
      ),
    ).toBe(true);

    rmSync(path.join(repoDir, 'tests/localLlmResidencyContract.test.ts'));
    rmSync(path.join(repoDir, 'tests/updaterContract.test.ts'));
    const deleted = checkContractRatchet(repoDir, { baseRef: baseSha });
    expect(deleted.violations).toHaveLength(2);
    expect(deleted.violations[0]).toContain(
      'tests/localLlmResidencyContract.test.ts: protected contract test file was deleted',
    );
    expect(deleted.violations[1]).toContain(
      'tests/updaterContract.test.ts: protected contract test file was deleted',
    );
  });

  test('skips ratchet gracefully when no base ref exists while still enforcing AST rules', () => {
    writeFileSync(
      path.join(repoDir, 'tests/modelChainSample.test.ts'),
      ["vi.mock('./x');", "test.skip('only one', () => {});"].join('\n') + '\n',
    );

    const result = checkContractRatchet(repoDir, { baseRef: 'nonexistent-ref' });
    expect(result.baseRef).toBeNull();
    expect(result.violations).toHaveLength(2);
    expect(result.violations[0]).toContain('vi.mock()');
    expect(result.violations[1]).toContain('test.skip');
  });
});
