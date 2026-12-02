import type { Agent } from '../../types/agent';

export interface PresetExpertSummary {
  name: string;
  displayName: { en: string; zh: string };
  profession: { en: string; zh: string };
  displayDescription: { en: string; zh: string };
  categoryId: string;
  tags: Array<{ en: string; zh: string }>;
  quickPrompts: Array<{ en: string; zh: string }>;
  workflow: string[];
  path: string;
}

export type ExpertTabFilter = 'all' | 'custom' | 'preset';

export type ExpertRosterItem =
  | {
      kind: 'custom';
      key: string;
      agent: Agent;
      name: string;
      specialty: string;
      skillCount: number;
      mcpCount: number;
    }
  | {
      kind: 'preset';
      key: string;
      preset: PresetExpertSummary;
      installedAgent?: Agent;
      name: string;
      specialty: string;
      skillCount: number;
      mcpCount: number;
    };
