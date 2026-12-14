import { StringDecoder } from 'node:string_decoder';

import { createLlamaCppModelRuntimeLogWriter } from './llamacppModelRuntimeLog';

/**
 * Child output is forwarded by the router as LOG("[%5d] %s", port, line), so a
 * five-digit port reads `[33623] ` and a shorter one is space-padded (`[ 8081] `).
 */
const CHILD_LINE_PATTERN = /^\[\s?(\d{1,5})\]\s?(.*)$/;
/** Router spawn notice: `... load: spawning server instance with name=smol on port 49651`. */
const SPAWN_LINE_PATTERN = /spawning server instance with name=(.+?) on port (\d+)/;
const SPAWN_ARGS_HEADER_PATTERN = /spawning server instance with args:/;
/** Arg block lines look like `... load:   --host` (the value is indented past `load:`). */
const SPAWN_ARGS_CONTINUATION_PATTERN = /\bload:\s{2,}\S/;

export const DEFAULT_LLAMACPP_ROUTER_LOG_TAIL_LINES = 200;

export type LlamaCppRouterLogStream = 'stdout' | 'stderr';

export type LlamaCppRouterModelLogWriter = {
  filePath: string;
  append: (text: string, stream?: LlamaCppRouterLogStream) => Promise<void>;
};

export type LlamaCppRouterLogSplitterOptions = {
  userDataPath: string;
  /** In-memory tail capacity per model spawn; defaults to DEFAULT_LLAMACPP_ROUTER_LOG_TAIL_LINES. */
  tailLines?: number;
  /** Overrides the file writer for tests or unified launch-log routing. */
  createWriter?: (input: { modelName: string }) => LlamaCppRouterModelLogWriter;
  /** Receives router lines and unknown-port lines that cannot be attributed to a model. */
  onUnattributedLine?: (line: string, stream: LlamaCppRouterLogStream) => void;
};

type ActiveSpawn = {
  modelName: string;
  writer: LlamaCppRouterModelLogWriter;
  tail: string[];
};

type StreamBufferState = {
  decoder: StringDecoder;
  partialLine: string;
};

/**
 * Splits llama-server router stdout/stderr into per-model launch logs. The router
 * prefixes every child line with the child's port and announces spawns with a
 * `spawning server instance with name=X on port P` line, so the port->model
 * mapping is rebuilt in arrival order; ports are reused over time and each new
 * spawn line supersedes the previous mapping. Each stream keeps its own
 * StringDecoder and partial-line buffer so concurrent stdout/stderr chunks
 * never interleave mid-line or split multi-byte UTF-8 sequences.
 */
export class LlamaCppRouterLogSplitter {
  private readonly options: LlamaCppRouterLogSplitterOptions;
  private readonly tailCapacity: number;
  private readonly createWriter: (input: { modelName: string }) => LlamaCppRouterModelLogWriter;
  private readonly portToSpawn = new Map<number, ActiveSpawn>();
  private readonly modelToSpawn = new Map<string, ActiveSpawn>();
  private readonly pendingWrites = new Set<Promise<void>>();
  private readonly streams: Record<LlamaCppRouterLogStream, StreamBufferState> = {
    stdout: { decoder: new StringDecoder('utf8'), partialLine: '' },
    stderr: { decoder: new StringDecoder('utf8'), partialLine: '' },
  };
  private argsBlockSpawn: ActiveSpawn | null = null;

  constructor(options: LlamaCppRouterLogSplitterOptions) {
    this.options = options;
    this.tailCapacity = options.tailLines ?? DEFAULT_LLAMACPP_ROUTER_LOG_TAIL_LINES;
    this.createWriter =
      options.createWriter ??
      (input =>
        createLlamaCppModelRuntimeLogWriter({ userDataPath: options.userDataPath, ...input }));
  }

  /** Accepts router stdout/stderr chunks; chunks may split lines or UTF-8 code points at any boundary. */
  appendChunk(chunk: string | Buffer, stream: LlamaCppRouterLogStream = 'stdout'): void {
    if (!chunk || chunk.length === 0) return;
    const state = this.streams[stream];
    const text = typeof chunk === 'string' ? chunk : state.decoder.write(chunk);
    if (!text) return;
    state.partialLine += text;
    const lines = state.partialLine.split(/\r?\n/);
    state.partialLine = lines.pop() ?? '';
    for (const line of lines) {
      this.processLine(line, stream);
    }
  }

  /** Processes any trailing decoded bytes and partial lines once streams end. */
  flush(): void {
    for (const stream of ['stdout', 'stderr'] as const) {
      const state = this.streams[stream];
      const remainder = state.decoder.end();
      const combined = state.partialLine + remainder;
      state.partialLine = '';
      if (!combined) continue;
      for (const line of combined.split(/\r?\n/)) {
        if (line) this.processLine(line, stream);
      }
    }
  }

  /** Resolves when every queued file append has settled. */
  async idle(): Promise<void> {
    while (this.pendingWrites.size > 0) {
      await Promise.all(Array.from(this.pendingWrites));
    }
  }

  /** Tail of the most recent spawn of a model, in chronological order. */
  getRecentLines(modelName: string, maxLines: number = this.tailCapacity): string[] {
    const spawn = this.modelToSpawn.get(modelName.trim());
    if (!spawn) return [];
    const limit = Math.max(0, maxLines);
    return spawn.tail.slice(Math.max(0, spawn.tail.length - limit));
  }

  getCurrentLogFilePath(modelName: string): string | undefined {
    return this.modelToSpawn.get(modelName.trim())?.writer.filePath;
  }

  private processLine(line: string, stream: LlamaCppRouterLogStream): void {
    const spawnMatch = SPAWN_LINE_PATTERN.exec(line);
    if (spawnMatch) {
      this.beginSpawn(spawnMatch[1], Number.parseInt(spawnMatch[2], 10), line, stream);
      return;
    }

    const childMatch = CHILD_LINE_PATTERN.exec(line);
    if (childMatch) {
      const spawn = this.portToSpawn.get(Number.parseInt(childMatch[1], 10));
      if (spawn) {
        this.writeLine(spawn, childMatch[2], stream);
      } else {
        this.options.onUnattributedLine?.(line, stream);
      }
      return;
    }

    if (this.argsBlockSpawn) {
      if (SPAWN_ARGS_HEADER_PATTERN.test(line) || SPAWN_ARGS_CONTINUATION_PATTERN.test(line)) {
        this.writeLine(this.argsBlockSpawn, line, stream);
        return;
      }
      // First router line outside the args block ends the spawn context.
      this.argsBlockSpawn = null;
    }

    this.options.onUnattributedLine?.(line, stream);
  }

  private beginSpawn(
    modelName: string,
    port: number,
    spawnLine: string,
    stream: LlamaCppRouterLogStream,
  ): void {
    // A new spawn on this port supersedes the previous mapping; the previous
    // model's log for the port simply stops receiving lines.
    const writer = this.createWriter({ modelName });
    const spawn: ActiveSpawn = { modelName, writer, tail: [] };
    this.portToSpawn.set(port, spawn);
    this.modelToSpawn.set(modelName, spawn);
    this.argsBlockSpawn = spawn;
    this.writeLine(spawn, spawnLine, stream);
  }

  private writeLine(spawn: ActiveSpawn, line: string, stream: LlamaCppRouterLogStream): void {
    spawn.tail.push(line);
    if (spawn.tail.length > this.tailCapacity) {
      spawn.tail.splice(0, spawn.tail.length - this.tailCapacity);
    }
    const append = spawn.writer
      .append(`${line}\n`, stream)
      .catch(error => {
        console.warn('[LlamaCppRouterLog] failed to append model log line:', error);
      })
      .then(() => {
        this.pendingWrites.delete(append);
      });
    this.pendingWrites.add(append);
  }
}
