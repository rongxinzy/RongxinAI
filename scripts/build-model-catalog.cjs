const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { assertModelCatalog } = require('./packaging/assert-model-catalog.cjs');

const DRAFT_HEAD_PATTERN = /(?:^|[-_./])(eagle3?|dspark|mtp|dflash\d*)(?:[-_./]|$)/i;
const OBSOLETE_REPO_PATTERN =
  /^(?:thebloke|strata-engine)\/|(?:^|[-_./])(llama[-_]?2|mistral[-_]?7b[-_]?v0\.1|phi[-_]?2|qwen1\.5)(?:[-_./]|$)/i;
const NAME_PARAM_BILLIONS_PATTERN = /(?:^|[-_.\s/])(\d+(?:\.\d+)?)b(?=$|[-_.\s/])/gi;
const MMPROJ_FILE_PATTERN = /(?:^|[/_.-])mmproj(?:[/_.-]|$)/i;
const SHARD_FILE_PATTERN = /^(.*?)-?(\d{5})-of-(\d{5})\.gguf$/i;
const QUANTIZATION_PATTERN =
  /(?:^|[-_./])((?:ud[-_])?(?:q[234568](?:_[0-9]+)?(?:_[kmst](?:_?(?:xl|[sml]))?)?|iq[1-4]_[a-z0-9]+|tq[12]_0)|mxfp4(?:_moe)?|bf16|fp16|f16|f32)(?:[-_.]|$)/i;

const PREFERRED_QUANT_ORDER = [
  'Q4_K_M',
  'MXFP4',
  'MXFP4_MOE',
  'UD-Q4_K_XL',
  'Q5_K_M',
  'UD-Q5_K_XL',
  'Q6_K',
  'Q8_0',
  'Q4_0',
  'Q5_0',
];

/**
 * Hardware-tiered featured picks covering <=8GB, 16GB, and 24-32GB (dual RTX 4090M) tiers.
 * Patterns match against repoId (case-insensitive); lower rank appears first.
 */
const HARDWARE_TIERED_FEATURED_PICKS = [
  { rank: 1, tier: '24-32GB', pattern: /qwen[-_.]?4[-_.]?35b[-_.]?a3b/i, minLlamaCppBuild: 12969 },
  {
    rank: 2,
    tier: '16GB',
    pattern: /minicpm[-_.]?5[-_.]?15b[-_.]?a2\.5b/i,
    minLlamaCppBuild: 12951,
  },
  { rank: 3, tier: '24-32GB', pattern: /gemma[-_.]?4[-_.]?26b[-_.]?a4b/i, minLlamaCppBuild: 12900 },
  { rank: 4, tier: '24-32GB', pattern: /qwen[-_.]?3\.[56]/i },
  { rank: 5, tier: '24-32GB', pattern: /glm[-_.]?4\.7[-_.]?flash/i },
  { rank: 6, tier: '16GB', pattern: /minicpm[-_.]?[vo]/i },
  { rank: 7, tier: '16GB', pattern: /gpt[-_.]?oss[-_.]?20b/i },
  { rank: 8, tier: '8GB', pattern: /qwen[-_.]?3[-_.]?8b/i },
  { rank: 9, tier: '8GB', pattern: /qwen[-_.]?2\.5[-_.]?coder[-_.]?7b/i },
  { rank: 10, tier: '8GB', pattern: /qwen[-_.]?3[-_.]?4b/i },
];

function isSpeculativeDraftFile(filePath) {
  return DRAFT_HEAD_PATTERN.test(String(filePath || ''));
}

function isObsoleteCatalogRepo(repoId) {
  return OBSOLETE_REPO_PATTERN.test(String(repoId || ''));
}

function resolveSanitizedParameterCount(model) {
  const raw = model.parameterCount;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw >= 0.5) {
    return raw;
  }
  const haystack = `${model.repoId || ''} ${model.name || ''}`;
  let largest;
  for (const match of haystack.matchAll(NAME_PARAM_BILLIONS_PATTERN)) {
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 10 && value <= 2000) {
      if (largest === undefined || value > largest) largest = value;
    }
  }
  return largest ?? raw;
}

function isMmprojFile(filePath) {
  const value = String(filePath || '');
  return value.toLowerCase().endsWith('.gguf') && MMPROJ_FILE_PATTERN.test(value);
}

function shardGroupKey(filePath) {
  const match = String(filePath || '').match(SHARD_FILE_PATTERN);
  return match ? match[1] : null;
}

function extractQuantization(filePath) {
  const base =
    String(filePath || '')
      .split('/')
      .at(-1) || '';
  const match = base.match(QUANTIZATION_PATTERN)?.[1];
  return match ? match.toUpperCase().replace(/^UD_/, 'UD-') : undefined;
}

function inferMinLlamaCppBuild(model) {
  const explicit = model.minLlamaCppBuild ?? model.runtime?.minLlamaCppBuild;
  if (Number.isSafeInteger(explicit) && explicit > 0) return explicit;
  const haystack = `${model.repoId || ''} ${model.name || ''}`;
  for (const pick of HARDWARE_TIERED_FEATURED_PICKS) {
    if (pick.minLlamaCppBuild && pick.pattern.test(haystack)) {
      return pick.minLlamaCppBuild;
    }
  }
  if (/qwen[-_.\s]?4(?:[-_.\s]|$)/i.test(haystack)) return 12969;
  if (/minicpm[-_.\s]?5(?:[-_.\s]|$)/i.test(haystack)) return 12951;
  return undefined;
}

function matchFeaturedPick(repoId) {
  const value = String(repoId || '');
  return HARDWARE_TIERED_FEATURED_PICKS.find(pick => pick.pattern.test(value)) ?? null;
}

function computeVariantTotalSizeBytes(files, primaryPath) {
  const primary = files.find(file => file.path === primaryPath);
  if (!primary) return 0;
  const group = shardGroupKey(primaryPath);
  if (!group) return primary.sizeBytes || 0;
  return files
    .filter(file => shardGroupKey(file.path) === group)
    .reduce((sum, file) => sum + (file.sizeBytes || 0), 0);
}

function pickRecommendedModelFile(modelFiles) {
  // Group split shards by key so we pick the first shard (-00001-of-N) as the recommended entry point.
  const candidates = [];
  const seenGroups = new Set();
  const sorted = [...modelFiles].sort((a, b) =>
    a.path.localeCompare(b.path, undefined, { numeric: true }),
  );
  for (const file of sorted) {
    const group = shardGroupKey(file.path);
    if (group) {
      if (seenGroups.has(group)) continue;
      seenGroups.add(group);
      const totalBytes = computeVariantTotalSizeBytes(sorted, file.path);
      candidates.push({ file, totalBytes });
    } else {
      candidates.push({ file, totalBytes: file.sizeBytes || 0 });
    }
  }
  if (candidates.length === 0) return undefined;

  const quantRank = file => {
    const q = (file.quantization || extractQuantization(file.path) || '').toUpperCase();
    const index = PREFERRED_QUANT_ORDER.indexOf(q);
    return index === -1 ? PREFERRED_QUANT_ORDER.length : index;
  };
  candidates.sort((left, right) => {
    const rankDelta = quantRank(left.file) - quantRank(right.file);
    if (rankDelta !== 0) return rankDelta;
    return right.totalBytes - left.totalBytes;
  });
  return candidates[0].file;
}

function pickPreferredMmprojFile(mmprojFiles) {
  if (!mmprojFiles.length) return undefined;
  const preferred = mmprojFiles.find(file => /(?:bf16|f16|fp16)/i.test(file.path));
  return preferred ?? [...mmprojFiles].sort((a, b) => a.path.localeCompare(b.path))[0];
}

function validateAndNormalizeFile(repoId, file) {
  const segments = String(file.path || '').split('/');
  if (
    !String(file.path || '')
      .toLowerCase()
      .endsWith('.gguf') ||
    /imatrix/i.test(file.path) ||
    segments.some(
      segment => !segment || segment === '.' || segment === '..' || /[\\:*?"<>|]/.test(segment),
    ) ||
    !/^[a-f0-9]{40}$/i.test(file.revision) ||
    !/^[a-f0-9]{64}$/i.test(file.sha256) ||
    !Number.isSafeInteger(file.sizeBytes) ||
    file.sizeBytes < 1
  ) {
    throw new Error(`Unverified ModelScope file for ${repoId}: ${file.path}`);
  }
  const mmproj = file.kind === 'mmproj' || isMmprojFile(file.path);
  const quantization =
    extractQuantization(file.path) ||
    (file.quantization && file.quantization.toUpperCase() !== 'GGUF'
      ? file.quantization.trim()
      : undefined);
  return {
    ...file,
    kind: mmproj ? 'mmproj' : 'model',
    ...(quantization ? { quantization } : {}),
    downloadUrl: `https://www.modelscope.cn/models/${repoId}/resolve/${file.revision}/${segments.map(encodeURIComponent).join('/')}`,
  };
}

function sanitizeCatalogModel(model) {
  if (!/^[a-z0-9_-][a-z0-9_.-]*\/[a-z0-9_-][a-z0-9_.-]*$/i.test(model.repoId)) {
    throw new Error(`Invalid ModelScope repository: ${model.repoId}`);
  }
  if (isObsoleteCatalogRepo(model.repoId) || isSpeculativeDraftFile(model.repoId)) {
    return null;
  }

  const normalizedFiles = (model.files || [])
    .filter(file => !isSpeculativeDraftFile(file.path))
    .map(file => validateAndNormalizeFile(model.repoId, file));

  const mmprojFiles = normalizedFiles.filter(file => file.kind === 'mmproj');
  const modelFiles = normalizedFiles.filter(file => file.kind !== 'mmproj');
  if (modelFiles.length === 0) return null;

  let recommended = modelFiles.find(file => file.isRecommended);
  if (!recommended) {
    recommended = pickRecommendedModelFile(modelFiles);
  }
  if (!recommended) return null;

  const recommendedTotalSizeBytes = computeVariantTotalSizeBytes(modelFiles, recommended.path);
  const files = normalizedFiles.map(file => ({
    ...file,
    isRecommended: file.path === recommended.path,
  }));

  const preferredMmproj = pickPreferredMmprojFile(mmprojFiles);
  const mmprojFilePath = preferredMmproj?.path ?? model.mmprojFilePath;
  const tags = Array.from(new Set([...(model.tags || []), ...(mmprojFilePath ? ['vision'] : [])]));
  const capabilities = Array.from(
    new Set([
      ...(model.capabilities?.length ? model.capabilities : [model.capability]),
      ...(mmprojFilePath ? ['vision'] : []),
    ]),
  );

  const featuredPick = matchFeaturedPick(model.repoId);
  const minLlamaCppBuild = inferMinLlamaCppBuild(model);
  const parameterCount = resolveSanitizedParameterCount(model);
  const sizes =
    parameterCount !== model.parameterCount &&
    typeof parameterCount === 'number' &&
    parameterCount >= 10 &&
    (!Array.isArray(model.sizes) ||
      model.sizes.length === 0 ||
      (model.sizes.length === 1 && model.sizes[0] === 'small'))
      ? [parameterCount <= 32 ? 'workstation' : 'large']
      : model.sizes;

  return {
    ...model,
    ...(parameterCount !== undefined ? { parameterCount } : {}),
    ...(sizes ? { sizes } : {}),
    files,
    filePath: recommended.path,
    recommendedTag: recommended.quantization || model.recommendedTag || 'GGUF',
    tags,
    capabilities,
    ...(mmprojFilePath ? { mmprojFilePath } : {}),
    ...(minLlamaCppBuild ? { minLlamaCppBuild } : {}),
    ...(featuredPick
      ? {
          isFeatured: true,
          featuredRank: featuredPick.rank,
        }
      : {}),
    ...(model.runtime
      ? {
          runtime: {
            ...model.runtime,
            ...(mmprojFilePath ? { mmproj: 'available' } : {}),
            ...(minLlamaCppBuild ? { minLlamaCppBuild } : {}),
          },
        }
      : {}),
    installed: false,
    _recommendedTotalSizeBytes: recommendedTotalSizeBytes,
  };
}

function sanitizeCatalogModels(rawModels) {
  const sanitized = [];
  const seenRepoIds = new Set();
  for (const model of rawModels) {
    const key = String(model.repoId || '').toLowerCase();
    if (!key || seenRepoIds.has(key)) continue;
    const cleaned = sanitizeCatalogModel(model);
    if (!cleaned) continue;
    seenRepoIds.add(key);
    sanitized.push(cleaned);
  }

  // Order catalog positions by featured rank first, then workstation/desktop tier (not ascending 0.5B).
  sanitized.sort((left, right) => {
    const leftFeat = left.isFeatured ? (left.featuredRank ?? 999) : 10000;
    const rightFeat = right.isFeatured ? (right.featuredRank ?? 999) : 10000;
    if (leftFeat !== rightFeat) return leftFeat - rightFeat;
    const leftSizeGiB = (left._recommendedTotalSizeBytes || 0) / 1024 ** 3;
    const rightSizeGiB = (right._recommendedTotalSizeBytes || 0) / 1024 ** 3;
    const tierScore = (m, sizeGiB) => {
      const params = m.parameterCount || sizeGiB * 1.6;
      if (params >= 12 && params <= 45) return 3;
      if (params >= 7 && params < 12) return 2;
      if (params >= 4 && params < 7) return 1;
      return 0;
    };
    const tierDelta = tierScore(right, rightSizeGiB) - tierScore(left, leftSizeGiB);
    if (tierDelta !== 0) return tierDelta;
    return (
      (right.downloads || 0) - (left.downloads || 0) || left.repoId.localeCompare(right.repoId)
    );
  });

  return sanitized.map(({ _recommendedTotalSizeBytes: _size, ...model }) => model);
}

function buildModelCatalogSqlite(snapshot, destination) {
  if (!Number.isSafeInteger(snapshot.revision) || !snapshot.updatedAt || !snapshot.models?.length) {
    throw new Error('Missing model catalog revision or models');
  }
  const models = sanitizeCatalogModels(snapshot.models);
  const staged = `${destination}.tmp`;
  fs.rmSync(staged, { force: true });
  const db = new DatabaseSync(staged);
  try {
    db.exec(`
      CREATE TABLE catalog_version (revision INTEGER NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE catalog_models (
        repo_id TEXT PRIMARY KEY COLLATE NOCASE,
        position INTEGER NOT NULL,
        payload TEXT NOT NULL CHECK (json_valid(payload)),
        search_text TEXT NOT NULL,
        tags TEXT NOT NULL CHECK (json_valid(tags)),
        parameter_count REAL,
        featured_rank INTEGER
      );
      CREATE INDEX catalog_models_position ON catalog_models (position, repo_id);
      BEGIN;
    `);
    db.prepare('INSERT INTO catalog_version VALUES (?, ?)').run(
      snapshot.revision,
      snapshot.updatedAt,
    );
    const insert = db.prepare('INSERT INTO catalog_models VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const [position, model] of models.entries()) {
      if (!model.files?.some(file => file.isRecommended && file.kind !== 'mmproj')) {
        throw new Error(`No checksum-backed recommended model file for ${model.repoId}`);
      }
      insert.run(
        model.repoId,
        position,
        JSON.stringify(model),
        [model.repoId, model.name, model.description, ...model.tags, model.recommendedTag].join(
          ' ',
        ),
        JSON.stringify(
          [...model.tags, ...(model.capabilities ?? [model.capability])].map(tag =>
            tag.toLowerCase(),
          ),
        ),
        model.parameterCount ?? null,
        model.isFeatured ? (model.featuredRank ?? position) : null,
      );
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  try {
    const { count, bytes } = assertModelCatalog(staged);
    fs.renameSync(staged, destination);
    return { count, bytes };
  } finally {
    fs.rmSync(staged, { force: true });
  }
}

module.exports = {
  HARDWARE_TIERED_FEATURED_PICKS,
  buildModelCatalogSqlite,
  computeVariantTotalSizeBytes,
  extractQuantization,
  inferMinLlamaCppBuild,
  isMmprojFile,
  isObsoleteCatalogRepo,
  isSpeculativeDraftFile,
  resolveSanitizedParameterCount,
  sanitizeCatalogModel,
  sanitizeCatalogModels,
  shardGroupKey,
};

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  const input = process.argv[2];
  if (!input) throw new Error('Pass the verified catalog snapshot JSON path');
  const snapshot = JSON.parse(fs.readFileSync(input, 'utf8'));
  const destination = path.join(root, 'resources', 'model-catalog.sqlite');
  const { count, bytes } = buildModelCatalogSqlite(snapshot, destination);
  console.log(`Bundled ${count} ModelScope repositories in ${bytes} bytes`);
}
