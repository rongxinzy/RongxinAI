import { readInferenceWorkflow } from './read-inference-workflow.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { RELEASE_PLATFORM_STAGES } from '../release/release-platform-stages.mjs';

const releaseWorkflow = readFileSync(
  path.join(process.cwd(), '.github/workflows/release.yml'),
  'utf8',
);

test('release builds platforms independently and publishes one complete generation', () => {
  expect(releaseWorkflow).not.toMatch(/ZHIYUAN_RELEASE_PLATFORMS/);
  expect(releaseWorkflow).toContain('build-windows:');
  expect(releaseWorkflow).toContain('build-macos:');
  expect(releaseWorkflow).not.toMatch(/^\s{2}build-linux:/m);
  expect(releaseWorkflow).not.toContain('build-kylin');
  expect(releaseWorkflow).toContain('needs: [prepare-release, build-windows, build-macos]');
  expect(releaseWorkflow).not.toContain('publish-windows:');
  expect(releaseWorkflow).not.toContain('publish-macos:');
  expect(releaseWorkflow).not.toContain('publish-linux:');
  expect(releaseWorkflow).toContain('fail-fast: false');
  expect(releaseWorkflow).toContain('build-windows-release.yml');
  expect(releaseWorkflow).toContain('packaging:publish -- publish');
  expect(releaseWorkflow).toContain('packaging:publish -- collect-github-assets');
  expect(releaseWorkflow).not.toContain('kylin-v11-x64-rpm');
  expect(RELEASE_PLATFORM_STAGES).toEqual(['win32', 'darwin']);
});

test('build inference editions skips Windows matrix when release is staged', () => {
  const workflow = readInferenceWorkflow();
  expect(workflow).toContain('windows-release-staged');
  expect(workflow).toContain('with-download-retries.sh');
});
