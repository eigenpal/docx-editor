import { expect, test, type Page } from '@playwright/test';

import ar from '../packages/i18n/ar.json' with { type: 'json' };
import he from '../packages/i18n/he.json' with { type: 'json' };
import { PAINTED_PAGE } from './painted-page.ts';

const rows = '.docx-generated-region[data-paragraph-id]';
const update = '.docx-toc-tab__refresh';
const customize = '.docx-toc-tab__customize';

/** Read the rendered leader, including the caret-safe CSS text used while editing. */
async function leaders(page: Page) {
  return page.locator(rows).evaluateAll((elements) =>
    elements.slice(0, 14).map((row) => {
      const span = row.querySelector<HTMLElement>('.docx-tab-leader > span');
      const text = span?.dataset.docxMarkerText ?? span?.textContent ?? '';
      return [...new Set(text)].join('');
    })
  );
}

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
  test(`${adapter} localizes table actions and fits right-to-left controls on narrow screens`, async ({
    page,
  }, info) => {
    const port = info.project.metadata[adapter === 'React' ? 'reactPort' : 'vuePort'];
    const lang = adapter === 'React' ? 'ar' : 'he';
    const { toc, common } = lang === 'ar' ? ar : he;
    await page.goto(`http://localhost:${port}/?lang=${lang}`);
    await expect(page.locator(PAINTED_PAGE)).toHaveCount(30, { timeout: 30_000 });
    await page
      .locator(rows)
      .first()
      .locator('.docx-line')
      .click({ position: { x: 16, y: 8 } });
    const tab = page.locator('.docx-content-control-chrome[data-active]:not([data-toc-continued])');
    await expect(tab.locator('.docx-toc-tab')).toHaveCSS('direction', 'rtl');
    await tab.getByRole('button', { name: toc.update, exact: true }).click();
    const menu = page.getByRole('menu', { name: toc.update });
    await expect(menu).toHaveCSS('direction', 'rtl');
    await expect(menu.getByRole('menuitem')).toHaveText([toc.updatePages, toc.updateAll]);
    await page.keyboard.press('Escape');
    await tab.getByRole('button', { name: toc.customize }).click();
    const dialog = page.getByRole('dialog', { name: toc.dialogTitle });
    await expect(dialog).toHaveCSS('direction', 'rtl');
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(dialog.locator('[name=level] option:checked')).toHaveText(toc.allLevels);
    await dialog
      .getByRole('combobox', { name: toc.leader, exact: true })
      .selectOption({ label: toc.hyphen });
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(dialog.getByRole('button', { name: toc.apply })).toBeInViewport();
    await dialog.getByRole('button', { name: common.cancel }).click();
    await expect(dialog).toHaveCount(0);
    expect(await leaders(page)).toEqual(Array(14).fill('.'));
  });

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
    await expect.poll(async () => (await leaders(page)).slice(0, 4)).toEqual(['.', '.', '-', '-']);
    // Expanding second-level rows moves chapter one to page five. The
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

  test(`${adapter} applies italics and dashes to nested entries and keeps them through both updates`, async ({
    page,
  }, info) => {
    const port = info.project.metadata[adapter === 'React' ? 'reactPort' : 'vuePort'];
    await page.goto(`http://localhost:${port}/`);
    await expect(page.locator(PAINTED_PAGE)).toHaveCount(30, { timeout: 30_000 });
    await page
      .locator(rows)
      .first()
      .locator('.docx-line')
      .click({ position: { x: 16, y: 8 } });
    const tab = page.locator('.docx-content-control-chrome[data-active]:not([data-toc-continued])');
    const notice = page.locator('.docx-write-lock-notice');
    await expect(notice).toHaveCount(0);
    const italicRows = () =>
      page.locator(rows).evaluateAll((els) =>
        els.slice(0, 14).map((el) => {
          const node = el.querySelector('[data-start]');
          return node && getComputedStyle(node).fontStyle;
        })
      );
    const initial = await geometry(page);
    // The first fourteen entries include all five levels in the sample.
    expect(await leaders(page)).toEqual(Array(14).fill('.'));
    await tab.locator(customize).click();
    const dialog = page.getByRole('dialog', { name: 'Customize table of contents' });
    await expect(dialog.locator('.docx-toc-preview')).toHaveCount(0);
    await expect(dialog.locator('[name=level] option:checked')).toHaveText('All levels');
    await dialog.getByRole('checkbox', { name: 'Italic' }).check();
    await dialog.getByLabel('Tab leader').selectOption({ label: 'Dashes' });
    await dialog.getByRole('button', { name: 'Apply and update' }).click();
    await expect(dialog).toHaveCount(0);
    const dashed = Array(14).fill('-');
    const italics = Array(14).fill('italic');
    await expect.poll(italicRows).toEqual(italics);
    await expect(notice).toHaveCount(0);
    await expect.poll(() => leaders(page)).toEqual(dashed);
    await expect.poll(() => geometry(page)).toEqual(initial);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => leaders(page)).toEqual(Array(14).fill('.'));
    await expect.poll(italicRows).toEqual(Array(14).fill('normal'));
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(italicRows).toEqual(italics);
    await expect.poll(() => leaders(page)).toEqual(dashed);
    await expect(tab.locator(update)).toBeInViewport();
    for (const mode of ['pageNumbers', 'entire']) {
      await tab.locator(update).click();
      await page.locator(`[data-toc-update="${mode}"]`).click();
      await expect.poll(() => leaders(page)).toEqual(dashed);
      await expect.poll(italicRows).toEqual(italics);
      await expect(notice).toHaveCount(0);
      await expect.poll(() => geometry(page)).toEqual(initial);
    }
  });
}
