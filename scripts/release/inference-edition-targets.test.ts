import { describe, expect, test } from 'vitest';
import {
  listRequiredReleaseTargets,
  isWindowsInferenceVariant,
  resolveReleaseArtifactFormat,
  resolveReleasePlatforms,
} from './inference-edition-targets.mjs';
import { listReleaseCandidateBundles } from './release-candidate-layout.mjs';

test('release targets: Windows lite/cuda and macOS lite per arch (Linux retired)', () => {
  expect(listRequiredReleaseTargets()).toEqual([
    'win32:x64:lite',
    'win32:x64:cuda',
    'darwin:x64:lite',
    'darwin:arm64:lite',
  ]);
  expect(resolveReleaseArtifactFormat('win32', 'lite', 'desync-index')).toEqual({
    extension: '.caidx',
    contentType: 'application/octet-stream',
  });
});

test('CPU-only Windows and Linux release targets are rejected', () => {
  expect(isWindowsInferenceVariant('cpu')).toBe(false);
  expect(() => resolveReleaseArtifactFormat('win32', 'cpu')).toThrow('Unsupported release target');
  expect(() => resolveReleaseArtifactFormat('linux', 'deb-lite')).toThrow(
    'Unsupported release target',
  );
});

test('release candidate bundles match the 4 build legs', () => {
  expect(listReleaseCandidateBundles().map(bundle => bundle.bundleId)).toEqual([
    'win32-x64-lite',
    'win32-x64-cuda',
    'darwin-arm64-lite',
    'darwin-x64-lite',
  ]);
});

describe('ZHIYUAN_RELEASE_PLATFORM', () => {
  test('narrows targets and candidate bundles to the selected platform stage', () => {
    const windowsOnly = resolveReleasePlatforms({ ZHIYUAN_RELEASE_PLATFORM: 'win32' });
    expect(listRequiredReleaseTargets(windowsOnly)).toEqual([
      'win32:x64:lite',
      'win32:x64:cuda',
    ]);
    expect(listReleaseCandidateBundles(windowsOnly).map(bundle => bundle.bundleId)).toEqual([
      'win32-x64-lite',
      'win32-x64-cuda',
    ]);
    expect(listReleaseCandidateBundles(resolveReleasePlatforms({}))).toHaveLength(4);
    expect(() => resolveReleasePlatforms({ ZHIYUAN_RELEASE_PLATFORM: 'linux' })).toThrow(
      'Unsupported',
    );
  });
});
