import { test, expect } from 'vitest';

import { CoworkPermissionMode } from '../shared/cowork/constants';
import { getChangedSessionPermissionModes } from './coworkPermissionModeChanges';

test('returns only the session whose permission mode changed', () => {
  expect(
    getChangedSessionPermissionModes(
      { 'session-a': CoworkPermissionMode.Ask, 'session-b': CoworkPermissionMode.AllowAll },
      { 'session-a': CoworkPermissionMode.AllowAll, 'session-b': CoworkPermissionMode.AllowAll },
      CoworkPermissionMode.Ask,
    ),
  ).toEqual([['session-a', CoworkPermissionMode.AllowAll]]);
});

test('restores the fallback mode when a session override is removed', () => {
  expect(
    getChangedSessionPermissionModes(
      { 'session-a': CoworkPermissionMode.AllowAll },
      {},
      CoworkPermissionMode.Ask,
    ),
  ).toEqual([['session-a', CoworkPermissionMode.Ask]]);
});

test('detects global AllowAll -> Ask downgrades for active sessions inheriting the default', () => {
  expect(
    getChangedSessionPermissionModes(
      {},
      {},
      CoworkPermissionMode.AllowAll,
      CoworkPermissionMode.Ask,
      ['active-1', 'active-2'],
    ),
  ).toEqual([
    ['active-1', CoworkPermissionMode.Ask],
    ['active-2', CoworkPermissionMode.Ask],
  ]);

  // Explicit per-session mode matching next fallback still detects transition from previous fallback.
  expect(
    getChangedSessionPermissionModes(
      {},
      { 'active-1': CoworkPermissionMode.Ask },
      CoworkPermissionMode.AllowAll,
      CoworkPermissionMode.Ask,
      ['active-1'],
    ),
  ).toEqual([['active-1', CoworkPermissionMode.Ask]]);

  // Explicit per-session AllowAll override is preserved when global changes.
  expect(
    getChangedSessionPermissionModes(
      { 'pinned-allow': CoworkPermissionMode.AllowAll },
      { 'pinned-allow': CoworkPermissionMode.AllowAll },
      CoworkPermissionMode.AllowAll,
      CoworkPermissionMode.Ask,
      ['pinned-allow', 'inherited'],
    ),
  ).toEqual([['inherited', CoworkPermissionMode.Ask]]);
});
