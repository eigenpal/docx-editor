import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer } from '../../layout/fixed-measurer.ts';
import { setDeferredLayoutForTest } from '../surface-deferred-layout.ts';
import { updateSurfaceMeasurement } from '../surface-measurement.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import {
  completeProgressiveOpen,
  continueProgressiveOpen,
  progressiveOpenPending,
} from '../surface-progressive-open.ts';
import { docx, formatDefaultsDocx } from './paginated-surface-fixtures.ts';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

let surface: PaginatedSurface;
let scroller: HTMLElement;
function open(last = '', extra = '') {
  scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  const paragraphs = Array.from(
    { length: 128 },
    (_, i) => `<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Line ${i}</w:t></w:r></w:p>`
  ).join('');
  const end = last ? `<w:p><w:r><w:t>${last}</w:t></w:r></w:p>` : '<w:p/>';
  const mounted = mountPaginatedSurface(container, docx(paragraphs + extra + end + '<w:sectPr/>'), {
    progressiveOpen: true,
  } as Parameters<typeof mountPaginatedSurface>[2]);
  if (!mounted.ok) throw new Error(mounted.reason);
  surface = mounted.surface;
  expect(progressiveOpenPending(surface)).toBe(true);
  const ids = surface.session.paragraphIds();
  const expected = {
    anchor: { paragraphId: ids[0], offset: 0 },
    head: { paragraphId: ids.at(-1), offset: last.length },
  };
  surface.selectAll();
  expect(surface.state().selection).toEqual(expected);
  expect(progressiveOpenPending(surface)).toBe(true);
  return expected;
}

afterEach(() => {
  surface.destroy();
  scroller.remove();
});

test('the native echo and a later paint keep unplaced paragraphs in Select All', async () => {
  const selection = open();
  const before = serializeOoxmlPart(surface.session.part());
  await new Promise((resolve) => setTimeout(resolve, 10));
  document.dispatchEvent(new Event('selectionchange'));
  continueProgressiveOpen(surface, 0);
  expect(surface.state().selection).toEqual(selection);
  surface.deleteBackward();
  expect(surface.session.bodyText()).toBe('');
  expect(surface.session.paragraphIds()).toEqual([selection.head.paragraphId!]);
  completeProgressiveOpen(surface);
  surface.undo();
  expect(progressiveOpenPending(surface)).toBe(true);
  expect(surface.state().selection).toEqual(selection);
  expect(serializeOoxmlPart(surface.session.part())).toBe(before);
  completeProgressiveOpen(surface);
  expect(surface.state().selection).toEqual(selection);
  expect(surface.selectedText()).toContain('Line 127');
  surface.redo();
  expect(surface.session.bodyText()).toBe('');
});

for (const duringOpen of [true, false]) {
  for (const edge of ['start', 'end'])
    test(
      'Select All protects hidden text at the ' +
        edge +
        ' ' +
        (duringOpen ? 'during' : 'after') +
        ' opening',
      () => {
        scroller = document.createElement('div');
        scroller.className = 'docx-editor__scroll-container';
        const container = scroller.appendChild(document.createElement('div'));
        document.body.append(scroller);
        const first =
          '<w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr>' +
          '<w:r><w:rPr><w:vanish/></w:rPr><w:t>secret</w:t></w:r></w:p>';
        const last =
          '<w:p><w:r><w:t>Tail</w:t></w:r>' +
          '<w:r><w:rPr><w:rStyle w:val="Hidden"/></w:rPr><w:t>secret</w:t></w:r></w:p>';
        const files = unzipSync(
          formatDefaultsDocx(
            (edge === 'start' ? first : '') +
              '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Line</w:t></w:r></w:p>'.repeat(
                128
              ) +
              '<w:p><w:r><w:br/></w:r></w:p>' +
              (edge === 'end' ? last : '<w:p/>') +
              '<w:sectPr/>'
          )
        );
        files['word/styles.xml'] = strToU8(
          strFromU8(files['word/styles.xml']!).replace(
            '</w:styles>',
            '<w:style w:type="character" w:styleId="Hidden"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>'
          )
        );
        const mounted = mountPaginatedSurface(container, zipSync(files), {
          progressiveOpen: true,
        } as Parameters<typeof mountPaginatedSurface>[2]);
        if (!mounted.ok) throw new Error(mounted.reason);
        surface = mounted.surface;
        expect(progressiveOpenPending(surface)).toBe(true);
        if (!duringOpen) completeProgressiveOpen(surface);
        surface.selectAll();
        expect(surface.state().selection.head.offset).toBe(edge === 'end' ? 4 : 0);
        if (edge === 'start')
          expect(surface.state().selection.anchor.paragraphId).toBe(
            surface.session.paragraphIds()[1]!
          );
        surface.deleteBackward();
        const xml = serializeOoxmlPart(surface.session.part());
        expect(xml).toContain('secret');
        expect(xml).not.toContain('Tail');
      }
    );
}

test('Select All removes an unplaced bookmark and break while pages are opening', () => {
  const selection = open(
    'Tail',
    '<w:p><w:bookmarkStart w:id="1" w:name="section"/><w:r><w:t>Title</w:t></w:r></w:p>' +
      '<w:bookmarkEnd w:id="1"/><w:p><w:r><w:t>First</w:t><w:br/><w:t>Second</w:t></w:r></w:p>'
  );
  const before = serializeOoxmlPart(surface.session.part());
  surface.deleteForward();
  expect(surface.session.paragraphIds()).toEqual([selection.head.paragraphId!]);
  expect(surface.session.bodyText()).toBe('');
  surface.undo();
  expect(serializeOoxmlPart(surface.session.part())).toBe(before);
  expect(surface.state().selection).toEqual(selection);
  const copy = surface.copyFlavours();
  expect(copy.text).toContain('First');
  expect(copy.text).toContain('Second');
  expect(copy.text).toEndWith('Tail');
});

test('Select All includes the unplaced text of a nonempty last paragraph', () => {
  const selection = open('Last line 😀');
  const before = serializeOoxmlPart(surface.session.part());
  surface.deleteBackward();
  expect(surface.session.bodyText()).toBe('');
  expect(surface.session.paragraphIds()).toEqual([selection.head.paragraphId!]);
  surface.undo();
  completeProgressiveOpen(surface);
  expect(surface.state().selection).toEqual(selection);
  expect(surface.selectedText()).toEndWith('Last line 😀');
  expect(serializeOoxmlPart(surface.session.part())).toBe(before);
});

test('Undo resumes the original pages when Backspace interrupts a font update during opening', () => {
  const expected = open('Last');
  const before = serializeOoxmlPart(surface.session.part());
  const restore = setDeferredLayoutForTest(1, 0);
  try {
    updateSurfaceMeasurement(surface, { measurer: createFixedMeasurer(7, 17), producer: 'active' });
    expect(scroller.querySelector('[data-docx-layout-pending]')).not.toBeNull();
    surface.deleteBackward();
    expect(surface.session.bodyText()).toBe('');
    completeProgressiveOpen(surface);
    surface.undo();
    expect(progressiveOpenPending(surface)).toBe(true);
    expect(surface.state().selection).toEqual(expected);
    expect(serializeOoxmlPart(surface.session.part())).toBe(before);
    completeProgressiveOpen(surface);
    expect(surface.selectedText()).toEndWith('Last');
    surface.redo();
    expect(surface.session.bodyText()).toBe('');
  } finally {
    restore();
  }
});

test('copy and replace use the whole selection during opening', () => {
  open();
  expect(surface.copyFlavours().text).toContain('Line 127');
  expect(progressiveOpenPending(surface)).toBe(true);
  surface.deleteForward();
  expect(surface.session.bodyText()).toBe('');
});

for (const text of ['replacement', 'two\nlines']) {
  test('replace all during opening and undo without laying out the missing pages: ' + text, () => {
    const selection = open('Last line');
    const before = serializeOoxmlPart(surface.session.part());
    if (text.includes('\n')) surface.insertPlainText(text);
    else surface.type(text);
    expect(surface.session.bodyText()).toBe(text);
    expect(surface.session.paragraphIds()[0]).toBe(selection.anchor.paragraphId!);
    expect(surface.session.paragraphIds()).toHaveLength(text.split('\n').length);
    surface.undo();
    expect(progressiveOpenPending(surface)).toBe(true);
    expect(surface.state().selection).toEqual(selection);
    expect(serializeOoxmlPart(surface.session.part())).toBe(before);
    surface.redo();
    expect(surface.session.bodyText()).toBe(text);
  });
}

test('a format command applies to unplaced lines as well as visible lines', () => {
  open();
  expect(surface.setRunProperty('b')).toBeNull();
  const xml = serializeOoxmlPart(surface.session.part());
  expect(xml.match(/<w:r><w:rPr><w:b\b/g)).toHaveLength(128);
});

test('a later caret replaces the pending selection and deletes only one character', () => {
  const { anchor } = open();
  const at = { paragraphId: anchor.paragraphId!, offset: 1 };
  surface.setSelection({ anchor: at, head: at });
  surface.deleteBackward();
  expect(surface.session.bodyText()).toStartWith('ine 0\n');
  expect(surface.session.bodyText()).toEndWith('Line 127\n');
  expect(progressiveOpenPending(surface)).toBe(true);
});

for (const command of ['left', 'documentStart'] as const) {
  test(command + ' can return to the start without laying out unplaced pages', () => {
    const { anchor } = open('Last line');
    surface.navigate(command);
    expect(surface.state().selection).toEqual({ anchor, head: anchor });
    expect(progressiveOpenPending(surface)).toBe(true);
    surface.type('A');
    expect(surface.session.bodyText()).toStartWith('ALine 0');
  });
}

test('copy before pagination skips merged cells and retains a REF result', () => {
  const marker = '<w:bookmarkStart w:id="1" w:name="target"/>';
  const reference =
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText> REF </w:instrText></w:r><w:r><w:instrText>target </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Source</w:t></w:r>' +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
  const row = (mode: string, value: string) =>
    '<w:tr><w:tc><w:tcPr><w:vMerge w:val="' +
    mode +
    '"/></w:tcPr><w:p><w:r><w:t>' +
    value +
    '</w:t></w:r></w:p></w:tc></w:tr>';
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
    row('restart', 'Visible') +
    row('continue', 'Omitted') +
    '</w:tbl>';
  open(
    'Last',
    '<w:p>' +
      marker +
      '<w:r><w:t>Source</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>' +
      table +
      reference
  );
  const early = surface.copyFlavours();
  expect(progressiveOpenPending(surface)).toBe(true);
  expect(early.text).toEndWith('Source\nVisible\nSource\nLast');
  completeProgressiveOpen(surface);
  const placed = surface.copyFlavours();
  expect(early.text).toBe(placed.text);
  expect(early.html).toBe(placed.html);
});

test('hidden runs still use projected text when copying while opening', () => {
  open('Last', '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>Invisible</w:t></w:r></w:p>');
  const early = surface.copyFlavours();
  expect(early.text).not.toContain('Invisible');
  expect(early.text).toEndWith('Last');
});

test('copy shows nonbreaking and optional hyphens consistently during and after opening', () => {
  open(
    'Last',
    '<w:p><w:r><w:t>abc</w:t><w:noBreakHyphen/><w:t>de</w:t><w:softHyphen/><w:t>fg</w:t></w:r></w:p>'
  );
  const early = surface.copyFlavours();
  expect(progressiveOpenPending(surface)).toBe(true);
  expect(early.text).toEndWith('abc\u2011defg\nLast');
  completeProgressiveOpen(surface);
  expect(surface.copyFlavours().text).toBe(early.text);
});

test('copy while opening joins paragraphs with a deleted paragraph mark', () => {
  open(
    'Last',
    '<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>' +
      '<w:r><w:t>Joined</w:t></w:r></w:p><w:p><w:r><w:t>Words</w:t></w:r></w:p>'
  );
  const early = surface.copyFlavours();
  completeProgressiveOpen(surface);
  surface.selectAll();
  const late = surface.copyFlavours();
  expect(late.text).toEndWith('JoinedWords\nLast');
  expect(early.text).toBe(late.text);
});

test('copy while opening omits an optional hyphen beside a REF field', () => {
  open(
    'Last',
    '<w:p><w:bookmarkStart w:id="1" w:name="target"/><w:r><w:t>Source</w:t></w:r>' +
      '<w:bookmarkEnd w:id="1"/></w:p><w:p><w:r><w:t>A</w:t><w:softHyphen/><w:t>B</w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> REF target </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Source</w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
  );
  const early = surface.copyFlavours();
  completeProgressiveOpen(surface);
  surface.selectAll();
  const late = surface.copyFlavours();
  expect(late.text).toEndWith('Source\nABSource\nLast');
  expect(early.text).toBe(late.text);
});
