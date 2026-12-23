import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  checkErrorSsot,
  extractSsotErrorI18nKeys,
  findCoworkErrorKindDefaultSwitches,
  findDuplicateSsotErrorI18nKeys,
} from './check-error-ssot.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('extractSsotErrorI18nKeys', () => {
  test('extracts keys from zhCoworkErrorI18n in the real SSOT file', () => {
    const text = readFileSync(path.join(REPO_ROOT, 'src/common/coworkErrorI18n.ts'), 'utf8');
    const keys = extractSsotErrorI18nKeys(text);
    expect(keys.size).toBeGreaterThan(15);
    expect(keys.has('coworkErrorAuthInvalid')).toBe(true);
    expect(keys.has('coworkErrorUnknown')).toBe(true);
    expect(keys.has('coworkErrorOutputTruncated')).toBe(true);
    expect(keys.has('coworkErrorModelTextUnsupported')).toBe(false);
  });

  test('returns an empty set when zhCoworkErrorI18n is absent', () => {
    expect(extractSsotErrorI18nKeys('export const other = { a: "1" };').size).toBe(0);
  });
});

describe('findCoworkErrorKindDefaultSwitches', () => {
  test('flags switch statements mixing CoworkErrorKind cases with default:', () => {
    const source = [
      "import { CoworkErrorKind } from './coworkError';",
      'function label(kind: CoworkErrorKind) {',
      '  switch (kind) {',
      '    case CoworkErrorKind.AuthExpired:',
      "      return 'auth';",
      '    default:',
      "      return 'other';",
      '  }',
      '}',
    ].join('\n');

    const violations = findCoworkErrorKindDefaultSwitches(source, 'src/main/example.ts');
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('src/main/example.ts:3');
    expect(violations[0]).toContain('COWORK_ERROR_SPECS');
    expect(violations[0]).toContain('Record<CoworkErrorKind, ...>');
  });

  test('allows exhaustive switch without default: and unrelated switches with default:', () => {
    const source = [
      'function f(kind: CoworkErrorKind, mode: string) {',
      '  switch (kind) {',
      '    case CoworkErrorKind.AuthExpired:',
      '      switch (mode) {',
      "        case 'a': return 1;",
      '        default: return 0;',
      '      }',
      '    case CoworkErrorKind.Unknown:',
      '      return 2;',
      '  }',
      '}',
    ].join('\n');

    expect(findCoworkErrorKindDefaultSwitches(source, 'src/main/ok.ts')).toEqual([]);
  });

  test('flags nested CoworkErrorKind switch with default: at the inner switch line', () => {
    const source = [
      'function f(mode: string, kind: CoworkErrorKind) {',
      '  switch (mode) {',
      "    case 'a':",
      '      switch (kind) {',
      '        case CoworkErrorKind.Unknown: return 1;',
      '        default: return 0;',
      '      }',
      '    default: return -1;',
      '  }',
      '}',
    ].join('\n');

    const violations = findCoworkErrorKindDefaultSwitches(source, 'src\\main\\nested.ts');
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('src/main/nested.ts:4');
  });
});

describe('findDuplicateSsotErrorI18nKeys', () => {
  const ssotKeys = new Set(['coworkErrorAuthInvalid', 'coworkErrorUnknown']);

  test('allows spreading SSOT bundles and defining non-SSOT coworkError keys', () => {
    const source = [
      "import { zhCoworkErrorI18n } from '../../common/coworkErrorI18n';",
      'const { coworkErrorUnknown } = zhCoworkErrorI18n;',
      'type Shape = { coworkErrorAuthInvalid: string };',
      'export const zh = {',
      '  ...zhCoworkErrorI18n,',
      "  coworkErrorModelTextUnsupported: 'unsupported',",
      "  coworkErrorSessionStartFailed: 'start failed',",
      "  coworkErrorSessionContinueFailed: 'continue failed',",
      '};',
    ].join('\n');

    expect(findDuplicateSsotErrorI18nKeys(source, 'src/main/i18n/zh-1.ts', ssotKeys)).toEqual([]);
  });

  test('flags duplicate SSOT keys declared as identifier, string, or computed literal properties', () => {
    const source = [
      'export const en = {',
      '  ...enCoworkErrorI18n,',
      "  coworkErrorAuthInvalid: 'dup 1',",
      "  'coworkErrorUnknown': 'dup 2',",
      "  ['coworkErrorAuthInvalid']: 'dup 3',",
      '};',
    ].join('\n');

    const violations = findDuplicateSsotErrorI18nKeys(
      source,
      'src/renderer/services/i18n/en/cowork.ts',
      ssotKeys,
    );
    expect(violations).toHaveLength(3);
    expect(violations[0]).toContain(
      'src/renderer/services/i18n/en/cowork.ts:3 duplicate coworkError SSOT key "coworkErrorAuthInvalid"',
    );
    expect(violations[1]).toContain(
      'src/renderer/services/i18n/en/cowork.ts:4 duplicate coworkError SSOT key "coworkErrorUnknown"',
    );
    expect(violations[2]).toContain(
      'src/renderer/services/i18n/en/cowork.ts:5 duplicate coworkError SSOT key "coworkErrorAuthInvalid"',
    );
  });
});

describe('checkErrorSsot', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'check-error-ssot-'));
    mkdirSync(path.join(tempRoot, 'src/common'), { recursive: true });
    mkdirSync(path.join(tempRoot, 'src/main/i18n'), { recursive: true });
    mkdirSync(path.join(tempRoot, 'src/renderer/services/i18n/zh'), { recursive: true });
    writeFileSync(
      path.join(tempRoot, 'src/common/coworkErrorI18n.ts'),
      [
        'export const zhCoworkErrorI18n = {',
        "  coworkErrorAuthInvalid: 'auth',",
        "  coworkErrorUnknown: 'unknown',",
        '};',
      ].join('\n'),
    );
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  test('passes cleanly on the current repository and CLI exits 0', () => {
    const result = checkErrorSsot(REPO_ROOT);
    expect(result.ssotKeyCount).toBeGreaterThan(15);
    expect(result.violations).toEqual([]);

    const cli = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/ci/check-error-ssot.mjs')],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(cli.status).toBe(0);
    expect(cli.stdout.trim()).toBe('check-error-ssot: ok');
  });

  test('ignores test files and catches violations in both src/ and i18n bundles', () => {
    writeFileSync(
      path.join(tempRoot, 'src/main/ignored.test.ts'),
      'switch (k) { case CoworkErrorKind.Unknown: break; default: break; }\n',
    );
    writeFileSync(
      path.join(tempRoot, 'src/main/i18n/zh-1.ts'),
      "export const zh = { ...zhCoworkErrorI18n, coworkErrorModelTextUnsupported: 'ok' };\n",
    );
    expect(checkErrorSsot(tempRoot).violations).toEqual([]);

    writeFileSync(
      path.join(tempRoot, 'src/main/badSwitch.ts'),
      'export function x(k: any) {\n  switch (k) {\n    case CoworkErrorKind.AuthExpired: return 1;\n    default: return 0;\n  }\n}\n',
    );
    writeFileSync(
      path.join(tempRoot, 'src/renderer/services/i18n/zh/cowork.ts'),
      "export const zh = {\n  coworkErrorUnknown: 'redeclared',\n};\n",
    );

    const { violations } = checkErrorSsot(tempRoot);
    expect(violations).toHaveLength(2);
    expect(violations[0]).toContain('src/main/badSwitch.ts:2');
    expect(violations[1]).toContain(
      'src/renderer/services/i18n/zh/cowork.ts:2 duplicate coworkError SSOT key "coworkErrorUnknown"',
    );
  });
});
