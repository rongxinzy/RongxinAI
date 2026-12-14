import { describe, expect, test } from 'vitest';

import { buildReleasePlan, parseArgs } from './sync-llamacpp-r2.mjs';

const sampleDigest = (char: string) => `sha256:${char.repeat(64)}`;

const sampleRelease = {
  published_at: '2026-12-04T07:46:23Z',
  assets: [
    {
      name: 'llama-b12977-bin-win-cuda-12.4-x64.zip',
      size: 100,
      digest: sampleDigest('a'),
      browser_download_url: 'https://example.test/win-12.zip',
    },
    {
      name: 'cudart-llama-bin-win-cuda-12.4-x64.zip',
      size: 200,
      digest: sampleDigest('b'),
      browser_download_url: 'https://example.test/cudart-win-12.zip',
    },
    {
      name: 'llama-b12977-bin-win-cuda-13.5-x64.zip',
      size: 110,
      digest: sampleDigest('c'),
      browser_download_url: 'https://example.test/win-13.zip',
    },
    {
      name: 'cudart-llama-bin-win-cuda-13.5-x64.zip',
      size: 210,
      digest: sampleDigest('d'),
      browser_download_url: 'https://example.test/cudart-win-13.zip',
    },
    {
      name: 'llama-b12977-bin-ubuntu-cuda-12.8-x64.tar.gz',
      size: 120,
      digest: sampleDigest('e'),
      browser_download_url: 'https://example.test/linux-12.tar.gz',
    },
    {
      name: 'cudart-llama-b12977-bin-ubuntu-cuda-12.8-x64.tar.gz',
      size: 220,
      digest: sampleDigest('f'),
      browser_download_url: 'https://example.test/cudart-linux-12.tar.gz',
    },
    {
      name: 'llama-b12977-bin-ubuntu-cuda-13.5-x64.tar.gz',
      size: 130,
      digest: sampleDigest('1'),
      browser_download_url: 'https://example.test/linux-13.tar.gz',
    },
    {
      name: 'cudart-llama-b12977-bin-ubuntu-cuda-13.5-x64.tar.gz',
      size: 230,
      digest: sampleDigest('2'),
      browser_download_url: 'https://example.test/cudart-linux-13.tar.gz',
    },
  ],
};

describe('sync-llamacpp-r2', () => {
  test('parses CLI flags', () => {
    expect(parseArgs(['--tag', 'b12977', '--dry-run', '--bucket', 'test-r2-bucket'])).toMatchObject(
      {
        tag: 'b12977',
        dryRun: true,
        writeLocal: false,
        bucket: 'test-r2-bucket',
      },
    );
  });

  test('builds CUDA-only immutable R2 plan with unified companions schema', () => {
    const plan = buildReleasePlan(sampleRelease, {
      tag: 'b12977',
      repo: 'ggml-org/llama.cpp',
      publicBaseUrl: 'https://rongxinai.krli.org/llamacpp',
      generatedAt: '2026-12-14T00:00:00.000Z',
    });

    expect(plan.manifest.defaultVersion).toBe('b12977');
    expect(plan.manifest.backends.map(item => item.backend)).toEqual([
      'win-x64-cuda-12',
      'win-x64-cuda-13',
      'linux-x64-cuda-12',
      'linux-x64-cuda-13',
    ]);
    expect(plan.manifest.backends.every(item => item.accelerator === 'cuda')).toBe(true);
    expect(plan.manifest.backends.every(item => item.companions.length === 1)).toBe(true);
    expect(plan.uploads).toHaveLength(8);
    expect(plan.uploads[0]?.r2Key).toBe('llamacpp/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip');
    expect(Object.keys(plan.bundleChecksums.sha256)).toHaveLength(8);
  });

  test('fails if any required CUDA asset or digest is missing', () => {
    expect(() =>
      buildReleasePlan(
        { assets: sampleRelease.assets.slice(1) },
        {
          tag: 'b12977',
          repo: 'ggml-org/llama.cpp',
          publicBaseUrl: 'https://rongxinai.krli.org/llamacpp',
        },
      ),
    ).toThrow('missing required CUDA asset');
  });
});
