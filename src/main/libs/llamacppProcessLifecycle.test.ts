import { expect, test } from 'vitest';

import { createLlamaCppServerSpawnOptions } from './llamacppProcessLifecycle';

test('creates attached piped spawn options for the managed local inference process', () => {
  expect(
    createLlamaCppServerSpawnOptions({
      env: { PATH: 'test-path' },
    }),
  ).toEqual({
    detached: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: 'test-path' },
    windowsHide: true,
  });
});
