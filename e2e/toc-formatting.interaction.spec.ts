import { expect, test, type Page } from '@playwright/test';

import { PAINTED_PAGE } from './painted-page.ts';

const rows = '.docx-generated-region[data-paragraph-id]';
const update = '.docx-toc-tab__refresh';
const customize = '.docx-toc-tab__customize';

async function geometry(page: Page) {
  return page.locator(rows).evaluateAll((elements) =>
    elements.slice(0, 14).map((element) => {
      const row = element.getBoundingClientRect();
      const sheet = element.closest('.docx-page')!.getBoundingClientRect();
      const leader = element.querySelector('.docx-tab-leader')!.getBoundingClientRect();
      return [
        element.textContent,
        row.height,
        row.left - sheet.left,
        row.top - sheet.top,
        leader.right - sheet.left,
      ];
    })
  );
}

for (const adapter of ['React', 'Vue'] as const) {
  test(`${adapter} keeps the sample TOC geometry and applies changes only to the selected level`, async ({
    page,
  }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const port = info.project.metadata[adapter === 'React' ? 'reactPort' : 'vuePort'];
    await page.goto(`http://localhost:${port}/`);
    const first = page.locator(rows).first();
    await expect(page.getByTestId('composed-mount')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(PAINTED_PAGE)).toHaveCount(30);
    await first.locator('.docx-line').click({ position: { x: 12, y: 8 } });
    const tab = page.locator('.docx-content-control-chrome[data-active]:not([data-toc-continued])');
    const button = tab.locator(update);
    await expect(button).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift+Tab');
    await expect(tab.locator(customize)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.docx-toc-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.docx-toc-dialog')).toHaveCount(0);
    const initial = await geometry(page);
    expect(initial).toHaveLength(14);
    for (const mode of ['pageNumbers', 'entire', 'entire']) {
      await button.click();
      const item = page.locator(`[data-toc-update="${mode}"]`);
      await expect(item).toBeVisible();
      await item.click();
      await expect(button).toBeVisible();
      await expect.poll(() => geometry(page)).toEqual(initial);
    }
    const dialog = page.getByRole('dialog', { name: 'Customize table of contents' });
    await tab.locator(customize).click();
    await dialog.locator('[name=alignment]').selectOption('left');
    await expect(dialog.locator('[name=position]')).toHaveValue('435');
    await dialog.locator('[name=alignment]').selectOption('right');
    await expect(dialog.locator('[name=position]')).toHaveValue('468');
    await dialog.locator('[name=after]').fill('12');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeVisible();
    await expect.poll(() => geometry(page)).toEqual(initial);
    await tab.locator(customize).click();
    await dialog.locator('[name=level]').selectOption({ label: '2' });
    await expect(dialog.locator('[name=indent]')).toHaveValue('12');
    await dialog.locator('[name=indent]').fill('24');
    await dialog.locator('[name=after]').fill('6');
    await dialog.locator('[name=leader]').selectOption('hyphen');
    await dialog.getByRole('button', { name: 'Apply and update' }).click();
    await expect(dialog).toHaveCount(0);
    const indent = () =>
      page
        .locator(rows)
        .nth(2)
        .evaluate((e) => (e as HTMLElement).style.left);
    await expect.poll(indent).toBe('32px');
    // Expanding 36 second-level rows moves chapter one to page five. The
    // level-one geometry stays fixed, and the page number follows the heading.
    const styled = await geometry(page);
    expect(styled.slice(0, 2).map((row) => row.slice(1))).toEqual(
      initial.slice(0, 2).map((row) => row.slice(1))
    );
    expect(styled[1]![0]).toMatch(/Typography\s*5$/);
    await button.click();
    await page.locator('[data-toc-update=entire]').click();
    await expect.poll(indent).toBe('32px');
    await expect.poll(() => geometry(page)).toEqual(styled);
    await expect(first).toHaveAttribute('data-docx-read-only', '');
    await page.keyboard.type('X');
    await expect.poll(() => geometry(page)).toEqual(styled);
    expect(errors).toEqual([]);
  });
}
