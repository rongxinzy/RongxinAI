import { expect, test } from '@playwright/test';
import { createServer } from 'vite';
import { createContentSecurityPolicy } from '../../../src/main/contentSecurityPolicy.ts';
import { attachConsoleGuards } from '../shared/harness.mjs';

let html;

test.beforeAll(async () => {
  const vite = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { loadCasePreview } = await vite.ssrLoadModule(
      '/src/renderer/components/quick-actions/casePreviewSources.ts',
    );
    html = await loadCasePreview('pptx-work-report');
  } finally {
    await vite.close();
  }
});

for (const { width, height } of [
  { width: 640, height: 380 },
  { width: 1200, height: 700 },
]) {
  test(`Q3 slide navigation works under the production policy at ${width}×${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });

    // Match CaseDetailDialog's srcdoc sandbox and the packaged window's response header.
    const failures = [];
    attachConsoleGuards(page, failures, 'Q3 preview');
    const url = 'http://127.0.0.1/quick-case-policy-check';
    await page.route(url, route =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers: { 'Content-Security-Policy': createContentSecurityPolicy({ isDev: false }) },
        body: '<!doctype html><style>body{margin:0}iframe{display:block;border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>',
      }),
    );
    await page.goto(url);
    expect(html).toBeTruthy();
    await page.locator('iframe').evaluate((iframe, content) => {
      iframe.srcdoc = content;
    }, html);

    const preview = page.frameLocator('iframe');
    const next = preview.getByRole('link', { name: /下一页/ });
    await next.press('Enter');
    await expect(preview.locator('#slide-2:target > .tag')).toBeInViewport();
    for (let slide = 3; slide <= 6; slide += 1) {
      await next.click();
      await expect(preview.locator(`#slide-${slide}:target > .tag`)).toBeInViewport();
    }
    await expect(next).toHaveCount(0);
    await preview.getByRole('link', { name: /回到封面/ }).click();
    await expect(preview.locator('#slide-1:target')).toBeInViewport();
    await expect.poll(() => preview.locator('html').evaluate(() => scrollY)).toBe(0);
    await expect(next).toBeVisible();
    await expect(page).toHaveURL(url);
    expect(failures).toEqual([]);
  });
}
