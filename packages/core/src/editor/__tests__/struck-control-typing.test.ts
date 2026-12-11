// Typing with the caret inside a content control that a tracked deletion strikes whole.
//
// The control is deleted content (`w:del` > `w:sdt`), so it does not own the keystroke. The
// text lands where it lands from any struck text: after the deletion from an interior or
// trailing caret, before it from a leading one. It never goes into the struck control as
// `w:t`, and never as a tracked insertion nested in someone else's deletion.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { createDocxEditor } from '../docx-editor.ts';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { docx, mount } from './paginated-surface-fixtures.ts';

afterEach(() => {
  document.getSelection()?.removeAllRanges();
});

const DEL = '<w:del w:id="7" w:author="Carol" w:date="2026-03-26T11:00:00Z">';
const sdt = (content: string, properties = '') =>
  `<w:sdt><w:sdtPr><w:id w:val="9"/>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
/** "Head " [5,14) control "ClaXYZuse" " tail". */
const paragraph = (control: string) =>
  '<w:p><w:r><w:t xml:space="preserve">Head </w:t></w:r>' +
  control +
  '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>';

const STRUCK = paragraph(DEL + sdt('<w:r><w:delText>ClaXYZuse</w:delText></w:r>') + '</w:del>');
const STRUCK_PROMPT = paragraph(
  DEL +
    sdt(
      '<w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:delText>ClaXYZuse</w:delText></w:r>',
      '<w:showingPlcHdr/>'
    ) +
    '</w:del>'
);
const INNER = paragraph(sdt(DEL + '<w:r><w:delText>ClaXYZuse</w:delText></w:r></w:del>'));

function open(body: string, mode: 'edit' | 'suggest'): PaginatedSurface {
  const { surface } = mount(body);
  if (mode === 'suggest') {
    surface.setAuthor('Bob');
    surface.setEditingMode('suggest');
  }
  return surface;
}

function caret(surface: PaginatedSurface, offset: number): void {
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

function xmlOf(surface: PaginatedSurface): string {
  return serializeOoxmlPart(surface.session.part());
}

/** The deletion keeps only struck text: no live `w:t`, no nested insertion. */
function expectStruckOnly(xml: string): void {
  const deletion = /<w:del\b[^>]*>(.*?)<\/w:del>/.exec(xml)?.[1] ?? '';
  expect(deletion).toContain('<w:delText>ClaXYZuse</w:delText>');
  expect(deletion).not.toMatch(/<w:t[ >]|<w:ins\b/);
}

describe('typing in a control struck whole by a tracked deletion', () => {
  for (const mode of ['edit', 'suggest'] as const) {
    for (const [offset, expected, landing] of [
      [5, 'Head WClaXYZuse tail', 6],
      [8, 'Head ClaXYZuseW tail', 15],
      [11, 'Head ClaXYZuseW tail', 15],
      [14, 'Head ClaXYZuseW tail', 15],
    ] as const) {
      test(`${mode}: a caret at ${offset} types beside the deletion`, () => {
        const surface = open(STRUCK, mode);
        caret(surface, offset);
        surface.type('W');
        expect(surface.session.bodyText()).toBe(expected);
        expect(surface.state().selection.head.offset).toBe(landing);
        expect(surface.state().lastRejection ?? null).toBeNull();
        const xml = xmlOf(surface);
        expectStruckOnly(xml);
        if (mode === 'suggest') expect(xml).toMatch(/<w:ins [^>]*w:author="Bob"[^>]*><w:r><w:t>W/);
      });
    }

    test(`${mode}: a one-line paste types beside the deletion, and undo restores the paragraph`, () => {
      const surface = open(STRUCK, mode);
      caret(surface, 11);
      surface.insertPlainText('PQ');
      expect(surface.session.bodyText()).toBe('Head ClaXYZusePQ tail');
      expectStruckOnly(xmlOf(surface));
      surface.undo();
      expect(surface.session.bodyText()).toBe('Head ClaXYZuse tail');
      expectStruckOnly(xmlOf(surface));
    });

    // In suggesting mode, a selection that covers the whole struck control replaces nothing
    // live: the struck text stays, and the typed or pasted text lands after the deletion. In
    // editing mode, the replacement removes the struck text, as it does for any deleted text.
    for (const [name, write, typed] of mode === 'edit'
      ? []
      : ([
          ['typing', (surface: PaginatedSurface) => surface.type('W'), 'W'],
          ['a paste', (surface: PaginatedSurface) => surface.insertPlainText('PQ'), 'PQ'],
        ] as const)) {
      test(`${mode}: ${name} over the whole struck control lands after the deletion`, () => {
        const surface = open(STRUCK, mode);
        const paragraphId = surface.session.paragraphIds()[0]!;
        surface.setSelection({
          anchor: { paragraphId, offset: 5 },
          head: { paragraphId, offset: 14 },
        });
        write(surface);
        expect(surface.session.bodyText()).toBe(`Head ClaXYZuse${typed} tail`);
        expect(surface.state().lastRejection ?? null).toBeNull();
        expectStruckOnly(xmlOf(surface));
      });
    }

    test(`${mode}: a tab inside the struck control lands after the deletion`, () => {
      const surface = open(STRUCK, mode);
      caret(surface, 11);
      surface.insertTab();
      const xml = xmlOf(surface);
      expectStruckOnly(xml);
      expect(xml).toMatch(/<\/w:del>(<w:ins\b[^>]*>)?<w:r>(<w:rPr\/>)?<w:tab\/>/);
    });

    test(`${mode}: typing at a struck prompt keeps the prompt struck`, () => {
      const surface = open(STRUCK_PROMPT, mode);
      caret(surface, 11);
      surface.type('W');
      expect(surface.session.bodyText()).toBe('Head ClaXYZuseW tail');
      const xml = xmlOf(surface);
      expect(xml).toContain('<w:showingPlcHdr/>');
      expectStruckOnly(xml);
    });

    test(`${mode}: a deletion inside a live control still types into the control`, () => {
      const surface = open(INNER, mode);
      caret(surface, 11);
      surface.type('W');
      expect(surface.session.bodyText()).toBe('Head ClaXYZuseW tail');
      expect(xmlOf(surface)).toMatch(
        /<\/w:del>(<w:ins\b[^>]*>)?<w:r><w:t>W<\/w:t><\/w:r>(<\/w:ins>)?<\/w:sdtContent>/
      );
    });
  }
});

test('a value command on a struck control refuses and names why', () => {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: docx(STRUCK),
  });
  try {
    const surface = editor.surface!;
    caret(surface, 11);
    const before = xmlOf(surface);
    expect(editor.exec({ type: 'setContentControlValue', value: 'W' })).toMatchObject({
      ok: false,
      code: 'unsupported',
      reason: 'the content control is deleted as a tracked change',
    });
    expect(xmlOf(surface)).toBe(before);
  } finally {
    editor.destroy();
  }
});
