// The color and table pickers in the toolbar's "⋯" panel, on both adapters. A picker that opens
// as a popover there is cut off by the panel, so it opens in the flow and the panel scrolls.

import { expect, test, type Locator, type Page } from '@playwright/test';

const FIXTURE = 'table-editing-nested.docx';
const TABLE_SLOTS = [
  'table.borderTarget',
  'table.borderColor',
  'table.borderStyle',
  'table.borderWidth',
  'table.cellFill',
];
const PICKER = '.docx-table-chrome__panel, .docx-toolbar__swatch-popup';

async function openInTable(page: Page, port: number, width: number, height: number) {
  // A phone screen shrinks the page, and the row resize handle then covers half of a row.
  // So place the caret at a desktop size first.
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(`http://localhost:${port}/?fixture=${FIXTURE}`);
  await page.locator('.docx-table-cell [data-paragraph-id]').first().click();
  await page.setViewportSize({ width, height });
  await page.locator('[data-slot="toolbar.more"]').click();
  return page.locator('.docx-toolbar__more-panel');
}

async function expectWhole(panel: Locator, slot: string) {
  const control = panel.locator(`[data-slot="${slot}"]`);
  await control.locator('[aria-haspopup]').last().click();
  const picker = control.locator(PICKER);
  await expect(picker, slot).toBeVisible();
  // `toBeInViewport` counts what the scrolled panel clips.
  await expect(picker, slot).toBeInViewport({ ratio: 0.99 });
  await picker.press('Escape');
  await expect(picker, slot).toBeHidden();
  await expect(panel, slot).toBeVisible();
}

/** Open each picker from the one above it, which closes and moves the rows below it. */
async function expectNextPicker(
  panel: Locator,
  slots: readonly string[],
  press: (trigger: Locator) => Promise<void>
) {
  const parts = (slot: string) => {
    const control = panel.locator(`[data-slot="${slot}"]`);
    return { trigger: control.locator('[aria-haspopup]').last(), picker: control.locator(PICKER) };
  };
  await press(parts(slots[0]!).trigger);
  for (const [index, slot] of slots.entries()) {
    const { picker } = parts(slot);
    await expect(picker, slot).toBeVisible();
    const next = slots[index + 1];
    if (next === undefined) return;
    await press(parts(next).trigger);
    await expect(picker, slot).toBeHidden();
  }
}

for (const adapter of ['react', 'vue'] as const) {
  test.describe(adapter, () => {
    for (const input of ['mouse', 'touch'] as const) {
      test.describe(input, () => {
        test.use({ hasTouch: input === 'touch' });

        test(`goes from one open picker to the next with ${input}`, async ({ page }, info) => {
          const port: number = info.config.metadata[`${adapter}Port`];
          const panel = await openInTable(page, port, 1500, 900);
          const press = (trigger: Locator) => (input === 'touch' ? trigger.tap() : trigger.click());
          await expectNextPicker(panel, TABLE_SLOTS, press);
        });
      });
    }

    test('keeps the buttons of a split control in place when its picker opens', async ({
      page,
    }, info) => {
      const port: number = info.config.metadata[`${adapter}Port`];
      const panel = await openInTable(page, port, 390, 740);
      const buttons = panel.locator('[data-slot="text.highlight"] button');
      await buttons.nth(1).scrollIntoViewIfNeeded();
      const lefts = () =>
        buttons.evaluateAll((all) => all.slice(0, 2).map((el) => el.getBoundingClientRect().left));
      const closed = await lefts();
      await buttons.nth(1).click();
      await expect(panel.locator(PICKER)).toBeVisible();
      expect(await lefts()).toEqual(closed);
    });

    for (const height of [900, 600]) {
      test(`shows each table picker whole in a window ${height}px high`, async ({ page }, info) => {
        const port: number = info.config.metadata[`${adapter}Port`];
        const panel = await openInTable(page, port, 1500, height);
        for (const slot of TABLE_SLOTS) await expectWhole(panel, slot);
      });
    }

    test('keeps the panel and its color pickers on a phone screen', async ({ page }, info) => {
      const port: number = info.config.metadata[`${adapter}Port`];
      const panel = await openInTable(page, port, 390, 740);
      await expect(panel).toBeInViewport({ ratio: 0.99 });
      for (const slot of ['table.cellFill', 'text.highlight']) await expectWhole(panel, slot);
    });
  });
}
