import { CoworkRunPolicy, type CoworkContentPatch } from '../shared/cowork/runState';
export type PiUiStreamMessageSnapshot = {
  messageId: string;
  content: string;
  truncated: boolean;
};

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/**
 * Returns the largest cut index in `[start, min(text.length, maxEnd)]` that
 * does not split a UTF-16 surrogate pair (`0xD800..0xDBFF` + `0xDC00..0xDFFF`).
 */
const utf16SafeCutIndex = (text: string, start: number, maxEnd: number): number => {
  const clampedEnd = Math.min(text.length, Math.max(start, maxEnd));
  if (
    clampedEnd > start &&
    clampedEnd < text.length &&
    isHighSurrogate(text.charCodeAt(clampedEnd - 1)) &&
    isLowSurrogate(text.charCodeAt(clampedEnd))
  ) {
    return clampedEnd - 1;
  }
  return clampedEnd;
};

/** Truncates `text` to at most `maxLength` UTF-16 code units without splitting surrogate pairs. */
export const sliceUtf16Safe = (text: string, maxLength: number): string => {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;
  return text.slice(0, utf16SafeCutIndex(text, 0, maxLength));
};

export const snapshotToContentPatches = (
  sessionId: string,
  snapshot: PiUiStreamMessageSnapshot,
  revision: number,
  metadata?: Record<string, unknown>,
): CoworkContentPatch[] => {
  const visible = snapshot.content;
  const patches: CoworkContentPatch[] = [];
  const attachMetadataEveryChunk = metadata?.streamReopen === true;
  let cursor = 0;
  do {
    const end = utf16SafeCutIndex(visible, cursor, cursor + CoworkRunPolicy.ContentChunkCharacters);
    const isLast = end === visible.length;
    patches.push({
      sessionId,
      messageId: snapshot.messageId,
      revision,
      baseRevision: 0,
      offset: cursor,
      content: visible.slice(cursor, end),
      totalLength: visible.length,
      complete: isLast,
      truncated: snapshot.truncated,
      ...(isLast || attachMetadataEveryChunk ? { metadata } : {}),
    });
    cursor = end;
  } while (cursor < visible.length);
  return patches;
};
