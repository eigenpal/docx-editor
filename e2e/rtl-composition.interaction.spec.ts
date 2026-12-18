import { INLINE_PICTURE_RUN, inlinePictureDocument } from './empty-line-composition-fixture.ts';
import { expect, test, type CDPSession, type Page } from '@playwright/test';

// An input method composes on a line with right-to-left text: a right-to-left paragraph
// (`w:bidi`, CT_OnOff, ECMA-376 Part 1 17.3.1.6) or a right-to-left run (`w:rtl`, CT_OnOff,
// 17.3.2.30). Paint places each run of such a line in a fixed box. The composing text must
// not paint over the text or the picture beside it, and it must commit at the caret.
// CDP drives Chromium composition; no native IME runs.

const BIDI = '<w:pPr><w:bidi/></w:pPr>';
const rtlRun = (text: string, bold = false) =>
  `<w:r><w:rPr>${bold ? '<w:b/>' : ''}<w:rtl/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ltrRun = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

interface Box {
  readonly x: number;
  readonly width: number;
}

async function openDocument(page: Page, port: number, body: string): Promise<void> {
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle' });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open DOCX' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'rtl-composition.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: inlinePictureDocument(body),
  });
  // Wait for the fixture, not the demo document.
  await expect
    .poll(() => page.locator('.docx-pages .layout-line [data-start]').count())
    .toBeGreaterThan(0);
  await expect
    .poll(() =>
      page.evaluate(() => document.querySelectorAll('.docx-pages .docx-line').length === 1)
    )
    .toBe(true);
  if (body.includes('<w:drawing>')) await expect(page.locator('.docx-drawing-image')).toBeVisible();
}

/** Put the caret at the end of the run whose text is `text`. */
async function caretAtEndOf(page: Page, text: string): Promise<void> {
  const run = page.locator('.docx-pages .layout-line [data-start]', { hasText: text }).first();
  // A repaint after load can replace the run, so measure it inside the poll.
  let box: { x: number; y: number; width: number; height: number } | null = null;
  await expect
    .poll(async () => {
      box = await run.boundingBox().catch(() => null);
      return box !== null;
    })
    .toBe(true);
  box = box!;
  // Focus the surface on the run, then place the caret exactly: a click on a bidi edge is
  // ambiguous between the two runs that meet there.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  // The focus click can repaint the run between locator resolution and evaluation.
  // A selection on a detached node leaves the caret at the middle of the run.
  await expect
    .poll(() =>
      run.evaluate((element) => {
        if (!element.isConnected) return false;
        const node = element.firstChild!;
        const end = node.textContent!.length;
        const selection = element.ownerDocument.getSelection()!;
        selection.setBaseAndExtent(node, end, node, end);
        return (
          selection.isCollapsed && selection.focusNode === node && selection.focusOffset === end
        );
      })
    )
    .toBe(true);
}

async function compose(client: CDPSession, steps: readonly string[]): Promise<void> {
  for (const text of steps) {
    await client.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  }
}

/** The box of the last `length` characters before the caret: the text being composed. */
async function composingBox(page: Page, length: number): Promise<Box> {
  return page.evaluate((length) => {
    const selection = document.getSelection()!;
    const range = document.createRange();
    range.setStart(selection.focusNode!, selection.focusOffset - length);
    range.setEnd(selection.focusNode!, selection.focusOffset);
    const box = range.getBoundingClientRect();
    return { x: box.x, width: box.width };
  }, length);
}

/** The painted box of the text of a run, as the reader sees it. */
async function textBox(page: Page, text: string): Promise<Box> {
  return page.evaluate((text) => {
    const run = [...document.querySelectorAll('.docx-pages .layout-line [data-start]')].find(
      (element) => element.textContent === text
    )!;
    const range = document.createRange();
    range.selectNodeContents(run);
    const box = range.getBoundingClientRect();
    return { x: box.x, width: box.width };
  }, text);
}

async function pictureBox(page: Page): Promise<Box> {
  const box = (await page.locator('.docx-drawing-image').first().boundingBox())!;
  return { x: box.x, width: box.width };
}

/** The line's text in reading order of the model. */
async function lineText(page: Page): Promise<string> {
  return page.evaluate(() =>
    [...document.querySelectorAll('.docx-pages .layout-line [data-start]')]
      .map((run) => run.textContent ?? '')
      .join('')
  );
}

/** Whether two boxes share any width, with a half-pixel allowance for subpixel snapping. */
function overlaps(a: Box, b: Box): boolean {
  return a.x + a.width > b.x + 0.5 && b.x + b.width > a.x + 0.5;
}

test.describe('composition on a line with right-to-left text', () => {
  test('in a right-to-left run, the preedit does not cover the run on its left', async ({
    page,
  }, testInfo) => {
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${BIDI}${rtlRun('שלום ')}${rtlRun('עולם', true)}</w:p>`
    );
    await caretAtEndOf(page, 'שלום');
    const client = await page.context().newCDPSession(page);
    await compose(client, ['ש', 'של', 'שלו']);
    expect(overlaps(await composingBox(page, 3), await textBox(page, 'עולם'))).toBe(false);
    await client.send('Input.insertText', { text: 'שלו' });
    await expect.poll(() => lineText(page)).toBe('שלום שלועולם');
  });

  test('in a right-to-left run, the preedit does not cover the picture on its left', async ({
    page,
  }, testInfo) => {
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${BIDI}${rtlRun('שלום')}${INLINE_PICTURE_RUN}</w:p>`
    );
    await caretAtEndOf(page, 'שלום');
    const client = await page.context().newCDPSession(page);
    await compose(client, ['ㅇ', '아', '안']);
    expect(overlaps(await composingBox(page, 1), await pictureBox(page))).toBe(false);
    await client.send('Input.insertText', { text: '안' });
    await expect.poll(() => lineText(page)).toBe('שלום안');
    await expect(page.locator('.docx-drawing-image')).toHaveCount(1);
  });

  test('after a picture that ends the paragraph, the preedit shows beside the picture', async ({
    page,
  }, testInfo) => {
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${BIDI}${rtlRun('שלום')}${INLINE_PICTURE_RUN}</w:p>`
    );
    const picture = await pictureBox(page);
    const word = await textBox(page, 'שלום');
    // The end of the paragraph is on the picture's left, at the end edge of the line.
    await page.mouse.click(
      picture.x - 3,
      (await page.locator('.docx-drawing-image').boundingBox())!.y + 2
    );
    const client = await page.context().newCDPSession(page);
    await compose(client, ['ㅇ', '아', '안']);
    const preedit = await composingBox(page, 1);
    expect(preedit.width).toBeGreaterThan(0);
    // Beside the picture, not past the start edge of the line or over the picture.
    expect(preedit.x + preedit.width).toBeLessThanOrEqual(picture.x + 0.5);
    expect(preedit.x).toBeGreaterThan(picture.x - 3 * preedit.width);
    expect(overlaps(preedit, word)).toBe(false);
    expect(overlaps(preedit, await pictureBox(page))).toBe(false);
    await client.send('Input.insertText', { text: '안' });
    await expect.poll(() => lineText(page)).toBe('שלום안');
  });

  test('in a right-to-left run of a left-to-right paragraph, the preedit does not cover the text on its left', async ({
    page,
  }, testInfo) => {
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${ltrRun('abc ')}${rtlRun('שלום ')}${ltrRun('xyz')}</w:p>`
    );
    await caretAtEndOf(page, 'שלום');
    const client = await page.context().newCDPSession(page);
    await compose(client, ['ש', 'של', 'שלו']);
    const preedit = await composingBox(page, 3);
    expect(overlaps(preedit, await textBox(page, 'abc '))).toBe(false);
    expect(overlaps(preedit, await textBox(page, 'xyz'))).toBe(false);
    await client.send('Input.insertText', { text: 'שלו' });
    await expect.poll(() => lineText(page)).toContain('שלום שלו');
  });

  test('in a left-to-right run of a right-to-left paragraph, the preedit does not cover the text on its left', async ({
    page,
  }, testInfo) => {
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${BIDI}${rtlRun('שלום ')}${ltrRun('abc')}${rtlRun(' עולם')}</w:p>`
    );
    await caretAtEndOf(page, 'abc');
    const client = await page.context().newCDPSession(page);
    await compose(client, ['d', 'de']);
    const preedit = await composingBox(page, 2);
    expect(overlaps(preedit, await textBox(page, 'שלום '))).toBe(false);
    expect(overlaps(preedit, await textBox(page, 'עולם'))).toBe(false);
    await client.send('Input.insertText', { text: 'de' });
    await expect.poll(() => lineText(page)).toContain('abcde');
  });

  test('control: a left-to-right paragraph composes as before', async ({ page }, testInfo) => {
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${ltrRun('abc ')}<w:r><w:rPr><w:b/></w:rPr><w:t>def</w:t></w:r></w:p>`
    );
    await caretAtEndOf(page, 'abc');
    const client = await page.context().newCDPSession(page);
    await compose(client, ['ㅇ', '아', '안']);
    expect(overlaps(await composingBox(page, 1), await textBox(page, 'def'))).toBe(false);
    await client.send('Input.insertText', { text: '안' });
    await expect.poll(() => lineText(page)).toBe('abc 안def');
  });
});
