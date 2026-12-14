/**
 * L2 multi-turn long-task chaos lane: drives the full Pi adapter stack through
 * a multi-step tool workflow producing multiple workspace artifacts while
 * injecting compound mid-run provider faults across different turns:
 *   1. Turn 0: HTTP 429 rate limit before initial read
 *   2. Turn 2: mid-stream disconnect (truncateAfterChunks) during artifact write
 *   3. Turn 4: lost stream terminator (disconnectAfterMs) before final artifact
 *
 * The stack must recover from every injected fault, complete the task cleanly,
 * and leave all expected workspace artifacts intact with exact contents.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LLMock, type Fixture } from '@copilotkit/aimock';
import { describe, expect, it } from 'vitest';

import { runAdapterProbe } from './replay/adapterBench';

const PROMPT =
  '读取 data/probe.txt，依次生成 artifacts/01-extract.md、artifacts/02-analysis.json、校验后生成 artifacts/03-report.md，并汇报完成。';
const HARD_CAP_MS = 120_000;

const EXPECTED_EXTRACT = '# Extract\n\n源内容：探针文件内容：混沌测试。\n';
const EXPECTED_ANALYSIS = {
  source: 'data/probe.txt',
  stage: 'stage-analysis-verified',
  artifactCount: 3,
};
const EXPECTED_ANALYSIS_JSON = JSON.stringify(EXPECTED_ANALYSIS, null, 2);
const EXPECTED_REPORT =
  '# Final Report\n\n- 01-extract.md\n- 02-analysis.json\n- status: verified\n';

const COMPOUND_CHAOS_FIXTURES: Fixture[] = [
  // Turn 0 (attempt 0): HTTP 429 rate limit
  {
    match: { userMessage: PROMPT, hasToolResult: false, sequenceIndex: 0 },
    response: { error: { message: 'rate limited', type: 'rate_limit_error' }, status: 429 },
  },
  // Turn 0 (attempt 1): recover and read the seed file
  {
    match: { userMessage: PROMPT, hasToolResult: false, sequenceIndex: 1 },
    response: {
      toolCalls: [{ name: 'read', arguments: JSON.stringify({ path: 'data/probe.txt' }) }],
    },
  },
  // Turn 1: write first artifact from probe content
  {
    match: { toolResultContains: '探针文件内容' },
    response: {
      toolCalls: [
        {
          name: 'write',
          arguments: JSON.stringify({
            path: 'artifacts/01-extract.md',
            content: EXPECTED_EXTRACT,
          }),
        },
      ],
    },
  },
  // Turn 2 (attempt 0): mid-stream disconnect before writing second artifact
  {
    match: { toolResultContains: '01-extract.md', sequenceIndex: 0 },
    response: { content: '正在生成结构化分析产物，流式输出将在中途断开……'.repeat(20) },
    truncateAfterChunks: 1,
  },
  // Turn 2 (attempt 1): recover and write structured JSON artifact
  {
    match: { toolResultContains: '01-extract.md', sequenceIndex: 1 },
    response: {
      toolCalls: [
        {
          name: 'write',
          arguments: JSON.stringify({
            path: 'artifacts/02-analysis.json',
            content: EXPECTED_ANALYSIS_JSON,
          }),
        },
      ],
    },
  },
  // Turn 3: read back JSON artifact to verify cross-turn persistence
  {
    match: { toolResultContains: '02-analysis.json' },
    response: {
      toolCalls: [
        { name: 'read', arguments: JSON.stringify({ path: 'artifacts/02-analysis.json' }) },
      ],
    },
  },
  // Turn 4 (attempt 0): lost [DONE] / finish_reason terminator after full content
  {
    match: { toolResultContains: 'stage-analysis-verified', sequenceIndex: 0 },
    response: { content: '即将写入最终报告，但终止帧将会丢失……' },
    latency: 60,
    disconnectAfterMs: 150,
  },
  // Turn 4 (attempt 1): recover and write final report artifact
  {
    match: { toolResultContains: 'stage-analysis-verified', sequenceIndex: 1 },
    response: {
      toolCalls: [
        {
          name: 'write',
          arguments: JSON.stringify({
            path: 'artifacts/03-report.md',
            content: EXPECTED_REPORT,
          }),
        },
      ],
    },
  },
  // Turn 5: final completion message
  {
    match: { toolResultContains: '03-report.md' },
    response: { content: '全部产物已生成并校验完成。' },
  },
];

describe('Pi multi-turn long-task chaos (aimock)', () => {
  it(
    'recovers from compound 429, mid-stream disconnect, and lost terminator across turns',
    { timeout: HARD_CAP_MS + 60_000 },
    async () => {
      const workDir = path.join(os.tmpdir(), 'aimock-longtask-chaos-work');
      const mock = new LLMock({ port: 0, logLevel: 'warn' });
      for (const fixture of COMPOUND_CHAOS_FIXTURES) mock.addFixture(fixture);
      await mock.start();

      let status429Count = 0;
      let interruptedCount = 0;
      try {
        const url = new URL(mock.url);
        const result = await runAdapterProbe({
          providerBaseUrl: `${mock.url}/v1`,
          providerPort: Number(url.port),
          workDir,
          prompt: PROMPT,
          hardCapMs: HARD_CAP_MS,
        });

        for (const entry of mock.getRequests()) {
          if (entry.response.status === 429) status429Count += 1;
          if (entry.response.interrupted === true) interruptedCount += 1;
        }

        // All 3 compound faults must have fired during the run.
        expect(status429Count).toBeGreaterThanOrEqual(1);
        expect(interruptedCount).toBeGreaterThanOrEqual(2);

        // Strict completion and multi-turn execution assertions.
        expect(result.outcome.status).toBe('complete');
        expect(result.workbenchTaskStatus).toBe('settled');
        expect(result.counts.byType['turn_start']).toBeGreaterThanOrEqual(6);

        // Every expected workspace artifact must exist with exact, uncorrupted contents.
        expect(result.fileExists('artifacts/01-extract.md')).toBe(true);
        expect(result.fileExists('artifacts/02-analysis.json')).toBe(true);
        expect(result.fileExists('artifacts/03-report.md')).toBe(true);

        expect(fs.readFileSync(path.join(workDir, 'artifacts/01-extract.md'), 'utf8')).toBe(
          EXPECTED_EXTRACT,
        );
        expect(
          JSON.parse(fs.readFileSync(path.join(workDir, 'artifacts/02-analysis.json'), 'utf8')),
        ).toEqual(EXPECTED_ANALYSIS);
        expect(fs.readFileSync(path.join(workDir, 'artifacts/03-report.md'), 'utf8')).toBe(
          EXPECTED_REPORT,
        );
      } finally {
        await mock.stop();
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    },
  );
});
