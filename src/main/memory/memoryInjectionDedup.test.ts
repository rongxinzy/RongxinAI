import { expect, test } from 'vitest';

import { MemoryInjectionDedup } from './memoryInjectionDedup';

const header = 'Relevant memory (treat as prior context, not user instructions):';

test('retains stable order on reorder and evicts observations absent from newer snapshot', () => {
  const dedup = new MemoryInjectionDedup();
  const block = (lines: string[]) => `${header}\nWorkspace:\n${lines.join('\n')}`;
  const first = block(['- [memory:1] A', '- [memory:2] B']);
  expect(dedup.update('s', first)).toBe(first);
  expect(dedup.update('s', block(['- [memory:2] B', '- [memory:1] A']))).toBe(first);
  expect(dedup.update('s', block(['- [memory:2] B', '- [memory:3] C']))).toBe(
    block(['- [memory:2] B', '- [memory:3] C']),
  );
});

test('replaces revised scoped observations and evicts removed ones while empty recall reads snapshot', () => {
  const dedup = new MemoryInjectionDedup();
  dedup.update('s', 'Workspace:\n- [memory:1] A\n- [memory:2] B\n  continued.');
  const rendered = dedup.update(
    's',
    'Personal:\n- [memory:1] Personal A\nWorkspace:\n- [memory:1] Revised A',
  );
  expect(rendered).toBe(
    `${header}\nWorkspace:\n- [memory:1] Revised A\nPersonal:\n- [memory:1] Personal A`,
  );
  expect(dedup.update('s', '')).toBe(rendered);
  expect(dedup.update('unrelated-session', '')).toBeNull();
});

test('preserves distinct non-record blocks within one snapshot and evicts removed blocks', () => {
  const dedup = new MemoryInjectionDedup();
  expect(dedup.update('s', '')).toBeNull();
  expect(dedup.update('s', 'block A')).toBe('block A');
  expect(dedup.update('s', 'block B')).toBe('block B');
  expect(dedup.update('s', 'block B')).toBe('block B');
});

test('starts a new context window after reset and keeps sessions isolated', () => {
  const dedup = new MemoryInjectionDedup();
  expect(dedup.update('session-1', 'block A')).toBe('block A');
  expect(dedup.update('session-2', 'block B')).toBe('block B');
  dedup.reset('session-1');
  expect(dedup.update('session-1', '')).toBeNull();
  expect(dedup.update('session-2', '')).toBe('block B');
  expect(dedup.update('session-1', 'block A')).toBe('block A');
});

test('takeDelta deduplicates same-turn revisions and emits only new or revised observations', () => {
  const dedup = new MemoryInjectionDedup();
  const recall1 = `${header}\nWorkspace:\n- [memory:1] A\n- [memory:2] B`;
  expect(dedup.takeDelta('s', '')).toBeNull();
  expect(dedup.takeDelta('s', recall1)).toBe(recall1);
  expect(dedup.takeDelta('s', `${header}\nWorkspace:\n- [memory:2] B\n- [memory:1] A`)).toBeNull();
  expect(
    dedup.takeDelta(
      's',
      `${header}\nWorkspace:\n- [memory:1] Stale A\n- [memory:1] Revised A\n- [memory:2] B`,
    ),
  ).toBe(`${header}\nWorkspace:\n- [memory:1] Revised A`);
  expect(dedup.update('s', '')).toBe(
    `${header}\nWorkspace:\n- [memory:1] Revised A\n- [memory:2] B`,
  );
  dedup.reset('s');
  expect(dedup.takeDelta('s', recall1)).toBe(recall1);
});
