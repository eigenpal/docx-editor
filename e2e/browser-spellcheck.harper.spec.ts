// A real proofing extension on the painted pages: Harper, an open-source grammar checker.
//
// The test runs only when `HARPER_EXTENSION_DIR` names an unpacked copy of the extension.
// `e2e/browser-spellcheck.md` says how to get one. Harper checks text on the device and sends
// nothing over the network. It applies a fix by writing the text node and dispatching an
// `input` with no `inputType`.

import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

const PORT = Number.parseInt(process.env.BROWSER_SPELLCHECK_PORT ?? '5273', 10);
const EXTENSION = process.env.HARPER_EXTENSION_DIR;

test.skip(!EXTENSION, 'Set HARPER_EXTENSION_DIR to an unpacked Harper extension.');
test.skip(({ browserName }) => browserName !== 'chromium', 'Extensions load only in Chromium.');

let context: BrowserContext;

test.beforeAll(async () => {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1400, height: 1000 },
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
});

test.afterAll(async () => {
  await context?.close();
});

async function dateParagraph(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      window
        .__DOCX_EDITOR_E2E__!.getEditor()!
        .getParagraphs()
        .find((p) => p.acceptedText.startsWith('Date'))?.acceptedText ?? ''
  );
}

/** The center of the first painted copy of `word`. */
async function wordCenter(page: Page, word: string): Promise<{ x: number; y: number }> {
  const box = await page.evaluate((needle) => {
    for (const run of document.querySelectorAll('.docx-pages .layout-run-text')) {
      const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node.nodeValue ?? '').indexOf(needle);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        const rect = range.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      }
    }
    return null;
  }, word);
  expect(box, `painted "${word}"`).not.toBeNull();
  return box!;
}

/** The center of Harper's suggestion button that replaces `wrong` with `fix`. */
async function suggestion(page: Page, wrong: string, fix: string) {
  const title = `Click to replace "${wrong}" with "${fix}"`;
  return page.evaluate((wanted) => {
    const visit = (root: Document | ShadowRoot): { x: number; y: number } | null => {
      for (const element of root.querySelectorAll<HTMLElement>('*')) {
        if (element.title === wanted) {
          const rect = element.getBoundingClientRect();
          if (rect.width > 0) return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        }
        const found = element.shadowRoot ? visit(element.shadowRoot) : null;
        if (found) return found;
      }
      return null;
    };
    return visit(document);
  }, title);
}

async function applyHarperFix(page: Page, wrong: string, fix: string): Promise<void> {
  // Harper marks a word some time after the typing stops, and its popup opens with a short
  // animation, so the button is read again after the popup settles.
  await expect
    .poll(
      async () => {
        const at = await wordCenter(page, wrong);
        await page.mouse.click(at.x, at.y);
        await page.waitForTimeout(800);
        return suggestion(page, wrong, fix);
      },
      { timeout: 30_000, intervals: [1_000] }
    )
    .not.toBeNull();
  const button = (await suggestion(page, wrong, fix))!;
  await page.mouse.click(button.x, button.y);
}

test('Harper fixes reach the document, keep the caret after the fix, and undo', async () => {
  const page = await context.newPage();
  await page.goto(`http://localhost:${PORT}/?e2e=1&spellcheck=1`);
  await page.waitForFunction(() => window.__DOCX_EDITOR_E2E__?.ready() === true, undefined, {
    timeout: 60_000,
  });
  await page
    .locator('.docx-pages .layout-run-text', { hasText: /^March/ })
    .first()
    .click();
  await page.keyboard.press('End');
  await page.keyboard.type(' I will recieve teh letter.', { delay: 30 });
  await expect.poll(() => dateParagraph(page)).toContain('recieve teh letter.');

  await applyHarperFix(page, 'recieve', 'receive');
  await expect.poll(() => dateParagraph(page)).toContain('I will receive teh letter.');
  await applyHarperFix(page, 'teh', 'the');
  await expect.poll(() => dateParagraph(page)).toContain('I will receive the letter.');

  // Harper puts the caret after the fixed word. Typing continues there.
  await page.keyboard.type('X');
  await expect.poll(() => dateParagraph(page)).toContain('I will receive theX letter.');
  await page.keyboard.press('Backspace');
  await expect.poll(() => dateParagraph(page)).toContain('I will receive the letter.');

  const undo = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
  await page.keyboard.press(undo); // The Backspace.
  await page.keyboard.press(undo); // The X.
  await page.keyboard.press(undo); // The second fix.
  await expect.poll(() => dateParagraph(page)).toContain('I will receive teh letter.');
});
