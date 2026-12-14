import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  upsertLlamaCppRouterModelPresetSection,
  writeLlamaCppRouterPresetGlobalSection,
} from './llamacppRouterProcess';

describe('llamacppRouterProcess atomic preset writes', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-router-preset-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  test('atomically writes via sibling temp file + rename and leaves zero .tmp files', () => {
    const presetPath = path.join(tempDir, 'router-presets', 'lib.ini');
    const renameSpy = vi.spyOn(fs, 'renameSync');

    writeLlamaCppRouterPresetGlobalSection({
      presetPath,
      config: { gpuLayers: 'all', ctxSize: '32768' },
    });

    expect(renameSpy).toHaveBeenCalledTimes(1);
    const [fromPath, toPath] = renameSpy.mock.calls[0];
    expect(String(fromPath)).toMatch(/lib\.ini\.\d+\.[a-f0-9]+\.tmp$/);
    expect(path.dirname(String(fromPath))).toBe(path.dirname(presetPath));
    expect(toPath).toBe(presetPath);

    const files = fs.readdirSync(path.dirname(presetPath));
    expect(files).toEqual(['lib.ini']);

    upsertLlamaCppRouterModelPresetSection({
      presetPath,
      modelName: 'qwen3-8b',
      modelPath: '/models/qwen3-8b.gguf',
      options: { ctxSize: 16384 },
    });

    const content = fs.readFileSync(presetPath, 'utf8');
    expect(content).toContain('[*]');
    expect(content).toContain('ctx-size = 32768');
    expect(content).toContain('[qwen3-8b]');
    expect(content).toContain('model = /models/qwen3-8b.gguf');
    expect(content).toContain('ctx-size = 16384');
    expect(fs.readdirSync(path.dirname(presetPath))).toEqual(['lib.ini']);
  });

  test('cleans up sibling temp file and preserves original preset.ini if rename fails', () => {
    const presetPath = path.join(tempDir, 'lib.ini');
    fs.writeFileSync(presetPath, 'version = 1\n\n[*]\nctx-size = 8192\n', 'utf8');

    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('disk error'), { code: 'EIO' });
    });

    expect(() =>
      writeLlamaCppRouterPresetGlobalSection({
        presetPath,
        config: { ctxSize: '65536' },
      }),
    ).toThrow('disk error');

    // Original preset stays intact and no .tmp orphan remains.
    expect(fs.readFileSync(presetPath, 'utf8')).toContain('ctx-size = 8192');
    expect(fs.readdirSync(tempDir)).toEqual(['lib.ini']);
  });
});
