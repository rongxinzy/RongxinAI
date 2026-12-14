import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';

import type { MarketplaceModel } from '../../shared/marketplace';
import { ModelCatalogUpdateLimit } from './modelCatalogUpdateTypes';
import { verifyModelCatalogUpdate } from './verifyModelCatalogUpdate';

const VALID_REVISION = 'a'.repeat(40);
const VALID_SHA256 = 'b'.repeat(64);

function makeModel(overrides: Partial<MarketplaceModel> = {}): MarketplaceModel {
  return {
    source: 'modelscope-gguf',
    id: 'Qwen/Qwen3-8B-GGUF',
    repoId: 'Qwen/Qwen3-8B-GGUF',
    name: 'Qwen3 8B',
    description: 'Compact reasoning model',
    tags: ['chat', 'gguf'],
    sizes: ['8B'],
    recommendedTag: 'Q4_K_M',
    capability: 'chat',
    capabilities: ['chat'],
    filePath: 'Qwen3-8B-Q4_K_M.gguf',
    installed: false,
    files: [
      {
        path: 'Qwen3-8B-Q4_K_M.gguf',
        revision: VALID_REVISION,
        sha256: VALID_SHA256,
        sizeBytes: 4_000_000_000,
        isRecommended: true,
        kind: 'model',
      },
    ],
    ...overrides,
  };
}

function encodePayload(payload: unknown): { bytes: ArrayBuffer; sha256: string } {
  const buf = Buffer.from(JSON.stringify(payload), 'utf8');
  const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  return { bytes, sha256 };
}

function makeUpdatePayload(overrides: Record<string, unknown> = {}) {
  return {
    baseRevision: 1,
    revision: 2,
    updatedAt: '2026-10-01T00:00:00.000Z',
    upserts: [{ position: 0, model: makeModel() }],
    deletes: ['Qwen/Old-Model-GGUF'],
    ...overrides,
  };
}

describe('verifyModelCatalogUpdate', () => {
  test('accepts a valid signed update and rewrites download URLs deterministically', () => {
    const payload = makeUpdatePayload({
      upserts: [
        {
          position: 0,
          model: makeModel({
            mmprojFilePath: 'mmproj-F16.gguf',
            files: [
              {
                path: 'Q4_K_M/Qwen3-8B-Q4_K_M.gguf',
                revision: VALID_REVISION,
                sha256: VALID_SHA256,
                sizeBytes: 4_000_000_000,
                isRecommended: true,
                kind: 'model',
              },
              {
                path: 'mmproj-F16.gguf',
                revision: VALID_REVISION,
                sha256: 'c'.repeat(64),
                sizeBytes: 500_000_000,
                kind: 'mmproj',
              },
            ],
          }),
        },
      ],
    });
    const { bytes, sha256 } = encodePayload(payload);

    const verified = verifyModelCatalogUpdate({
      bytes,
      sha256,
      baseRevision: 1,
      revision: 2,
    });

    expect(verified.revision).toBe(2);
    expect(verified.baseRevision).toBe(1);
    expect(verified.deletes).toEqual(['Qwen/Old-Model-GGUF']);
    expect(verified.upserts).toHaveLength(1);
    const stored = JSON.parse(verified.upserts[0][2]) as MarketplaceModel;
    expect(stored.files?.[0].downloadUrl).toContain('www.modelscope.cn');
    expect(stored.installed).toBe(false);
  });

  test('rejects checksum mismatches and oversize payloads', () => {
    const { bytes } = encodePayload(makeUpdatePayload());
    expect(() =>
      verifyModelCatalogUpdate({
        bytes,
        sha256: '0'.repeat(64),
        baseRevision: 1,
        revision: 2,
      }),
    ).toThrow('checksum mismatch');

    const huge = new ArrayBuffer(ModelCatalogUpdateLimit.Bytes + 1);
    expect(() =>
      verifyModelCatalogUpdate({
        bytes: huge,
        sha256: '0'.repeat(64),
        baseRevision: 1,
        revision: 2,
      }),
    ).toThrow('size limit');
  });

  test('rejects revision mismatch, invalid timestamps, invalid positions, and malformed files', () => {
    const wrongRev = encodePayload(makeUpdatePayload({ revision: 99 }));
    expect(() => verifyModelCatalogUpdate({ ...wrongRev, baseRevision: 1, revision: 2 })).toThrow(
      'Invalid model catalog update',
    );

    const badDate = encodePayload(makeUpdatePayload({ updatedAt: 'not-a-date' }));
    expect(() => verifyModelCatalogUpdate({ ...badDate, baseRevision: 1, revision: 2 })).toThrow(
      'Invalid model catalog update',
    );

    const badPos = encodePayload(
      makeUpdatePayload({ upserts: [{ position: -1, model: makeModel() }] }),
    );
    expect(() => verifyModelCatalogUpdate({ ...badPos, baseRevision: 1, revision: 2 })).toThrow(
      'Invalid model position',
    );

    const onlyMmprojRecommended = encodePayload(
      makeUpdatePayload({
        upserts: [
          {
            position: 0,
            model: makeModel({
              files: [
                {
                  path: 'mmproj-F16.gguf',
                  revision: VALID_REVISION,
                  sha256: VALID_SHA256,
                  sizeBytes: 1000,
                  isRecommended: true,
                  kind: 'mmproj',
                },
              ],
            }),
          },
        ],
      }),
    );
    expect(() =>
      verifyModelCatalogUpdate({ ...onlyMmprojRecommended, baseRevision: 1, revision: 2 }),
    ).toThrow('no recommended GGUF');

    const badSha = encodePayload(
      makeUpdatePayload({
        upserts: [
          {
            position: 0,
            model: makeModel({
              files: [
                {
                  path: 'model.gguf',
                  revision: VALID_REVISION,
                  sha256: 'not-a-sha',
                  sizeBytes: 1000,
                  isRecommended: true,
                },
              ],
            }),
          },
        ],
      }),
    );
    expect(() => verifyModelCatalogUpdate({ ...badSha, baseRevision: 1, revision: 2 })).toThrow(
      'Invalid model catalog file',
    );
  });

  test.each([
    '../escape.gguf',
    'sub/../escape.gguf',
    'sub\\model.gguf',
    'CON.gguf',
    'nul.gguf',
    'PRN/model.gguf',
    'AUX.part1.gguf',
    'COM1.gguf',
    'LPT9.gguf',
    'model.gguf.',
    'dir /model.gguf',
    'model-imatrix.gguf',
    `${'a'.repeat(185)}.gguf`,
  ])('rejects unsafe catalog file path %j', unsafePath => {
    const encoded = encodePayload(
      makeUpdatePayload({
        upserts: [
          {
            position: 0,
            model: makeModel({
              files: [
                {
                  path: unsafePath,
                  revision: VALID_REVISION,
                  sha256: VALID_SHA256,
                  sizeBytes: 1024,
                  isRecommended: true,
                },
              ],
            }),
          },
        ],
      }),
    );
    expect(() => verifyModelCatalogUpdate({ ...encoded, baseRevision: 1, revision: 2 })).toThrow(
      'Invalid model catalog file',
    );
  });

  test.each(['org/CON', 'NUL/model', 'org/model.', 'org/COM1', 'org/LPT9'])(
    'rejects Win32-unsafe repoId %j in upserts and deletes',
    unsafeRepoId => {
      const badUpsert = encodePayload(
        makeUpdatePayload({
          upserts: [{ position: 0, model: makeModel({ repoId: unsafeRepoId }) }],
        }),
      );
      expect(() =>
        verifyModelCatalogUpdate({ ...badUpsert, baseRevision: 1, revision: 2 }),
      ).toThrow('Invalid model catalog record');

      const badDelete = encodePayload(makeUpdatePayload({ deletes: [unsafeRepoId] }));
      expect(() =>
        verifyModelCatalogUpdate({ ...badDelete, baseRevision: 1, revision: 2 }),
      ).toThrow('Invalid model catalog update');
    },
  );

  test('rejects Win32-unsafe mmprojFilePath', () => {
    const badMmproj = encodePayload(
      makeUpdatePayload({
        upserts: [{ position: 0, model: makeModel({ mmprojFilePath: 'CON.gguf' }) }],
      }),
    );
    expect(() => verifyModelCatalogUpdate({ ...badMmproj, baseRevision: 1, revision: 2 })).toThrow(
      'Invalid model catalog record',
    );
  });
});
