import { MemoryKind, MemoryScope } from '../../shared/memory';
import { EngramSearchMatchMode } from './constants';
import { planRecallQuery, rankRecallResults } from './recallQueryPlanner';
import type { MemoryRepository } from './repository';
import { EngramRequestError, type ZhiYuanEngramAdapter } from './zhiyuanEngramAdapter';

const MAX_ENGRAM_RECALL_LIMIT = 20;

export interface MemoryRecallScopeInput {
  query: string;
  projectId: string;
  scope: typeof MemoryScope.Project | typeof MemoryScope.Personal | typeof MemoryScope.Session;
  sessionId?: string;
  limit?: number;
  signal?: AbortSignal;
}

export async function recallMemoryScope(
  repository: MemoryRepository,
  adapter: ZhiYuanEngramAdapter,
  input: MemoryRecallScopeInput,
) {
  const plan = planRecallQuery(input.query);
  if (!plan.exactQuery) return [];
  const limit = Math.min(Math.max(input.limit ?? 8, 1), 20);
  const retrievalLimit = input.scope === MemoryScope.Session ? MAX_ENGRAM_RECALL_LIMIT : limit;
  const isUnknownProject = (error: unknown): boolean =>
    error instanceof EngramRequestError && error.status === 404 && error.code === 'unknown_project';
  let observations;
  try {
    observations = filterRecallable(
      repository,
      input,
      await adapter.recall({
        query: plan.exactQuery,
        project: input.projectId,
        scope: input.scope,
        limit: retrievalLimit,
        matchMode: EngramSearchMatchMode.All,
        signal: input.signal,
      }),
    );
    if (observations.length === 0 && plan.broadQuery) {
      observations = filterRecallable(
        repository,
        input,
        await adapter.recall({
          query: plan.broadQuery,
          project: input.projectId,
          scope: input.scope,
          limit: retrievalLimit,
          matchMode: EngramSearchMatchMode.Any,
          signal: input.signal,
        }),
      );
    }
    if (observations.length === 0 && plan.allowRecentFallback) {
      observations = filterRecallable(
        repository,
        input,
        await adapter.recent({
          project: input.projectId,
          scope: input.scope,
          limit: retrievalLimit,
          signal: input.signal,
        }),
      );
    }
  } catch (error) {
    // A project that has no records yet is an empty branch, not a failure:
    // other recall scopes must still be allowed to contribute context.
    if (isUnknownProject(error)) return [];
    throw error;
  }
  const uniqueById = new Map<number, (typeof observations)[number]>();
  for (const observation of observations) {
    const existing = uniqueById.get(observation.id);
    if (!existing || isNewerObservation(observation, existing)) {
      uniqueById.set(observation.id, observation);
    }
  }
  const unique = [...uniqueById.values()];
  if (unique.length === 0) return [];
  const metadata = repository.getRecallMetadata(
    input.projectId,
    unique.map(observation => observation.id),
  );
  return rankRecallResults(plan.broadQuery ?? plan.exactQuery, unique, metadata).slice(0, limit);
}

function isNewerObservation(
  candidate: { updated_at?: string },
  existing: { updated_at?: string },
): boolean {
  const candidateTime = candidate.updated_at ? Date.parse(candidate.updated_at) : Number.NaN;
  const existingTime = existing.updated_at ? Date.parse(existing.updated_at) : Number.NaN;
  if (!Number.isNaN(candidateTime) && !Number.isNaN(existingTime)) {
    return candidateTime > existingTime;
  }
  if (!Number.isNaN(candidateTime)) return true;
  if (!Number.isNaN(existingTime)) return false;
  return (candidate.updated_at ?? '') > (existing.updated_at ?? '');
}

function filterRecallable<T extends { id: number; type?: string; session_id?: string }>(
  repository: MemoryRepository,
  input: Pick<MemoryRecallScopeInput, 'projectId' | 'scope' | 'sessionId'>,
  observations: T[],
): T[] {
  const observationsInScope = observations.filter(observation => {
    if (input.scope === MemoryScope.Session) {
      const owner =
        repository.lifecycle?.getLocalSessionIdByRuntimeId(observation.session_id) ??
        observation.session_id;
      return Boolean(input.sessionId) && owner === input.sessionId;
    }
    return observation.type !== MemoryKind.SessionSummary;
  });
  const allowed = repository.filterRecallableMemoryIds({
    projectId: input.projectId,
    memoryIds: observationsInScope.map(observation => observation.id),
    scope: input.scope,
    sessionId: input.sessionId,
  });
  return observationsInScope.filter(observation => allowed.has(observation.id));
}

export function fitObservations(
  observations: Array<{ id: number; title: string; content: string }>,
  budget: number,
): string[] {
  let usedTokens = 0;
  const lines: string[] = [];
  for (const observation of observations) {
    // Even ASCII cannot fit above this size under the estimator below. Avoid
    // formatting or scanning oversized stored notes on the request path.
    if (observation.title.length + observation.content.length > budget * 4) continue;
    // Continuation lines remain data, never scope headers or other records.
    const line =
      `- [memory:${observation.id}] ${observation.title}: ${observation.content}`.replace(
        /\r?\n/g,
        '\n  ',
      );
    const estimatedTokens = estimateMemoryTokens(line);
    if (usedTokens + estimatedTokens > budget) continue;
    lines.push(line);
    usedTokens += estimatedTokens;
  }
  return lines;
}

function estimateMemoryTokens(value: string): number {
  const cjkCharacters =
    value.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)
      ?.length ?? 0;
  return Math.ceil(cjkCharacters + (value.length - cjkCharacters) / 4);
}
