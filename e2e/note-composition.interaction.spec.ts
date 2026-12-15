import { bodyCompositionFixture } from './empty-line-composition-fixture.ts';
import { expect, test, type Page } from '@playwright/test';

// Typing and input-method composition in a note that was just inserted (#2274, #2275).
//
// A new note holds one paragraph: its reference mark, `w:footnoteRef` (ECMA-376 Part 1,
// 17.11.13) or `w:endnoteRef` (17.11.6), and a run with one space. The caret goes after the
// space. The mark paints as a non-editable atom at the start of the line. Typed and composed
// text must land after the space, and no character may be lost.
//
// CDP drives Chromium composition events. It does not open a native IME candidate window.
// Each Korean syllable is composed from its letters, as a Korean input method does.
const KOREAN: readonly (readonly [readonly string[], string])[] = [
  [['ㅇ', '아', '안'], '안'],
  [['ㄴ', '녀', '녕'], '녕'],
];

const BODY = 'Body';

async function open(page: Page, port: number): Promise<void> {
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle' });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open DOCX' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'note-composition.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: bodyCompositionFixture(`<w:p><w:r><w:t>${BODY}</w:t></w:r></w:p>`),
  });
  // Wait for the fixture, not the demo document.
  await expect(bodyFragment(page)).toHaveText(BODY);
}

function bodyFragment(page: Page) {
  return page.locator('.docx-paragraph-fragment[data-paragraph-id^="/word/document.xml"]').first();
}

/**
 * Put the caret at the end of the body text, then insert a note with its shortcut or with the
 * Insert menu. The menu path moves the pointer and focus through the title bar first (#2274).
 */
async function insertNote(
  page: Page,
  kind: 'footnote' | 'endnote',
  via: 'shortcut' | 'menu' = 'shortcut'
): Promise<void> {
  // A repaint can replace the fragment, and a replaced fragment measures as an empty box.
  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  await expect
    .poll(async () => {
      bounds = await bodyFragment(page).evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      });
      return bounds.height;
    })
    .toBeGreaterThan(0);
  await page.mouse.click(bounds.x + bounds.width - 3, bounds.y + bounds.height / 2);
  if (via === 'shortcut') {
    await page.keyboard.press(kind === 'footnote' ? 'Control+Alt+KeyF' : 'Control+Alt+KeyD');
  } else {
    await page.getByRole('menubar').getByText('Insert', { exact: true }).click();
    await page
      .getByText(kind === 'footnote' ? 'Insert Footnote' : 'Insert Endnote', { exact: true })
      .click();
  }
  await expect(page.locator('[data-docx-note-mark-back]')).toHaveCount(1);
}

async function composeKorean(page: Page): Promise<void> {
  const client = await page.context().newCDPSession(page);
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

/** The painted text of the note paragraphs, with the note mark. */
async function noteText(page: Page): Promise<string> {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '.docx-paragraph-fragment[data-paragraph-id*="notes.xml"] .docx-line'
      ),
    ]
      .map((line) => line.textContent ?? '')
      .join('\n')
  );
}

// The engine paints the first endnote mark as "i" when the document sets no format.
for (const [kind, mark] of [
  ['footnote', '1'],
  ['endnote', 'i'],
] as const) {
  test.describe(`a newly inserted ${kind}`, () => {
    test('keeps every typed character', async ({ page }, testInfo) => {
      await open(page, testInfo.config.metadata.reactPort ?? 5273);
      await insertNote(page, kind);
      await page.keyboard.type('hello');
      await expect.poll(() => noteText(page)).toBe(`${mark} hello`);
    });

    test('keeps composed text after the note mark and its space', async ({ page }, testInfo) => {
      await open(page, testInfo.config.metadata.reactPort ?? 5273);
      await insertNote(page, kind);
      await composeKorean(page);
      await expect.poll(() => noteText(page)).toBe(`${mark} 안녕`);
    });
  });
}

test('the Vue editor keeps composed text after the footnote mark and its space', async ({
  page,
}, testInfo) => {
  await open(page, testInfo.config.metadata.vuePort ?? 5274);
  await insertNote(page, 'footnote');
  await composeKorean(page);
  await expect.poll(() => noteText(page)).toBe('1 안녕');
});

// The steps of #2274: the note comes from the Insert menu, and keys arrive one at a time.
for (const [adapter, portKey, defaultPort] of [
  ['React', 'reactPort', 5273],
  ['Vue', 'vuePort', 5274],
] as const) {
  test.describe(`a footnote inserted from the ${adapter} Insert menu`, () => {
    test('keeps every typed character, typed slowly', async ({ page }, testInfo) => {
      await open(page, testInfo.config.metadata[portKey] ?? defaultPort);
      await insertNote(page, 'footnote', 'menu');
      await page.keyboard.type('hello', { delay: 150 });
      await expect.poll(() => noteText(page)).toBe('1 hello');
    });

    test('keeps composed text after the footnote mark and its space', async ({
      page,
    }, testInfo) => {
      await open(page, testInfo.config.metadata[portKey] ?? defaultPort);
      await insertNote(page, 'footnote', 'menu');
      await composeKorean(page);
      await expect.poll(() => noteText(page)).toBe('1 안녕');
    });
  });
}

for (const kind of ['footnote', 'endnote'] as const) {
  test(`${kind} text keeps its size after deleting the space and typing again`, async ({
    page,
  }, testInfo) => {
    await open(page, testInfo.config.metadata.reactPort ?? 5273);
    await insertNote(page, kind);
    await page.keyboard.type('Note');
    const text = (value: string) =>
      page.locator('[data-docx-note] [data-start]').filter({ hasText: value });
    await expect(text('Note')).toBeVisible();
    const size = await text('Note').evaluate((el) => getComputedStyle(el).fontSize);
    for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace');
    await page.keyboard.type('Again');
    await expect(text('Again')).toHaveCSS('font-size', size);
    await expect(page.locator('[data-docx-note-mark-back]')).toHaveCount(1);
  });
}
