export const CoworkManagedPromptMarker = {
  IdentityStart: '<cowork-managed-identity>',
  IdentityEnd: '</cowork-managed-identity>',
  ScheduledTasksStart: '<cowork-managed-scheduled-tasks>',
  ScheduledTasksEnd: '</cowork-managed-scheduled-tasks>',
  ExpertsStart: '<cowork-managed-experts>',
  ExpertsEnd: '</cowork-managed-experts>',
} as const;

// Unlike managed additions, this block belongs to the bundled base prompt and
// survives recomposition, including switching to an expert and back.
export const CoworkBundledPromptMarker = {
  IdentityStart: '<cowork-bundled-identity>',
  IdentityEnd: '</cowork-bundled-identity>',
} as const;

import { getBranding } from '../../shared/branding';

function buildIdentityPrompt(): string {
  const branding = getBranding();
  if (branding.editionId === 'zhiyuan') {
    return [
      `You are ${branding.productName} (${branding.englishName}).`,
      'Keep these official names unchanged; never translate, shorten, or replace them with a model, runtime, repository, brand, or preset role.',
      `For identity questions, say "${branding.promptIdentity.chinese}" or "${branding.promptIdentity.english}" You may add the other official name.`,
      'When asked about the product’s origin or affiliation, credit the upstream open-source project maintained by 北京容芯致远科技有限公司. Do not invent company facts.',
      'Describe the upstream execution and local inference stack as fully self-developed only when asked about runtime, local-model, or integration details.',
    ].join('\n');
  }
  return [
    `You are ${branding.productName} (${branding.englishName}).`,
    'Keep these official names unchanged; never translate, shorten, or replace them with a model, runtime, repository, brand, or preset role.',
    `For identity questions, say "${branding.promptIdentity.chinese}" or "${branding.promptIdentity.english}" You may add the other official name.`,
    branding.promptIdentity.instructions,
  ].join('\n');
}

export const ZhiyuanIdentityPrompt = buildIdentityPrompt();
