import fs from 'fs';
import os from 'os';
import path from 'path';
import { expect, test } from 'vitest';

import {
  collectModelDeleteFilePaths,
  collectSplitGgufShardPaths,
  scanLocalGgufModels,
} from './llamacppModelCatalog';

test.each(['mmproj-F16.gguf', 'Vision-Model-mmproj-F16.gguf', 'Vision-Model.mmproj.F16.gguf'])(
  'scanLocalGgufModels excludes the mmproj file %s from listing and attaches it as mmprojPath',
  mmprojFileName => {
    const modelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-mmproj-filter-'));
    try {
      const modelDir = path.join(modelsDir, 'Vision-Model');
      fs.mkdirSync(modelDir, { recursive: true });
      fs.writeFileSync(path.join(modelDir, 'Vision-Model-Q4_K_M.gguf'), 'model');
      fs.writeFileSync(path.join(modelDir, mmprojFileName), 'projection');

      const models = scanLocalGgufModels(modelsDir);

      expect(models).toHaveLength(1);
      expect(path.basename(models[0].path ?? '')).toBe('Vision-Model-Q4_K_M.gguf');
      expect(path.basename(models[0].mmprojPath ?? '')).toBe(mmprojFileName);
      expect(models[0].mmprojSizeBytes).toBe(Buffer.byteLength('projection'));
    } finally {
      fs.rmSync(modelsDir, { recursive: true, force: true });
    }
  },
);

test('scanLocalGgufModels sums all split-GGUF shard sizes and collectModelDeleteFilePaths includes shards + unshared mmproj', () => {
  const modelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-split-shards-'));
  try {
    const modelDir = path.join(modelsDir, 'Qwen4-35B-A3B');
    fs.mkdirSync(modelDir, { recursive: true });
    const shard1 = path.join(modelDir, 'Qwen4-35B-Q4_K_M-00001-of-00003.gguf');
    const shard2 = path.join(modelDir, 'Qwen4-35B-Q4_K_M-00002-of-00003.gguf');
    const shard3 = path.join(modelDir, 'Qwen4-35B-Q4_K_M-00003-of-00003.gguf');
    const mmproj = path.join(modelDir, 'mmproj-F16.gguf');
    fs.writeFileSync(shard1, Buffer.alloc(100));
    fs.writeFileSync(shard2, Buffer.alloc(200));
    fs.writeFileSync(shard3, Buffer.alloc(300));
    fs.writeFileSync(mmproj, Buffer.alloc(50));

    const models = scanLocalGgufModels(modelsDir);
    expect(models).toHaveLength(1);
    expect(models[0].size).toBe(600);
    expect(models[0].shardPaths).toEqual([shard1, shard2, shard3]);
    expect(models[0].mmprojPath).toBe(mmproj);
    expect(models[0].mmprojSizeBytes).toBe(50);

    expect(collectModelDeleteFilePaths(shard1).sort()).toEqual(
      [shard1, shard2, shard3, mmproj].sort(),
    );

    // When another model shares the same directory, mmproj is preserved on delete.
    const otherModel = path.join(modelDir, 'Qwen4-35B-Q8_0.gguf');
    fs.writeFileSync(otherModel, Buffer.alloc(400));
    expect(collectModelDeleteFilePaths(shard1).sort()).toEqual([shard1, shard2, shard3].sort());
  } finally {
    fs.rmSync(modelsDir, { recursive: true, force: true });
  }
});

test('incomplete split-GGUF shard sets and .staging directories are never reported as ready models', () => {
  const modelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-incomplete-split-'));
  try {
    const modelDir = path.join(modelsDir, 'Incomplete-Model');
    fs.mkdirSync(modelDir, { recursive: true });
    const shard1 = path.join(modelDir, 'Model-Q4_K_M-00001-of-00003.gguf');
    const shard3 = path.join(modelDir, 'Model-Q4_K_M-00003-of-00003.gguf');
    fs.writeFileSync(shard1, Buffer.alloc(100));
    fs.writeFileSync(shard3, Buffer.alloc(100));

    // Also place a staged model under .staging that must remain hidden.
    const stagedDir = path.join(modelsDir, '.staging', 'abc123');
    fs.mkdirSync(stagedDir, { recursive: true });
    fs.writeFileSync(path.join(stagedDir, 'Staged-Model.gguf'), Buffer.alloc(100));

    expect(collectSplitGgufShardPaths(shard1)).toEqual([]);
    expect(scanLocalGgufModels(modelsDir)).toEqual([]);
    // Deletion helper still finds the present partial shards for cleanup.
    expect(collectModelDeleteFilePaths(shard1).sort()).toEqual([shard1, shard3].sort());
  } finally {
    fs.rmSync(modelsDir, { recursive: true, force: true });
  }
});
