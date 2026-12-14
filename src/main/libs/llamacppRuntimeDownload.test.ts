import path from 'path';
import { describe, expect, test } from 'vitest';

const scriptPath = path.resolve(process.cwd(), 'scripts', 'download-llamacpp-runtime.cjs');
const {
  formatDownloadFailureMessage,
  resolveArchiveExtension,
  resolveRuntimeDownloadSource,
  resolveRuntimeDownloadSources,
  resolveRuntimeCompanionDownloadSources,
  resolveRuntimeReleaseTag,
} = require(scriptPath) as {
  resolveArchiveExtension: (archiveName: string) => string;
  formatDownloadFailureMessage: (
    status: number,
    statusText: string,
    url: string,
    targetId: string,
    rootDir: string,
  ) => string;
  resolveRuntimeDownloadSource: (
    targetId: string,
    options?: { env?: NodeJS.ProcessEnv; rootDir?: string },
  ) => string;
  resolveRuntimeDownloadSources: (
    targetId: string,
    options?: { env?: NodeJS.ProcessEnv; rootDir?: string },
  ) => string[];
  resolveRuntimeCompanionDownloadSources: (
    targetId: string,
    options?: { env?: NodeJS.ProcessEnv; rootDir?: string },
  ) => Array<{ assetName: string; urls: string[] }>;
  resolveRuntimeReleaseTag: (rootDir: string, env?: NodeJS.ProcessEnv) => string;
};

describe('llamacpp runtime download script', () => {
  test('pins b12977 from package.json and defaults to the domestic mirror without GitHub fallback', () => {
    const rootDir = process.cwd();

    expect(resolveRuntimeReleaseTag(rootDir, {})).toBe('b12977');
    expect(resolveRuntimeDownloadSource('win-x64-cuda-12', { rootDir, env: {} })).toBe(
      'https://rongxinai.krli.org/llamacpp/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip',
    );
    expect(resolveRuntimeDownloadSources('win-x64-cuda-12', { rootDir, env: {} })).toEqual([
      'https://rongxinai.krli.org/llamacpp/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip',
    ]);
    expect(
      resolveRuntimeDownloadSources('win-x64-cuda-12', {
        rootDir,
        env: { LLAMACPP_RUNTIME_ALLOW_GITHUB_FALLBACK: '1' },
      }),
    ).toEqual([
      'https://rongxinai.krli.org/llamacpp/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip',
      'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip',
    ]);
    expect(
      resolveRuntimeDownloadSources('win-x64-cuda-12', {
        rootDir,
        env: { GITHUB_ACTIONS: 'true' },
      }),
    ).toEqual([
      'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip',
    ]);
    expect(
      resolveRuntimeDownloadSources('win-x64-cuda-12', {
        rootDir,
        env: { CI: 'true', LLAMACPP_RUNTIME_ALLOW_MIRROR_FALLBACK: '1' },
      }),
    ).toEqual([
      'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip',
      'https://rongxinai.krli.org/llamacpp/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip',
    ]);
    expect(resolveRuntimeDownloadSource('win-x64-cuda-13', { rootDir, env: {} })).toBe(
      'https://rongxinai.krli.org/llamacpp/b12977/llama-b12977-bin-win-cuda-13.5-x64.zip',
    );
    expect(resolveRuntimeCompanionDownloadSources('win-x64-cuda-12', { rootDir, env: {} })).toEqual(
      [
        {
          assetName: 'cudart-llama-bin-win-cuda-12.4-x64.zip',
          urls: [
            'https://rongxinai.krli.org/llamacpp/b12977/cudart-llama-bin-win-cuda-12.4-x64.zip',
          ],
        },
      ],
    );
  });

  test('supports zip and tar.gz runtime archives', () => {
    expect(resolveArchiveExtension('llama-b12977-bin-win-cuda-12.4-x64.zip')).toBe('.zip');
    expect(resolveArchiveExtension('llama-b12977-bin-ubuntu-cuda-12.8-x64.tar.gz')).toBe('.tar.gz');
  });

  test('maps the official CUDA asset names per target', () => {
    const rootDir = process.cwd();

    expect(resolveRuntimeReleaseTag(rootDir, { LLAMACPP_RUNTIME_RELEASE_TAG: 'b13000' })).toBe(
      'b13000',
    );
    expect(
      resolveRuntimeDownloadSource('linux-x64-cuda-12', {
        rootDir,
        env: { LLAMACPP_RUNTIME_RELEASE_TAG: 'b13000' },
      }),
    ).toBe(
      'https://rongxinai.krli.org/llamacpp/b13000/llama-b13000-bin-ubuntu-cuda-12.8-x64.tar.gz',
    );
    expect(
      resolveRuntimeDownloadSource('linux-x64-cuda-13', {
        rootDir,
        env: { LLAMACPP_RUNTIME_RELEASE_TAG: 'b13000' },
      }),
    ).toBe(
      'https://rongxinai.krli.org/llamacpp/b13000/llama-b13000-bin-ubuntu-cuda-13.5-x64.tar.gz',
    );
  });

  test('allows explicit mirrors to substitute both target and asset placeholders', () => {
    const rootDir = process.cwd();
    const url = resolveRuntimeDownloadSource('win-x64-cuda-12', {
      rootDir,
      env: {
        LLAMACPP_RUNTIME_URL: 'https://mirror.example.com/{target}/{asset}',
      },
    });

    expect(url).toBe(
      'https://mirror.example.com/win-x64-cuda-12/llama-b12977-bin-win-cuda-12.4-x64.zip',
    );
  });

  test('formats GitHub 404 failures with actionable guidance', () => {
    const rootDir = process.cwd();
    const url =
      'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip';

    const message = formatDownloadFailureMessage(404, 'Not Found', url, 'win-x64-cuda-12', rootDir);

    expect(message).toContain('does not exist');
    expect(message).toContain('published upstream llama.cpp asset');
    expect(message).toContain('llama-b12977-bin-win-cuda-12.4-x64.zip');
    expect(message).toContain('npm run llamacpp:runtime:download:win-x64-cuda-12');
  });
});
