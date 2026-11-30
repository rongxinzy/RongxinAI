import { constants } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { seedWindowsConsoleScripts } from './windowsConsoleScripts';

export const BASELINE_COPY_CONCURRENCY = 12;

type PythonLayout = { purelib: string; platlib: string; scripts: string; abi: string };
type BaselineRun = (
  python: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

const LAYOUT_SCRIPT = [
  'import json,sys,sysconfig',
  'paths = {key: sysconfig.get_path(key) for key in ("purelib", "platlib", "scripts")}',
  'paths["abi"] = ":".join((sys.implementation.cache_tag or "", sysconfig.get_config_var("SOABI") or "", sysconfig.get_platform()))',
  'print(json.dumps(paths))',
].join('; ');

async function layout(python: string, run: BaselineRun): Promise<PythonLayout> {
  const result = await run(python, ['-I', '-c', LAYOUT_SCRIPT]);
  if (result.exitCode !== 0)
    throw new Error(`Unable to inspect the Python baseline: ${result.stderr}`);
  const parsed: unknown = JSON.parse(result.stdout);
  if (!parsed || typeof parsed !== 'object') throw new Error('Invalid Python baseline layout.');
  const value = parsed as Record<string, unknown>;
  for (const key of ['purelib', 'platlib', 'scripts'] as const) {
    if (typeof value[key] !== 'string' || !isAbsolute(value[key]))
      throw new Error('Invalid Python baseline path.');
  }
  if (typeof value.abi !== 'string' || !value.abi) throw new Error('Invalid Python baseline ABI.');
  return value as PythonLayout;
}

function overlaps(first: string, second: string): boolean {
  const fromFirst = relative(first, second);
  const fromSecond = relative(second, first);
  const inside = (value: string) =>
    value === '' || (value !== '..' && !value.startsWith(`..${sep}`) && !isAbsolute(value));
  return inside(fromFirst) || inside(fromSecond);
}

/** Recreate Python console scripts without retaining the bundled venv's path. */
async function seedConsoleScripts(
  source: string,
  target: string,
  targetPython: string,
  run: BaselineRun,
  signal: AbortSignal,
): Promise<void> {
  if (process.platform === 'win32') {
    await seedWindowsConsoleScripts({
      sourceScripts: source,
      targetPython,
      targetScripts: target,
      run,
      signal,
    });
    return;
  }
  const quotedPython = `'${targetPython.replace(/'/g, "'\"'\"'")}'`;
  const shebang = `#!/bin/sh\n'''exec' ${quotedPython} "$0" "$@"\n' '''\n`;
  for (const entry of await readdir(source, { withFileTypes: true })) {
    signal.throwIfAborted();
    if (!entry.isFile() || /^python(?:w|\d[\d.]*)?$|^(?:de)?activate(?:[._-]|$)/i.test(entry.name))
      continue;
    const sourcePath = join(source, entry.name);
    const info = await stat(sourcePath);
    if (info.size > 1024 * 1024) continue;
    const data = await readFile(sourcePath);
    if (data.includes(0)) continue;
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      continue;
    }
    const preamble = text.match(
      /^#![^\r\n]*\bpython[\d.]*[^\r\n]*\r?\n|^#!\/bin\/sh\r?\n'''exec' [^\r\n]*\r?\n' '''\r?\n/,
    );
    if (!preamble) continue;
    signal.throwIfAborted();
    try {
      await writeFile(join(target, entry.name), shebang + text.slice(preamble[0].length), {
        flag: 'wx',
        mode: info.mode & 0o777,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

async function runBoundedPool<T>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let nextIndex = 0;
  let failed = false;
  let hasFirstError = false;
  let firstError: unknown;
  const runWorker = async () => {
    while (!failed && nextIndex < items.length) {
      try {
        signal.throwIfAborted();
        const item = items[nextIndex++];
        await worker(item);
      } catch (error) {
        failed = true;
        if (!hasFirstError) {
          hasFirstError = true;
          firstError = error;
        }
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: limit }, runWorker));
  if (hasFirstError) throw firstError;
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
}

/**
 * Bounded concurrent recursive copy that dereferences symlinks and uses
 * COPYFILE_FICLONE (CoW clone on APFS/Btrfs/ReFS, independent copy on NTFS;
 * never hard links) so large baseline site-packages trees copy quickly on Windows
 * while remaining fully isolated and cancellable.
 */
async function copyDirectoryConcurrent(
  sourceRoot: string,
  targetRoot: string,
  signal: AbortSignal,
  concurrency = BASELINE_COPY_CONCURRENCY,
): Promise<void> {
  const files: Array<{ src: string; dst: string }> = [];
  let currentLevel: Array<{
    srcDir: string;
    realDir: string;
    dstDir: string;
    ancestors: Set<string>;
  }> = [
    {
      srcDir: sourceRoot,
      realDir: sourceRoot,
      dstDir: targetRoot,
      ancestors: new Set([sourceRoot]),
    },
  ];

  while (currentLevel.length > 0) {
    signal.throwIfAborted();
    const nextLevel: typeof currentLevel = [];
    await runBoundedPool(currentLevel, concurrency, signal, async dir => {
      await mkdir(dir.dstDir, { recursive: true });
      const entries = await readdir(dir.srcDir, { withFileTypes: true });
      for (const entry of entries) {
        signal.throwIfAborted();
        const srcEntry = join(dir.srcDir, entry.name);
        const dstEntry = join(dir.dstDir, entry.name);
        if (entry.isDirectory()) {
          const nextRealDir = join(dir.realDir, entry.name);
          const nextAncestors = new Set(dir.ancestors);
          nextAncestors.add(nextRealDir);
          nextLevel.push({
            srcDir: srcEntry,
            realDir: nextRealDir,
            dstDir: dstEntry,
            ancestors: nextAncestors,
          });
        } else if (entry.isFile()) {
          files.push({ src: srcEntry, dst: dstEntry });
        } else if (entry.isSymbolicLink()) {
          const info = await stat(srcEntry);
          if (info.isDirectory()) {
            const real = await realpath(srcEntry);
            if (dir.ancestors.has(real)) {
              throw new Error(`Symlink cycle detected in Python baseline: ${srcEntry}`);
            }
            const nextAncestors = new Set(dir.ancestors);
            nextAncestors.add(real);
            nextLevel.push({
              srcDir: srcEntry,
              realDir: real,
              dstDir: dstEntry,
              ancestors: nextAncestors,
            });
          } else if (info.isFile()) {
            files.push({ src: srcEntry, dst: dstEntry });
          }
        }
      }
    });
    currentLevel = nextLevel;
  }

  await runBoundedPool(files, concurrency, signal, async file => {
    // FICLONE attempts a copy-on-write clone and falls back to ordinary copying
    // when unsupported. Both create independent files, unlike hard links.
    await copyFile(file.src, file.dst, constants.COPYFILE_FICLONE);
  });
}

/** Runs only inside the Python Runner, never on Electron's main thread. */
export async function seedPythonBaseline(options: {
  sourcePython: string;
  targetPython: string;
  run: BaselineRun;
  signal: AbortSignal;
  concurrency?: number;
}): Promise<void> {
  const {
    sourcePython,
    targetPython,
    run,
    signal,
    concurrency = BASELINE_COPY_CONCURRENCY,
  } = options;
  signal.throwIfAborted();
  const source = await layout(sourcePython, run);
  signal.throwIfAborted();
  const target = await layout(targetPython, run);
  signal.throwIfAborted();
  if (source.abi !== target.abi)
    throw new Error('The bundled Python baseline does not match the workspace interpreter ABI.');
  const copies = new Set<string>();
  for (const key of ['purelib', 'platlib'] as const) {
    signal.throwIfAborted();
    await mkdir(target[key], { recursive: true });
    const sourcePath = await realpath(source[key]);
    const targetPath = await realpath(target[key]);
    if (overlaps(sourcePath, targetPath))
      throw new Error('Python baseline and workspace package directories must be independent.');
    const copyKey = `${sourcePath}\0${targetPath}`;
    if (copies.has(copyKey)) continue;
    copies.add(copyKey);
    await copyDirectoryConcurrent(sourcePath, targetPath, signal, concurrency);
  }
  signal.throwIfAborted();
  await seedConsoleScripts(source.scripts, target.scripts, targetPython, run, signal);
  signal.throwIfAborted();
}
