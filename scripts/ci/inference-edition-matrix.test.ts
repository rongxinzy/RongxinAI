import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load } from 'js-yaml';
import { expect, test } from 'vitest';
import { listReleaseCandidateBundles } from '../release/release-candidate-layout.mjs';

type Step = {
  name?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: { name?: string };
};
type MatrixLeg = {
  platform: string;
  target: string;
  runner: string;
  inference_edition: string;
  velopack_base: string;
};
const workflow = load(readFileSync('.github/workflows/build-inference-editions.yml', 'utf8')) as {
  on: { workflow_call: { inputs: Record<string, { default?: string }> } };
  jobs: Record<string, { steps: Step[] }>;
};

function plan(overrides: Record<string, string> = {}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'inference-matrix-'));
  const output = path.join(directory, 'output');
  try {
    const result = spawnSync('bash', ['-e', '-c', workflow.jobs['plan-matrix'].steps[0].run!], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BUILD_WINDOWS: 'true',
        BUILD_MACOS: 'true',
        MODE: 'verify',
        WINDOWS_RELEASE_STAGED: 'false',
        ...overrides,
        GITHUB_OUTPUT: output,
      },
    });
    const legs: MatrixLeg[] =
      result.status === 0
        ? JSON.parse(readFileSync(output, 'utf8').trim().slice('matrix='.length)).include
        : [];
    return { ...result, legs };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test.each(['verify', 'release'])(
  '%s builds exactly the supported Velopack release candidate editions',
  mode => {
    const result = plan({ MODE: mode });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.legs.map(leg => leg.target).sort()).toEqual(
      listReleaseCandidateBundles()
        .map(bundle => bundle.bundleId)
        .sort(),
    );
    expect(
      result.legs.filter(leg => leg.platform === 'windows').map(leg => leg.inference_edition),
    ).toEqual(['lite', 'cuda']);
    expect(result.legs.find(leg => leg.target === 'win32-x64-cuda')?.runner).toBe('windows-2022');
    expect(
      result.legs
        .filter(leg => leg.platform === 'macos')
        .map(leg => leg.target)
        .sort(),
    ).toEqual(['darwin-arm64-lite', 'darwin-x64-lite']);
  },
);

test('staged Windows release leaves both macOS architectures', () => {
  const result = plan({ MODE: 'release', WINDOWS_RELEASE_STAGED: 'true' });
  expect(result.status).toBe(0);
  expect(result.legs.map(leg => leg.target).sort()).toEqual([
    'darwin-arm64-lite',
    'darwin-x64-lite',
  ]);
});

test('build-inference-packages uses Velopack builders for macOS and Windows without Linux deadwood', () => {
  const action = load(
    readFileSync('.github/actions/build-inference-packages/action.yml', 'utf8'),
  ) as {
    runs: { steps: Step[] };
  };
  const steps = action.runs.steps;
  expect(steps.some(step => step.run?.includes('prepare:inference-edition-runtime'))).toBe(false);
  expect(steps.some(step => step.name === 'Build Linux packages')).toBe(false);
  expect(steps.some(step => step.name === 'Build Windows release (cpu)')).toBe(false);
  const macBuild = steps.find(step => step.name === 'Build macOS packages');
  expect(macBuild?.run).toContain('node scripts/build-macos.cjs');
  expect(macBuild?.env?.ZHIYUAN_UPDATE_VARIANT).toBe('${{ inputs.inference-edition }}');
});

test('signed macOS verification finds apps in portable archives and nested nupkg payloads', () => {
  const source = readFileSync('.github/workflows/build-inference-editions.yml', 'utf8');
  expect(source).toContain("-name '*-Portable.zip'");
  expect(source).toContain("-name '*-full.nupkg'");
  expect(source).toContain('find "$extract_dir" -type d -name');
  expect(source).not.toContain('find "$extract_dir" -maxdepth 4');
});
