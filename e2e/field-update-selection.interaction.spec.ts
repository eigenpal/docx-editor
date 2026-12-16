// Browser-level regression: "Update all fields" from the context menu keeps the caret.
//
// The update writes a REF result (ECMA-376 Part 1, §17.16.5.51) and rebuilds a dirty TOC
// (§17.16.5.68) in the body. The header and footer parts (§11.3.9, §11.3.6; `CT_HdrFtr`,
// §17.10.4, §17.10.3) hold PAGE fields (§17.16.5.44), which the update does not write. The
// repaint replaces the painted nodes that hold the native selection, and the browser then
// reports a caret that it collapsed into another node. The model must stay the newer of the
// two: the caret stays at the field in the body, and undo returns it there.

import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inner: string, style = '') =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inner}</w:p>`;
const field = (instr: string, result: string, dirty = false) =>
  `<w:r><w:fldChar w:fldCharType="begin"${dirty ? ' w:dirty="true"' : ''}/></w:r>` +
  `<w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  (result ? run(result) : '') +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

/** "See " (4 units), the REF atom, " end". */
const FIELD_START = 4;

const body =
  p(field('TOC \\o "1-1" \\h \\z \\u', '', true)) +
  p(run('Heading'), 'Heading1') +
  p(`<w:bookmarkStart w:id="1" w:name="PolicyName"/>${run('NEW NAME')}<w:bookmarkEnd w:id="1"/>`) +
  p(run('Filler text.')).repeat(45) +
  p(`${run('See ')}${field('REF PolicyName', 'OLD NAME', true)}${run(' end')}`);

const parts = {
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
      `<Override PartName="/word/styles.xml" ContentType="${WML}.styles+xml"/>` +
      `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/>` +
      `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/></Types>`
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
  ),
  'word/_rels/document.xml.rels': strToU8(
    `<Relationships xmlns="${REL}">` +
      `<Relationship Id="rIdS" Type="${R}/styles" Target="styles.xml"/>` +
      `<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>` +
      `<Relationship Id="rIdF" Type="${R}/footer" Target="footer1.xml"/></Relationships>`
  ),
  'word/styles.xml': strToU8(
    `<w:styles xmlns:w="${W}">` +
      '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
      '</w:styles>'
  ),
  'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${W}">${p(field('PAGE', '1'))}</w:ftr>`),
};
const fixture = (content: string, header: string) =>
  zipSync({
    ...parts,
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${p(header)}</w:hdr>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${content}<w:sectPr>` +
        '<w:headerReference w:type="default" r:id="rIdH"/>' +
        '<w:footerReference w:type="default" r:id="rIdF"/></w:sectPr></w:body></w:document>'
    ),
  });

interface ModelState {
  readonly anchor: { readonly paragraphId: string; readonly offset: number };
  readonly head: { readonly paragraphId: string; readonly offset: number };
  readonly scope: string;
}

async function modelState(page: Page): Promise<ModelState> {
  return page.evaluate(() => {
    const surface = (window.__DOCX_EDITOR_E2E__!.getEditor() as DocxEditorInstance).surface!;
    const { anchor, head } = surface.state().selection;
    return { anchor, head, scope: surface.storyScope().kind };
  });
}

/** Two frames, so queued `selectionchange` events and deferred paints have landed. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function open(page: Page, bytes: Uint8Array) {
  // The React demo port; `EDITOR_SMOKE_REACT_PORT` moves it (see editor-smoke.config.ts).
  const port = test.info().config.metadata.reactPort ?? 5273;
  await page.goto(`http://localhost:${port}/?e2e=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__DOCX_EDITOR_E2E__?.ready() === true);
  await page.evaluate((data) => {
    window.__DOCX_EDITOR_E2E__!.getEditor()!.load(new Uint8Array(data));
  }, Array.from(bytes));
}

test('Update all fields from the context menu keeps the caret at the field, and undo too', async ({
  page,
}) => {
  await open(page, fixture(body, run('Page ') + field('PAGE', '1')));
  // `load` returns before the new document is in the store: wait until the session holds the
  // fixture, with its stale REF as the last body paragraph.
  await page.waitForFunction(() => {
    const surface = (window.__DOCX_EDITOR_E2E__?.getEditor() as DocxEditorInstance | null)?.surface;
    return !!surface && surface.session.bodyText().includes('Filler text.');
  });

  // Put the caret at the start of the stale result on the last page, with the focus in the
  // pages, so the native selection sits in the painted nodes of the field.
  await page.evaluate((offset) => {
    const editor = window.__DOCX_EDITOR_E2E__!.getEditor() as DocxEditorInstance;
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds().at(-1)!;
    surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
    editor.focus();
  }, FIELD_START);
  const result = page
    .locator('.docx-page [data-paragraph-id][data-start="4"]')
    .filter({ hasText: 'OLD' })
    .last();
  await result.scrollIntoViewIfNeeded();
  await settle(page);
  const box = (await result.boundingBox())!;
  // The left quarter of the result: a press there names the field start.
  const x = box.x + box.width / 4;
  const y = box.y + box.height / 2;
  const before = await modelState(page);
  expect(before.anchor.offset).toBe(FIELD_START);
  expect(before.scope).toBe('body');

  await page.mouse.click(x, y, { button: 'right' });
  await page.getByRole('menuitem', { name: /Update all fields/i }).click();
  await expect(page.locator('.docx-page').getByText('OLD NAME')).toHaveCount(0);
  await settle(page);
  expect(await modelState(page)).toEqual(before);

  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.docx-page').getByText('OLD', { exact: false })).not.toHaveCount(0);
  await settle(page);
  expect(await modelState(page)).toEqual(before);
});

// Complex fields use fldChar (CT_FldChar §17.16.18) and instrText (CT_Text
// §17.16.23). Each F9 reads the nested REF (§17.16.5.51) in the formula
// (§17.16.3) from bookmarkStart (CT_Bookmark §17.13.6.2) through bookmarkEnd
// (CT_MarkupRange §17.13.6.1).
// The running STYLEREF (§17.16.5.59) follows edits without an explicit update.
test('F9 uses edited inputs, keeps the neighboring result, and saves one undoable calculation', async ({
  page,
}) => {
  const marker = (name: string) => '<w:r><w:fldChar w:fldCharType="' + name + '"/></w:r>';
  const total =
    marker('begin') +
    '<w:r><w:instrText xml:space="preserve"> = </w:instrText></w:r>' +
    field('REF Price', '9') +
    '<w:r><w:instrText xml:space="preserve"> * 7 </w:instrText></w:r>' +
    marker('separate') +
    run('Stale') +
    marker('end');
  const content =
    p(run('Invoice'), 'Heading1') +
    p('<w:bookmarkStart w:id="1" w:name="Price"/>' + run('12') + '<w:bookmarkEnd w:id="1"/>') +
    p(run('Total ') + total + run(' and ') + field('= INT(0.29 * 100)', 'Neighbor'));
  await open(page, fixture(content, field('STYLEREF 1', 'Saved heading')));
  const header = page.locator('.docx-page [data-docx-hf="header"]');
  const paper = page.locator('.docx-page');
  const result = (value: string) => paper.getByText(value, { exact: true });
  // Painted lines receive pointer input for their text spans. Click the
  // left quarter of the visible text to place the caret before the field.
  async function clickText(value: string) {
    const target = result(value).and(page.locator('[data-paragraph-id^="/word/document.xml#"]'));
    await expect(target).toBeVisible();
    const box = (await target.boundingBox())!;
    await page.mouse.click(box.x + box.width / 4, box.y + box.height / 2);
  }
  await expect(header).toContainText('Invoice');
  await clickText('Stale');
  await page.keyboard.press('F9');
  await expect(result('84')).toBeVisible();
  await expect(result('Neighbor')).toBeVisible();
  await clickText('12');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.insertText('0');
  await expect(paper).toContainText('102');
  await clickText('84');
  await page.keyboard.press('F9');
  await expect(result('714')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(result('84')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(result('714')).toBeVisible();
  await clickText('Invoice');
  await page.keyboard.press('Home');
  await page.keyboard.insertText('Coastal ');
  await expect(header).toContainText('Coastal Invoice');
  const saved = await page.evaluate(async () => {
    const editor = window.__DOCX_EDITOR_E2E__!.getEditor() as DocxEditorInstance;
    return Array.from(new Uint8Array(await editor.save()));
  });
  await open(page, Uint8Array.from(saved));
  await expect(header).toContainText('Coastal Invoice');
  await expect(result('714')).toBeVisible();
  await expect(result('Neighbor')).toBeVisible();
  // Truncation (INT, §17.16.3.4) must see all 29 cents after reopening.
  await clickText('Neighbor');
  await page.keyboard.press('F9');
  await expect(result('29')).toBeVisible();
  await expect(result('714')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(result('Neighbor')).toBeVisible();
});
