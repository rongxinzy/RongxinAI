import { expect, test } from '@playwright/test';

import { PreviewScenario } from '../shared/constants.mjs';
import {
  applyDeterministicRendering,
  attachConsoleGuards,
  home,
  previewSearch,
} from '../shared/harness.mjs';

test('streams a mock reply in the default scenario', async ({ page, baseURL }) => {
  const failures = [];
  attachConsoleGuards(page, failures, 'stream');
  await applyDeterministicRendering(page);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });

  const search = previewSearch({ scenario: PreviewScenario.Default, skipBoot: true });
  await home(page, baseURL ?? 'http://127.0.0.1:5176/', search);

  const input = page.getByRole('textbox').last();
  await input.click();
  await page.keyboard.type('Add a percent key');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Browser preview reply is ready')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('textbox').last()).toHaveText('', { timeout: 5_000 });

  const problem = await page.evaluate(async () => {
    const directory = await window.electron.dialog.selectDirectory();
    const files = await window.electron.dialog.selectFiles({ multiple: false });
    const box = await window.electron.dialog.showMessageBox({ message: 'Preview' });
    if (!directory.success || directory.path !== '/home/user/projects/preview')
      return 'selectDirectory';
    if (!files.success || files.paths.length !== 1) return 'selectFiles';
    if (box.response !== 0) return 'showMessageBox';
    return '';
  });
  expect(problem).toBe('');

  if (failures.length > 0) {
    throw new Error(failures.join('\n'));
  }
});
