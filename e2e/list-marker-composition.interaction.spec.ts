import { listCompositionFixture } from './empty-line-composition-fixture.ts';
import { expect, test, type CDPSession, type Page } from '@playwright/test';

// CDP drives Chromium composition events. It does not open a native IME candidate window.
// Each Korean syllable is composed from its letters, as a Korean input method does.
const KOREAN: readonly (readonly [readonly string[], string])[] = [
  [['ㅇ', '아', '안'], '안'],
  [['ㄴ', '녀', '녕'], '녕'],
  [['ㅎ', '하'], '하'],
  [['ㅅ', '세'], '세'],
  [['ㅇ', '요'], '요'],
];

async function open(page: Page, port: number, items: readonly string[]): Promise<void> {
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle' });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open DOCX' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'list-composition.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: listCompositionFixture(items),
  });
  // Wait for the fixture, not the demo document: the fixture adds one empty plain paragraph.
  await expect.poll(() => paragraphTexts(page)).toEqual([...items, '']);
  await expect(page.locator('.docx-list-marker')).toHaveCount(items.length);
  // Wait until the new document is visible.
  await expect(page.locator('.docx-paragraph-fragment[data-paragraph-id]').last()).toBeVisible();
}

/** Put the caret at the end of paragraph `index` (0-based, in paint order). */
async function clickParagraph(page: Page, index: number): Promise<void> {
  const fragment = page.locator('.docx-paragraph-fragment[data-paragraph-id]').nth(index);
  // A repaint can replace the fragment, and a replaced fragment measures as an empty box.
  // Keep the first real box: the repaint keeps the same geometry.
  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  await expect
    .poll(async () => {
      bounds = await fragment.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      });
      return bounds.height;
    })
    .toBeGreaterThan(0);
  await page.mouse.click(bounds.x + bounds.width - 5, bounds.y + bounds.height / 2);
}

async function composeKorean(client: CDPSession): Promise<void> {
  for (const [letters, syllable] of KOREAN) {
    for (const text of letters) {
      await client.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    }
    await client.send('Input.insertText', { text: syllable });
  }
}

/** The painted text of each paragraph, in order. List markers are not paragraph text. */
async function paragraphTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const texts = new Map<string, string>();
    for (const fragment of document.querySelectorAll<HTMLElement>(
      '.docx-paragraph-fragment[data-paragraph-id]'
    )) {
      const id = fragment.dataset.paragraphId!;
      let text = texts.get(id) ?? '';
      for (const run of fragment.querySelectorAll<HTMLElement>('[data-start]')) {
        if (!run.closest('[data-docx-marker]')) text += run.textContent ?? '';
      }
      texts.set(id, text);
    }
    return [...texts.values()];
  });
}

/** The visible marker strings, and whether any marker holds a DOM text node. */
async function markers(page: Page): Promise<{ texts: string[]; textNodes: number }> {
  return page.evaluate(() => {
    const list = [...document.querySelectorAll<HTMLElement>('.docx-list-marker')];
    const texts = list.map((marker) => {
      const glyph = marker.querySelector<HTMLElement>('[data-docx-marker-text]');
      if (!glyph) return '';
      const content = getComputedStyle(glyph, '::before').content;
      // Computed `content` is the generated string in quotes.
      return content.startsWith('"') ? JSON.parse(content) : content;
    });
    let textNodes = 0;
    for (const marker of list) {
      const walker = document.createTreeWalker(marker, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) textNodes += 1;
    }
    return { texts, textNodes };
  });
}

test.describe('composition at the start of an empty list item (#2227)', () => {
  test('the first item keeps every composed syllable', async ({ page }, testInfo) => {
    await open(page, testInfo.config.metadata.reactPort ?? 5273, ['']);
    expect(await markers(page)).toEqual({ texts: ['1.'], textNodes: 0 });
    await clickParagraph(page, 0);
    await composeKorean(await page.context().newCDPSession(page));
    await expect.poll(() => paragraphTexts(page)).toEqual(['안녕하세요', '']);
    expect((await markers(page)).texts).toEqual(['1.']);
  });

  test('a later item keeps every composed syllable', async ({ page }, testInfo) => {
    await open(page, testInfo.config.metadata.reactPort ?? 5273, ['가나', '']);
    expect((await markers(page)).texts).toEqual(['1.', '2.']);
    await clickParagraph(page, 1);
    await composeKorean(await page.context().newCDPSession(page));
    await expect.poll(() => paragraphTexts(page)).toEqual(['가나', '안녕하세요', '']);
  });

  test('control: typed Latin text in an empty item', async ({ page }, testInfo) => {
    await open(page, testInfo.config.metadata.reactPort ?? 5273, ['']);
    await clickParagraph(page, 0);
    await page.keyboard.type('hello');
    await expect.poll(() => paragraphTexts(page)).toEqual(['hello', '']);
  });

  test('an empty paragraph after a list item keeps every composed syllable', async ({
    page,
  }, testInfo) => {
    await open(page, testInfo.config.metadata.reactPort ?? 5273, ['가나']);
    await clickParagraph(page, 1);
    await composeKorean(await page.context().newCDPSession(page));
    await expect.poll(() => paragraphTexts(page)).toEqual(['가나', '안녕하세요']);
  });

  test('control: composition in an empty paragraph with no list', async ({ page }, testInfo) => {
    await open(page, testInfo.config.metadata.reactPort ?? 5273, []);
    await clickParagraph(page, 0);
    await composeKorean(await page.context().newCDPSession(page));
    await expect.poll(() => paragraphTexts(page)).toEqual(['안녕하세요']);
  });
});
