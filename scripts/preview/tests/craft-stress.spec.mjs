import path from 'node:path';
import { expect, test } from '@playwright/test';
import { attachConsoleGuards, home, previewSearch } from '../shared/harness.mjs';

const VIEWPORTS = [
  [1280, 800],
  [1280, 672],
];

const THEMES = ['light', 'dark'];
const SCREENSHOT_DIR = process.env.CRAFT_STRESS_SCREENSHOT_DIR;

async function setTheme(page, theme) {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate(async nextTheme => {
    const { themeService } = await import(
      new URL('/src/renderer/services/theme.ts', window.location.href).href
    );
    themeService.setTheme(nextTheme);
  }, theme);
  await expect
    .poll(() => page.locator('html').evaluate(root => root.classList.contains('dark')))
    .toBe(theme === 'dark');
}

async function assertNoHorizontalOverflow(page) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
}

async function assertPermissionButtonNotTruncated(page) {
  const permissionBtn = page
    .getByRole('button', { name: /^(Auto|Allow all|自动|全部允许)$/ })
    .first();
  await expect(permissionBtn).toBeVisible();
  const metrics = await permissionBtn.evaluate(button => {
    const label = button.querySelector('span.truncate');
    return {
      buttonScrollWidth: button.scrollWidth,
      buttonClientWidth: button.clientWidth,
      labelText: label?.textContent?.trim() ?? '',
      labelScrollWidth: label ? Math.ceil(label.scrollWidth) : 0,
      labelClientWidth: label ? Math.ceil(label.clientWidth) : 0,
    };
  });
  expect(metrics.labelText.length).toBeGreaterThan(0);
  expect(metrics.labelScrollWidth).toBeLessThanOrEqual(metrics.labelClientWidth);
  expect(metrics.buttonScrollWidth).toBeLessThanOrEqual(metrics.buttonClientWidth);
}

for (const theme of THEMES) {
  for (const [width, height] of VIEWPORTS) {
    test(`v6.0 craft stress (${theme} ${width}x${height})`, async ({ page, baseURL }) => {
      const errors = [];
      attachConsoleGuards(page, errors, `craft-stress:${theme}:${width}x${height}`);

      await page.setViewportSize({ width, height });
      await home(page, baseURL, previewSearch());
      await setTheme(page, theme);

      // Home: zero horizontal overflow and composer permission selector not truncated at 1280x800
      await assertNoHorizontalOverflow(page);
      if (width === 1280 && height === 800) {
        await assertPermissionButtonNotTruncated(page);
      }

      // Home: Quiet Winter snow toggle renders cleanly and toggles without errors
      const snowToggle = page.locator('.theme-home-snow-toggle');
      await expect(snowToggle).toBeVisible();
      await expect(snowToggle).toHaveCSS('border-radius', '10px');

      const initialLabel = (await snowToggle.innerText()).trim();
      await snowToggle.click();
      await expect.poll(async () => (await snowToggle.innerText()).trim()).not.toBe(initialLabel);
      await snowToggle.click();
      await expect.poll(async () => (await snowToggle.innerText()).trim()).toBe(initialLabel);

      if (SCREENSHOT_DIR && width === 1280 && height === 800) {
        await page.waitForTimeout(200);
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `craft-home-${theme}-${width}x${height}.png`),
          fullPage: false,
        });
      }

      // Active conversation: open a seeded session from the sidebar
      await page.getByText('Build a React calculator app', { exact: true }).first().click();
      const conversationTab = page.getByRole('tab', { name: 'Conversation', exact: true });
      const traceTab = page.getByRole('tab', { name: 'Trace', exact: true });
      await expect(conversationTab).toBeVisible();
      await expect(traceTab).toBeVisible();
      await page.locator('[data-turn-id]').first().waitFor();

      // Single-bar session header: PageHeader holds Conversation | Trace without a second tab row
      const header = page.locator('header').first();
      await expect(header).toBeVisible();
      const headerMetrics = await header.evaluate(el => ({
        childRowCount: el.children.length,
        height: Math.round(el.getBoundingClientRect().height),
        top: el.getBoundingClientRect().top,
        bottom: el.getBoundingClientRect().bottom,
      }));
      expect(headerMetrics.childRowCount).toBe(1);
      expect(headerMetrics.height).toBeLessThanOrEqual(52);

      const convBox = await conversationTab.boundingBox();
      const traceBox = await traceTab.boundingBox();
      expect(convBox).not.toBeNull();
      expect(traceBox).not.toBeNull();
      expect(convBox.y).toBeGreaterThanOrEqual(headerMetrics.top);
      expect(convBox.y + convBox.height).toBeLessThanOrEqual(headerMetrics.bottom + 1);
      expect(traceBox.y).toBeGreaterThanOrEqual(headerMetrics.top);
      expect(traceBox.y + traceBox.height).toBeLessThanOrEqual(headerMetrics.bottom + 1);

      // Active conversation: zero horizontal overflow & permission button untruncated at 1280x800
      await assertNoHorizontalOverflow(page);
      if (width === 1280 && height === 800) {
        await assertPermissionButtonNotTruncated(page);
      }

      if (SCREENSHOT_DIR && width === 1280 && height === 800) {
        await page.waitForTimeout(200);
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `craft-session-${theme}-${width}x${height}.png`),
          fullPage: false,
        });
      }

      // Switch to Trace and back to Conversation without errors
      await traceTab.click();
      await expect(traceTab).toHaveAttribute('aria-selected', 'true');
      await assertNoHorizontalOverflow(page);
      await conversationTab.click();
      await expect(conversationTab).toHaveAttribute('aria-selected', 'true');

      expect(errors).toEqual([]);
    });
  }
}
