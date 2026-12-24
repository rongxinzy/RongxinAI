import { CoworkRunPolicy, type CoworkContentPatch } from '../../shared/cowork/runState';
import type { StreamMessageUpdate } from './rafMessageUpdateBatcher';

type Entry = {
  revision: number;
  content: string;
  complete: boolean;
  truncated: boolean;
  sessionId: string;
  metadata?: Record<string, unknown>;
};

export class CoworkContentBuffer {
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly onGap: (sessionId: string) => void) {}

  private touch(messageId: string, entry: Entry): void {
    this.entries.delete(messageId);
    this.entries.set(messageId, entry);
  }

  apply(patch: CoworkContentPatch): StreamMessageUpdate | null {
    if (
      !Number.isSafeInteger(patch.revision) ||
      patch.revision < 1 ||
      !Number.isSafeInteger(patch.totalLength) ||
      patch.totalLength < 0 ||
      !Number.isSafeInteger(patch.offset) ||
      patch.offset < 0 ||
      patch.content.length > CoworkRunPolicy.ContentChunkCharacters ||
      patch.totalLength > CoworkRunPolicy.MaximumContentCharacters
    )
      return null;
    const previous = this.entries.get(patch.messageId);
    if (previous && patch.revision < previous.revision) return null;
    if (
      previous &&
      patch.revision === previous.revision &&
      (previous.complete || patch.offset < previous.content.length)
    )
      return null;
    if (
      patch.offset > 0 &&
      patch.revision !== previous?.revision &&
      patch.baseRevision !== previous?.revision
    ) {
      this.onGap(patch.sessionId);
      return null;
    }
    const base = patch.offset === 0 ? '' : previous?.content;
    if (base === undefined || base.length !== patch.offset) {
      this.onGap(patch.sessionId);
      return null;
    }
    const content = base + patch.content;
    if (
      content.length > patch.totalLength ||
      (patch.complete && content.length !== patch.totalLength)
    )
      return null;
    this.touch(patch.messageId, {
      revision: patch.revision,
      content,
      complete: patch.complete,
      truncated: patch.truncated,
      sessionId: patch.sessionId,
      metadata: patch.metadata,
    });
    let characters = 0;
    for (const entry of this.entries.values()) characters += entry.content.length;
    while (this.entries.size > 256 || characters > 16_000_000) {
      let victimId: string | undefined;
      for (const id of this.entries.keys()) {
        if (id !== patch.messageId) {
          victimId = id;
          break;
        }
      }
      if (victimId === undefined) break;
      characters -= this.entries.get(victimId)!.content.length;
      this.entries.delete(victimId);
    }
    return patch.complete
      ? {
          sessionId: patch.sessionId,
          messageId: patch.messageId,
          content,
          metadata: { ...patch.metadata, contentTruncated: patch.truncated },
        }
      : null;
  }

  delete(messageId: string): void {
    this.entries.delete(messageId);
  }

  clear(sessionId: string): void {
    for (const [id, entry] of this.entries)
      if (entry.sessionId === sessionId) this.entries.delete(id);
  }

  /** Completed non-streaming update for late Message hydration (Invariant 4). */
  latestUpdate(messageId: string): StreamMessageUpdate | undefined {
    const entry = this.entries.get(messageId);
    if (!entry?.complete || entry.metadata?.isStreaming === true) return undefined;
    this.touch(messageId, entry);
    return {
      sessionId: entry.sessionId,
      messageId,
      content: entry.content,
      metadata: { ...entry.metadata, contentTruncated: entry.truncated },
    };
  }

  latest(messageId: string): string | undefined {
    return this.latestUpdate(messageId)?.content;
  }

  /** Current reconstructed content, including in-flight streaming patches. */
  live(messageId: string): string | undefined {
    const entry = this.entries.get(messageId);
    if (!entry) return undefined;
    this.touch(messageId, entry);
    return entry.content;
  }
}
