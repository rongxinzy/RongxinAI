import { readFileSync } from 'fs';
import { copyFile, mkdir, open, readdir, rename, rm, writeFile } from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import { setImmediate as yieldToMainLoop } from 'node:timers/promises';

import Database from 'better-sqlite3';

import type { MarketplaceModel, MarketplaceSearchParams } from '../../shared/marketplace';
import {
  isSpeculativeDraftModelFile,
  matchesMarketplaceFitFilter,
  rankMarketplaceModelForCatalog,
  resolveModelMinLlamaCppBuild,
  scoreMarketplaceModel,
  toMarketplaceHardwareProfile,
} from '../../shared/marketplace/scoring';
import type { CatalogUpdate, CatalogVersion } from './modelCatalogUpdateTypes';

export const LOCAL_MODEL_CATALOG_FILE = 'model-catalog.sqlite';

type CatalogRow = { payload: string; position?: number; featuredRank?: number | null };

const DRAFT_REPO_PATTERN = /(?:^|[-_./])(eagle3?|dspark|mtp|dflash\d*)(?:[-_./]|$)/i;
const EXCLUDED_REPO_PATTERN = /^strata-engine\//i;
const NAME_PARAM_BILLIONS_PATTERN = /(?:^|[-_.\s/])(\d+(?:\.\d+)?)b(?=$|[-_.\s/])/gi;

function resolveSanitizedParameterCount(model: MarketplaceModel): number | undefined {
  const raw = model.parameterCount;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw >= 0.5) {
    return raw;
  }
  const haystack = `${model.repoId} ${model.name}`;
  let largest: number | undefined;
  for (const match of haystack.matchAll(NAME_PARAM_BILLIONS_PATTERN)) {
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 10 && value <= 2000) {
      if (largest === undefined || value > largest) largest = value;
    }
  }
  return largest ?? raw;
}

function sanitizeRuntimeModel(model: MarketplaceModel): MarketplaceModel | null {
  if (DRAFT_REPO_PATTERN.test(model.repoId) || EXCLUDED_REPO_PATTERN.test(model.repoId)) {
    return null;
  }
  let files = model.files;
  let filePath = model.filePath;
  if (files?.length) {
    const filtered = files.filter(file => !isSpeculativeDraftModelFile(file.path));
    if (filtered.length === 0) return null;
    const nonMmproj = filtered.filter(file => file.kind !== 'mmproj');
    if (nonMmproj.length === 0) return null;
    if (filtered.length !== files.length) {
      files = filtered;
      if (!files.some(file => file.isRecommended && file.kind !== 'mmproj')) {
        const best =
          nonMmproj.find(file => /q4_k_m|mxfp4|q5_k_m|q6_k|q8_0/i.test(file.path)) ??
          [...nonMmproj].sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0))[0];
        files = files.map(file => ({ ...file, isRecommended: file.path === best.path }));
        filePath = best.path;
      }
    }
  }
  const minLlamaCppBuild = resolveModelMinLlamaCppBuild(model);
  const parameterCount = resolveSanitizedParameterCount(model);
  const sizes =
    parameterCount !== model.parameterCount &&
    typeof parameterCount === 'number' &&
    parameterCount >= 10 &&
    (model.sizes.length === 0 || (model.sizes.length === 1 && model.sizes[0] === 'small'))
      ? [parameterCount <= 32 ? 'workstation' : 'large']
      : model.sizes;
  return {
    ...model,
    ...(parameterCount !== undefined ? { parameterCount } : {}),
    sizes,
    ...(files ? { files } : {}),
    ...(filePath ? { filePath } : {}),
    ...(minLlamaCppBuild ? { minLlamaCppBuild } : {}),
  };
}

export class LocalModelCatalog {
  private activePath: string | undefined;
  private readonly pointerPath: string;

  constructor(
    private readonly bundledPath: string,
    private readonly directory: string,
  ) {
    this.pointerPath = path.join(directory, 'model-catalog-current');
  }

  private read<T>(read: (db: Database.Database, version: CatalogVersion) => T): T {
    this.activePath ??= this.latestPath();
    const db = this.open(this.activePath);
    try {
      return read(db, this.version(db));
    } finally {
      db.close();
    }
  }

  private latestPath(): string {
    try {
      const current = readFileSync(this.pointerPath, 'utf8').trim();
      if (!/^\d+$/.test(current)) return this.bundledPath;
      const candidate = this.snapshotPath(Number(current));
      if (this.readVersion(candidate).revision > this.readVersion(this.bundledPath).revision) {
        return candidate;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[Marketplace] Updated model catalog is unreadable:', error);
      }
    }
    return this.bundledPath;
  }

  private snapshotPath(revision: number): string {
    return path.join(this.directory, `model-catalog-${revision}.sqlite`);
  }

  private open(filePath: string): Database.Database {
    return new Database(filePath, { readonly: true, fileMustExist: true });
  }

  private version(db: Database.Database): CatalogVersion {
    const row = db
      .prepare('SELECT revision, updated_at AS updatedAt FROM catalog_version')
      .get() as CatalogVersion | undefined;
    if (!row || !Number.isSafeInteger(row.revision))
      throw new Error('Invalid model catalog version');
    return row;
  }

  search(params: MarketplaceSearchParams): CatalogVersion & {
    models: MarketplaceModel[];
    totalCount: number;
    nextCursor?: string;
  } {
    const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));
    const page = Math.min(5000, Math.max(1, Math.floor(params.pageNumber ?? 1)));
    const offset = (page - 1) * limit;
    return this.read((db, version) => {
      const cursor = /^([0-9]+):([0-9]+)$/.exec(params.cursor ?? '');
      if (cursor && Number(cursor[1]) !== version.revision) {
        return { ...version, models: [], totalCount: 0 };
      }
      const start = cursor ? Number(cursor[2]) : offset;
      const filters = [];
      const values: (string | number)[] = [];
      if (params.query?.trim()) {
        filters.push('instr(lower(search_text), lower(?)) > 0');
        values.push(params.query.trim().slice(0, 256));
      }
      if (params.featuredOnly) filters.push('featured_rank IS NOT NULL');
      const tags = new Set(params.tags?.slice(0, 16).map(tag => tag.toLowerCase().slice(0, 64)));
      if (params.task && params.task !== 'all') tags.add(params.task);
      for (const tag of tags) {
        filters.push('EXISTS (SELECT 1 FROM json_each(catalog_models.tags) WHERE value = ?)');
        values.push(tag);
      }
      if (params.quantization?.trim()) {
        filters.push(
          "EXISTS (SELECT 1 FROM json_each(catalog_models.payload, '$.files') WHERE lower(json_extract(value, '$.quantization')) = lower(?))",
        );
        values.push(params.quantization.trim().slice(0, 64));
      }
      const sizes = {
        all: '',
        small: 'parameter_count < 4',
        desktop: 'parameter_count BETWEEN 4 AND 8',
        workstation: 'parameter_count > 8 AND parameter_count <= 32',
        large: 'parameter_count > 32',
      };
      if (params.size && sizes[params.size]) {
        filters.push(`(parameter_count IS NULL OR ${sizes[params.size]})`);
      }
      const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
      const order = params.featuredOnly ? 'featured_rank, position, repo_id' : 'position, repo_id';
      const rows = db
        .prepare(
          `SELECT payload, position, featured_rank AS featuredRank FROM catalog_models ${where} ORDER BY ${order}`,
        )
        .all(...values) as CatalogRow[];

      const hardware = toMarketplaceHardwareProfile(params.hardware);
      const scoringContext = {
        hardware,
        task: params.task,
        installedLlamaCppBuild: params.installedLlamaCppBuild,
      };
      const applyFitFilter = Boolean(
        params.fit && params.fit !== 'all' && (hardware || params.fit === 'unsupported'),
      );
      const minStars = params.minStars && params.minStars > 0 ? params.minStars : 0;

      const ranked: Array<{
        model: MarketplaceModel;
        rank: number;
        position: number;
        featuredRank: number | null;
      }> = [];
      for (const row of rows) {
        const parsed = sanitizeRuntimeModel(JSON.parse(row.payload) as MarketplaceModel);
        if (!parsed) continue;
        const scored = scoreMarketplaceModel(parsed, scoringContext);
        if (applyFitFilter && !matchesMarketplaceFitFilter(scored.fit.status, params.fit)) {
          continue;
        }
        if (minStars > 0 && scored.score.stars < minStars) {
          continue;
        }
        const modelWithScore = hardware
          ? { ...parsed, score: scored.score, fit: scored.fit }
          : parsed;
        ranked.push({
          model: modelWithScore,
          rank: rankMarketplaceModelForCatalog(modelWithScore, scoringContext),
          position: row.position ?? 0,
          featuredRank: row.featuredRank ?? null,
        });
      }

      ranked.sort((left, right) => {
        if (params.featuredOnly) {
          const leftFeatured = left.featuredRank ?? Number.MAX_SAFE_INTEGER;
          const rightFeatured = right.featuredRank ?? Number.MAX_SAFE_INTEGER;
          if (leftFeatured !== rightFeatured) return leftFeatured - rightFeatured;
        }
        if (right.rank !== left.rank) return right.rank - left.rank;
        if (left.position !== right.position) return left.position - right.position;
        return left.model.repoId.localeCompare(right.model.repoId);
      });

      const totalCount = ranked.length;
      const models = ranked.slice(start, start + limit).map(entry => entry.model);
      return {
        ...version,
        models,
        totalCount,
        ...(start + models.length < totalCount
          ? { nextCursor: `${version.revision}:${start + models.length}` }
          : {}),
      };
    });
  }

  find(repoId: string): MarketplaceModel | null {
    return this.read(db => {
      const row = db
        .prepare('SELECT payload FROM catalog_models WHERE repo_id = ? COLLATE NOCASE')
        .get(repoId) as CatalogRow | undefined;
      return row ? sanitizeRuntimeModel(JSON.parse(row.payload) as MarketplaceModel) : null;
    });
  }

  getVersion(): CatalogVersion {
    return this.read((_db, version) => version);
  }

  getLatestVersion(): CatalogVersion {
    return this.readVersion(this.latestPath());
  }

  async applyUpdate(update: CatalogUpdate): Promise<void> {
    const base = this.latestPath();
    const active = this.readVersion(base);
    if (update.revision <= active.revision) return;
    if (update.baseRevision !== null && active.revision !== update.baseRevision) {
      throw new Error('Model catalog update does not match the local revision');
    }
    const destination = this.snapshotPath(update.revision);
    const suffix = `.${randomUUID()}.tmp`;
    const staged = `${destination}${suffix}`;
    const pointer = `${this.pointerPath}${suffix}`;
    await mkdir(path.dirname(staged), { recursive: true });
    try {
      await copyFile(base, staged);
      const db = new Database(staged);
      try {
        // The staged copy is private until publication. Flush its final contents asynchronously.
        db.pragma('journal_mode = MEMORY');
        db.pragma('synchronous = OFF');
        db.exec('BEGIN');
        if (update.baseRevision === null) db.exec('DELETE FROM catalog_models');
        const remove = db.prepare('DELETE FROM catalog_models WHERE repo_id = ? COLLATE NOCASE');
        const upsert = db.prepare(
          'INSERT OR REPLACE INTO catalog_models VALUES (?, ?, ?, ?, ?, ?, ?)',
        );
        for (let index = 0; index < update.deletes.length; index++) {
          if (index > 0 && index % 100 === 0) await yieldToMainLoop();
          remove.run(update.deletes[index]);
        }
        for (let index = 0; index < update.upserts.length; index++) {
          if (index > 0 && index % 100 === 0) await yieldToMainLoop();
          upsert.run(...update.upserts[index]);
        }
        if (!db.prepare('SELECT 1 FROM catalog_models LIMIT 1').get()) {
          throw new Error('Model catalog update would leave the catalog empty');
        }
        db.prepare('UPDATE catalog_version SET revision = ?, updated_at = ?').run(
          update.revision,
          update.updatedAt,
        );
        db.exec('COMMIT');
      } finally {
        db.close();
      }
      const file = await open(staged, 'r+');
      try {
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(staged, destination);
      await writeFile(pointer, String(update.revision), { flag: 'wx' });
      await rename(pointer, this.pointerPath);
      const entries = await readdir(this.directory);
      await Promise.all(
        entries
          .filter(name => /^model-catalog-\d+\.sqlite$/.test(name))
          .map(name => path.join(this.directory, name))
          .filter(file => file !== destination && file !== this.activePath)
          .map(file => rm(file, { force: true }).catch((): void => undefined)),
      );
    } finally {
      await Promise.all([staged, pointer].map(file => rm(file, { force: true })));
    }
  }

  private readVersion(filePath: string): CatalogVersion {
    const bundled = this.open(filePath);
    try {
      return this.version(bundled);
    } finally {
      bundled.close();
    }
  }
}
