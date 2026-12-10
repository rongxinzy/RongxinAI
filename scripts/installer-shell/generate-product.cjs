'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { resolveWindowsProduct } = require('../packaging/windows-product.cjs');

function productSource(product) {
  const fields = {
    AppGuid: product.appGuid,
    AppExeName: product.executableName,
    DisplayName: product.productName,
    DataDirectoryName: product.dataDirectoryName,
    Publisher: product.publisher,
    ShortName: product.shortName,
    EnglishName: product.englishName,
    InstallDirectoryName: product.installDirectoryName,
  };
  return [
    '// Generated from the electron-builder product configuration. Do not edit.',
    'namespace ZhiYuan.Setup.Shell;',
    'internal static class InstallerProduct',
    '{',
    ...Object.entries(fields).map(
      ([key, value]) => `    public const string ${key} = ${JSON.stringify(value)};`,
    ),
    '}',
    '',
  ].join('\n');
}

function productHtmlSource(product, source) {
  if (product.editionId !== 'lingce') return source;
  return source
    .replaceAll('Programs\\ZhiYuan Agent', `Programs\\${product.installDirectoryName}`)
    .replaceAll('知远智能体', product.productName)
    .replaceAll('ZhiYuan Agent', product.englishName)
    .replaceAll('ZhiYuan', 'LingCe')
    .replaceAll('知远', product.shortName);
}

function writeProductAssets(root, product, outputDir) {
  fs.mkdirSync(outputDir, { recursive: true });
  const preview = path.join(root, 'scripts', 'installer-shell', 'preview', 'index.html');
  fs.writeFileSync(
    path.join(outputDir, 'index.html'),
    productHtmlSource(product, fs.readFileSync(preview, 'utf8')),
  );
  fs.copyFileSync(path.join(root, product.wordmarkPath), path.join(outputDir, 'wordmark.png'));
  fs.copyFileSync(path.join(root, product.iconPath), path.join(outputDir, 'icon.png'));
}

if (require.main === module) {
  const [output, assetsOutputDir] = process.argv.slice(2);
  if (!output) throw new Error('Generated C# source output is required');
  const root = path.resolve(__dirname, '../..');
  const product = resolveWindowsProduct(root);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, productSource(product));
  if (assetsOutputDir) writeProductAssets(root, product, assetsOutputDir);
}

module.exports = { productSource, productHtmlSource, writeProductAssets };
