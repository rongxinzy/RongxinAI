import crypto from 'crypto';
import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import { readBoundedFile } from './boundedFileRead';
import { ToolchainKind } from '../toolchains/constants';
import { getReadyManagedToolchainDirSync } from '../toolchains/toolchainManager';

const RUNTIME_DIR_NAME = 'skill-python';
const SHARED_ENVIRONMENT_NAME = 'shared';
const LAYERS_DIRECTORY_NAME = 'layers';
const SKILLS_DIRECTORY_NAME = 'skills';
const MAX_SKILL_METADATA_BYTES = 64 * 1024;

function resolveBundledCandidates(): string[] {
  if (app.isPackaged) {
    const candidates: string[] = [];
    if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
      candidates.push(path.join(process.resourcesPath, RUNTIME_DIR_NAME));
    }
    try {
      candidates.push(path.join(app.getAppPath(), RUNTIME_DIR_NAME));
    } catch {
      // Some Node-only test harnesses mark Electron as packaged without an app path.
    }
    const projectRoot = path.resolve(__dirname, '..', '..', '..');
    candidates.push(path.join(projectRoot, 'resources', RUNTIME_DIR_NAME));
    return candidates;
  }

  const projectRoot = path.resolve(__dirname, '..', '..', '..');
  return [
    path.join(projectRoot, 'resources', RUNTIME_DIR_NAME),
    path.join(process.cwd(), 'resources', RUNTIME_DIR_NAME),
    path.join(app.getAppPath(), 'resources', RUNTIME_DIR_NAME),
  ];
}

function findPythonExecutable(environmentRoot: string): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(environmentRoot, 'Scripts', 'python.exe'),
          path.join(environmentRoot, 'python.exe'),
        ]
      : [path.join(environmentRoot, 'bin', 'python3'), path.join(environmentRoot, 'bin', 'python')];
  return candidates.find(candidate => fs.existsSync(candidate)) || null;
}

async function readManifest(environmentRoot: string): Promise<Record<string, unknown> | null> {
  try {
    const bytes = await readBoundedFile(
      path.join(environmentRoot, 'runtime.json'),
      MAX_SKILL_METADATA_BYTES,
    );
    const parsed: unknown = JSON.parse(bytes.toString('utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function candidateRoots(): string[] {
  const managedRoot = getReadyManagedToolchainDirSync(ToolchainKind.SkillPython);
  const userRoot = path.join(app.getPath('userData'), 'runtimes', RUNTIME_DIR_NAME);
  return [managedRoot, userRoot, ...resolveBundledCandidates()].filter(
    (candidate, index, candidates): candidate is string =>
      Boolean(candidate) && candidates.indexOf(candidate) === index && fs.existsSync(candidate),
  );
}

/**
 * Resolve a prebuilt Skill environment only when its requirements manifest
 * matches the active Skill copy. This prevents a stale user Skill update from
 * silently using incompatible packaged dependencies.
 */
export async function findSkillPythonExecutable(
  skillId: string,
  requirementsPath: string,
): Promise<string | null> {
  const requirements = await readBoundedFile(requirementsPath, MAX_SKILL_METADATA_BYTES).catch(
    (): null => null,
  );
  if (!requirements) return null;
  const digest = await crypto.webcrypto.subtle.digest('SHA-256', Uint8Array.from(requirements));
  const expectedHash = Buffer.from(digest).toString('hex');

  for (const root of candidateRoots()) {
    const skillRoot = path.join(root, SKILLS_DIRECTORY_NAME, skillId);
    const manifest = await readManifest(skillRoot);
    if (manifest?.requirementsSha256 !== expectedHash || manifest?.skillId !== skillId) continue;
    // Version 3 packages one uv-managed dependency layer instead of a full
    // venv per Skill. The per-Skill manifest above remains the compatibility
    // gate, so an updated Skill cannot silently run against stale packages.
    const executable = findPythonExecutable(
      path.join(root, LAYERS_DIRECTORY_NAME, SHARED_ENVIRONMENT_NAME),
    );
    if (executable) return executable;
  }
  return null;
}

/**
 * Resolve the shared dependency layer's Python executable without per-Skill
 * manifest gating. Used to put the managed environment (pandas, numpy, ...)
 * on the agent's shell PATH for ad-hoc scripts. Skill script execution still
 * goes through the workspace Python Runner and its compatibility gate.
 */
export function findSharedSkillPythonExecutable(): string | null {
  for (const root of candidateRoots()) {
    const executable = findPythonExecutable(
      path.join(root, LAYERS_DIRECTORY_NAME, SHARED_ENVIRONMENT_NAME),
    );
    if (executable) return executable;
  }
  return null;
}

/**
 * Create the Windows python3.exe alias inside the user-owned shared layer.
 *
 * uv venvs on Windows expose only Scripts/python.exe, while the bare base
 * runtime ships python.exe + python3.exe. Without an alias, `python3` on the
 * agent shell PATH resolves past the shared layer to the base interpreter,
 * which lacks the preinstalled Skill dependencies. The alias sits next to
 * python.exe, so venv home discovery behaves identically. Read-only resource
 * roots are never touched — packaged layers ship the alias from the build.
 */
export function ensureSharedSkillWindowsPython3Alias(
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== 'win32') return;
  try {
    const scriptsDir = path.join(
      app.getPath('userData'),
      'runtimes',
      RUNTIME_DIR_NAME,
      LAYERS_DIRECTORY_NAME,
      SHARED_ENVIRONMENT_NAME,
      'Scripts',
    );
    const pythonExe = path.join(scriptsDir, 'python.exe');
    const python3Exe = path.join(scriptsDir, 'python3.exe');
    if (!fs.existsSync(pythonExe) || fs.existsSync(python3Exe)) return;
    fs.copyFileSync(pythonExe, python3Exe);
    console.log('[skill-python-runtime] created python3.exe alias in the shared layer');
  } catch (error) {
    console.warn('[skill-python-runtime] could not create the python3.exe alias:', error);
  }
}
