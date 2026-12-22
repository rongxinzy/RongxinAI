import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { ZhiyuanModelPoolHeader, ZhiyuanModelPoolWorkload } from './constants';

test('modelPool constants contain no hardcoded internal LAN IP', () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, 'constants.ts'), 'utf8');
  expect(source).not.toContain('172.18.5.188');
  expect(ZhiyuanModelPoolHeader.ConversationId).toBe('x-zhiyuan-conversation-id');
  expect(ZhiyuanModelPoolWorkload.Chat).toBe('chat');
  expect(ZhiyuanModelPoolWorkload.Work).toBe('work');
});
