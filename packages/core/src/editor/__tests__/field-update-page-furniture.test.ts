// Update field on a page number in a footer. The PAGE field (ECMA-376 Part 1, §17.16.5.44) of a
// footer part (§11.3.6; `w:ftr`, `CT_HdrFtr`, §17.10.3) shows its own value on each page. One
// part serves every page, so no single cached result fits all of them. Update field on such a
// field succeeds and writes nothing. The caret stays on the page where the user opened the
// footer, and undo has no step to take. A right-click in the open footer moves the caret to
// the press, so the menu acts on the field under the pointer.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { fieldEditorFixture } from './field-editor-fixture.ts';
import { hitTestStoryAtLocalPoint } from '../surface-scope.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inner: string) => `<w:p>${inner}</w:p>`;
const field = (instr: string, result: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  `<w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  run(result) +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
/** "Page " (5 units), then the PAGE field atom. */
const FIELD_AT = 5;
const FOOTER = `<w:ftr xmlns:w="${W}">${p(run('Page ') + field('PAGE', '1'))}</w:ftr>`;
const PAGE_BREAK = '<w:r><w:br w:type="page"/></w:r>';

/** Four pages, each split by a page break, with one footer that holds a PAGE field. */
function docx(footer = FOOTER): Uint8Array {
  const body = ['One', 'Two', 'Three', 'Four']
    .map((text, index) => p(run(text) + (index < 3 ? PAGE_BREAK : '')))
    .join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rIdF" Type="${R}/footer" Target="footer1.xml"/></Relationships>`
    ),
    'word/footer1.xml': strToU8(footer),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}<w:sectPr>` +
        '<w:footerReference w:type="default" r:id="rIdF"/></w:sectPr></w:body></w:document>'
    ),
  });
}

const { mount: openEditor, containerOf } = fieldEditorFixture();
function mount(footer = FOOTER): DocxEditorInstance {
  return openEditor(docx(footer));
}

/** Open the footer on page `pageIndex` and put the caret at `offset` in its paragraph. */
function caretInFooter(editor: DocxEditorInstance, pageIndex: number, offset: number) {
  const surface = editor.surface!;
  expect(surface.enterHeaderFooter({ rId: 'rIdF', pageIndex })).toBe(true);
  const at = { paragraphId: surface.state().selection.head.paragraphId, offset };
  surface.setSelection({ anchor: at, head: at });
  return surface.state().selection;
}

/** The page index of the painted element that holds the native caret, or null. */
function caretPage(editor: DocxEditorInstance): string | null {
  const anchor = document.getSelection()?.anchorNode ?? null;
  if (!anchor || !containerOf(editor).contains(anchor)) return null;
  const element = anchor.nodeType === 3 ? anchor.parentElement : (anchor as Element | null);
  return element?.closest('[data-page-index]')?.getAttribute('data-page-index') ?? null;
}

/** The text that the footer of page `pageIndex` paints. */
function paintedFooter(editor: DocxEditorInstance, pageIndex: number): string {
  return (
    containerOf(editor).querySelector(`[data-page-index="${pageIndex}"] [data-docx-hf="footer"]`)
      ?.textContent ?? ''
  );
}

async function footerXml(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/footer1.xml']!);
}

test('the footer of each page paints its own page number', () => {
  const other = mount(FOOTER.replace('Page ', 'Other '));
  expect(paintedFooter(other, 2)).toContain('Other 3');
  const editor = mount();
  expect(editor.surface!.layout().pages.length).toBe(4);
  expect(paintedFooter(editor, 0)).toContain('Page 1');
  expect(paintedFooter(editor, 2)).toContain('Page 3');
});

test('a caret at a footer PAGE field offers Update field, and the update writes nothing', async () => {
  const editor = mount();
  const surface = editor.surface!;
  const before = caretInFooter(editor, 2, FIELD_AT);
  const scope = surface.storyScope();
  expect(scope).toMatchObject({ kind: 'headerFooter' });
  expect(editor.snapshot().fieldUpdate?.atSelection).toBe(true);
  expect(surface.fieldUpdateRefusal('selection')).toBeNull();
  const canUndo = editor.snapshot().canUndo;
  const revision = surface.session.revisionFor(scope);
  const saved = await footerXml(editor);
  expect(saved).toContain('<w:t>1</w:t>');

  expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });

  // Nothing written, no undo step, and the caret stays on page 3 in the footer.
  expect(surface.session.revisionFor(scope)).toBe(revision);
  expect(editor.snapshot().canUndo).toBe(canUndo);
  expect(surface.state().selection).toEqual(before);
  expect(surface.storyScope()).toEqual(scope);
  expect(surface.headerFooterState()?.editing).toBe('footer');
  expect(caretPage(editor)).toBe('2');
  expect(paintedFooter(editor, 2)).toContain('Page 3');
  expect(await footerXml(editor)).toBe(saved);
});

test('F9 at a footer PAGE field keeps the caret on its page', () => {
  const editor = mount();
  const surface = editor.surface!;
  const before = caretInFooter(editor, 3, FIELD_AT + 1);
  expect(editor.snapshot().fieldUpdate?.atSelection).toBe(true);

  expect(surface.updateFields('selection')).toBe(true);

  expect(surface.state().selection).toEqual(before);
  expect(caretPage(editor)).toBe('3');
  expect(paintedFooter(editor, 3)).toContain('Page 4');
});

test('a footer caret away from the field offers no Update field', () => {
  const editor = mount();
  const surface = editor.surface!;
  caretInFooter(editor, 2, 1);
  expect(editor.snapshot().fieldUpdate?.atSelection).toBe(false);
  expect(surface.fieldUpdateRefusal('selection')).toMatchObject({ code: 'notFound' });
  expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: false, code: 'notFound' });
});

test('a body caret does not see the footer PAGE field', () => {
  const editor = mount();
  const surface = editor.surface!;
  const at = { paragraphId: surface.session.paragraphIds()[2]!, offset: 0 };
  surface.setSelection({ anchor: at, head: at });
  expect(editor.snapshot().fieldUpdate?.atSelection).toBe(false);
});

/**
 * A right-click at the PAGE field of the footer on page `pageIndex`. happy-dom paints no
 * geometry, so the press is placed from the layout: the first story point whose hit lands on
 * the field.
 */
function rightClickFooterField(editor: DocxEditorInstance, pageIndex: number): PointerEvent {
  const surface = editor.surface!;
  const layout = surface.layout();
  const story = layout.pages[pageIndex]!.footer!;
  const local = { x: 0, y: story.box.height / 2 };
  for (; local.x < story.box.width; local.x += 1) {
    const hit = hitTestStoryAtLocalPoint(layout, pageIndex, story, local);
    if (hit?.onGlyphs && hit.position.offset === FIELD_AT + 1) break;
  }
  expect(local.x).toBeLessThan(story.box.width);
  const scale = editor.getZoom() * (96 / 72);
  const event = new PointerEvent('pointerdown', {
    bubbles: true,
    cancelable: true,
    button: 2,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: (story.box.x + local.x) * scale,
    clientY: (story.box.y + local.y) * scale,
  });
  containerOf(editor).querySelector('.docx-pages')!.dispatchEvent(event);
  return event;
}

test('a right-click at the PAGE field of the open footer moves the caret there', () => {
  const editor = mount();
  const surface = editor.surface!;
  // A double-click on the footer text opens the footer with a word selected.
  expect(surface.enterHeaderFooter({ rId: 'rIdF', pageIndex: 2 })).toBe(true);
  const paragraphId = surface.state().selection.head.paragraphId;
  surface.setSelection({ anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset: 4 } });
  expect(editor.snapshot().fieldUpdate?.atSelection).toBe(false);

  const event = rightClickFooterField(editor, 2);

  expect(event.defaultPrevented).toBe(false);
  expect(surface.state().selection.head).toEqual({ paragraphId, offset: FIELD_AT + 1 });
  expect(surface.state().selection.anchor).toEqual(surface.state().selection.head);
  expect(editor.snapshot().fieldUpdate?.atSelection).toBe(true);
  expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
  expect(caretPage(editor)).toBe('2');
});

test('a right-click at the footer field of another page moves the open footer there', () => {
  const editor = mount();
  const surface = editor.surface!;
  caretInFooter(editor, 1, 1);

  rightClickFooterField(editor, 3);

  expect(surface.headerFooterState()?.editing).toBe('footer');
  expect(surface.state().selection.head.offset).toBe(FIELD_AT + 1);
  expect(editor.snapshot().fieldUpdate?.atSelection).toBe(true);
  expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
  expect(caretPage(editor)).toBe('3');
  expect(paintedFooter(editor, 3)).toContain('Page 4');
});

// fldLock (ST_OnOff §22.9.2.7) on fldChar (CT_FldChar §17.16.18) preserves the
// stored PAGE (§17.16.5.44) even when the footer appears on a later page.
test('a locked footer keeps its page number and refuses an update on that page', async () => {
  const editor = mount(
    FOOTER.replace('w:fldCharType="begin"', 'w:fldCharType="begin" w:fldLock="true"')
  );
  const before = caretInFooter(editor, 2, FIELD_AT + 1);
  expect(paintedFooter(editor, 2)).toContain('Page 1');
  expect(editor.can({ type: 'updateFields' })).toMatchObject({ ok: false, code: 'locked' });
  expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: false, code: 'locked' });
  expect(editor.surface!.state().selection).toEqual(before);
  expect(await footerXml(editor)).toContain('w:fldLock="true"');
});
