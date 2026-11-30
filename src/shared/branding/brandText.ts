import { zhiyuanBranding } from './defaultBranding';
import { getBranding } from './index';

/**
 * Rewrites upstream brand names embedded in i18n strings to the active edition.
 * Replacement runs longest-first so compound names never partially match;
 * 'ZhiYuan' only matches when not glued to another latin word (e.g. 'ZhiYuanAgent').
 */
export function applyBrandText(text: string): string {
  const branding = getBranding();
  if (branding.editionId === zhiyuanBranding.editionId) return text;
  return text
    .replaceAll(
      `${zhiyuanBranding.productName} (${zhiyuanBranding.englishName})`,
      `${branding.productName} (${branding.englishName})`,
    )
    .replaceAll(zhiyuanBranding.productName, branding.productName)
    .replaceAll(zhiyuanBranding.englishName, branding.englishName)
    .replace(/ZhiYuan(?![a-zA-Z])/g, branding.englishName)
    .replaceAll(zhiyuanBranding.shortName, branding.shortName);
}
