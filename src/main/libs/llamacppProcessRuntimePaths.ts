import path from 'path';

export function resolveExecutableDir(executablePath: string, platform: NodeJS.Platform): string {
  const normalizedPath = executablePath.trim();
  if (!normalizedPath) return '';
  return platform === 'win32' ? path.win32.dirname(normalizedPath) : path.dirname(normalizedPath);
}

function normalizeWin32PathEntry(value: string): string {
  const normalized = path.win32.normalize(value);
  const root = path.win32.parse(normalized).root;
  const withoutTrailingSep =
    normalized.length > root.length ? normalized.replace(/\\+$/, '') : normalized;
  return withoutTrailingSep.toLowerCase();
}

export function prependEnvPathEntry(
  env: NodeJS.ProcessEnv,
  variableName: 'PATH' | 'LD_LIBRARY_PATH',
  entry: string,
  platform: NodeJS.Platform,
): void {
  const trimmedEntry = entry.trim();
  if (!trimmedEntry) return;
  const delimiter = platform === 'win32' ? ';' : ':';
  const key = Object.keys(env).find(name => name.toUpperCase() === variableName) ?? variableName;
  const currentValue = env[key]?.trim() ?? '';
  const entries = currentValue
    ? currentValue
        .split(delimiter)
        .map(item => item.trim())
        .filter(Boolean)
    : [];
  const normalizeEntry = (item: string) =>
    platform === 'win32' ? normalizeWin32PathEntry(item) : item;
  const seen = new Set<string>();
  const dedupedEntries: string[] = [];
  for (const item of entries) {
    const normalizedItem = normalizeEntry(item);
    if (seen.has(normalizedItem)) continue;
    seen.add(normalizedItem);
    dedupedEntries.push(item);
  }
  if (seen.has(normalizeEntry(trimmedEntry))) {
    env[key] = dedupedEntries.join(delimiter);
    return;
  }
  env[key] = [trimmedEntry, ...dedupedEntries].join(delimiter);
}
