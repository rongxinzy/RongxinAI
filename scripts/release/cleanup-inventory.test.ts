import fs from 'node:fs';
import yaml from 'js-yaml';
import { expect, test } from 'vitest';

const workflow = yaml.load(
  fs.readFileSync('.github/workflows/online-update-cleanup.yml', 'utf8'),
) as {
  jobs: {
    cleanup: { steps: Array<{ name?: string; uses?: string; run?: string }> };
    'github-artifacts': { steps: Array<{ name?: string; run?: string }> };
  };
};

test('online-update-cleanup uses Velopack R2 pruning without legacy desync steps', () => {
  const steps = workflow.jobs.cleanup.steps;
  const joined = steps.map(step => `${step.uses ?? ''}\n${step.run ?? ''}`).join('\n');
  expect(joined).toContain('packaging:publish -- cleanup');
  expect(joined).toContain('--keep-releases 5');
  expect(joined).toContain('--grace-days 7');
  expect(joined).not.toContain('prepare-updater-runtime');
  expect(joined).not.toContain('desync');
  expect(joined).toContain('plan-xiaoruan-cleanup.mjs');
  expect(workflow.jobs['github-artifacts'].steps.some(s => s.run?.includes('actions/artifacts'))).toBe(
    true,
  );
});
