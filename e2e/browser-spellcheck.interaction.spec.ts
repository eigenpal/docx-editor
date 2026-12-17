// Browser spellchecking and proofing extensions on the painted pages.
//
// The browser's own spelling marks are not readable from a page, so these tests check what the
// engine controls: the pages take focus from a press, the caret still lands where the press
// was, Shift+right-click keeps the browser's menu, and a fix that a proofing extension applies
// becomes an edit. The extension is `examples/shared/proofing-extension-simulator.ts`, which
// applies a fix through each path that real extensions use.

import { expect, test, type Page } from '@playwright/test';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { bodyCompositionFixture } from './empty-line-composition-fixture.ts';
import type { ProofingApplyStrategy } from '../examples/shared/proofing-extension-simulator.ts';

const PORT = Number.parseInt(process.env.BROWSER_SPELLCHECK_PORT ?? '5273', 10);
const PAGES = '.docx-pages';

async function open(page: Page, strategy?: ProofingApplyStrategy): Promise<void> {
  const sim = strategy ? `&proofingSim=${strategy}` : '';
  await page.goto(`http://localhost:${PORT}/?e2e=1&spellcheck=1${sim}`);
  await page.waitForFunction(() => window.__DOCX_EDITOR_E2E__?.ready() === true, undefined, {
    timeout: 30_000,
  });
}

/** The accepted text of the first paragraph that contains `needle`. */
async function paragraphWith(page: Page, needle: string): Promise<string | null> {
  return page.evaluate((text) => {
    const editor = window.__DOCX_EDITOR_E2E__!.getEditor()!;
    return editor.getParagraphs().find((p) => p.acceptedText.includes(text))?.acceptedText ?? null;
  }, needle);
}

/** Press the middle of the painted run that starts with `text`. */
async function pressRun(page: Page, text: string): Promise<void> {
  await page
    .locator(`${PAGES} .layout-run-text`, { hasText: new RegExp(`^${text}`) })
    .first()
    .click();
}

test('a press focuses the spellchecked pages and keeps the caret at the press', async ({
  page,
}) => {
  await open(page);
  await expect(page.locator(PAGES)).toHaveAttribute('spellcheck', 'true');
  await pressRun(page, 'March');
  expect(
    await page.evaluate((s) => document.activeElement === document.querySelector(s), PAGES)
  ).toBe(true);
  await page.keyboard.type('Z');
  // Typing commits on a later task, so poll. The Z lands inside the pressed word.
  await expect.poll(() => paragraphWith(page, 'Z')).toMatch(/^Date: M[a-z]*Z[a-z]* 26, 2026/);
});

test('Shift+right-click keeps the browser menu; a right-click opens the editor menu', async ({
  page,
}) => {
  await open(page);
  const run = page.locator(`${PAGES} .layout-run-text`, { hasText: /^March/ }).first();
  const menu = page.getByRole('menu');
  // The browser's own menu is not part of the page, so only the editor menu is checked.
  await run.click({ button: 'right', modifiers: ['Shift'] });
  await page.waitForTimeout(300);
  await expect(menu).toHaveCount(0);
  await page.keyboard.press('Escape');
  await run.click({ button: 'right' });
  await expect(menu).toBeVisible();
});

// What each fix path does. A text node write reaches the document because the writer
// dispatches `input` after it. Gecko drops `clipboardData` from a synthetic paste, so no page
// can read that fix there.
const STRATEGIES: readonly ProofingApplyStrategy[] = [
  'insert-text-command',
  'replacement-input-event',
  'synthetic-paste',
  'text-node-write',
];
const expected = (strategy: ProofingApplyStrategy, browser: string): 'applied' | 'lost' =>
  browser === 'firefox' && strategy === 'synthetic-paste' ? 'lost' : 'applied';

for (const [strategy, immediate] of STRATEGIES.flatMap((s) => [
  [s, false] as const,
  [s, true] as const,
])) {
  const when = immediate ? 'in the selection task' : 'after the selection settles';
  test(`a proofing extension fix through ${strategy}, ${when}`, async ({ page, browserName }) => {
    await open(page, strategy);
    await pressRun(page, 'March');
    await page.keyboard.press('End');
    await page.keyboard.type(' teh recieve');
    await expect.poll(() => paragraphWith(page, 'recieve')).toContain('teh recieve');
    const applied = await page.evaluate(
      (now) => window.__PROOFING_SIMULATOR__!.apply('recieve', { immediate: now }),
      immediate
    );
    expect(applied?.fix).toBe('receive');
    // Let a repaint land: a fix that only changed the DOM is gone after it.
    await page.waitForTimeout(300);
    const after = await paragraphWith(page, '2026');
    if (expected(strategy, browserName) === 'applied') {
      expect(after).toContain('teh receive');
      expect(after).not.toContain('recieve');
      // The caret is after the whole fix, as it is after typing the word.
      const beforeCaret = await page.evaluate(() => {
        const editor = window.__DOCX_EDITOR_E2E__!.getEditor()!;
        const head = editor.getSelectionRange()?.head;
        if (!head) return '';
        const paragraph = editor.getParagraphs().find((p) => p.blockId === head.blockId);
        return paragraph?.text.slice(0, head.offset) ?? '';
      });
      expect(beforeCaret.endsWith('receive')).toBe(true);
      // The fix is one ordinary edit: undo brings the word back.
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
      await expect.poll(() => paragraphWith(page, '2026')).toContain('teh recieve');
    } else {
      expect(after).toContain('teh recieve');
    }
  });
}

// A misspelled word across two runs: `reci` plain and `eve` bold. The fix replaces text in
// both runs, and must never repeat the text of a run that the browser removed.
for (const strategy of STRATEGIES) {
  test(`a fix across a run boundary through ${strategy}`, async ({ page, browserName }) => {
    await open(page, strategy);
    await pressRun(page, 'March');
    await page.keyboard.press('End');
    const bold = process.platform === 'darwin' ? 'Meta+b' : 'Control+b';
    await page.keyboard.type(' teh reci');
    await page.keyboard.press(bold);
    await page.keyboard.type('eve');
    await page.keyboard.press(bold);
    await page.keyboard.type(' now');
    await expect.poll(() => paragraphWith(page, 'recieve')).toContain('teh recieve now');
    const applied = await page.evaluate(
      () => window.__PROOFING_SIMULATOR__!.apply('recieve'),
      undefined
    );
    expect(applied?.fix).toBe('receive');
    await page.waitForTimeout(300);
    const after = await paragraphWith(page, '2026');
    if (expected(strategy, browserName) === 'lost') {
      expect(after).toContain('teh recieve now');
      return;
    }
    expect(after).toContain('teh receive now');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await expect.poll(() => paragraphWith(page, '2026')).toContain('teh recieve now');
  });
}

// The browser's spelling menu targets the misspelled word with the event's target range,
// wherever the caret is. Here the caret sits inside the word.
test('a menu suggestion replaces its target range with the caret inside the word', async ({
  page,
}) => {
  await open(page);
  await pressRun(page, 'March');
  await page.keyboard.press('End');
  await page.keyboard.type(' teh recieve now');
  await expect.poll(() => paragraphWith(page, 'recieve')).toContain('teh recieve now');
  for (let i = 0; i < ' now'.length + 3; i++) await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(100);
  const supported = await page.evaluate(() => {
    for (const run of document.querySelectorAll('.docx-pages .layout-run-text')) {
      const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node.nodeValue ?? '').indexOf('recieve');
        if (at < 0) continue;
        const range = new StaticRange({
          startContainer: node,
          startOffset: at,
          endContainer: node,
          endOffset: at + 'recieve'.length,
        });
        const event = new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertReplacementText',
          data: 'receive',
          targetRanges: [range],
        });
        if (event.getTargetRanges().length !== 1) return false;
        node.parentElement!.dispatchEvent(event);
        return true;
      }
    }
    return false;
  });
  test.skip(!supported, 'This browser does not keep target ranges on a constructed event.');
  await expect.poll(() => paragraphWith(page, '2026')).toContain('teh receive now');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await expect.poll(() => paragraphWith(page, '2026')).toContain('teh recieve now');
});

// ECMA-376 Part 1 §17.3.1.22 w:p (CT_P), §17.3.2.25 w:r (CT_R),
// and §17.3.3.31 w:t (CT_Text). A browser can remove an entire run.
// Keep the browser command and the range change in the same event task.
test('a whole-run correction leaves the previously selected word intact', async ({ page }) => {
  await open(page);
  const bytes = bodyCompositionFixture(
    '<w:p><w:r><w:t>recieve</w:t></w:r></w:p><w:p><w:r><w:t>note</w:t></w:r></w:p>'
  );
  await page.evaluate((data) => {
    window.__DOCX_EDITOR_E2E__!.getEditor()!.load(new Uint8Array(data));
  }, Array.from(bytes));
  await pressRun(page, 'recieve');
  const corrected = await page.evaluate(() => {
    const editor = window.__DOCX_EDITOR_E2E__!.getEditor() as DocxEditorInstance;
    const surface = editor.surface!;
    const [, paragraphId] = surface.session.paragraphIds();
    const pages = document.querySelector<HTMLElement>('.docx-pages')!;
    const word = [...pages.querySelectorAll('span[data-start]')].find(
      (span) => span.textContent === 'recieve'
    )!.firstChild!;
    surface.setSelection({
      anchor: { paragraphId: paragraphId!, offset: 0 },
      head: { paragraphId: paragraphId!, offset: 4 },
    });
    document.getSelection()!.setBaseAndExtent(word, 0, word, 7);
    return document.execCommand('insertText', false, 'receive');
  });
  expect(corrected).toBe(true);
  const text = () =>
    page.evaluate(() =>
      (window.__DOCX_EDITOR_E2E__!.getEditor() as DocxEditorInstance)
        .surface!.session.bodyText()
        .split('\n')
    );
  await expect.poll(text).toEqual(['receive', 'note']);
  await expect(page.locator(PAGES)).toHaveText('receivenote');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await expect.poll(text).toEqual(['recieve', 'note']);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y');
  await expect.poll(text).toEqual(['receive', 'note']);
  await page.evaluate(() => {
    const editor = window.__DOCX_EDITOR_E2E__!.getEditor() as DocxEditorInstance;
    editor.load(editor.surface!.save());
  });
  await expect.poll(text).toEqual(['receive', 'note']);
});
