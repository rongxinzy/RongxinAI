import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { startAimockProvider } from './aimockProvider';

const BASE_USER_PROMPT =
  '工作目录下 data/ 子目录中有 32 个文本文档（doc-001.txt 到 doc-032.txt）。';
const COMPACTION_PROMPT = `请总结以下对话前缀：\n${BASE_USER_PROMPT}\n已完成前 27 个文档。`;

interface RecordedUpstreamCall {
  model: unknown;
  authorization: string | undefined;
  hasTools: boolean;
}

async function startFakeUpstream(): Promise<{
  url: string;
  calls: RecordedUpstreamCall[];
  stop: () => Promise<void>;
}> {
  const calls: RecordedUpstreamCall[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        model?: unknown;
        tools?: unknown[];
      };
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      calls.push({
        model: body.model,
        authorization: req.headers.authorization,
        hasTools,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (hasTools) {
        res.end(
          JSON.stringify({
            id: 'chatcmpl-tool-1',
            object: 'chat.completion',
            created: 1700000000,
            model: body.model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_read_1',
                      type: 'function',
                      function: { name: 'read', arguments: '{"path":"data/doc-001.txt"}' },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
        );
      } else {
        res.end(
          JSON.stringify({
            id: 'chatcmpl-compact-1',
            object: 'chat.completion',
            created: 1700000001,
            model: body.model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: '压缩摘要：已完成 doc-001 至 doc-027 的读取与汇总。',
                },
                finish_reason: 'stop',
              },
            ],
          }),
        );
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    stop: () => new Promise(resolve => server.close(() => resolve())),
  };
}

async function postChat(
  baseUrl: string,
  payload: Record<string, unknown>,
): Promise<{
  choices: Array<{
    message: { content?: string | null; tool_calls?: Array<{ function: { name: string } }> };
  }>;
}> {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  expect(response.status).toBe(200);
  return response.json();
}

describe('aimockProvider compaction isolation', () => {
  it('isolates tool-less compaction requests from turn-0 tool fixtures in both record and replay', async () => {
    const fixturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimock-compaction-test-'));
    const upstream = await startFakeUpstream();

    try {
      // 1. Record mode: turn-0 tool request followed by tool-less compaction request
      //    whose userMessage embeds the original turn-0 prompt.
      const recorder = await startAimockProvider({
        fixturesDir,
        recordUpstream: upstream.url,
        recordApiKey: 'secret-test-key',
        logLevel: 'silent',
      });
      try {
        const toolTurn = await postChat(recorder.baseUrl, {
          model: 'fixture/glm-5.3-flash',
          messages: [{ role: 'user', content: BASE_USER_PROMPT }],
          tools: [
            {
              type: 'function',
              function: { name: 'read', parameters: { type: 'object', properties: {} } },
            },
          ],
        });
        expect(toolTurn.choices[0].message.tool_calls?.[0]?.function.name).toBe('read');

        const compactionTurn = await postChat(recorder.baseUrl, {
          model: 'fixture/glm-5.3-flash',
          messages: [{ role: 'user', content: COMPACTION_PROMPT }],
        });
        expect(compactionTurn.choices[0].message.tool_calls).toBeUndefined();
        expect(compactionTurn.choices[0].message.content).toContain('压缩摘要');
      } finally {
        await recorder.stop();
      }

      // Both calls must have reached upstream with bare model name and injected bearer key.
      expect(upstream.calls).toEqual([
        { model: 'glm-5.3-flash', authorization: 'Bearer secret-test-key', hasTools: true },
        { model: 'glm-5.3-flash', authorization: 'Bearer secret-test-key', hasTools: false },
      ]);

      // 2. Replay mode (offline): both requests must resolve to their distinct fixtures.
      const replayer = await startAimockProvider({
        fixturesDir,
        logLevel: 'silent',
      });
      try {
        const replayedTool = await postChat(replayer.baseUrl, {
          model: 'any-other-model',
          messages: [{ role: 'user', content: BASE_USER_PROMPT }],
          tools: [
            {
              type: 'function',
              function: { name: 'read', parameters: { type: 'object', properties: {} } },
            },
          ],
        });
        expect(replayedTool.choices[0].message.tool_calls?.[0]?.function.name).toBe('read');

        const replayedCompaction = await postChat(replayer.baseUrl, {
          model: 'any-other-model',
          messages: [{ role: 'user', content: COMPACTION_PROMPT }],
        });
        expect(replayedCompaction.choices[0].message.tool_calls).toBeUndefined();
        expect(replayedCompaction.choices[0].message.content).toContain('压缩摘要');
      } finally {
        await replayer.stop();
      }
    } finally {
      await upstream.stop();
      fs.rmSync(fixturesDir, { recursive: true, force: true });
    }
  });
});
