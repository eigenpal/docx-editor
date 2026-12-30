// Dialog controls: the geometry only a real browser lays out.
//
// What it guards:
//
//   1. A drop-down list keeps room for its chevron at the inline end. The native arrow sat
//      against the border, because the list had 4px of inline-end padding.
//   2. Every drop-down list in a dialog carries `docx-dialog__select`, so one host rule styles
//      them all. The Paragraph dialog used `docx-dialog__input` on its lists.
//   3. The page numbers "Start at" field starts on the same column as the fields after a row
//      label. It sat inside the radio row, left of that column. Its disabled field must not
//      grey out the live "Start at" choice.
//   4. In a right-to-left interface, the chevron, the directional icons, and the dialog follow
//      the `dir` attribute. The page language stays English, so rules that read `lang` fail.
//
// Each test runs on the React demo and on the Vue demo.
//
//   bunx playwright test --config e2e/editor-smoke.config.ts e2e/dialog-controls.interaction.spec.ts
//
// To run it beside a dev server on the default ports, set `EDITOR_SMOKE_REACT_PORT` and
// `EDITOR_SMOKE_VUE_PORT`.

import { expect, test, type Locator, type Page } from '@playwright/test';
import { PAINTED_PAGE } from './painted-page.ts';

type Adapter = 'react' | 'vue';

const demoUrl = (adapter: Adapter): string =>
  `http://localhost:${test.info().config.metadata[`${adapter}Port`]}/`;

async function openDemo(page: Page, adapter: Adapter): Promise<void> {
  await page.goto(demoUrl(adapter), { waitUntil: 'domcontentloaded' });
  await page.locator(PAINTED_PAGE).first().waitFor();
}

async function openFromMenu(page: Page, menu: string, item: RegExp): Promise<void> {
  await page.locator(`[data-menu="${menu}"] .docx-menubar__trigger`).first().click();
  await page.getByRole('menuitem', { name: item }).first().click();
}

interface SelectGeometry {
  readonly className: string;
  readonly appearance: string;
  readonly paddingInlineEnd: number;
  readonly backgroundImage: string;
  readonly backgroundPosition: string;
}

async function selectGeometry(dialog: Locator): Promise<SelectGeometry[]> {
  return dialog.locator('select').evaluateAll((selects) =>
    selects.map((select) => {
      const style = getComputedStyle(select);
      return {
        className: select.className,
        appearance: style.appearance,
        paddingInlineEnd: Number.parseFloat(style.paddingInlineEnd),
        backgroundImage: style.backgroundImage,
        backgroundPosition: style.backgroundPosition,
      };
    })
  );
}

function expectChevronRoom(selects: readonly SelectGeometry[]): void {
  expect(selects.length).toBeGreaterThan(0);
  for (const select of selects) {
    expect(select.className.split(/\s+/)).toContain('docx-dialog__select');
    expect(select.appearance).toBe('none');
    expect(select.backgroundImage).toContain('linear-gradient');
    expect(select.paddingInlineEnd).toBeGreaterThanOrEqual(24);
    // Both chevron halves sit in the padding, measured from the inline end.
    const offsets = [...select.backgroundPosition.matchAll(/(\d+(?:\.\d+)?)px/g)].map((m) =>
      Number(m[1])
    );
    expect(select.backgroundPosition).toMatch(/100%|right/);
    expect(offsets).toEqual([15, 10]);
  }
}

for (const adapter of ['react', 'vue'] as const) {
  test(`${adapter}: page numbers lists keep chevron room and "Start at" follows the field column`, async ({
    page,
  }) => {
    await openDemo(page, adapter);
    await openFromMenu(page, 'insert', /^Page numbers/);
    const dialog = page.locator('[role="dialog"][aria-label="Page numbers"]');
    await expect(dialog).toBeVisible();

    expectChevronRoom(await selectGeometry(dialog));

    // The radio and the field each have their own name: the field is not part of the label.
    await expect(dialog.getByRole('radio', { name: 'Start at', exact: true })).toHaveCount(1);
    const choice = dialog.getByRole('radio').nth(1);
    const field = dialog.getByRole('spinbutton', { name: 'Start at', exact: true });
    await expect(field).toBeDisabled();

    const format = dialog.locator('select').first();
    const columnOffset = async () =>
      Math.abs((await field.boundingBox())!.x - (await format.boundingBox())!.x);
    expect(await columnOffset()).toBeLessThanOrEqual(1);
    // A longer translated choice wraps in the label column, so the field stays on it.
    const choiceLabel = dialog.locator('.docx-dialog__checkbox-choice');
    for (const text of ['Commencer la numérotation à', 'Seitennummerierungsbeginn']) {
      await choiceLabel.evaluate((label, value) => (label.lastChild!.textContent = value), text);
      expect(await columnOffset()).toBeLessThanOrEqual(1);
      // Even one unbroken word stays inside the label column instead of running under the field.
      expect(
        await choiceLabel.evaluate((label) => label.scrollWidth - label.clientWidth)
      ).toBeLessThanOrEqual(0);
    }

    // "Start at" is a live choice while its field waits disabled, so it keeps the text colour
    // of the other choice.
    const choiceColors = await dialog
      .locator('.docx-dialog__checkbox-row')
      .evaluateAll((rows) => rows.map((row) => getComputedStyle(row).color));
    expect(choiceColors).toHaveLength(2);
    expect(choiceColors[1]).toBe(choiceColors[0]);

    // A click on the choice's text selects it and enables its field.
    await dialog.locator('.docx-dialog__checkbox-choice').click();
    await expect(choice).toBeChecked();
    await expect(field).toBeEnabled();
  });

  test(`${adapter}: right-to-left chrome mirrors from the dir attribute`, async ({ page }) => {
    await page.goto(`${demoUrl(adapter)}?lang=ar`, { waitUntil: 'domcontentloaded' });
    await page.locator(PAINTED_PAGE).first().click();
    expect(await page.locator('html').getAttribute('lang')).not.toBe('ar');

    const undoIcon = page.locator('.docx-editor [data-slot="history.undo"] svg').first();
    await expect(undoIcon).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');

    await page.locator('[data-menu="format"] .docx-menubar__trigger').first().click();
    await page.locator('[role="menuitem"][data-slot="paragraph.dialog"]').first().click();
    const dialog = page.locator('.docx-dialog-mount [role="dialog"]');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveCSS('direction', 'rtl');
    for (const select of await selectGeometry(dialog)) {
      // Measured from the left edge, which is the inline end.
      expect(select.backgroundPosition).not.toMatch(/100%|right/);
      expect(select.backgroundPosition).toMatch(/\b10px.*\b15px/);
    }
  });

  test(`${adapter}: Paragraph dialog lists use the dialog select class`, async ({ page }) => {
    await openDemo(page, adapter);
    await page.locator(PAINTED_PAGE).first().click();
    await openFromMenu(page, 'format', /^Paragraph/);
    const dialog = page.locator('[role="dialog"][aria-label="Paragraph"]');
    await expect(dialog).toBeVisible();

    expectChevronRoom(await selectGeometry(dialog));
  });
}

for (const adapter of ['react', 'vue'] as const) {
  test(`${adapter}: host scaling resizes controls and keeps the page width`, async ({ page }) => {
    await openDemo(page, adapter);
    const toolbar = page.locator('.demo-docbar');
    const button = toolbar.locator('.docx-toolbar__button:visible').first();
    const sheet = page.locator(PAINTED_PAGE).filter({ visible: true }).first();
    await expect(sheet.locator('[data-paragraph-id]').first()).toBeVisible();
    // The first paint can replace the visible sheet before the browser reads its bounds.
    let width = 0;
    await expect
      .poll(async () => {
        width = (await sheet.boundingBox())?.width ?? 0;
        return width;
      })
      .toBeGreaterThan(0);
    await expect(button).toHaveCSS('height', '30px');
    for (const scale of [1.25, 1.5, 2, 1]) {
      await page.evaluate(
        (s) => document.documentElement.style.setProperty('--doc-ui-scale', String(s)),
        scale
      );
      await expect(button).toHaveCSS('height', 30 * scale + 'px');
      await expect(button.locator('svg').first()).toHaveCSS('width', 18 * scale + 'px');
      await expect
        .poll(() => toolbar.evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(1);
      await expect
        .poll(() => sheet.evaluate((el) => el.getBoundingClientRect().width))
        .toBeCloseTo(width, 0);
      if (scale === 2) {
        await toolbar.locator('.docx-toolbar__more-trigger').click();
        const panel = toolbar.locator('.docx-toolbar__more-panel');
        await expect(panel).toBeInViewport({ ratio: 0.99 });
        await page.keyboard.press('Escape');
        await expect(panel).toBeHidden();
      }
      await sheet.click({ position: { x: 120, y: 120 }, button: 'right' });
      const row = page.getByRole('menuitem', { name: 'Paragraph…', exact: true });
      await expect(row).toHaveCSS('font-size', 13 * scale + 'px');
      await row.click();
      const dialog = page.getByRole('dialog', { name: 'Paragraph', exact: true });
      await expect(dialog.getByLabel('At', { exact: true })).toHaveCSS('height', 32 * scale + 'px');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
  });
}
