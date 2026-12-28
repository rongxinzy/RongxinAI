import type { ProductBrandingConfig } from './types';

const productName = '秦曜政务智能体';
const englishName = 'Qinyao Government Services Agent';

export const zhiyuanBranding: ProductBrandingConfig = {
  editionId: 'zhiyuan',
  productName,
  shortName: '秦曜',
  englishName,
  appId: 'zhiyuan',
  appUserModelId: 'com.zhiyuanagent.app',
  dataDirName: 'ZhiYuanAgent',
  dbFileName: 'zhiyuan.sqlite',
  defaultTheme: 'zenith-light',
  promptIdentity: {
    chinese: `我是${productName}。`,
    english: `I am ${englishName}.`,
    instructions:
      'Use the official product name when asked about your identity. ' +
      'Discuss the upstream open-source project only when asked about the product’s origin or affiliation.',
  },
  features: {
    enableCommunityAuth: true,
    enableOnlineUpdate: false,
    enableAISphere: false,
  },
};
