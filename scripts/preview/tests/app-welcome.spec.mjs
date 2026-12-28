import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { attachConsoleGuards } from '../shared/harness.mjs';

/** Hold a real bootstrap dependency in the mock, without adding a production preview switch. */
async function holdBootstrap(page, theme, language) {
  await page.addInitScript(
    ({ theme, language }) => {
      let api;
      const ready = new Promise(resolve => {
        window.releaseWelcome = resolve;
      });
      Object.defineProperty(window, 'electron', {
        configurable: true,
        get: () => api,
        set(value) {
          value.appInfo.getSystemLocale = async () => (language === 'zh' ? 'zh-CN' : 'en-US');
          const get = value.store.get;
          value.store.get = async key => {
            const stored = await get(key);
            return key === 'app_config'
              ? { ...stored, theme, language, language_initialized: true }
              : stored;
          };
          const catalog = value.magpie.catalog;
          value.magpie.catalog = async () => {
            await ready;
            return catalog();
          };
          api = value;
        },
      });
    },
    { theme, language },
  );
}

for (const theme of ['light', 'dark']) {
  test(`shows the research institute brand in ${theme} until the workbench is ready`, async ({
    page,
  }, testInfo) => {
    const failures = [];
    attachConsoleGuards(page, failures, 'welcome');
    await page.emulateMedia({ colorScheme: theme });
    await holdBootstrap(page, theme, 'zh');
    await page.goto('/?previewScenario=empty');
    const screen = page.getByTestId('app-welcome');
    await expect(screen.getByRole('heading')).toHaveText('秦曜政务智能体');
    await expect(screen.getByText('陕西科控技术产业研究院')).toBeVisible();
    await expect(screen.getByRole('status')).toHaveText('正在准备工作台…');
    await expect(screen).toHaveCSS('transition-duration', '0.25s');
    const art = screen.locator('img');
    await expect(art).toHaveAttribute('alt', '');
    await expect.poll(() => art.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(screen.getByRole('heading')).toHaveCSS('font-size', '24px');
    await expect(art).toHaveCSS('opacity', '1');
    expect((await new AxeBuilder({ page }).analyze()).violations.map(item => item.id)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`welcome-${theme}.png`) });
    await page.setViewportSize({ width: 448, height: 560 });
    expect(
      await screen.evaluate(
        el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`welcome-${theme}-narrow.png`) });
    for (const [width, height] of [
      [1280, 800],
      [1440, 900],
      [1024, 768],
      [940, 700],
      [760, 700],
    ]) {
      await page.setViewportSize({ width, height });
      expect(
        await screen.evaluate(
          el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth,
        ),
      ).toBe(true);
    }
    await art.evaluate(img => (img.dataset.welcomeIdentity = 'preserved'));
    await page.evaluate(
      async next => {
        const source = new URL('/src/renderer/services/theme.ts', location.origin).href;
        const { themeService } = await import(source);
        themeService.setTheme(next);
      },
      theme === 'dark' ? 'light' : 'dark',
    );
    await expect
      .poll(() => screen.evaluate(el => getComputedStyle(el).backgroundColor))
      .toBe(theme === 'dark' ? 'rgb(255, 255, 255)' : 'rgb(7, 7, 8)');
    await expect(art).toHaveAttribute('data-welcome-identity', 'preserved');
    await page.evaluate(() => window.releaseWelcome());
    await expect(screen).toBeHidden();
    await expect(page.getByRole('button', { name: '新建任务', exact: true })).toBeVisible();
    expect(failures).toEqual([]);
  });
}

test('reduced motion disables the entrance and a missing image cannot block the workbench', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await holdBootstrap(page, 'dark', 'en');
  await page.goto('/?previewScenario=empty');
  const screen = page.getByTestId('app-welcome');
  await expect(screen.getByRole('heading')).toHaveText('Qinyao Government Services Agent');
  const art = screen.locator('img');
  await expect(art).toHaveCSS('animation-name', 'none');
  expect(
    await screen.evaluate(el => parseFloat(getComputedStyle(el).transitionDuration)),
  ).toBeLessThanOrEqual(0.00001);
  await page.route('**/missing-welcome-mark.png', route => route.abort());
  await art.evaluate(img => (img.src = '/missing-welcome-mark.png'));
  await expect(art).toHaveCount(0);
  await page.evaluate(() => window.releaseWelcome());
  await expect(screen).toBeHidden();
  await expect(page.getByRole('button', { name: 'New Task', exact: true })).toBeVisible();
});
