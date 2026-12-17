import { buffer } from 'node:stream/consumers';
import { expect, test, type Page } from '@playwright/test';

import ar from '../packages/i18n/ar.json' with { type: 'json' };
import he from '../packages/i18n/he.json' with { type: 'json' };
import { PAINTED_PAGE } from './painted-page.ts';
import { numberedContents } from './toc-formatting-fixture.ts';

const rows = '.docx-generated-region[data-paragraph-id]';
const update = '.docx-toc-tab__refresh';
const customize = '.docx-toc-tab__customize';
// The sample has five more headings than its saved table lists.
const savedCount = 70;
const rebuiltCount = 75;

const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

async function saveAndReopen(page: Page) {
  await page
    .getByRole('button', { name: /^Export/ })
    .first()
    .click();
  const pending = page.waitForEvent('download');
  await page.getByText('DOCX document', { exact: true }).first().click();
  const download = await pending;
  const previous = await page.locator(rows).first().elementHandle();
  const picker = page.waitForEvent('filechooser');
  await page
    .getByRole('button', { name: /Open DOCX/ })
    .first()
    .click();
  const chooser = await picker;
  await chooser.setFiles({
    name: 'numbered-contents.docx',
    mimeType: docxType,
    buffer: await buffer(await download.createReadStream()),
  });
  await previous.waitForElementState('hidden');
}

// Select and measure in one browser task. A repaint can detach the nodes
// between locator.evaluateAll's lookup and callback, returning zero sizes.
/** Read the rendered leader, including the caret-safe CSS text used while editing. */
async function leaders(page: Page) {
  return page.evaluate((selector) => {
    return Array.from(document.querySelectorAll(selector), (row) => {
      const span = row.querySelector<HTMLElement>('.docx-tab-leader > span');
      const text = span?.dataset.docxMarkerText ?? span?.textContent ?? '';
      return [...new Set(text)].join('');
    });
  }, rows);
}

async function rowStyles(page: Page) {
  return page.evaluate((selector) => {
    return Array.from(document.querySelectorAll(selector), (el) => {
      const text = [...el.querySelectorAll('.layout-run-text')].filter((run) =>
        run.textContent?.trim()
      );
      if (text.length < 2 || !/^\d+$/.test(text.at(-1)!.textContent!.trim()))
        return 'missing page number';
      return [...new Set(text.map((run) => getComputedStyle(run).fontStyle))].join(',');
    });
  }, rows);
}

async function numberedPositions(page: Page) {
  return page.evaluate((selector) => {
    return Array.from(document.querySelectorAll(selector), (row) => {
      const sheet = row.closest('.docx-page')!.getBoundingClientRect();
      const text = [...row.querySelectorAll('.layout-run-text')].filter((span) =>
        span.textContent?.trim()
      );
      const number = text.at(-1)!;
      return [
        number.textContent!.trim(),
        Math.round(((sheet.right - number.getBoundingClientRect().right) * 612) / sheet.width),
        Math.round(((text[0]!.getBoundingClientRect().left - sheet.left) * 612) / sheet.width),
      ];
    });
  }, rows);
}

async function geometry(page: Page) {
  return page.evaluate((selector) => {
    const elements = document.querySelectorAll<HTMLElement>(selector);
    return Array.from(elements, (element, index) => {
      const row = element.getBoundingClientRect();
      const page = element.closest('.docx-page')!;
      const sheet = page.getBoundingClientRect();
      const previous = elements[index - 1];
      const start =
        previous?.closest('.docx-page') === page
          ? previous.getBoundingClientRect().bottom
          : sheet.top;
      const number = [...element.querySelectorAll('.layout-run-text')]
        .filter((span) => span.textContent?.trim())
        .at(-1)!;
      return {
        title: element.innerText.split('\t')[0]!.trim(),
        number: number.textContent!.trim(),
        layout: {
          height: row.height,
          left: row.left - sheet.left,
          gap: Math.round((row.top - start) * 10) / 10,
          right: Math.round(sheet.right - number.getBoundingClientRect().right),
        },
      };
    });
  }, rows);
}

// New headings move the last three entries down. Check each original entry's
// spacing, indentation and page alignment independently of its new page number.
type Rows = Awaited<ReturnType<typeof geometry>>;
function expectSameLayout(before: Rows, after: Rows) {
  const layouts = new Map(after.map((row) => [row.title, row.layout]));
  expect(layouts.size).toBe(after.length);
  for (const row of before) expect(layouts.get(row.title), row.title).toEqual(row.layout);
}

for (const adapter of ['React', 'Vue'] as const) {
  test(`${adapter} keeps page numbers at the margin with inherited numbering tabs and missing styles`, async ({
    page,
  }, info) => {
    const port = info.project.metadata[adapter === 'React' ? 'reactPort' : 'vuePort'];
    await page.route('**/sample.docx', (route) =>
      route.fulfill({ contentType: docxType, body: numberedContents() })
    );
    await page.goto(`http://localhost:${port}/`);
    await expect(page.locator(rows)).toHaveCount(3, { timeout: 30_000 });
    await page
      .locator(rows)
      .nth(1)
      .locator('.docx-line')
      .click({ position: { x: 32, y: 8 } });
    const tab = page.locator('.docx-content-control-chrome[data-active]:not([data-toc-continued])');
    // The fixture uses 72 pt margins and an inherited 3 pt left indent.
    const expected = Array(3).fill(['1', 72, 75]);
    await expect.poll(() => numberedPositions(page)).toEqual(expected);
    for (const mode of ['entire', 'pageNumbers']) {
      await tab.locator(update).click();
      await page.locator(`[data-toc-update="${mode}"]`).click();
      await expect.poll(() => numberedPositions(page)).toEqual(expected);
      expect(await leaders(page)).toEqual(['.', '.', '.']);
    }
    await tab.locator(customize).click();
    const dialog = page.getByRole('dialog', { name: 'Customize table of contents' });
    await expect(dialog.locator('[name=level] option')).toHaveText(['All levels', '1', '2', '3']);
    await expect(dialog.locator('[name=indent]')).toBeDisabled();
    for (const level of ['0', '1', '2']) {
      await dialog.locator('[name=level]').selectOption(level);
      await expect(dialog.locator('[name=font]')).toHaveValue('Arial');
      await expect(dialog.locator('[name=color]')).toHaveValue('#254f96');
      await expect(dialog.locator('[name=indent]')).toBeEnabled();
      await expect(dialog.locator('[name=alignment]')).toHaveValue('right');
      await expect(dialog.locator('[name=position]')).toHaveValue('468');
      await expect(dialog.locator('[name=after]')).toHaveValue('2');
      await expect(dialog.locator('[name=indent]')).toHaveValue('3');
    }
    await dialog.locator('[name=level]').selectOption('all');
    await dialog.getByLabel('Tab leader').selectOption({ label: 'Dashes' });
    await dialog.getByRole('button', { name: 'Apply and update' }).click();
    await expect.poll(() => numberedPositions(page)).toEqual(expected);
    expect(await leaders(page)).toEqual(['-', '-', '-']);
    await saveAndReopen(page);
    await expect.poll(() => numberedPositions(page)).toEqual(expected);
    expect(await leaders(page)).toEqual(['-', '-', '-']);
  });

  test(`${adapter} keeps a level 2 exception when its parent is level 1`, async ({
    page,
  }, info) => {
    const port = info.project.metadata[adapter === 'React' ? 'reactPort' : 'vuePort'];
    await page.route('**/sample.docx', (route) =>
      route.fulfill({ contentType: docxType, body: numberedContents({ inheritThird: true }) })
    );
    await page.goto(`http://localhost:${port}/`);
    await expect(page.locator(rows)).toHaveCount(3, { timeout: 30_000 });
    await page
      .locator(rows)
      .first()
      .locator('.docx-line')
      .click({ position: { x: 4, y: 8 } });
    const tab = page.locator('.docx-content-control-chrome[data-active]:not([data-toc-continued])');
    await tab.locator(customize).click();
    const dialog = page.getByRole('dialog', { name: 'Customize table of contents' });
    const italic = dialog.getByRole('checkbox', { name: 'Italic' });
    await italic.check();
    await dialog.locator('[name=position]').fill('400');
    await dialog.getByLabel('Tab leader').selectOption({ label: 'Dashes' });
    await dialog.locator('[name=level]').selectOption({ label: '2' });
    await italic.uncheck();
    await dialog.locator('[name=position]').fill('468');
    await dialog.getByLabel('Tab leader').selectOption({ label: 'Dots' });
    await dialog.getByRole('button', { name: 'Apply and update' }).click();
    const check = async () => {
      // Only level 2 keeps its original stop at 468 pt. Level 3 inherits
      // from level 2, but still takes the 400 pt stop from All levels.
      await expect
        .poll(() => numberedPositions(page))
        .toEqual([
          ['1', 140, 75],
          ['1', 72, 75],
          ['1', 140, 75],
        ]);
      await expect.poll(() => rowStyles(page)).toEqual(['italic', 'normal', 'italic']);
      await expect.poll(() => leaders(page)).toEqual(['-', '.', '-']);
    };
    await check();
    await tab.locator(update).click();
    await page.locator('[data-toc-update="entire"]').click();
    await check();
    await saveAndReopen(page);
    await check();
  });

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
    expect(await leaders(page)).toEqual(Array(savedCount).fill('.'));
  });

  test(`${adapter} keeps the sample TOC geometry and applies changes only to the selected level`, async ({
    page,
  }, info) => {
    // Keep every table page painted when the extra spacing adds a third page.
    await page.setViewportSize({ width: 1280, height: 2500 });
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
    expect(initial).toHaveLength(savedCount);
    for (const mode of ['pageNumbers', 'entire', 'entire']) {
      await button.click();
      const item = page.locator(`[data-toc-update="${mode}"]`);
      await expect(item).toBeVisible();
      await item.click();
      await expect(button).toBeVisible();
      await expect(page.locator(rows)).toHaveCount(mode === 'entire' ? rebuiltCount : savedCount);
      expectSameLayout(initial, await geometry(page));
    }
    const rebuilt = await geometry(page);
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
    await expect.poll(() => geometry(page)).toEqual(rebuilt);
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
    const secondLevel = rebuilt[2]!.layout.left;
    await expect
      .poll(() => leaders(page))
      .toEqual(rebuilt.map(({ layout }) => (layout.left === secondLevel ? '-' : '.')));
    // Expanding second-level rows moves chapter one to page five. The
    // level-one geometry stays fixed, and the page number follows the heading.
    const styled = await geometry(page);
    expectSameLayout(initial.slice(0, 2), styled);
    expect(styled[1]).toMatchObject({ title: '1. Text Formatting & Typography', number: '5' });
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
    // Reopening moves the viewport back to the cover. Include both table pages.
    await page.setViewportSize({ width: 1280, height: 2500 });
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
    const initial = await geometry(page);
    expect(await leaders(page)).toEqual(Array(savedCount).fill('.'));
    expect(await rowStyles(page)).toEqual(Array(savedCount).fill('normal'));
    await tab.locator(customize).click();
    const dialog = page.getByRole('dialog', { name: 'Customize table of contents' });
    await expect(dialog.locator('.docx-toc-preview')).toHaveCount(0);
    await expect(dialog.locator('[name=level] option:checked')).toHaveText('All levels');
    await expect(dialog.locator('[name=level] option')).toHaveText([
      'All levels',
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
    await dialog.getByRole('checkbox', { name: 'Italic' }).check();
    await dialog.getByLabel('Tab leader').selectOption({ label: 'Dashes' });
    await dialog.getByRole('button', { name: 'Apply and update' }).click();
    await expect(dialog).toHaveCount(0);
    const dashed = Array(rebuiltCount).fill('-');
    const italics = Array(rebuiltCount).fill('italic');
    await expect.poll(() => rowStyles(page)).toEqual(italics);
    await expect(notice).toHaveCount(0);
    await expect.poll(() => leaders(page)).toEqual(dashed);
    const rebuilt = await geometry(page);
    expectSameLayout(initial, rebuilt);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => leaders(page)).toEqual(Array(savedCount).fill('.'));
    await expect.poll(() => rowStyles(page)).toEqual(Array(savedCount).fill('normal'));
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => rowStyles(page)).toEqual(italics);
    await expect.poll(() => leaders(page)).toEqual(dashed);
    await expect(tab.locator(update)).toBeInViewport();
    for (const mode of ['pageNumbers', 'entire']) {
      await tab.locator(update).click();
      await page.locator(`[data-toc-update="${mode}"]`).click();
      await expect.poll(() => leaders(page)).toEqual(dashed);
      await expect.poll(() => rowStyles(page)).toEqual(italics);
      await expect(notice).toHaveCount(0);
      await expect.poll(() => geometry(page)).toEqual(rebuilt);
    }
    await saveAndReopen(page);
    await expect.poll(() => rowStyles(page)).toEqual(italics);
    expect(await leaders(page)).toEqual(dashed);
    expect(await geometry(page)).toEqual(rebuilt);
  });
}
