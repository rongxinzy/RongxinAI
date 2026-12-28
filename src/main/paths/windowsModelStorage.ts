import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { renameSyncWithRetry, renameWithRetry } from '../libs/win32FsRetry';
import { resolveWindowsDataRoot } from './appPaths';

const MODEL_DIR = 'models';

export function windowsModelPaths(isEnterprise: boolean) {
  const data = resolveWindowsDataRoot({ isEnterprise, isPackaged: true });
  const packId = isEnterprise ? 'ZhiYuanAgentEnterprise' : 'ZhiYuanAgent';
  return { install: path.join(path.dirname(data), packId), library: path.join(data, MODEL_DIR) };
}

function directoryExists(dir: string): boolean {
  const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
  return Boolean(entry?.isDirectory() && !entry.isSymbolicLink());
}

// Never replace an existing library. Nested recovered folders are picked up by the GGUF scanner.
function moveTarget(library: string): string {
  const parent = path.dirname(library);
  fs.mkdirSync(parent, { recursive: true });
  if (!directoryExists(parent)) throw new Error('Unsafe local data directory');
  if (!fs.lstatSync(library, { throwIfNoEntry: false })) return library;
  if (!directoryExists(library)) throw new Error('Unsafe model library directory');
  return path.join(library, 'recovered-' + randomUUID());
}

type LibraryPaths = ReturnType<typeof windowsModelPaths>;

// Normal startup after an in-app update leaves the previous default library in place.
export async function moveInstalledModels({ install, library }: LibraryPaths): Promise<void> {
  const source = path.join(install, MODEL_DIR);
  if (!directoryExists(install) || !directoryExists(source)) return;
  const target = moveTarget(library);
  await renameWithRetry(source, target);
  console.log('[ModelLibrary] Moved the installed model directory to', target);
}

// Standalone Setup renames the old install to packId.<16 random chars> before launching
// the synchronous install hook and deletes that rollback directory as soon as the hook returns.
export function recoverSetupModels({ install, library }: LibraryPaths): void {
  const parent = path.dirname(install);
  const id = path.basename(install);
  for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      !entry.name.startsWith(id + '.') ||
      !/^[a-zA-Z0-9]{16}$/.test(entry.name.slice(id.length + 1))
    )
      continue;
    const rollback = path.join(parent, entry.name);
    const source = path.join(rollback, MODEL_DIR);
    if (!directoryExists(source)) continue;
    const current = path.join(rollback, 'current');
    const resources = path.join(current, 'resources');
    if (!directoryExists(current) || !directoryExists(resources)) continue;
    const manifest = path.join(resources, 'app-manifest.json');
    const stat = fs.lstatSync(manifest, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 16384) continue;
    try {
      if (JSON.parse(fs.readFileSync(manifest, 'utf8')).packId !== id) continue;
    } catch {
      continue;
    }
    const target = moveTarget(library);
    renameSyncWithRetry(source, target);
    console.log('[ModelLibrary] Recovered the previous model library during Setup:', target);
  }
}
