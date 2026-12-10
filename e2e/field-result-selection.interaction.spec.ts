// Browser-level regression: the selection highlight covers field results in every story.
//
// A field result is text the field inserts into the document (ECMA-376 Part 1, 17.16): the
// content of `w:fldSimple` (Part 1, 17.16.19, CT_SimpleField) or the runs between the
// `w:fldChar` separate and end characters (Part 1, 17.16.18, CT_FldChar). A range over a result selects it, so the
// browser must draw its highlight there too. Chromium leaves `user-select: none` text out of
// both the painted band and `Selection.toString()`, so the string is the discriminating check.
//
// The fixture has the same line in the body, the header, and the footer:
// "<lead> Page {PAGE} of {NUMPAGES} and {fldSimple PAGE} then {TITLE} end".

import { expect, test, type Page } from '@playwright/test';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import type { DocxEditorE2EHook } from '../examples/vite/src/test-harness/table-editing-e2e-hook.ts';

const DEMO_URL = 'http://localhost:5273/?e2e=1&fixture=field-result-selection.docx';
const LINE = (lead: string) => `${lead} Page 1 of 2 and 1 then Plan end`;
/** Each field result is one model unit: "Head Page " (10), 3 atoms, " of ", " and ", " then ". */
const TITLE_OFFSET = 28;
/** The paragraph end: the TITLE atom and " end" follow it. */
const LINE_END = TITLE_OFFSET + 1 + ' end'.length;

declare global {
  interface Window {
    __DOCX_EDITOR_E2E__?: DocxEditorE2EHook;
  }
}

async function waitForEditor(page: Page): Promise<void> {
  await page.goto(DEMO_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__DOCX_EDITOR_E2E__?.ready());
  await page.waitForSelector('.docx-page [data-docx-hf="header"] [data-docx-field]');
}

async function nativeSelection(page: Page): Promise<string> {
  return page.evaluate(() => document.getSelection()?.toString() ?? '');
}

async function modelSelection(page: Page): Promise<{ anchor: number; head: number }> {
  return page.evaluate(() => {
    const editor = window.__DOCX_EDITOR_E2E__!.getEditor() as DocxEditorInstance;
    const { anchor, head } = editor.surface!.state().selection;
    return { anchor: anchor.offset, head: head.offset };
  });
}

/** The first painted span of the line that starts with `lead` on the first page. */
function lineStart(page: Page, lead: string) {
  return page
    .locator('.docx-page')
    .first()
    .locator('[data-paragraph-id][data-start="0"]')
    .filter({ hasText: lead })
    .first();
}

test.beforeEach(async ({ page }) => {
  await waitForEditor(page);
});

test('a header range highlights its PAGE, NUMPAGES, simple, and stored field results', async ({
  page,
}) => {
  await lineStart(page, 'Head').dblclick();
  await expect(page.locator('[data-docx-hf-active]')).toHaveCount(1);

  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');

  await expect.poll(() => modelSelection(page)).toEqual({ anchor: 0, head: LINE_END });
  await expect.poll(() => nativeSelection(page)).toBe(LINE('Head'));
  const atoms = page.locator('[data-docx-hf-active] [data-docx-field]');
  await expect(atoms).not.toHaveCount(0);
  for (const style of await atoms.evaluateAll((elements) =>
    elements.map((element) => getComputedStyle(element).userSelect)
  )) {
    expect(style).not.toBe('none');
  }
});

test('a range of only one header field result is visible', async ({ page }) => {
  await lineStart(page, 'Head').dblclick();
  await expect(page.locator('[data-docx-hf-active]')).toHaveCount(1);

  await page.keyboard.press('Home');
  for (let step = 0; step < TITLE_OFFSET; step += 1) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');

  await expect
    .poll(() => modelSelection(page))
    .toEqual({ anchor: TITLE_OFFSET, head: TITLE_OFFSET + 1 });
  await expect.poll(() => nativeSelection(page)).toBe('Plan');
});

test('a body range highlights its field results', async ({ page }) => {
  await lineStart(page, 'Body').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');

  await expect.poll(() => nativeSelection(page)).toBe(LINE('Body') + '\n');
});

test('a footer range highlights its field results', async ({ page }) => {
  await lineStart(page, 'Foot').dblclick();
  await expect(page.locator('[data-docx-hf-active][data-docx-hf="footer"]')).toHaveCount(1);

  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');

  await expect.poll(() => modelSelection(page)).toEqual({ anchor: 0, head: LINE_END });
  await expect.poll(() => nativeSelection(page)).toBe(LINE('Foot'));
});

// A touch handle, a long press, or find-in-page can put the native selection inside a result,
// because the result is selectable for its highlight. The model takes the whole atom, and the
// band is written back to the whole atom, so the user sees what an edit would remove.
test('a native range inside a header field result selects and shows the whole result', async ({
  page,
}) => {
  await lineStart(page, 'Head').dblclick();
  await expect(page.locator('[data-docx-hf-active]')).toHaveCount(1);

  await page.evaluate(() => {
    const atom = [...document.querySelectorAll('[data-docx-hf-active] [data-docx-field]')].find(
      (element) => element.textContent === 'Plan'
    );
    const text = atom && document.createTreeWalker(atom, NodeFilter.SHOW_TEXT).nextNode();
    if (!atom || !text) throw new Error('TITLE result is not painted');
    // `selectstart` is the gesture a touch selection starts with; it arms adoption.
    atom.dispatchEvent(new Event('selectstart', { bubbles: true }));
    document.getSelection()!.setBaseAndExtent(text, 1, text, 3);
  });

  await expect
    .poll(() => modelSelection(page))
    .toEqual({ anchor: TITLE_OFFSET, head: TITLE_OFFSET + 1 });
  await expect.poll(() => nativeSelection(page)).toBe('Plan');
});
