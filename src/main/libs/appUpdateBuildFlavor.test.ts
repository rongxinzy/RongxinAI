import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { InferenceEdition } from '../../shared/inferenceEdition';
import { listRequiredReleaseTargets } from '../../../scripts/release/inference-edition-targets.mjs';

const packaged = vi.hoisted(() => ({ root: '' }));
vi.mock('electron', () => ({
  app: { getAppPath: () => packaged.root, isPackaged: true },
}));
import { isDesyncAutoUpdateEnabled, resolveBuildVariant } from './appUpdateBuildFlavor';

const originalPlatform = process.platform;
afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform });
  vi.unstubAllEnvs();
  if (packaged.root) fs.rmSync(packaged.root, { recursive: true, force: true });
  packaged.root = '';
});

test.each(listRequiredReleaseTargets())('matches the published target %s', target => {
  const [platform, , variant] = target.split(':');
  Object.defineProperty(process, 'platform', { configurable: true, value: platform });
  packaged.root = fs.mkdtempSync(path.join(os.tmpdir(), 'update-flavor-'));
  fs.writeFileSync(
    path.join(packaged.root, 'package.json'),
    JSON.stringify({ zhiyuanUpdateVariant: variant, zhiyuanMacAutoUpdateEnabled: true }),
  );
  expect(resolveBuildVariant()).toBe(variant);
  expect(isDesyncAutoUpdateEnabled(platform)).toBe(true);
});

test('keeps unsigned macOS builds on manual updates and disables Linux auto-updates', () => {
  packaged.root = fs.mkdtempSync(path.join(os.tmpdir(), 'update-flavor-'));
  fs.writeFileSync(
    path.join(packaged.root, 'package.json'),
    JSON.stringify({
      zhiyuanUpdateVariant: InferenceEdition.Lite,
    }),
  );
  expect(isDesyncAutoUpdateEnabled('darwin')).toBe(false);
  expect(isDesyncAutoUpdateEnabled('linux')).toBe(false);
});

test.each(['darwin', 'win32'] as const)(
  'falls back to lite when package.json omits update variant on %s',
  platform => {
    Object.defineProperty(process, 'platform', { configurable: true, value: platform });
    packaged.root = fs.mkdtempSync(path.join(os.tmpdir(), 'update-flavor-'));
    fs.writeFileSync(path.join(packaged.root, 'package.json'), JSON.stringify({}));
    expect(resolveBuildVariant()).toBe(InferenceEdition.Lite);
  },
);
