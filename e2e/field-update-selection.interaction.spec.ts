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

const bytes = zipSync({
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
  'word/header1.xml': strToU8(
    `<w:hdr xmlns:w="${W}">${p(run('Page ') + field('PAGE', '1'))}</w:hdr>`
  ),
  'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${W}">${p(field('PAGE', '1'))}</w:ftr>`),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}<w:sectPr>` +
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

test('Update all fields from the context menu keeps the caret at the field, and undo too', async ({
  page,
}) => {
  // The React demo port; `EDITOR_SMOKE_REACT_PORT` moves it (see editor-smoke.config.ts).
  const port = test.info().config.metadata.reactPort ?? 5273;
  await page.goto(`http://localhost:${port}/?e2e=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__DOCX_EDITOR_E2E__?.ready() === true);
  await page.evaluate((data) => {
    window.__DOCX_EDITOR_E2E__!.getEditor()!.load(new Uint8Array(data));
  }, Array.from(bytes));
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
