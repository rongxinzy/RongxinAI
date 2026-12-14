export const SkillTab = {
  Installed: 'installed',
  Marketplace: 'marketplace',
} as const;

export const SKILL_PAGE_SIZE = 14;

export type SkillTab = (typeof SkillTab)[keyof typeof SkillTab];

export const SkillCategory = {
  All: 'all',
  Writing: 'writing',
  Marketing: 'marketing',
  Development: 'development',
  Data: 'data',
  Research: 'research',
  Collaboration: 'collaboration',
  Legal: 'legal',
  Search: 'search',
} as const;

export type SkillCategory = (typeof SkillCategory)[keyof typeof SkillCategory];

export const skillCategories: SkillCategory[] = [
  SkillCategory.All,
  SkillCategory.Writing,
  SkillCategory.Marketing,
  SkillCategory.Development,
  SkillCategory.Data,
  SkillCategory.Research,
  SkillCategory.Collaboration,
  SkillCategory.Legal,
  SkillCategory.Search,
];

export const SkillCategoryTranslationKey = {
  [SkillCategory.All]: 'skillCategoryAll',
  [SkillCategory.Writing]: 'skillCategoryWriting',
  [SkillCategory.Marketing]: 'skillCategoryMarketing',
  [SkillCategory.Development]: 'skillCategoryDevelopment',
  [SkillCategory.Data]: 'skillCategoryData',
  [SkillCategory.Research]: 'skillCategoryResearch',
  [SkillCategory.Collaboration]: 'skillCategoryCollaboration',
  [SkillCategory.Legal]: 'skillCategoryLegal',
  [SkillCategory.Search]: 'skillCategorySearch',
} as const;

const skillCategoryIds: Record<Exclude<SkillCategory, 'all'>, ReadonlySet<string>> = {
  writing: new Set(['docx', 'pdf', 'zhiyuan-ppt']),
  marketing: new Set(),
  development: new Set(['frontend-design', 'skill-creator']),
  data: new Set(['xlsx']),
  research: new Set(['deep-research', 'deli-autoresearch']),
  collaboration: new Set(['imap-smtp-email', 'zhiyuan-expert-manager']),
  legal: new Set(),
  search: new Set(['web-search']),
};

export function getSkillCategory(skillId: string): SkillCategory {
  for (const [category, ids] of Object.entries(skillCategoryIds)) {
    if (ids.has(skillId)) return category as Exclude<SkillCategory, 'all'>;
  }
  return SkillCategory.All;
}
