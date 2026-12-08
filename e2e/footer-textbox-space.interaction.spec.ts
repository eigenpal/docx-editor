// Browser-level regression: Space types a space in a footer text box (#2766).
//
// ECMA-376 Part 1: the footer part (§11.3.6; `ftr`, `CT_HdrFtr`, §17.10.3) anchors two
// floating text boxes (`wp:anchor`, `CT_Anchor`, §20.4.2.3), each with one paragraph in
// `w:txbxContent` (`CT_TxbxContent`, §20.4.2.38). The header part (§11.3.9; `hdr`, §17.10.4)
// holds one empty paragraph. After a typed character repaints the box, the browser
// can leave its caret on the page sheet, between blocks. A caret there is outside every
// painted line, so the browser handles Space as a scroll key and fires no `beforeinput`. The
// selection sync must put the caret back in the line: Space then inserts and does not scroll.

import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** A column-relative, page-positioned text box with one paragraph. */
const textBox = (id: number, topEmu: number, text: string) =>
  `<w:drawing><wp:anchor simplePos="0" relativeHeight="${id + 1}" behindDoc="0" locked="0" ` +
  'layoutInCell="1" allowOverlap="1" distT="0" distB="0" distL="0" distR="0">' +
  '<wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="column"><wp:posOffset>2400000</wp:posOffset></wp:positionH>' +
  `<wp:positionV relativeFrom="page"><wp:posOffset>${topEmu}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="3048000" cy="609600"/><wp:wrapNone/><wp:docPr name="Text Box ${id}" id="${id}"/>` +
  `<a:graphic><a:graphicData uri="${WPS}"><wps:wsp><wps:cNvSpPr txBox="1"/>` +
  '<wps:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
  '<a:solidFill><a:srgbClr val="EEEEEE"/></a:solidFill></wps:spPr>' +
  `<wps:txbx><w:txbxContent><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:txbxContent></wps:txbx>` +
  '<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing>';

const bytes = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
      `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/>` +
      `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/></Types>`
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
  ),
  'word/_rels/document.xml.rels': strToU8(
    `<Relationships xmlns="${REL}">` +
      `<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>` +
      `<Relationship Id="rIdF" Type="${R}/footer" Target="footer1.xml"/></Relationships>`
  ),
  'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}"><w:p/></w:hdr>`),
  'word/footer1.xml': strToU8(
    `<w:ftr xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}"><w:p><w:r>` +
      textBox(1, 4400000, 'Sample Name') +
      textBox(2, 5300000, 'Second box') +
      '</w:r></w:p></w:ftr>'
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p/><w:sectPr>` +
      '<w:headerReference w:type="default" r:id="rIdH"/>' +
      '<w:footerReference w:type="default" r:id="rIdF"/></w:sectPr></w:body></w:document>'
  ),
});

/** Two frames, so queued `selectionchange` events and deferred paints have landed. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** The painted line of the upper text box. */
const boxText = (page: Page) =>
  page.evaluate(
    () =>
      [...document.querySelectorAll('.docx-page .docx-line')]
        .map((line) => line.textContent ?? '')
        .find((text) => text.startsWith('Sample')) ?? null
  );

test.use({ viewport: { width: 720, height: 460 } });

test('Space after typed text in a footer text box inserts a space and keeps the scroll', async ({
  page,
}) => {
  // The React demo port; `EDITOR_SMOKE_REACT_PORT` moves it (see editor-smoke.config.ts).
  const port = test.info().config.metadata.reactPort ?? 5273;
  await page.goto(`http://localhost:${port}/?e2e=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__DOCX_EDITOR_E2E__?.ready() === true);
  await page.evaluate((data) => {
    window.__DOCX_EDITOR_E2E__!.getEditor()!.load(new Uint8Array(data));
  }, Array.from(bytes));
  const box = page.locator('.docx-page').getByText('Sample Name').first();
  await expect(box).toBeVisible();
  // A font or layout pass can repaint the box while the scroll runs: retry on a fresh node.
  await expect(() => box.scrollIntoViewIfNeeded({ timeout: 1000 })).toPass();
  await settle(page);

  const rect = (await box.boundingBox())!;
  await page.mouse.dblclick(rect.x + rect.width * 0.7, rect.y + rect.height / 2);
  await page.keyboard.press('End');
  await page.keyboard.type('x');
  await expect.poll(() => boxText(page)).toBe('Sample Namex');
  await settle(page);

  const scroller = page.locator('.docx-editor__scroll-container').first();
  const scrollTop = () => scroller.evaluate((element) => element.scrollTop);
  const before = await scrollTop();
  await page.keyboard.press('Space');
  await expect.poll(() => boxText(page)).toBe('Sample Namex ');
  await settle(page);
  expect(await scrollTop()).toBe(before);
});
