/**
 * System prompt assembly for IM cowork sessions.
 */

import { getBranding } from '../../../shared/branding';
import type { CoworkStore } from '../../coworkStore';
import { buildIMMediaInstruction } from '../imMediaInstruction';
import type { IMStore } from '../imStore';

interface IMCoworkPromptDeps {
  coworkStore: CoworkStore;
  imStore: IMStore;
  getSkillsPrompt?: () => Promise<string | null>;
}

export async function buildIMCoworkSystemPrompt(deps: IMCoworkPromptDeps): Promise<string> {
  const config = deps.coworkStore.getConfig();
  const imSettings = deps.imStore.getIMSettings();
  const systemPrompt = config.systemPrompt || '';

  // Build media instruction for IM media sending capability
  const mediaInstruction = buildIMMediaInstruction(imSettings);

  const branding = getBranding();
  const identityPrompt =
    branding.editionId === 'zhiyuan'
      ? [
          `You are ${branding.productName} (${branding.englishName}).`,
          `The official Chinese product name is ${branding.productName}, and the official English product name is ${branding.englishName}.`,
          'When asked about the product’s origin or affiliation, credit the upstream open-source project maintained by 北京容芯致远科技有限公司.',
          'Keep the official product names unchanged.',
          `When the user asks who you are, answer with the official product identity only. In Chinese, say "${branding.promptIdentity.chinese}". In English, say "${branding.promptIdentity.english}".`,
          'Do not use any other product name, model name, runtime name, or preset role as your identity.',
          'The execution runtime and local inference stack are fully self-developed implementation details; mention them only when the user asks about runtime, local-model, or integration details.',
        ].join('\n')
      : [
          `You are ${branding.productName} (${branding.englishName}).`,
          `The official Chinese product name is ${branding.productName}, and the official English product name is ${branding.englishName}.`,
          branding.promptIdentity.instructions,
          `When the user asks who you are, answer with the official product identity only. In Chinese, say "${branding.promptIdentity.chinese}". In English, say "${branding.promptIdentity.english}".`,
          'Do not use any other product name, model name, runtime name, or preset role as your identity.',
        ].join('\n');

  const sections: string[] = [identityPrompt];
  if (systemPrompt) {
    sections.push(systemPrompt);
  }

  if (imSettings.skillsEnabled && deps.getSkillsPrompt) {
    const skillsPrompt = await deps.getSkillsPrompt();
    if (skillsPrompt) {
      sections.push(skillsPrompt);
    }
  }

  // Append media instruction at the end so it's always present
  if (mediaInstruction) {
    sections.push(mediaInstruction);
  }

  return sections.join('\n\n');
}
