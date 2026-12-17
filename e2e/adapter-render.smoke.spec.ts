import { expect, test } from '@playwright/test';
import { PAINTED_PAGE } from './painted-page.ts';

const ADAPTERS = [
  { name: 'React', key: 'reactPort', port: 5273 },
  { name: 'Vue', key: 'vuePort', port: 5274 },
] as const;

for (const adapter of ADAPTERS) {
  test(`${adapter.name} demo opens and renders the composed editor`, async ({ page }) => {
    const runtimeErrors: string[] = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') runtimeErrors.push(message.text());
    });

    const port = test.info().config.metadata[adapter.key] ?? adapter.port;
    await page.goto(`http://localhost:${port}/`);

    await expect(page.getByTestId('composed-mount')).toBeVisible();
    await expect(page.locator(PAINTED_PAGE).first()).toBeVisible();
    await expect(page.locator(PAINTED_PAGE)).toHaveCount(30);
    await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('sample');

    const link = page.getByRole('button', { name: /^Insert link/ });
    await expect(link).toBeEnabled();
    await link.click();
    await expect(page.getByRole('textbox', { name: 'URL', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('menuitem', { name: 'File' }).click();
    await expect(page.getByRole('menu', { name: 'File' })).toBeVisible();
    expect(runtimeErrors).toEqual([]);
  });
}
