export const HF_MIRROR_BASE_URL = 'https://hf-mirror.com';
export const HF_DIRECT_BASE_URL = 'https://huggingface.co';

export function buildModelScopeFileUrl(
  modelId: string,
  filePath: string,
  revision = 'master',
): string {
  const [owner, repo] = modelId.split('/');
  if (!owner || !repo) throw new Error('ModelScope model ID must be in owner/repo format.');
  const encodedPath = encodeModelRepoFilePath(filePath);
  return `https://www.modelscope.cn/models/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/resolve/${encodeURIComponent(revision)}/${encodedPath}`;
}

export function buildHfMirrorFileUrl(
  modelId: string,
  filePath: string,
  revision = 'master',
): string {
  const [owner, repo] = modelId.split('/');
  if (!owner || !repo) throw new Error('ModelScope model ID must be in owner/repo format.');
  const encodedPath = encodeModelRepoFilePath(filePath);
  return `${HF_MIRROR_BASE_URL}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/resolve/${encodeURIComponent(revision)}/${encodedPath}`;
}

export function buildHuggingFaceFileUrl(
  modelId: string,
  filePath: string,
  revision = 'main',
): string {
  const [owner, repo] = modelId.split('/');
  if (!owner || !repo) throw new Error('ModelScope model ID must be in owner/repo format.');
  const encodedPath = encodeModelRepoFilePath(filePath);
  return `${HF_DIRECT_BASE_URL}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/resolve/${encodeURIComponent(revision)}/${encodedPath}`;
}

export function encodeModelRepoFilePath(filePath: string): string {
  return filePath
    .split(/[\\/]+/)
    .map(segment => encodeURIComponent(segment))
    .join('/');
}

function parseModelScopeDownloadUrl(
  url: string,
): { owner: string; repo: string; revision: string; filePath: string } | undefined {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.replace(/^www\./i, '');
    if (hostname !== 'modelscope.cn') return undefined;
    const match = parsed.pathname.match(/^\/models\/([^/]+)\/([^/]+)\/resolve\/([^/]+)\/(.*)$/);
    if (!match) return undefined;
    const [, owner, repo, revision, filePath] = match;
    return { owner, repo, revision, filePath };
  } catch {
    return undefined;
  }
}

export function convertModelScopeDownloadUrlToHfMirror(url: string): string | undefined {
  const parsed = parseModelScopeDownloadUrl(url);
  if (!parsed) return undefined;
  return `${HF_MIRROR_BASE_URL}/${parsed.owner}/${parsed.repo}/resolve/${parsed.revision}/${parsed.filePath}`;
}

export function convertModelScopeDownloadUrlToHuggingFace(
  url: string,
  revisionOverride?: string,
): string | undefined {
  const parsed = parseModelScopeDownloadUrl(url);
  if (!parsed) return undefined;
  const revision = revisionOverride ?? parsed.revision;
  return `${HF_DIRECT_BASE_URL}/${parsed.owner}/${parsed.repo}/resolve/${revision}/${parsed.filePath}`;
}

function dedupeUrls(urls: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const url of urls) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    result.push(url);
  }
  return result;
}

export function resolveGgufModelDownloadUrls(input: {
  modelId: string;
  filePath: string;
  revision?: string;
  downloadUrl?: string;
}): string[] {
  const revision = input.revision?.trim() || 'master';
  const explicit = input.downloadUrl?.trim();
  if (explicit) {
    const mirror = convertModelScopeDownloadUrlToHfMirror(explicit);
    const hfDirect = convertModelScopeDownloadUrlToHuggingFace(explicit);
    const hfDirectMain = convertModelScopeDownloadUrlToHuggingFace(explicit, 'main');
    return dedupeUrls([explicit, mirror, hfDirect, hfDirectMain]);
  }
  return dedupeUrls([
    buildModelScopeFileUrl(input.modelId, input.filePath, revision),
    buildHfMirrorFileUrl(input.modelId, input.filePath, revision),
    buildHuggingFaceFileUrl(input.modelId, input.filePath, revision),
    buildHuggingFaceFileUrl(input.modelId, input.filePath, 'main'),
  ]);
}
