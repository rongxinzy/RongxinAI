import { describe, expect, test } from 'vitest';

import {
  buildHfMirrorFileUrl,
  buildHuggingFaceFileUrl,
  buildModelScopeFileUrl,
  convertModelScopeDownloadUrlToHfMirror,
  convertModelScopeDownloadUrlToHuggingFace,
  resolveGgufModelDownloadUrls,
} from './modelDownloadUrls';

describe('modelDownloadUrls', () => {
  test('builds ModelScope, hf-mirror, and direct HuggingFace URLs', () => {
    expect(buildModelScopeFileUrl('Qwen/Qwen3-8B-GGUF', 'Qwen3-8B-Q4_K_M.gguf', 'commit-sha')).toBe(
      'https://www.modelscope.cn/models/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf',
    );
    expect(buildHfMirrorFileUrl('Qwen/Qwen3-8B-GGUF', 'Qwen3-8B-Q4_K_M.gguf', 'commit-sha')).toBe(
      'https://hf-mirror.com/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf',
    );
    expect(buildHuggingFaceFileUrl('Qwen/Qwen3-8B-GGUF', 'Qwen3-8B-Q4_K_M.gguf', 'main')).toBe(
      'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf',
    );
  });

  test('converts catalogue ModelScope URLs to hf-mirror and direct HuggingFace', () => {
    const modelScope =
      'https://modelscope.cn/models/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf';
    expect(convertModelScopeDownloadUrlToHfMirror(modelScope)).toBe(
      'https://hf-mirror.com/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf',
    );
    expect(convertModelScopeDownloadUrlToHuggingFace(modelScope)).toBe(
      'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf',
    );
    expect(convertModelScopeDownloadUrlToHuggingFace(modelScope, 'main')).toBe(
      'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf',
    );
  });

  test('resolveGgufModelDownloadUrls prefers explicit URL then hf-mirror then direct HuggingFace', () => {
    expect(
      resolveGgufModelDownloadUrls({
        modelId: 'Qwen/Qwen3-8B-GGUF',
        filePath: 'Qwen3-8B-Q4_K_M.gguf',
        revision: 'commit-sha',
        downloadUrl:
          'https://www.modelscope.cn/models/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf',
      }),
    ).toEqual([
      'https://www.modelscope.cn/models/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf',
      'https://hf-mirror.com/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf',
      'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf',
      'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf',
    ]);
  });

  test('resolveGgufModelDownloadUrls falls back to hf-mirror and direct HuggingFace when no explicit URL', () => {
    expect(
      resolveGgufModelDownloadUrls({
        modelId: 'Qwen/Qwen3-8B-GGUF',
        filePath: 'Qwen3-8B-Q4_K_M.gguf',
        revision: 'commit-sha',
      }),
    ).toEqual([
      'https://www.modelscope.cn/models/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf',
      'https://hf-mirror.com/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf',
      'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/commit-sha/Qwen3-8B-Q4_K_M.gguf',
      'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf',
    ]);
  });

  test('deduplicates direct HuggingFace URL when revision is already main', () => {
    expect(
      resolveGgufModelDownloadUrls({
        modelId: 'Qwen/Qwen3-8B-GGUF',
        filePath: 'Qwen3-8B-Q4_K_M.gguf',
        revision: 'main',
      }),
    ).toEqual([
      'https://www.modelscope.cn/models/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf',
      'https://hf-mirror.com/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf',
      'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf',
    ]);
  });
});
