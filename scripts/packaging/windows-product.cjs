'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// The extension overlay and the shared installer read the same product identity.
const enterpriseProduct = {
  productName: '知远企业版',
  executableName: '知远企业版',
  appId: 'com.zhiyuanagent.enterprise',
  packageName: 'zhiyuan-agent-enterprise',
};

const lingceProduct = {
  productName: '灵策智能体',
  executableName: '灵策智能体',
  appId: 'com.lingce.app',
  packageName: 'lingce-agent',
};

function resolveWindowsProduct(
  root,
  enterprise = process.env.ZHIYUAN_ENTERPRISE_BUILD === '1',
  edition = process.env.APP_EDITION,
) {
  const base = JSON.parse(fs.readFileSync(path.join(root, 'electron-builder.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lingce = !enterprise && edition === 'lingce';
  const overlay = enterprise ? enterpriseProduct : lingce ? lingceProduct : {};
  const config = { ...base, ...overlay };
  if (config.nsis.artifactName !== '${productName}-Setup-${version}.${ext}') {
    throw new Error('Unexpected Windows NSIS artifact configuration');
  }
  // RFC 9562 UUIDv5, using electron-builder's NSIS namespace. Keep the shell's
  // registry keys identical to the updater without another build dependency.
  const guidBytes = createHash('sha1')
    .update(Buffer.from('50e065bc313411e69bab38c9862bdaf3', 'hex'))
    .update(config.appId, 'utf8')
    .digest()
    .subarray(0, 16);
  guidBytes[6] = (guidBytes[6] & 0x0f) | 0x50;
  guidBytes[8] = (guidBytes[8] & 0x3f) | 0x80;
  const hex = guidBytes.toString('hex');
  const appGuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return {
    editionId: lingce ? 'lingce' : enterprise ? 'enterprise' : 'community',
    appId: config.appId,
    appGuid,
    productName: config.productName,
    executableName: `${config.executableName}.exe`,
    installDirectoryName: config.packageName || base.extraMetadata?.name || pkg.name,
    dataDirectoryName: lingce ? 'LingCeAgent' : 'ZhiYuanAgent',
    publisher: lingce ? '灵策' : '知远智能体 (ZhiYuan Agent)',
    shortName: lingce ? '灵策' : '知远',
    englishName: lingce ? 'LingCe Agent' : 'ZhiYuan Agent',
    wordmarkPath: lingce
      ? 'public/lingce-logo-light-1600.png'
      : 'public/zhiyuan-logo-light-1600.png',
    iconPath: lingce ? 'build/icons-lingce/png/256x256.png' : 'build/icons/png/256x256.png',
    version: pkg.version,
    setupFileName: `${lingce ? 'LingCeAgent' : 'ZhiYuanAgent'}-Setup-${pkg.version}.exe`,
    updaterFileName: `${config.productName}-Setup-${pkg.version}.exe`,
    sourceFileName: `${config.productName}-Setup-${pkg.version}.__uninstaller.exe`,
    installedFileName: `Uninstall ${config.productName}.exe`,
  };
}

if (require.main === module) {
  // PowerShell 5 decodes native stdout with the system code page. Keep the
  // transport ASCII so product names survive every runner's locale.
  process.stdout.write(
    JSON.stringify(resolveWindowsProduct(path.resolve(__dirname, '../..'))).replace(
      /[^\x00-\x7f]/g,
      character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
    ),
  );
}

module.exports = { enterpriseProduct, lingceProduct, resolveWindowsProduct };
