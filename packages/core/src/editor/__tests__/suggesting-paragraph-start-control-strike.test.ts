// A suggested deletion from the start of a paragraph through its mark proposes a control that
// starts the paragraph as a whole: the `w:sdt` goes inside one `w:del`. Accepting removes the
// control with its paragraph; rejecting restores both. Struck from inside, Accept left an empty
// control shell in the joined paragraph.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { createDocxEditor } from '../docx-editor.ts';
import { docx } from './paginated-surface-fixtures.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (text: string, properties = '') =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;
const LEADING = `<w:p>${control('Clause')}${run(' rest')}</w:p><w:p>${run('Next')}</w:p>`;
/** A control struck whole: the `w:sdt` inside one `w:del`. */
const STRUCK_WHOLE = /<w:del [^>]*><w:sdt>/;
/** A control struck from inside: a `w:del` inside its content. */
const STRUCK_INSIDE = /<w:sdtContent><w:del /;

const mounted: (() => void)[] = [];
afterEach(() => mounted.splice(0).forEach((cleanup) => cleanup()));

function mount(body: string, bytes = docx(`${body}<w:sectPr/>`)) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    imageDecodePort: {
      async decode() {
        return { pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 };
      },
    },
    document: bytes,
    author: 'Ada',
    fonts: [],
  });
  mounted.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  surface.setEditingMode('suggest');
  return { editor, surface };
}

type Surface = ReturnType<typeof mount>['surface'];

function deleteRange(surface: Surface, from: [number, number], to: [number, number]): void {
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[from[0]]!, offset: from[1] },
    head: { paragraphId: ids[to[0]]!, offset: to[1] },
  });
  surface.deleteForward();
  expect(surface.state().lastRejection ?? null).toBeNull();
}

const xmlOf = (surface: Surface) => serializeOoxmlPart(surface.session.part());

function decide(surface: Surface, accept: boolean): void {
  const op = accept ? 'acceptAllRevisions' : 'rejectAllRevisions';
  expect(surface.session.applyTreeOps([{ op }]).committed).toBe(true);
}

describe('a suggested deletion from a paragraph start over a leading control', () => {
  test('strikes the control whole, and Accept leaves no control', () => {
    const { surface } = mount(LEADING);
    deleteRange(surface, [0, 0], [1, 0]);
    const xml = xmlOf(surface);
    expect(xml).toMatch(STRUCK_WHOLE);
    expect(xml).not.toMatch(STRUCK_INSIDE);
    decide(surface, true);
    expect(surface.session.bodyText()).toBe('Next');
    expect(xmlOf(surface)).not.toContain('<w:sdt>');
  });

  test('Reject restores the control and its paragraph', () => {
    const { surface } = mount(LEADING);
    deleteRange(surface, [0, 0], [1, 0]);
    decide(surface, false);
    expect(surface.session.bodyText()).toBe('Clause rest\nNext');
    expect(xmlOf(surface).match(/<w:sdt>/g)).toHaveLength(1);
  });

  test('survives save and reopen, and Accept there leaves no control', async () => {
    const { editor } = mount(LEADING);
    deleteRange(editor.surface!, [0, 0], [1, 0]);
    const again = mount('', new Uint8Array(await editor.save())).surface;
    expect(xmlOf(again)).toMatch(STRUCK_WHOLE);
    decide(again, true);
    expect(again.session.bodyText()).toBe('Next');
  });

  test('typing over the range proposes the control whole beside the new text', () => {
    const { surface } = mount(LEADING);
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 0 },
      head: { paragraphId: ids[1]!, offset: 0 },
    });
    surface.type('Z');
    expect(xmlOf(surface)).toMatch(STRUCK_WHOLE);
    decide(surface, true);
    expect(surface.session.bodyText()).toBe('ZNext');
    expect(xmlOf(surface)).not.toContain('<w:sdt>');
  });

  test('undo restores the control, and redo strikes it whole again', () => {
    const { surface } = mount(LEADING);
    const before = xmlOf(surface);
    deleteRange(surface, [0, 0], [1, 0]);
    const struck = xmlOf(surface);
    surface.undo();
    expect(xmlOf(surface)).toBe(before);
    surface.redo();
    expect(xmlOf(surface)).toBe(struck);
  });

  test('over three paragraphs, Accept leaves only the rest of the last one', () => {
    const { surface } = mount(
      `<w:p>${control('Clause')}${run(' rest')}</w:p><w:p>${control('Middle')}</w:p><w:p>${run('Next')}</w:p>`
    );
    deleteRange(surface, [0, 0], [2, 2]);
    expect(xmlOf(surface).match(/<w:del [^>]*><w:sdt>/g)).toHaveLength(2);
    decide(surface, true);
    expect(surface.session.bodyText()).toBe('xt');
    expect(xmlOf(surface)).not.toContain('<w:sdt>');
  });

  test('in a table cell, Accept leaves no control', () => {
    const { surface } = mount(
      '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
        `<w:p>${control('Clause')}${run(' rest')}</w:p><w:p>${run('Next')}</w:p>` +
        '</w:tc></w:tr></w:tbl><w:p/>'
    );
    deleteRange(surface, [0, 0], [1, 0]);
    expect(xmlOf(surface)).toMatch(STRUCK_WHOLE);
    decide(surface, true);
    expect(xmlOf(surface)).not.toContain('<w:sdt>');
  });

  test('a control that holds another pending change is struck from inside, not refused', () => {
    // A deletion cannot hold another revision, so the store strikes such a control from inside.
    const pending =
      '<w:del w:id="9" w:author="Bob" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>XX</w:delText></w:r></w:del>';
    const { surface } = mount(
      `<w:p><w:sdt><w:sdtPr/><w:sdtContent>${run('Cla')}${pending}${run('use')}</w:sdtContent></w:sdt>${run(' rest')}</w:p><w:p>${run('Next')}</w:p>`
    );
    deleteRange(surface, [0, 0], [1, 0]);
    const xml = xmlOf(surface);
    expect(xml).toMatch(STRUCK_INSIDE);
    expect(xml).not.toMatch(STRUCK_WHOLE);
    expect(xml).toContain('<w:delText>Cla</w:delText>');
  });

  test('a control that holds an equation is struck from inside, not refused', () => {
    const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
    const equation = `<m:oMath xmlns:m="${M}"><m:r><m:t>x</m:t></m:r></m:oMath>`;
    const { surface } = mount(
      `<w:p><w:sdt><w:sdtPr/><w:sdtContent>${run('Cla')}${equation}${run('use')}</w:sdtContent></w:sdt>${run(' rest')}</w:p><w:p>${run('Next')}</w:p>`
    );
    deleteRange(surface, [0, 0], [1, 0]);
    expect(xmlOf(surface)).not.toMatch(STRUCK_WHOLE);
    expect(xmlOf(surface)).toContain('<w:delText>Cla</w:delText>');
  });

  test('a control locked against removal is still struck from inside', () => {
    const { surface } = mount(
      `<w:p>${control('Clause', '<w:lock w:val="sdtLocked"/>')}${run(' rest')}</w:p><w:p>${run('Next')}</w:p>`
    );
    deleteRange(surface, [0, 0], [1, 0]);
    const xml = xmlOf(surface);
    expect(xml).toMatch(STRUCK_INSIDE);
    expect(xml).not.toMatch(STRUCK_WHOLE);
  });
});
