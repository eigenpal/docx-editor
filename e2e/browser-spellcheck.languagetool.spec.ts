// A real proofing extension on the painted pages: LanguageTool.
//
// The test runs only when `LANGUAGETOOL_EXTENSION_DIR` names an unpacked copy of the extension.
// `e2e/browser-spellcheck.md` says how to get one. When you set the variable, you accept the
// LanguageTool privacy policy: the test accepts it in a new profile, and LanguageTool sends the
// fixture text to its server. LanguageTool applies a fix with `execCommand('insertText')` or an
// `insertReplacementText` input event.

import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

const PORT = Number.parseInt(process.env.BROWSER_SPELLCHECK_PORT ?? '5273', 10);
const EXTENSION = process.env.LANGUAGETOOL_EXTENSION_DIR;

test.skip(!EXTENSION, 'Set LANGUAGETOOL_EXTENSION_DIR to an unpacked LanguageTool extension.');
test.skip(({ browserName }) => browserName !== 'chromium', 'Extensions load only in Chromium.');

let context: BrowserContext;

test.beforeAll(async () => {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1400, height: 1000 },
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
  // LanguageTool checks no text until the profile accepts its privacy policy.
  // The extension opens its welcome page after it installs. Use that page when it appears.
  const isWelcome = (url: string) => url.includes('languagetool.org/webextension/welcome');
  let welcome = context.pages().find((page) => isWelcome(page.url()));
  welcome ??= await context
    .waitForEvent('page', { predicate: (page) => isWelcome(page.url()), timeout: 15_000 })
    .catch(() => undefined);
  if (!welcome) {
    welcome = await context.newPage();
    await welcome.goto('https://languagetool.org/webextension/welcome');
  }
  await welcome.getByRole('button', { name: 'Okay, got it' }).click({ timeout: 30_000 });
  await expect.poll(() => welcome.isClosed() || welcome.url().includes('/finish')).toBe(true);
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

/** The center of the LanguageTool suggestion button whose label is `fix`. */
async function suggestion(page: Page, fix: string) {
  return page.evaluate((wanted) => {
    const visit = (root: Document | ShadowRoot): { x: number; y: number } | null => {
      for (const element of root.querySelectorAll<HTMLElement>('*')) {
        if (element.tagName.toLowerCase().startsWith('lt-') && element.textContent?.trim() === wanted) {
          const rect = element.getBoundingClientRect();
          if (rect.width > 0) return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        }
        const found = element.shadowRoot ? visit(element.shadowRoot) : null;
        if (found) return found;
      }
      return null;
    };
    return visit(document);
  }, fix);
}

async function applyLanguageToolFix(page: Page, wrong: string, fix: string): Promise<void> {
  // LanguageTool checks the text on its server some time after the typing stops.
  await expect
    .poll(
      async () => {
        const at = await wordCenter(page, wrong);
        await page.mouse.click(at.x, at.y);
        await page.waitForTimeout(1_000);
        return suggestion(page, fix);
      },
      { timeout: 45_000, intervals: [2_000] }
    )
    .not.toBeNull();
  const button = (await suggestion(page, fix))!;
  await page.mouse.click(button.x, button.y);
}

test('LanguageTool fixes reach the document and undo', async () => {
  test.setTimeout(120_000);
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

  await applyLanguageToolFix(page, 'recieve', 'receive');
  await expect.poll(() => dateParagraph(page)).toContain('I will receive teh letter.');
  await applyLanguageToolFix(page, 'teh', 'the');
  await expect.poll(() => dateParagraph(page)).toContain('I will receive the letter.');

  const undo = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
  await page.keyboard.press(undo); // The second fix.
  await expect.poll(() => dateParagraph(page)).toContain('I will receive teh letter.');
  await page.keyboard.press(undo); // The first fix.
  await expect.poll(() => dateParagraph(page)).toContain('I will recieve teh letter.');
});
