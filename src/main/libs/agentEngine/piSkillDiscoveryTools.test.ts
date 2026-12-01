import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, test } from 'vitest';

import {
  buildPiSkillDiscoveryTools,
  matchDiscoverableSkills,
  scanDiscoverableSkills,
} from './piSkillDiscoveryTools';
import type { PiResourceState } from './piRuntimeSessionState';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createSkillRoot(skills: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-skill-discover-'));
  tempDirs.push(root);
  for (const [id, content] of Object.entries(skills)) {
    const dir = path.join(root, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), content, 'utf8');
  }
  return root;
}

test('scanDiscoverableSkills reads frontmatter metadata and tracks loaded state', () => {
  const root = createSkillRoot({
    copywriting: '---\nname: copywriting\ndescription: Structured marketing copy\n---\n# Body',
    'sql-tutor': '---\nname: sql-tutor\ndescription: Interactive SQL coach\n---\n# Body',
  });

  const skills = scanDiscoverableSkills([root], new Set(['sql-tutor']));
  expect(skills).toEqual([
    {
      id: 'copywriting',
      name: 'copywriting',
      description: 'Structured marketing copy',
      loaded: false,
    },
    {
      id: 'sql-tutor',
      name: 'sql-tutor',
      description: 'Interactive SQL coach',
      loaded: true,
    },
  ]);

  const matched = matchDiscoverableSkills(skills, 'marketing copy', 5);
  expect(matched.map(skill => skill.id)).toEqual(['copywriting']);
});

test('skill_load returns SKILL.md content and registers skillId and skillDir into session state', async () => {
  const root = createSkillRoot({
    'seo-audit': '---\nname: seo-audit\ndescription: Audit SEO issues\n---\nRun SEO checks.',
  });
  const resourceState = {
    skillIds: [],
    skillRoots: {},
  } as unknown as PiResourceState;

  const [discoverTool, loadTool] = buildPiSkillDiscoveryTools(resourceState, () => [root]);
  const discoverResult = await discoverTool.execute(
    'call-1',
    { query: 'seo' } as never,
    undefined,
    undefined,
    undefined as never,
  );
  expect(discoverResult.details).toMatchObject({
    totalInstalled: 1,
    matches: [{ id: 'seo-audit', loaded: false }],
  });

  const loadResult = await loadTool.execute(
    'call-2',
    { skillId: 'seo-audit' } as never,
    undefined,
    undefined,
    undefined as never,
  );
  expect(loadResult.content[0]).toMatchObject({
    type: 'text',
    text: expect.stringContaining('Run SEO checks.'),
  });
  expect(resourceState.skillIds).toContain('seo-audit');
  expect(resourceState.skillRoots['seo-audit']).toBe(path.join(root, 'seo-audit'));
});

test('skill_load rejects path traversal attempts', async () => {
  const root = createSkillRoot({});
  const resourceState = { skillIds: [], skillRoots: {} } as unknown as PiResourceState;
  const [, loadTool] = buildPiSkillDiscoveryTools(resourceState, () => [root]);

  await expect(
    loadTool.execute(
      'call-3',
      { skillId: '../secret' } as never,
      undefined,
      undefined,
      undefined as never,
    ),
  ).rejects.toThrow('Invalid skillId');
});
