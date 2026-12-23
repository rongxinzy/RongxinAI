import type { CoworkPermissionMode as CoworkPermissionModeType } from '../shared/cowork/constants';

export const getChangedSessionPermissionModes = (
  previousModes: Record<string, CoworkPermissionModeType>,
  nextModes: Record<string, CoworkPermissionModeType>,
  previousFallbackMode: CoworkPermissionModeType,
  nextFallbackMode: CoworkPermissionModeType = previousFallbackMode,
  activeSessionIds: Iterable<string> = [],
): Array<[string, CoworkPermissionModeType]> => {
  const sessionIds = new Set([
    ...Object.keys(previousModes),
    ...Object.keys(nextModes),
    ...activeSessionIds,
  ]);

  return [...sessionIds].flatMap(sessionId => {
    const previous = previousModes[sessionId] ?? previousFallbackMode;
    const next = nextModes[sessionId] ?? nextFallbackMode;
    return previous === next ? [] : [[sessionId, next]];
  });
};
