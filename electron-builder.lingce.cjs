// Custom edition configuration for LingCe Agent (灵策智能体).
// Selecting the LingCe variant is realized purely at the config level:
// `electron-builder --config electron-builder.lingce.cjs`

const baseConfig = require('./electron-builder.json');

const config = {
  ...baseConfig,
  productName: '灵策智能体',
  executableName: '灵策智能体',
  appId: 'com.lingce.app',
  extraMetadata: {
    author: { name: '灵策' },
  },
  protocols: [],
  extraResources: baseConfig.extraResources.map(entry => {
    if (entry.to === 'app-icons/icon.ico') {
      return { from: 'build/icons-lingce/win/icon.ico', to: 'app-icons/icon.ico' };
    }
    if (entry.to === 'app-icons/icon.png') {
      return { from: 'build/icons-lingce/png/256x256.png', to: 'app-icons/icon.png' };
    }
    if (entry.from === 'resources/tray') {
      return { ...entry, from: 'resources/tray-lingce' };
    }
    return entry;
  }),
  win: {
    ...baseConfig.win,
    icon: 'build/icons-lingce/win/icon.ico',
    artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
  },
  mac: {
    ...baseConfig.mac,
    icon: 'build/icons-lingce/mac/icon.icns',
    artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
  },
  linux: {
    ...baseConfig.linux,
    icon: 'build/icons-lingce/png',
    artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
  },
  nsis: {
    ...baseConfig.nsis,
    include: 'scripts/nsis-installer-lingce.nsh',
  },
};

module.exports = config;
