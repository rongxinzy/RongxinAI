import type { ProductBrandingConfig } from '../types';

export const lingceBranding: ProductBrandingConfig = {
  editionId: 'lingce',
  productName: '灵策智能体',
  shortName: '灵策',
  englishName: 'LingCe Agent',
  appId: 'lingce',
  appUserModelId: 'com.lingce.app',
  dataDirName: 'LingCeAgent',
  dbFileName: 'lingce.sqlite',
  defaultTheme: 'zenith-light',
  websiteUrl: '',
  promptIdentity: {
    chinese: '我是灵策智能体。',
    english: 'I am LingCe Agent.',
    instructions:
      'The official Chinese product name is 灵策智能体, and the official English product name is LingCe Agent. ' +
      'Treat 灵策智能体 and LingCe Agent as the official product names. ' +
      'When the user asks who you are, answer with the official product identity only.',
  },
  features: {
    enableCommunityAuth: false,
    // 免费模型为官方主品牌独占功能，定制版本不启用
    enableCommunityFreeModels: false,
    enableOnlineUpdate: false,
    enableAISphere: true,
  },
};
