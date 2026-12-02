import fs from 'fs';
import path from 'path';
import type { ToolAnnotations, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

import { resolveSelectedSkillDirs, resolveZhiyuanSkillDirs } from './piRuntimeSkillDirs';
import type { PiResourceState } from './piRuntimeSessionState';

export interface DiscoveredSkillEntry {
  id: string;
  name: string;
  description: string;
  loaded: boolean;
}

const SkillDiscoverParameters = Type.Object(
  {
    query: Type.Optional(
      Type.String({
        description:
          'Keywords describing the capability or task (e.g. "copywriting", "sql", "security audit", "translator"). Omit to list available skills.',
      }),
    ),
    limit: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: 30,
        description: 'Maximum number of matching skills to return (default 10).',
      }),
    ),
  },
  { additionalProperties: false },
);

const SkillLoadParameters = Type.Object(
  {
    skillId: Type.String({
      minLength: 1,
      description: 'The skill ID returned by skill_discover to load into the current session.',
    }),
  },
  { additionalProperties: false },
);

const ReadOnlyAnnotations: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: false,
  idempotentHint: true,
};

const MAX_SKILL_FRONTMATTER_BYTES = 4096;
const MAX_SKILL_CONTENT_CHARS = 48_000;

function parseSkillFrontmatter(
  skillMdPath: string,
  fallbackId: string,
): {
  name: string;
  description: string;
} {
  try {
    const fd = fs.openSync(skillMdPath, 'r');
    try {
      const buf = Buffer.alloc(MAX_SKILL_FRONTMATTER_BYTES);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      const head = buf.toString('utf8', 0, bytesRead);
      const fmMatch = head.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (!fmMatch) return { name: fallbackId, description: '' };
      const body = fmMatch[1];
      const nameMatch = body.match(/^name:\s*["']?([^\r\n"']+)["']?/m);
      const descMatch = body.match(/^description:\s*["']?([^\r\n"']+)["']?/m);
      return {
        name: nameMatch?.[1]?.trim() || fallbackId,
        description: descMatch?.[1]?.trim() || '',
      };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { name: fallbackId, description: '' };
  }
}

export function scanDiscoverableSkills(
  roots: readonly string[],
  loadedSkillIds: ReadonlySet<string>,
): DiscoveredSkillEntry[] {
  const seen = new Map<string, DiscoveredSkillEntry>();
  for (const root of roots) {
    if (!root || !fs.existsSync(root)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (seen.has(entry.name)) continue;
      const skillMd = path.join(root, entry.name, 'SKILL.md');
      if (!fs.existsSync(skillMd)) continue;
      const { name, description } = parseSkillFrontmatter(skillMd, entry.name);
      seen.set(entry.name, {
        id: entry.name,
        name,
        description,
        loaded: loadedSkillIds.has(entry.name),
      });
    }
  }
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function matchDiscoverableSkills(
  skills: readonly DiscoveredSkillEntry[],
  query: string | undefined,
  limit = 10,
): DiscoveredSkillEntry[] {
  const trimmed = query?.trim().toLowerCase() ?? '';
  if (!trimmed) return skills.slice(0, limit);

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const scored = skills
    .map(skill => {
      const id = skill.id.toLowerCase();
      const name = skill.name.toLowerCase();
      const desc = skill.description.toLowerCase();
      let score = 0;
      if (id === trimmed || name === trimmed) score += 100;
      if (id.includes(trimmed) || name.includes(trimmed)) score += 40;
      if (desc.includes(trimmed)) score += 20;
      for (const token of tokens) {
        if (id.includes(token)) score += 15;
        if (name.includes(token)) score += 12;
        if (desc.includes(token)) score += 6;
      }
      return { skill, score };
    })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.skill.id.localeCompare(b.skill.id));

  return scored.slice(0, limit).map(item => item.skill);
}

export function buildPiSkillDiscoveryTools(
  resourceState: PiResourceState,
  resolveRoots: () => string[] = resolveZhiyuanSkillDirs,
): ToolDefinition[] {
  const discoverTool: ToolDefinition = {
    name: 'skill_discover',
    label: 'Discover Skills',
    description:
      'Search installed ZhiYuan skills on demand without bloating context. Use this whenever a specialized workflow, domain guide, or script-backed skill might help, then call skill_load to read its instructions.',
    parameters: SkillDiscoverParameters,
    annotations: ReadOnlyAnnotations,
    async execute(_toolCallId, params) {
      const { query, limit } = params as { query?: string; limit?: number };
      const loaded = new Set(resourceState.skillIds ?? []);
      const all = scanDiscoverableSkills(resolveRoots(), loaded);
      const matches = matchDiscoverableSkills(all, query, limit ?? 10);
      const payload = {
        totalInstalled: all.length,
        matches,
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    },
  };

  const loadTool: ToolDefinition = {
    name: 'skill_load',
    label: 'Load Skill',
    description:
      'Load a discovered skill into the current session by skillId, returning its SKILL.md instructions and authorizing its bundled scripts for run_skill_script.',
    parameters: SkillLoadParameters,
    annotations: ReadOnlyAnnotations,
    async execute(_toolCallId, params) {
      const { skillId } = params as { skillId: string };
      const trimmed = skillId.trim();
      if (!trimmed || path.basename(trimmed) !== trimmed || trimmed.includes('..')) {
        throw new Error(`Invalid skillId: "${skillId}"`);
      }
      const dirs = resolveSelectedSkillDirs([trimmed], resolveRoots());
      const skillDir = dirs[0];
      if (!skillDir) {
        throw new Error(`Skill "${trimmed}" was not found in installed skill directories.`);
      }
      const skillMdPath = path.join(skillDir, 'SKILL.md');
      let content = fs.readFileSync(skillMdPath, 'utf8');
      let truncated = false;
      if (content.length > MAX_SKILL_CONTENT_CHARS) {
        content = `${content.slice(0, MAX_SKILL_CONTENT_CHARS)}\n\n[Truncated]`;
        truncated = true;
      }

      // Activate dynamically in the live session so run_skill_script authorizes it.
      if (!resourceState.skillIds) {
        resourceState.skillIds = [trimmed];
      } else if (!resourceState.skillIds.includes(trimmed)) {
        resourceState.skillIds = [...resourceState.skillIds, trimmed];
      }
      if (!resourceState.skillRoots[trimmed]) {
        resourceState.skillRoots = { ...resourceState.skillRoots, [trimmed]: skillDir };
      }

      const details = { id: trimmed, skillDir, truncated };
      return {
        content: [
          {
            type: 'text',
            text: `Loaded skill "${trimmed}" (${skillDir}).\n\n${content}`,
          },
        ],
        details,
      };
    },
  };

  return [discoverTool, loadTool];
}
