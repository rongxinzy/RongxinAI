import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { DEFAULT_COMMUNITY_CHANNEL_BASES } from '../packaging/velopack-feed';

const promoteWorkflow = readFileSync(
  path.join(process.cwd(), '.github/workflows/promote.yml'),
  'utf8',
);

test('promote promotes all Velopack community channels through packaging:publish', () => {
  expect(promoteWorkflow).not.toMatch(/for index in 1 2 3 4/);
  expect(promoteWorkflow).not.toMatch(/update-artifacts-1\.json/);
  expect(promoteWorkflow).toContain('packaging:publish -- promote');
  expect(promoteWorkflow).not.toMatch(/ZHIYUAN_RELEASE_PLATFORMS/);
  expect(promoteWorkflow).not.toContain('prepare-updater-runtime');
  expect(DEFAULT_COMMUNITY_CHANNEL_BASES).toEqual([
    'win-x64-lite',
    'win-x64-cuda',
    'osx-arm64-lite',
    'osx-x64-lite',
  ]);
});
