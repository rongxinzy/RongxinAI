import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const GGUF_VALUE_TYPE = {
  Uint32: 4,
  String: 8,
} as const;

export type GgufMetadataEntry =
  | { type: typeof GGUF_VALUE_TYPE.Uint32; value: number }
  | { type: typeof GGUF_VALUE_TYPE.String; value: string };

function writeUint32(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(value, 0);
  return buf;
}

function writeUint64(value: number): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(value), 0);
  return buf;
}

function writeString(value: string): Buffer {
  const content = Buffer.from(value, 'utf8');
  return Buffer.concat([writeUint64(content.length), content]);
}

/** Builds a valid binary GGUF v3 buffer with typed metadata KV entries and optional trailing payload bytes. */
export function buildGgufV3Buffer(
  metadata: Record<string, GgufMetadataEntry>,
  paddingBytes = 0,
): Buffer {
  const entries = Object.entries(metadata).map(([key, entry]) =>
    Buffer.concat([
      writeString(key),
      writeUint32(entry.type),
      entry.type === GGUF_VALUE_TYPE.Uint32 ? writeUint32(entry.value) : writeString(entry.value),
    ]),
  );
  const header = Buffer.concat([
    Buffer.from('GGUF', 'ascii'),
    writeUint32(3),
    writeUint64(0),
    writeUint64(entries.length),
  ]);
  if (paddingBytes <= 0) {
    return Buffer.concat([header, ...entries]);
  }
  const pad = Buffer.alloc(paddingBytes, 0x5a);
  return Buffer.concat([header, ...entries, pad]);
}

export function writeGgufV3File(
  filePath: string,
  metadata: Record<string, GgufMetadataEntry>,
  paddingBytes = 0,
): { filePath: string; buffer: Buffer; sha256: string } {
  const buffer = buildGgufV3Buffer(metadata, paddingBytes);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buffer);
  return {
    filePath,
    buffer,
    sha256: sha256Hex(buffer),
  };
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}
