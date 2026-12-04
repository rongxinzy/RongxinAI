import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LLMock, type ChatCompletionRequest } from '@copilotkit/aimock';
import { expect, test } from 'vitest';
import { runAdapterProbe } from './replay/adapterBench';

const DOCUMENT_COUNT = 96;
const CONTEXT_WINDOW = 16_384;

function hasTools(request: ChatCompletionRequest): boolean {
  return Array.isArray(request.tools) && request.tools.length > 0;
}

function usage(request: ChatCompletionRequest, summary = false) {
  const promptTokens = summary ? 100 : Math.ceil(JSON.stringify(request.messages).length / 4);
  return {
    prompt_tokens: promptTokens,
    completion_tokens: 64,
    total_tokens: promptTokens + 64,
  };
}

test(
  'full adapter completes 96 documents across at least three automatic compactions',
  { timeout: 300_000 },
  async () => {
    const workDir = path.join(os.tmpdir(), 'pi-96doc-multi-compaction');
    const mock = new LLMock({ port: 0, logLevel: 'warn' });
    const readPaths = new Set<string>();
    const writePaths = new Set<string>();
    let nextRead = 1;
    let pendingWrite: number | null = null;
    let summaryCount = 0;

    mock.on({ predicate: request => !hasTools(request) }, request => {
      summaryCount += 1;
      return {
        content: `## Goal\nRead and verify ${DOCUMENT_COUNT} documents.\n\n## Progress\n### Done\n- [x] Checkpoint ${summaryCount} preserves earlier verified outputs.\n\n### In Progress\n- [ ] Continue the deterministic read/write sequence.\n\n## Next Steps\n1. Continue until all ${DOCUMENT_COUNT} output files exist.`,
        usage: usage(request, true),
      };
    });
    mock.on({ predicate: hasTools }, request => {
      if (pendingWrite !== null) {
        const step = pendingWrite;
        pendingWrite = null;
        const outputPath = `out/result-${String(step).padStart(3, '0')}.txt`;
        writePaths.add(outputPath);
        return {
          toolCalls: [
            {
              id: `write-${step}`,
              name: 'write',
              arguments: JSON.stringify({ path: outputPath, content: `verified ${step}\n` }),
            },
          ],
          usage: usage(request),
        };
      }
      if (nextRead <= DOCUMENT_COUNT) {
        const step = nextRead++;
        pendingWrite = step;
        const inputPath = `data/doc-${String(step).padStart(3, '0')}.txt`;
        readPaths.add(inputPath);
        return {
          toolCalls: [
            {
              id: `read-${step}`,
              name: 'read',
              arguments: JSON.stringify({ path: inputPath }),
            },
          ],
          usage: usage(request),
        };
      }
      return {
        content: `All ${DOCUMENT_COUNT} documents were read and all output files were written.`,
        usage: usage(request),
      };
    });

    await mock.start();
    try {
      const result = await runAdapterProbe({
        providerBaseUrl: `${mock.url}/v1`,
        providerPort: mock.port,
        workDir,
        prompt: `Read every numbered document in order. After each read, write its verification output. Finish only after all ${DOCUMENT_COUNT} outputs exist.`,
        hardCapMs: 240_000,
        contextWindow: CONTEXT_WINDOW,
        seedWorkspace: dir => {
          fs.mkdirSync(path.join(dir, 'out'), { recursive: true });
          for (let step = 1; step <= DOCUMENT_COUNT; step++) {
            const id = String(step).padStart(3, '0');
            fs.writeFileSync(
              path.join(dir, 'data', `doc-${id}.txt`),
              `DOCUMENT doc-${id}\n${`engineering evidence ${id} `.repeat(500)}`,
              'utf8',
            );
          }
        },
      });

      console.log(
        'multi-compaction summary:',
        JSON.stringify({
          outcome: result.outcome,
          successfulCompactions: result.successfulCompactions,
          summaryCount,
          reads: readPaths.size,
          writes: writePaths.size,
          toolCalls: result.counts.byType['tool_execution_start'],
          errors: result.errors,
        }),
      );
      expect(result.outcome.status).toBe('complete');
      expect(result.errors).toEqual([]);
      expect(result.successfulCompactions).toBeGreaterThanOrEqual(3);
      expect(readPaths.size).toBe(DOCUMENT_COUNT);
      expect(writePaths.size).toBe(DOCUMENT_COUNT);
      expect(result.counts.byType['tool_execution_start']).toBe(DOCUMENT_COUNT * 2);
      expect(result.workbenchTaskStatus).toBe('settled');
      for (let step = 1; step <= DOCUMENT_COUNT; step++) {
        const outputPath = path.join(workDir, 'out', `result-${String(step).padStart(3, '0')}.txt`);
        expect(fs.readFileSync(outputPath, 'utf8')).toBe(`verified ${step}\n`);
      }
    } finally {
      await mock.stop();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  },
);
