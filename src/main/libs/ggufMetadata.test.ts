import fs from 'fs';
import os from 'os';
import path from 'path';
import { expect, test } from 'vitest';

import {
  GgufReasoningProtocol,
  ggufSupportsThinkingToggle,
  readGgufPlacementMetadata,
  readGgufReasoningProtocol,
} from './ggufMetadata';

const GgufValueType = {
  String: 8,
  Uint32: 4,
} as const;

test('recognizes enable_thinking from a GGUF chat template', () => {
  const filePath = writeGgufMetadata({
    'tokenizer.chat_template': '{% if enable_thinking %}<think>{% endif %}',
  });

  expect(readGgufReasoningProtocol(filePath)).toBe(GgufReasoningProtocol.EnableThinking);
  expect(ggufSupportsThinkingToggle(filePath)).toBe(true);
});

test('recognizes reasoning_effort from a Harmony / gpt-oss GGUF chat template', () => {
  const filePath = writeGgufMetadata({
    'tokenizer.chat_template': 'Reasoning: {{ reasoning_effort }}',
  });

  expect(readGgufReasoningProtocol(filePath)).toBe(GgufReasoningProtocol.ReasoningEffort);
  expect(ggufSupportsThinkingToggle(filePath)).toBe(true);
});

test('recognizes clear_thinking from a GLM-4.7 GGUF chat template', () => {
  const filePath = writeGgufMetadata({
    'tokenizer.chat_template':
      '{%- if enable_thinking is defined and enable_thinking %}{%- if clear_thinking is defined %}{% endif %}{% endif %}',
  });

  expect(readGgufReasoningProtocol(filePath)).toBe(GgufReasoningProtocol.ClearThinking);
  expect(ggufSupportsThinkingToggle(filePath)).toBe(true);
});

test('does not enable the toggle for templates without reasoning directives', () => {
  const filePath = writeGgufMetadata({
    'tokenizer.chat_template': '{{ messages }}',
  });

  expect(readGgufReasoningProtocol(filePath)).toBe(GgufReasoningProtocol.None);
  expect(ggufSupportsThinkingToggle(filePath)).toBe(false);
});

test('returns false for invalid GGUF files', () => {
  const filePath = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'gguf-metadata-')),
    'invalid.gguf',
  );
  fs.writeFileSync(filePath, 'not a gguf');

  expect(readGgufReasoningProtocol(filePath)).toBe(GgufReasoningProtocol.None);
  expect(ggufSupportsThinkingToggle(filePath)).toBe(false);
});

test('reads the architecture block_count (Qwen3-30B-A3B: 48 layers)', () => {
  const filePath = writeGgufMetadataWithTypes({
    'general.architecture': ['qwen3moe', GgufValueType.String],
    'qwen3moe.block_count': [48, GgufValueType.Uint32],
    'qwen3moe.expert_count': [128, GgufValueType.Uint32],
    'qwen3moe.expert_used_count': [8, GgufValueType.Uint32],
  });

  expect(readGgufPlacementMetadata(filePath)).toMatchObject({
    blockCount: 48,
    expertCount: 128,
    expertUsedCount: 8,
  });
});

test('reads MoE expert_count and expert_used_count by suffix fallback when architecture is absent', () => {
  const filePath = writeGgufMetadataWithTypes({
    'deepseek2.block_count': [61, GgufValueType.Uint32],
    'deepseek2.expert_count': [256, GgufValueType.Uint32],
    'deepseek2.expert_used_count': [8, GgufValueType.Uint32],
  });

  expect(readGgufPlacementMetadata(filePath)).toMatchObject({
    blockCount: 61,
    expertCount: 256,
    expertUsedCount: 8,
  });
});

test('omits expertCount for dense GGUF models', () => {
  const filePath = writeGgufMetadataWithTypes({
    'general.architecture': ['llama', GgufValueType.String],
    'llama.block_count': [80, GgufValueType.Uint32],
  });

  const metadata = readGgufPlacementMetadata(filePath);
  expect(metadata.blockCount).toBe(80);
  expect(metadata.expertCount).toBeUndefined();
  expect(metadata.expertUsedCount).toBeUndefined();
});

test('placement metadata omits block_count when the file does not declare it', () => {
  const filePath = writeGgufMetadata({
    'tokenizer.chat_template': '{{ messages }}',
  });

  expect(readGgufPlacementMetadata(filePath).blockCount).toBeUndefined();
});

test('placement metadata ignores invalid GGUF files', () => {
  const filePath = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'gguf-metadata-')),
    'invalid.gguf',
  );
  fs.writeFileSync(filePath, 'not a gguf');

  expect(readGgufPlacementMetadata(filePath)).toEqual({});
});

test('rejects a GGUF array that exceeds the metadata value budget before decoding it', () => {
  const filePath = writeGgufMetadata({ 'tokenizer.chat_template': 'enable_thinking' });
  try {
    const template = fs.readFileSync(filePath).subarray(24);
    const count = 2_000_001;
    fs.writeFileSync(
      filePath,
      Buffer.concat([
        writeUint32(0x46554747),
        writeUint32(3),
        writeUint64(0),
        writeUint64(2),
        writeString('tokenizer.fixture'),
        writeUint32(9),
        writeUint32(7),
        writeUint64(count),
        Buffer.alloc(count),
        template,
      ]),
    );
    expect(ggufSupportsThinkingToggle(filePath)).toBe(false);
  } finally {
    fs.rmSync(path.dirname(filePath), { recursive: true, force: true });
  }
});

function writeGgufMetadata(metadata: Record<string, string>): string {
  return writeGgufMetadataWithTypes(
    Object.fromEntries(
      Object.entries(metadata).map(([key, value]) => [key, [value, GgufValueType.String]]),
    ),
  );
}

function writeGgufMetadataWithTypes(metadata: Record<string, [string | number, number]>): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gguf-metadata-'));
  const entries = Object.entries(metadata).map(([key, [value, valueType]]) =>
    Buffer.concat([writeString(key), writeUint32(valueType), writeTypedValue(value, valueType)]),
  );
  const header = Buffer.concat([
    writeUint32(0x46554747),
    writeUint32(3),
    writeUint64(0),
    writeUint64(entries.length),
  ]);
  const filePath = path.join(directory, 'model.gguf');
  fs.writeFileSync(filePath, Buffer.concat([header, ...entries]));
  return filePath;
}

function writeTypedValue(value: string | number, valueType: number): Buffer {
  if (valueType === GgufValueType.Uint32) return writeUint32(value as number);
  return writeString(value as string);
}

function writeUint32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
}

function writeUint64(value: number): Buffer {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(BigInt(value));
  return buffer;
}

function writeString(value: string): Buffer {
  const content = Buffer.from(value, 'utf8');
  return Buffer.concat([writeUint64(content.length), content]);
}
