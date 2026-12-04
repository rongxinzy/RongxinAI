// @vitest-environment jsdom
import { render, waitFor } from '@testing-library/react';
import React from 'react';
import { expect, test, vi } from 'vitest';

const codeToTokensSpy = vi.fn((code: string) => ({
  bg: 'transparent',
  fg: 'inherit',
  tokens: code.split('\n').map(line => [{ content: line, color: 'inherit' }]),
}));

vi.mock('shiki', () => ({
  createCssVariablesTheme: vi.fn(() => ({ name: 'zhiyuan' })),
  createHighlighter: vi.fn(async () => ({
    getLoadedLanguages: () => ['typescript'],
    codeToTokens: codeToTokensSpy,
  })),
}));

import { CodeBlock, CodeBlockHeaderSurface, normalizeCodeLanguage } from './code-block';

test('exposes a seamless code block header surface without changing the default', () => {
  expect(CodeBlockHeaderSurface.Default).toBe('default');
  expect(CodeBlockHeaderSurface.Seamless).toBe('seamless');
});

test('resolves canonical language ids', () => {
  expect(normalizeCodeLanguage('javascript')).toBe('javascript');
  expect(normalizeCodeLanguage('python')).toBe('python');
});

test('resolves common aliases to their canonical grammar', () => {
  expect(normalizeCodeLanguage('js')).toBe('javascript');
  expect(normalizeCodeLanguage('ts')).toBe('typescript');
  expect(normalizeCodeLanguage('py')).toBe('python');
  expect(normalizeCodeLanguage('sh')).toBe('shellscript');
  expect(normalizeCodeLanguage('bash')).toBe('shellscript');
  expect(normalizeCodeLanguage('yml')).toBe('yaml');
  expect(normalizeCodeLanguage('c++')).toBe('cpp');
});

test('normalizes case and whitespace, rejects unknown languages', () => {
  expect(normalizeCodeLanguage('  TS ')).toBe('typescript');
  expect(normalizeCodeLanguage('not-a-language')).toBeNull();
});

test('highlights each uncached code block only once (no render + effect duplicate pass)', async () => {
  codeToTokensSpy.mockClear();
  render(React.createElement(CodeBlock, { code: 'const answer = 42;', language: 'typescript' }));
  await waitFor(() => {
    expect(codeToTokensSpy).toHaveBeenCalledTimes(1);
  });
  // Flush another microtask turn to prove no second duplicate Shiki pass fires.
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(codeToTokensSpy).toHaveBeenCalledTimes(1);
});
