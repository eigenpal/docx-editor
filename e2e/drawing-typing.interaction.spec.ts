// Typed text on a selected drawing, in a real browser, in both demos. A selected inline picture
// (`wp:inline`, ECMA-376 Part 1 §20.4.2.8) ignores a typed character, Enter, and an input
// method composition, and stays selected; Backspace deletes it. Typed text goes after the text
// of a selected text box (`w:txbxContent`, §20.4.2.38). A floating picture (`wp:anchor`,
// §20.4.2.3) keeps the key. CDP drives composition; no native IME runs.

import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { PAINTED_PAGE } from './painted-page.ts';
import { PNG_1X1, drawingPasteFixture } from './drawing-image-paste-fixture.ts';

const OVERLAY = '.docx-image-selection-overlay';
const PICTURES = '.docx-pages .docx-drawing-image';

/** `Head`, an inline picture, and `Tail` in one paragraph. */
function inlinePictureDocument(): Buffer {
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const picture =
    '<w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="508000"/><wp:docPr id="1" name="Logo"/>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
    '<pic:nvPicPr><pic:cNvPr id="1" name="Logo"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>' +
    '<a:blip r:embed="pic"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm>' +
    '<a:ext cx="1270000" cy="508000"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic>' +
    '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  const body =
    `<w:p><w:r><w:t>Head</w:t></w:r>${picture}<w:r><w:t>Tail</w:t></w:r></w:p>` +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="png" ContentType="image/png"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${rel}"><Relationship Id="rId1" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${rel}"><Relationship Id="pic" Type="${r}/image" Target="media/pic.png"/></Relationships>`
      ),
      'word/media/pic.png': PNG_1X1,
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${w}" xmlns:r="${r}" ` +
          'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
          'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
          `xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}</w:body></w:document>`
      ),
    })
  );
}

async function open(page: Page, port: number, document: Buffer, pictures: number): Promise<void> {
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(PAINTED_PAGE, { timeout: 30_000 });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open DOCX', exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name: 'drawing-typing.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: document,
  });
  await expect(page.locator(PICTURES)).toHaveCount(pictures);
}

/**
 * Select the drawing `index` with a press near its frame's corner. The pages keep the keyboard
 * after the press; with `overlay`, the selection overlay takes it, as a press on the frame or
 * Tab does.
 */
async function select(page: Page, index: number, overlay = false): Promise<void> {
  await page
    .locator('.docx-pages [data-drawing-node-id]')
    .nth(index)
    .click({ position: { x: 3, y: 3 } });
  await expect(page.locator(OVERLAY)).toHaveCount(1);
  if (overlay) await page.locator(OVERLAY).focus();
  // Without that, the pages keep the keyboard, so an input method composes there.
  else await expect.poll(() => page.evaluate(pagesFocused)).toBe(true);
}

const pagesFocused = () => !!document.activeElement?.closest('.docx-pages');

const pagesText = (page: Page) =>
  page.evaluate(() => document.querySelector('.docx-pages')?.textContent ?? '');

const adapters = [
  {
    name: 'React',
    port: (metadata: Record<string, unknown>) => Number(metadata.reactPort ?? 5273),
  },
  { name: 'Vue', port: (metadata: Record<string, unknown>) => Number(metadata.vuePort ?? 5274) },
];

for (const adapter of adapters) {
  test.describe(`${adapter.name}: typing on a selected drawing`, () => {
    for (const where of ['the pages', 'the overlay'] as const) {
      test(`a key and Enter leave an inline picture selected from ${where}`, async ({
        page,
      }, testInfo) => {
        await open(page, adapter.port(testInfo.config.metadata), inlinePictureDocument(), 1);
        await select(page, 0, where === 'the overlay');
        await page.keyboard.type('xy');
        await page.keyboard.press('Enter');
        await expect(page.locator(OVERLAY)).toHaveCount(1);
        expect(await pagesText(page)).toBe('HeadTail');
        await expect(page.locator(PICTURES)).toHaveCount(1);
        // The picture still takes its keys: an arrow key leaves it, and typing lands there.
        await page.keyboard.press('ArrowRight');
        await expect(page.locator(OVERLAY)).toHaveCount(0);
        await page.keyboard.type('z');
        await expect.poll(() => pagesText(page)).toBe('HeadzTail');
      });

      test(`an input method composition leaves an inline picture selected from ${where}`, async ({
        page,
      }, testInfo) => {
        await open(page, adapter.port(testInfo.config.metadata), inlinePictureDocument(), 1);
        await select(page, 0, where === 'the overlay');
        const client = await page.context().newCDPSession(page);
        const compose = async () => {
          // The key an input method takes first, then its composition and commit.
          await client.send('Input.dispatchKeyEvent', {
            type: 'rawKeyDown',
            key: 'Process',
            code: 'KeyK',
            windowsVirtualKeyCode: 229,
            nativeVirtualKeyCode: 229,
          });
          for (const text of ['ㅎ', '하', '한']) {
            await client.send('Input.imeSetComposition', {
              text,
              selectionStart: text.length,
              selectionEnd: text.length,
            });
          }
          await client.send('Input.insertText', { text: '한' });
        };
        await compose();
        await expect.poll(() => pagesText(page)).toBe('HeadTail');
        await expect(page.locator(OVERLAY)).toHaveCount(1);
        await expect(page.locator(PICTURES)).toHaveCount(1);
        // After an arrow key leaves the picture, the input method composes in the text.
        await page.keyboard.press('ArrowRight');
        await expect(page.locator(OVERLAY)).toHaveCount(0);
        await compose();
        await expect.poll(() => pagesText(page)).toBe('Head한Tail');
        await expect(page.locator(PICTURES)).toHaveCount(1);
      });

      test(`Backspace deletes an inline picture from ${where}`, async ({ page }, testInfo) => {
        await open(page, adapter.port(testInfo.config.metadata), inlinePictureDocument(), 1);
        await select(page, 0, where === 'the overlay');
        await page.keyboard.press('Backspace');
        await expect(page.locator(PICTURES)).toHaveCount(0);
        expect(await pagesText(page)).toBe('HeadTail');
        await page.keyboard.press('ControlOrMeta+z');
        await expect(page.locator(PICTURES)).toHaveCount(1);
      });
    }

    test('a key goes after the text of a selected text box, and a floating picture keeps it', async ({
      page,
    }, testInfo) => {
      await open(page, adapter.port(testInfo.config.metadata), drawingPasteFixture(), 1);
      await select(page, 2, true);
      await page.keyboard.type('New');
      await expect.poll(() => pagesText(page)).toContain('BoxedNew');
      expect(await pagesText(page)).toContain('AlphaBravoCharlieDelta');

      await select(page, 0, true);
      const before = await pagesText(page);
      await page.keyboard.press('x');
      await expect(page.locator(OVERLAY)).toBeFocused();
      expect(await pagesText(page)).toBe(before);
    });

    test('an arrow key from the pages nudges a floating picture', async ({ page }, testInfo) => {
      await open(page, adapter.port(testInfo.config.metadata), drawingPasteFixture(), 1);
      await select(page, 0);
      const overlay = page.locator(`${OVERLAY} .docx-image-selection-overlay__frame`);
      const before = await overlay.boundingBox();
      await page.keyboard.press('ArrowRight');
      await expect.poll(async () => (await overlay.boundingBox())?.x).toBeGreaterThan(before!.x);
      await expect(page.locator(OVERLAY)).toHaveCount(1);
      expect(await pagesText(page)).toContain('AlphaBravoCharlieDelta');
    });

    test('a pasted image file replaces a selected inline picture', async ({ page }, testInfo) => {
      await open(page, adapter.port(testInfo.config.metadata), inlinePictureDocument(), 1);
      await select(page, 0);
      const name = () =>
        page.evaluate(() =>
          document
            .querySelector('.docx-pages [data-drawing-node-id]')
            ?.getAttribute('data-drawing-node-id')
        );
      const before = await name();
      const prevented = await page.evaluate((base64) => {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        const data = new DataTransfer();
        data.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
        const event = new ClipboardEvent('paste', {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        });
        (document.activeElement ?? document.body).dispatchEvent(event);
        return event.defaultPrevented;
      }, PNG_1X1.toString('base64'));
      expect(prevented).toBe(true);
      await expect.poll(name).not.toBe(before);
      await expect(page.locator(PICTURES)).toHaveCount(1);
      expect(await pagesText(page)).toBe('HeadTail');
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(name).toBe(before);
      await expect(page.locator(PICTURES)).toHaveCount(1);
    });
  });
}
