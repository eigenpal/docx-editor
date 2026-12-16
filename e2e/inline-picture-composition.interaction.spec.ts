import { INLINE_PICTURE_RUN, inlinePictureDocument } from './empty-line-composition-fixture.ts';
import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';

// An input method composes beside an inline picture (`w:drawing`, CT_Drawing, ECMA-376 Part 1
// 17.3.3.9). The composing text must stay visible and outside the picture's paint, and the
// committed text must land at the caret. CDP drives Chromium composition; no native IME runs.

const TEXT_RUN = '<w:r><w:t>가나</w:t></w:r>';

/** One Hangul syllable per entry: the composing steps, then the committed syllable. */
const KOREAN: readonly (readonly [readonly string[], string])[] = [
  [['ㅇ', '아', '안'], '안'],
  [['ㄴ', '녀', '녕'], '녕'],
  [['ㅎ', '하'], '하'],
  [['ㅅ', '세'], '세'],
  [['ㅇ', '요'], '요'],
];

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function openDocument(page: Page, port: number, body: string): Promise<void> {
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle' });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open DOCX' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'inline-picture-composition.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: inlinePictureDocument(body),
  });
  await expect(page.locator('.docx-drawing-image').first()).toBeVisible();
}

/** The picture box, measured inside the poll so a repaint after load cannot detach it. */
async function pictureBox(page: Page, index = 0): Promise<Box> {
  let box: Box | null = null;
  await expect
    .poll(async () => {
      box = await page.locator('.docx-drawing-image').nth(index).boundingBox();
      return box !== null && box.width > 0;
    })
    .toBe(true);
  return box!;
}

/** A locator's box, measured inside the poll: a repaint after a commit can detach it. */
async function settledBox(locator: Locator): Promise<Box> {
  let box: Box | null = null;
  await expect
    .poll(async () => {
      box = await locator.boundingBox().catch(() => null);
      return box !== null;
    })
    .toBe(true);
  return box!;
}

/** The painted text of the document's runs, in DOM order. */
async function paragraphText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const runs = document.querySelectorAll<HTMLElement>(
      '.docx-pages .layout-line [data-paragraph-id][data-start]'
    );
    return [...runs].map((run) => run.textContent ?? '').join('');
  });
}

/** The box of the text the input method is composing into, measured as the reader sees it. */
async function composingTextBox(page: Page): Promise<Box & { readonly fontSize: number }> {
  return page.evaluate(() => {
    const selection = document.getSelection()!;
    const node = selection.focusNode!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, selection.focusOffset);
    const rects = [...range.getClientRects()];
    const last = rects[rects.length - 1]!;
    const element = node.nodeType === Node.TEXT_NODE ? node.parentElement! : (node as Element);
    return {
      x: last.x,
      y: last.y,
      width: last.width,
      height: last.height,
      fontSize: parseFloat(getComputedStyle(element).fontSize),
    };
  });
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

/** Commit the first syllable that is being composed, then compose and commit the rest. */
async function finishKorean(client: CDPSession): Promise<void> {
  await client.send('Input.insertText', { text: '안' });
  for (const [steps, syllable] of KOREAN.slice(1)) {
    await compose(client, steps);
    await client.send('Input.insertText', { text: syllable });
  }
}

/** Whether two boxes share any area, with a half-pixel allowance for subpixel snapping. */
function overlaps(a: Box, b: Box): boolean {
  return a.x + a.width > b.x + 0.5 && b.x + b.width > a.x + 0.5;
}

test.describe('composition beside an inline picture', () => {
  test('after a picture that ends the text, the preedit shows and commits after it', async ({
    page,
  }, testInfo) => {
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${TEXT_RUN}${INLINE_PICTURE_RUN}</w:p>`
    );
    const picture = await pictureBox(page);
    const textRun = page.locator('.layout-run', { hasText: '가나' });
    const painted = await settledBox(textRun);
    await page.mouse.click(picture.x + picture.width + 2, picture.y + picture.height - 2);
    const client = await page.context().newCDPSession(page);
    await compose(client, ['ㅇ', '아', '안', '안ㄴ', '안녀']);
    const preedit = await composingTextBox(page);
    expect(preedit.fontSize).toBeGreaterThan(0);
    // The composed text sits on the line's baseline, and the line's text does not move.
    expect((await settledBox(textRun)).y).toBeCloseTo(painted.y, 1);
    // A text range box and a run element box differ by sub-line rounding, never by a line.
    expect(Math.abs(preedit.y - painted.y)).toBeLessThan(2);
    expect(preedit.width).toBeGreaterThan(0);
    expect(preedit.x).toBeGreaterThanOrEqual(picture.x + picture.width - 0.5);
    expect(overlaps(preedit, await pictureBox(page))).toBe(false);
    await finishKorean(client);
    await expect.poll(() => paragraphText(page)).toBe('가나안녕하세요');
    const committed = await settledBox(page.locator('.layout-run', { hasText: '안녕하세요' }));
    expect(committed.x).toBeGreaterThanOrEqual((await pictureBox(page)).x);
  });

  test('before a picture after text, the preedit is not covered by the picture', async ({
    page,
  }, testInfo) => {
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${TEXT_RUN}${INLINE_PICTURE_RUN}</w:p>`
    );
    const picture = await pictureBox(page);
    await page.mouse.click(picture.x - 1, picture.y + picture.height - 2);
    const client = await page.context().newCDPSession(page);
    await compose(client, ['ㅇ', '아', '안', '안ㄴ', '안녀']);
    expect(overlaps(await composingTextBox(page), await pictureBox(page))).toBe(false);
    // The next syllable starts after the first commits; it is not covered either.
    await client.send('Input.insertText', { text: '안' });
    await compose(client, ['ㄴ', '녀']);
    expect(overlaps(await composingTextBox(page), await pictureBox(page))).toBe(false);
    await client.send('Input.insertText', { text: '녕' });
    for (const [steps, syllable] of KOREAN.slice(2)) {
      await compose(client, steps);
      await client.send('Input.insertText', { text: syllable });
    }
    await expect.poll(() => paragraphText(page)).toBe('가나안녕하세요');
    const committed = await settledBox(page.locator('.layout-run', { hasText: '가나안녕하세요' }));
    expect(committed.x + committed.width).toBeLessThanOrEqual((await pictureBox(page)).x + 0.5);
  });

  test('before a picture after a horizontally scaled run, the preedit is not covered', async ({
    page,
  }, testInfo) => {
    // `w:w` (CT_TextScale, ECMA-376 Part 1 17.3.2.43) stretches the run before the picture.
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p><w:r><w:rPr><w:w w:val="150"/></w:rPr><w:t>가나</w:t></w:r>${INLINE_PICTURE_RUN}</w:p>`
    );
    const picture = await pictureBox(page);
    await page.mouse.click(picture.x - 1, picture.y + picture.height - 2);
    const client = await page.context().newCDPSession(page);
    await compose(client, ['ㅇ', '아', '안']);
    const moved = await pictureBox(page);
    expect(moved.x).toBeGreaterThan(picture.x);
    expect(overlaps(await composingTextBox(page), moved)).toBe(false);
    // The next syllable composes after the first commits; it is not covered either.
    await client.send('Input.insertText', { text: '안' });
    await compose(client, ['ㄴ', '녀']);
    const during = await pictureBox(page);
    expect(overlaps(await composingTextBox(page), during)).toBe(false);
    await client.send('Input.insertText', { text: '녕' });
    await expect.poll(() => paragraphText(page)).toBe('가나안녕');
    // Hangul syllables share one advance, so the commit leaves the picture where the preview
    // carried it.
    await expect.poll(async () => Math.abs((await pictureBox(page)).x - during.x)).toBeLessThan(2);
  });

  test('at the start of a picture-only line, the preedit is beside the picture', async ({
    page,
  }, testInfo) => {
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${INLINE_PICTURE_RUN}</w:p>`
    );
    const picture = await pictureBox(page);
    await page.mouse.click(picture.x + picture.width + 2, picture.y + picture.height - 2);
    await page.keyboard.press('Home');
    const client = await page.context().newCDPSession(page);
    await compose(client, ['ㅇ', '아', '안', '안ㄴ', '안녀']);
    const preedit = await composingTextBox(page);
    expect(preedit.width).toBeGreaterThan(0);
    expect(overlaps(preedit, await pictureBox(page))).toBe(false);
    await finishKorean(client);
    await expect.poll(() => paragraphText(page)).toBe('안녕하세요');
    const committed = await settledBox(page.locator('.layout-run', { hasText: '안녕하세요' }));
    expect(committed.x + committed.width).toBeLessThanOrEqual((await pictureBox(page)).x + 0.5);
    await expect(page.locator('.docx-drawing-image')).toHaveCount(1);
  });

  test('before two pictures side by side, both pictures move with the preedit', async ({
    page,
  }, testInfo) => {
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${TEXT_RUN}${INLINE_PICTURE_RUN}${INLINE_PICTURE_RUN}</w:p>`
    );
    const first = await pictureBox(page, 0);
    const second = await pictureBox(page, 1);
    await page.mouse.click(first.x - 1, first.y + first.height - 2);
    const client = await page.context().newCDPSession(page);
    await compose(client, ['ㅇ', '아', '안']);
    const preedit = await composingTextBox(page);
    const movedFirst = await pictureBox(page, 0);
    const movedSecond = await pictureBox(page, 1);
    expect(overlaps(preedit, movedFirst)).toBe(false);
    expect(movedSecond.x - movedFirst.x).toBeCloseTo(second.x - first.x, 0);
    await client.send('Input.insertText', { text: '안' });
    await expect.poll(() => paragraphText(page)).toBe('가나안');
    await expect(page.locator('.docx-drawing-image')).toHaveCount(2);
  });

  test('Latin typing after a picture is unchanged', async ({ page }, testInfo) => {
    await openDocument(
      page,
      testInfo.config.metadata.reactPort ?? 5273,
      `<w:p>${TEXT_RUN}${INLINE_PICTURE_RUN}</w:p>`
    );
    const picture = await pictureBox(page);
    await page.mouse.click(picture.x + picture.width + 2, picture.y + picture.height - 2);
    await page.keyboard.type('hello');
    await expect.poll(() => paragraphText(page)).toBe('가나hello');
  });
});

test('a selected picture ignores composition without showing text or moving', async ({
  page,
}, testInfo) => {
  await openDocument(
    page,
    testInfo.config.metadata.reactPort ?? 5273,
    `<w:p><w:r><w:t>abc</w:t></w:r>${INLINE_PICTURE_RUN}</w:p>`
  );
  const picture = await pictureBox(page);
  await page.mouse.click(picture.x + picture.width / 2, picture.y + picture.height / 2);
  const frame = page.locator('.docx-image-selection-overlay__frame');
  await expect(frame).toBeVisible();
  const client = await page.context().newCDPSession(page);
  await page.keyboard.type('xy');
  expect(await paragraphText(page)).toBe('abc');
  for (const [steps, commit] of [
    [['ㄱ', '가', '간'], '가'],
    [['나'], '나'],
  ] as const) {
    for (const step of steps) {
      await compose(client, [step]);
      expect(await page.locator('.docx-page').first().textContent()).toBe('abc');
      expect(await pictureBox(page)).toEqual(picture);
    }
    await client.send('Input.insertText', { text: commit });
    await expect(frame).toBeVisible();
    expect(await page.locator('.docx-pages').textContent()).toBe('abc');
  }
  await page.keyboard.press('ArrowRight');
  await expect(frame).toBeHidden();
  await compose(client, ['ㄱ', '가']);
  await client.send('Input.insertText', { text: '가' });
  await expect.poll(() => paragraphText(page)).toBe('abc가');
});
