import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { MODEL_CHAIN_MUTATIONS, validateMutationAnchors } from './run-model-chain-mutations.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('MODEL_CHAIN_MUTATIONS anchor integrity', () => {
  test('every live mutant anchor matches exactly once and changes the source', () => {
    expect(MODEL_CHAIN_MUTATIONS).toHaveLength(9);
    expect(MODEL_CHAIN_MUTATIONS.map(m => m.id)).toEqual([
      'M1',
      'M2',
      'M3',
      'M4',
      'M5',
      'M6',
      'M7',
      'M8',
      'M9',
    ]);

    for (const mutation of MODEL_CHAIN_MUTATIONS) {
      expect(mutation.target.length, mutation.id).toBeGreaterThan(0);
      expect(mutation.target, mutation.id).not.toBe(mutation.replacement);
      expect(mutation.tests.length, mutation.id).toBeGreaterThan(0);
    }

    const validation = validateMutationAnchors(REPO_ROOT);
    expect(validation.ok).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.results.every(r => r.ok && r.matches === 1)).toBe(true);
  });

  test('--list CLI validates anchors and exits 0 without mutating files', () => {
    const cli = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/ci/run-model-chain-mutations.mjs'), '--list'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain('M1 [OK]');
    expect(cli.stdout).toContain('M9 [OK]');
    expect(cli.stdout).toContain('Validated 9 mutation anchors.');
  });
});

describe('validateMutationAnchors synthetic failure detection', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'model-chain-mutations-'));
    mkdirSync(path.join(tempRoot, 'src'), { recursive: true });
    writeFileSync(
      path.join(tempRoot, 'src/sample.ts'),
      ['export const ONCE = 32768;', 'export const DUP_A = 1;', 'export const DUP_B = 1;'].join(
        '\n',
      ),
      'utf8',
    );
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  test('fails on missing, duplicated, missing-file, and no-op anchors', () => {
    const synthetic = [
      {
        id: 'OK1',
        file: 'src/sample.ts',
        target: 'export const ONCE = 32768;',
        replacement: 'export const ONCE = 8192;',
        tests: ['src/sample.test.ts'],
      },
      {
        id: 'MISS1',
        file: 'src/sample.ts',
        target: 'export const DOES_NOT_EXIST = 1;',
        replacement: 'export const DOES_NOT_EXIST = 2;',
        tests: ['src/sample.test.ts'],
      },
      {
        id: 'DUP1',
        file: 'src/sample.ts',
        target: '= 1;',
        replacement: '= 2;',
        tests: ['src/sample.test.ts'],
      },
      {
        id: 'NOFILE1',
        file: 'src/missing.ts',
        target: 'x',
        replacement: 'y',
        tests: ['src/sample.test.ts'],
      },
      {
        id: 'NOOP1',
        file: 'src/sample.ts',
        target: 'export const ONCE = 32768;',
        replacement: 'export const ONCE = 32768;',
        tests: ['src/sample.test.ts'],
      },
    ];

    const validation = validateMutationAnchors(tempRoot, synthetic);
    expect(validation.ok).toBe(false);
    expect(validation.results[0]).toMatchObject({ id: 'OK1', ok: true, matches: 1 });
    expect(validation.results[1]).toMatchObject({ id: 'MISS1', ok: false, matches: 0 });
    expect(validation.results[2]).toMatchObject({ id: 'DUP1', ok: false, matches: 2 });
    expect(validation.results[3]).toMatchObject({ id: 'NOFILE1', ok: false, matches: 0 });
    expect(validation.results[4]).toMatchObject({ id: 'NOOP1', ok: false, matches: 0 });
    expect(validation.errors).toHaveLength(4);
    expect(validation.errors[0]).toContain('UNMATCHED MISS1');
    expect(validation.errors[1]).toContain('UNMATCHED DUP1');
    expect(validation.errors[1]).toContain('matched 2 times');
    expect(validation.errors[2]).toContain('UNMATCHED NOFILE1');
    expect(validation.errors[3]).toContain('INVALID NOOP1');
  });

  test('handles CRLF source files cleanly for multi-line anchors', () => {
    writeFileSync(path.join(tempRoot, 'src/crlf.ts'), 'const a = 1;\r\nconst b = 2;\r\n', 'utf8');
    const validation = validateMutationAnchors(tempRoot, [
      {
        id: 'CRLF1',
        file: 'src/crlf.ts',
        target: 'const a = 1;\nconst b = 2;',
        replacement: 'const a = 9;\nconst b = 2;',
        tests: ['src/crlf.test.ts'],
      },
    ]);
    expect(validation.ok).toBe(true);
    expect(validation.results[0]).toMatchObject({ id: 'CRLF1', ok: true, matches: 1 });
  });
});
