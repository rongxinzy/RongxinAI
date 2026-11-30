// Custom edition configuration for LingCe Agent (灵策智能体).
// Selecting the LingCe variant is realized purely at the config level:
// `electron-builder --config electron-builder.lingce.cjs`

const baseConfig = require('./electron-builder.json');

const config = {
  ...baseConfig,
  productName: '灵策智能体',
  executableName: '灵策智能体',
  appId: 'com.lingce.app',
  // extraMetadata.name gives this build its own sanitizedName, which drives
  // both the default install directory (Programs\lingce-agent instead of
  // falling back to the shared zhiyuan-agent) and the packaged runtime
  // edition resolution in src/shared/branding (app.getName() contains
  // "lingce"). Same mechanism as electron-builder.enterprise.cjs.
  extraMetadata: {
    name: 'lingce-agent',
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
