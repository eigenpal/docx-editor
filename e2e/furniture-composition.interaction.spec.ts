import { bodyCompositionFixture } from './empty-line-composition-fixture.ts';
import { expect, test, type Page } from '@playwright/test';

// Composition beside painted text that is not editable: paragraph and line-break marks, a
// section break label, a tracked paragraph mark, and an atom (a field result or a note
// reference) that ends its paragraph. Each case dropped or moved composed text before the
// fix (#2227).
//
// CDP drives Chromium composition events. It does not open a native IME candidate window.
// Each Korean syllable is composed from its letters, as a Korean input method does.
const KOREAN: readonly (readonly [readonly string[], string])[] = [
  [['ㅇ', '아', '안'], '안'],
  [['ㄴ', '녀', '녕'], '녕'],
  [['ㅎ', '하'], '하'],
  [['ㅅ', '세'], '세'],
  [['ㅇ', '요'], '요'],
];

const TEXT = '가나';
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const inserted = (id: number) =>
  `<w:pPr><w:rPr><w:ins w:id="${id}" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>`;
const PAGE_FIELD =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
const noteReference = (kind: 'footnote' | 'endnote') =>
  `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${kind}Reference w:id="1"/></w:r>`;

async function open(page: Page, port: number, body: string): Promise<void> {
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle' });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open DOCX' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'furniture-composition.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: bodyCompositionFixture(body),
  });
  // Wait for the fixture, not the demo document.
  await expect.poll(async () => (await bodyTexts(page))[0]?.startsWith(TEXT)).toBe(true);
  await expect(bodyFragments(page).last()).toBeVisible();
}

function bodyFragments(page: Page) {
  return page.locator('.docx-paragraph-fragment[data-paragraph-id^="/word/document.xml"]');
}

async function showParagraphMarks(page: Page): Promise<void> {
  // Focus the surface away from the caret click that follows, so the two clicks are not
  // read as a double click.
  const box = await fragmentBox(page, 0);
  await page.mouse.click(box.x + 4, box.y + 4);
  await page.keyboard.press('Control+Shift+Digit8');
  await expect(page.locator('.docx-show-paragraph-marks')).toHaveCount(1);
}

/** The box of body paragraph `index`. */
async function fragmentBox(page: Page, index: number) {
  const fragment = bodyFragments(page).nth(index);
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
  return bounds;
}

/** Put the caret at the end of the last line of body paragraph `index`. */
async function clickParagraphEnd(page: Page, index: number): Promise<void> {
  const bounds = await fragmentBox(page, index);
  await page.mouse.click(bounds.x + bounds.width - 5, bounds.y + bounds.height - 4);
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

/**
 * The painted text of each body paragraph, in order, without furniture. Lines are joined
 * with a line feed, and the text of a line-break run is left out.
 */
async function bodyTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const texts = new Map<string, string[]>();
    for (const fragment of document.querySelectorAll<HTMLElement>(
      '.docx-paragraph-fragment[data-paragraph-id^="/word/document.xml"]'
    )) {
      const id = fragment.dataset.paragraphId!;
      const lines = texts.get(id) ?? [];
      for (const line of fragment.querySelectorAll<HTMLElement>('.docx-line')) {
        let text = '';
        for (const run of line.querySelectorAll<HTMLElement>('[data-start]')) {
          if (!run.closest('[data-docx-marker]')) text += run.textContent ?? '';
        }
        lines.push(text.replaceAll('\n', ''));
      }
      texts.set(id, lines);
    }
    return [...texts.values()].map((lines) => lines.join('\n'));
  });
}

test.describe('composition beside non-editable painted text (#2227)', () => {
  test('an empty paragraph that shows its paragraph mark', async ({ page }, testInfo) => {
    await open(page, testInfo.config.metadata.reactPort ?? 5273, `<w:p>${run(TEXT)}</w:p><w:p/>`);
    await showParagraphMarks(page);
    await clickParagraphEnd(page, 1);
    await composeKorean(page);
    await expect.poll(() => bodyTexts(page)).toEqual([TEXT, '안녕하세요']);
  });

  test('the line after a line break that shows its mark', async ({ page }, testInfo) => {
    await open(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${run(TEXT)}<w:r><w:br/></w:r></w:p>`
    );
    await showParagraphMarks(page);
    await clickParagraphEnd(page, 0);
    await composeKorean(page);
    await expect.poll(() => bodyTexts(page)).toEqual([`${TEXT}\n안녕하세요`]);
  });

  test('an empty paragraph that shows its section break label', async ({ page }, testInfo) => {
    const section =
      '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="12240" w:h="15840"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';
    await open(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${run(TEXT)}</w:p><w:p><w:pPr>${section}</w:pPr></w:p><w:p>${run('다')}</w:p>`
    );
    await showParagraphMarks(page);
    const box = await fragmentBox(page, 1);
    await page.mouse.click(box.x + 3, box.y + box.height / 2);
    await composeKorean(page);
    await expect.poll(() => bodyTexts(page)).toEqual([TEXT, '안녕하세요', '다']);
  });

  test('an empty paragraph with a tracked paragraph mark', async ({ page }, testInfo) => {
    await open(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${inserted(1)}${run(TEXT)}</w:p><w:p>${inserted(2)}</w:p><w:p/>`
    );
    await clickParagraphEnd(page, 1);
    await composeKorean(page);
    await expect.poll(() => bodyTexts(page)).toEqual([TEXT, '안녕하세요', '']);
  });

  test('after a field result that ends the paragraph', async ({ page }, testInfo) => {
    await open(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${run(TEXT)}${PAGE_FIELD}</w:p>`
    );
    await clickParagraphEnd(page, 0);
    await composeKorean(page);
    await expect.poll(() => bodyTexts(page)).toEqual([`${TEXT}1안녕하세요`]);
  });

  // The engine paints the first endnote reference as "i" when the document sets no format.
  for (const [kind, number, article] of [
    ['footnote', '1', 'a'],
    ['endnote', 'i', 'an'],
  ] as const) {
    test(`after ${article} ${kind} reference mark that ends the paragraph`, async ({
      page,
    }, testInfo) => {
      await open(
        page,
        testInfo.config.metadata.reactPort ?? 5273,
        `<w:p>${run(TEXT)}${noteReference(kind)}</w:p>`
      );
      await clickParagraphEnd(page, 0);
      await composeKorean(page);
      await expect.poll(() => bodyTexts(page)).toEqual([`${TEXT}${number}안녕하세요`]);
    });
  }

  test('control: typed Latin text after a field result', async ({ page }, testInfo) => {
    await open(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${run(TEXT)}${PAGE_FIELD}</w:p>`
    );
    await clickParagraphEnd(page, 0);
    await page.keyboard.type('hello');
    await expect.poll(() => bodyTexts(page)).toEqual([`${TEXT}1hello`]);
  });
});

for (const [kind, tab, text] of [
  ['custom', '<w:tab/>', '\t'],
  ['absolute', '<w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/>', ''],
] as const) {
  test(`composition at the start of a line with ${kind} tab leaders stays in that paragraph`, async ({
    page,
  }, testInfo) => {
    const tabs = '<w:tabs><w:tab w:val="right" w:pos="6000" w:leader="dot"/></w:tabs>';
    await open(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${run(TEXT)}</w:p><w:p><w:pPr>${tabs}</w:pPr>${run('Title')}<w:r>${tab}</w:r>${run('1')}</w:p>`
    );
    const bounds = await fragmentBox(page, 1);
    await page.mouse.click(bounds.x + 4, bounds.y + bounds.height / 2);
    await page.keyboard.press('Home');
    await composeKorean(page);
    await expect.poll(() => bodyTexts(page)).toEqual([TEXT, `안녕하세요Title${text}1`]);
    const leader = page.locator('[data-docx-tab-leader] > span');
    await expect(leader).toBeVisible();
    await expect(leader).toHaveText('');
    await expect(leader).toHaveAttribute('data-docx-marker-text', /^\.+$/);
  });
}
