import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { moveInstalledModels, recoverSetupModels } from './windowsModelStorage';

let root: string;
let install: string;
let library: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'zy-model-library-'));
  install = path.join(root, 'ZhiYuanAgent');
  library = path.join(root, 'ZhiYuanAgentData', 'models');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function oldInstall(directory: string, id = 'ZhiYuanAgent') {
  const resources = path.join(directory, 'current', 'resources');
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(resources, 'app-manifest.json'), JSON.stringify({ packId: id }));
  const models = path.join(directory, 'models', 'imported', 'local');
  fs.mkdirSync(models, { recursive: true });
  fs.writeFileSync(path.join(models, 'weights.gguf'), 'old');
  return models;
}

test('an in-app update moves the library once, preserving files across install deletion', async () => {
  oldInstall(install);
  await moveInstalledModels({ install, library });
  await moveInstalledModels({ install, library });
  fs.rmSync(install, { recursive: true });
  expect(fs.readFileSync(path.join(library, 'imported', 'local', 'weights.gguf'), 'utf8')).toBe(
    'old',
  );
});

test('the Setup hook preserves both libraries before rollback cleanup', () => {
  const backup = install + '.h44dspUgKeNQrlvo';
  oldInstall(backup);
  fs.mkdirSync(library, { recursive: true });
  fs.writeFileSync(path.join(library, 'weights.gguf'), 'new');
  recoverSetupModels({ install, library });
  fs.rmSync(backup, { recursive: true });
  expect(fs.readFileSync(path.join(library, 'weights.gguf'), 'utf8')).toBe('new');
  const recovered = fs.readdirSync(library).find(entry => entry.startsWith('recovered-'))!;
  expect(
    fs.readFileSync(path.join(library, recovered, 'imported', 'local', 'weights.gguf'), 'utf8'),
  ).toBe('old');
});

test('leaves unrelated directories and other editions alone', () => {
  const other = oldInstall(install + '.gSaZ8p6WM7tVNomn', 'ZhiYuanAgentEnterprise');
  const unrelated = oldInstall(install + '.backup');
  recoverSetupModels({ install, library });
  expect(fs.existsSync(other)).toBe(true);
  expect(fs.existsSync(unrelated)).toBe(true);
  expect(fs.existsSync(library)).toBe(false);
});
