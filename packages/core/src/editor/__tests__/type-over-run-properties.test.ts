// Text typed, composed, or pasted as plain text over a selection takes ALL run properties of
// the first replaced character: `w:rPr` (ECMA-376 Part 1 §17.3.2.28), with its character style
// `w:rStyle` (§17.3.2.29), shading `w:shd` (§17.3.2.32), and language `w:lang` (§17.3.2.20).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { paragraphTextOf, serializeOoxmlPart, type TreeDocOp } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { insertBeforeReplacedText } from '../surface-replacement-order.ts';
import { docx } from './paginated-surface-fixtures.ts';

const LEFT =
  '<w:r><w:rPr><w:b/><w:color w:val="00B050"/><w:shd w:val="clear" w:color="auto" w:fill="CCFFCC"/></w:rPr><w:t xml:space="preserve">Left </w:t></w:r>';
const STYLED =
  '<w:r><w:rPr><w:rStyle w:val="Quote"/><w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/><w:lang w:val="fr-FR"/></w:rPr><w:t>styled</w:t></w:r>';
const BODY = `<w:p>${LEFT}${STYLED}</w:p>`;

const surfaces: PaginatedSurface[] = [];
afterEach(() => {
  for (const surface of surfaces.splice(0)) surface.destroy();
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MAIN_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** A document whose default header holds `header`. */
function headerDocx(header: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${MAIN_CT}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${MAIN_CT}.header+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rHdr" Type="${R}/header" Target="header1.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p><w:r><w:t>body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rHdr"/></w:sectPr></w:body></w:document>`
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${header}</w:hdr>`),
  });
}

function mount(body: string | Uint8Array = BODY, suggest = false): PaginatedSurface {
  const container = document.createElement('div');
  document.body.append(container);
  const bytes = typeof body === 'string' ? docx(body) : body;
  const opened = mountPaginatedSurface(container, bytes, { scale: 1, author: 'Ada' });
  if (!opened.ok) throw new Error(opened.reason);
  surfaces.push(opened.surface);
  if (suggest) opened.surface.setEditingMode('suggest');
  return opened.surface;
}

function select(surface: PaginatedSurface, start: number, end: number): string {
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
  return paragraphId;
}

/** The `w:rPr` of the run that holds `text`, in the story part that holds `paragraphId`. */
function runPropertiesOf(surface: PaginatedSurface, text: string, xmlOf?: string): string {
  const xml = xmlOf ?? serializeOoxmlPart(surface.session.part());
  const runs = xml.match(/<w:r>.*?<\/w:r>|<w:r [^>]*>.*?<\/w:r>/g) ?? [];
  const run = runs.find((candidate) => candidate.includes(`>${text}</w:t>`));
  if (!run) throw new Error(`no run holds ${text}: ${xml}`);
  return /<w:rPr>(.*?)<\/w:rPr>/.exec(run)?.[1] ?? '';
}

function expectStyledRun(properties: string): void {
  expect(properties).toContain('<w:rStyle w:val="Quote"/>');
  expect(properties).toContain('w:fill="FFFF00"');
  expect(properties).toContain('<w:lang w:val="fr-FR"/>');
  expect(properties).not.toContain('<w:b/>');
  expect(properties).not.toContain('00B050');
}

describe('typing over a selection that starts at a run boundary', () => {
  test('the typed text takes the character style, shading, and language', () => {
    const surface = mount();
    const paragraphId = select(surface, 5, 11);
    surface.type('new');
    expect(paragraphTextOf(surface.session.part(), paragraphId)).toBe('Left new');
    expectStyledRun(runPropertiesOf(surface, 'new'));
    // One undo step restores the replaced text and its run.
    surface.undo();
    expect(paragraphTextOf(surface.session.part(), paragraphId)).toBe('Left styled');
    expectStyledRun(runPropertiesOf(surface, 'styled'));
    surface.redo();
    expect(paragraphTextOf(surface.session.part(), paragraphId)).toBe('Left new');
  });

  test('a part of the run keeps the rest of the run with it', () => {
    const surface = mount();
    const paragraphId = select(surface, 5, 8);
    surface.type('X');
    expect(paragraphTextOf(surface.session.part(), paragraphId)).toBe('Left Xled');
    expectStyledRun(runPropertiesOf(surface, 'Xled'));
  });

  test('plain text pasted over the selection takes the same properties', () => {
    const surface = mount();
    const paragraphId = select(surface, 5, 11);
    surface.insertPlainText('pasted');
    expect(paragraphTextOf(surface.session.part(), paragraphId)).toBe('Left pasted');
    expectStyledRun(runPropertiesOf(surface, 'pasted'));
  });

  test('a selection at the paragraph start takes its first run', () => {
    const surface = mount(`<w:p>${STYLED}${LEFT}</w:p>`);
    const paragraphId = select(surface, 0, 6);
    surface.type('new');
    expect(paragraphTextOf(surface.session.part(), paragraphId)).toBe('newLeft ');
    expectStyledRun(runPropertiesOf(surface, 'new'));
  });

  test('suggesting mode keeps every run property on the tracked insertion', () => {
    const surface = mount(BODY, true);
    select(surface, 5, 11);
    surface.type('new');
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).toContain('<w:ins ');
    expectStyledRun(runPropertiesOf(surface, 'new'));
  });
});

describe('other replacements', () => {
  test('a selection across paragraphs takes the first replaced character run', () => {
    const surface = mount(`${BODY}<w:p><w:r><w:t>second line</w:t></w:r></w:p>`);
    const [first, second] = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: first!, offset: 5 },
      head: { paragraphId: second!, offset: 7 },
    });
    surface.type('new');
    expect(surface.session.bodyText()).toBe('Left newline');
    expectStyledRun(runPropertiesOf(surface, 'new'));
    surface.undo();
    expect(surface.session.bodyText()).toBe('Left styled\nsecond line');
  });

  test('a selection across paragraphs that starts in struck text keeps the typed text', () => {
    const struck =
      '<w:p><w:r><w:t xml:space="preserve">Left </w:t></w:r><w:del w:id="1" w:author="B"><w:r><w:delText>struck</w:delText></w:r></w:del><w:r><w:t xml:space="preserve"> more</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>second line</w:t></w:r></w:p>';
    for (const write of ['type', 'paste'] as const) {
      const surface = mount(struck);
      const [first, second] = surface.session.paragraphIds();
      surface.setSelection({
        anchor: { paragraphId: first!, offset: 7 },
        head: { paragraphId: second!, offset: 3 },
      });
      if (write === 'type') surface.type('new');
      else surface.insertPlainText('new');
      expect(paragraphTextOf(surface.session.part(), first!)).toContain('new');
      expect(paragraphTextOf(surface.session.part(), first!)).toContain('ond line');
    }
  });

  test('a word in placeholder text is replaced, in one paragraph and across paragraphs', () => {
    const prompt =
      '<w:p><w:r><w:t xml:space="preserve">Left </w:t></w:r><w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:r><w:t>Click here</w:t></w:r></w:sdtContent></w:sdt><w:r><w:t xml:space="preserve"> more</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>second line</w:t></w:r></w:p>';
    for (const write of ['type', 'paste'] as const) {
      for (const across of [false, true]) {
        const surface = mount(prompt);
        const [first, second] = surface.session.paragraphIds();
        surface.setSelection({
          anchor: { paragraphId: first!, offset: 11 },
          head: across ? { paragraphId: second!, offset: 3 } : { paragraphId: first!, offset: 15 },
        });
        if (write === 'type') surface.type('X');
        else surface.insertPlainText('X');
        expect(paragraphTextOf(surface.session.part(), first!)).toContain('X');
      }
    }
  });

  test('text after a short placeholder is replaced, not the text after it', () => {
    const before =
      '<w:p><w:r><w:t xml:space="preserve">Left </w:t></w:r><w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:r><w:t>Ab</w:t></w:r></w:sdtContent></w:sdt><w:r><w:t xml:space="preserve">tail end</w:t></w:r></w:p>';
    for (const write of ['type', 'paste'] as const) {
      const surface = mount(before);
      const paragraphId = select(surface, 7, 9);
      if (write === 'type') surface.type('NEW');
      else surface.insertPlainText('NEW');
      const text = paragraphTextOf(surface.session.part(), paragraphId)!;
      expect(text).toContain('NEW');
      expect(text.endsWith('il end')).toBe(true);
    }
  });

  test('plain text of several lines pasted over the selection', () => {
    const surface = mount();
    select(surface, 5, 11);
    surface.insertPlainText('one\ntwo');
    expect(surface.session.bodyText()).toBe('Left one\ntwo');
    expectStyledRun(runPropertiesOf(surface, 'one'));
  });

  test('a table cell', () => {
    const surface = mount(
      `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>${BODY}</w:tc></w:tr></w:tbl><w:p/>`
    );
    const paragraphId = select(surface, 5, 11);
    surface.type('cell');
    expect(paragraphTextOf(surface.session.part(), paragraphId)).toBe('Left cell');
    expectStyledRun(runPropertiesOf(surface, 'cell'));
  });

  test('a header', () => {
    const surface = mount(headerDocx(BODY));
    expect(surface.enterHeaderFooter({ rId: 'rHdr' })).toBe(true);
    const [paragraphId] = surface.session.paragraphIdsIn({ kind: 'headerFooter', rId: 'rHdr' });
    surface.setSelection({
      anchor: { paragraphId: paragraphId!, offset: 5 },
      head: { paragraphId: paragraphId!, offset: 11 },
    });
    surface.type('head');
    const part = surface.session.partFor({ kind: 'headerFooter', rId: 'rHdr' })!;
    expect(paragraphTextOf(part, paragraphId!)).toBe('Left head');
    expectStyledRun(runPropertiesOf(surface, 'head', serializeOoxmlPart(part)));
  });

  test('a hidden first character keeps the typed text visible', () => {
    const hidden =
      '<w:r><w:rPr><w:vanish/></w:rPr><w:t>H</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>right</w:t></w:r>';
    const surface = mount(`<w:p>${hidden}</w:p>`);
    select(surface, 0, 6);
    surface.type('new');
    expect(runPropertiesOf(surface, 'new')).not.toContain('vanish');
    const pasted = mount(`<w:p>${hidden}</w:p>`);
    select(pasted, 0, 6);
    pasted.insertPlainText('pp');
    expect(runPropertiesOf(pasted, 'pp')).not.toContain('vanish');
  });

  test('a composition over the selection', () => {
    const surface = mount();
    const paragraphId = select(surface, 5, 11);
    const pages = document.querySelector('.docx-pages')!;
    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const spans = [...pages.querySelectorAll('[data-paragraph-id][data-start]')].filter(
      (element) => (element as HTMLElement).dataset.paragraphId === paragraphId
    );
    spans[0]!.textContent = 'Left \u4e2d\u6587';
    for (const extra of spans.slice(1)) extra.textContent = '';
    pages.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    surface.flushPendingInput();
    expect(paragraphTextOf(surface.session.part(), paragraphId)).toBe('Left \u4e2d\u6587');
    expectStyledRun(runPropertiesOf(surface, '\u4e2d\u6587'));
  });
});

describe('insertBeforeReplacedText', () => {
  const surface = () => mount();
  const opsFor = (paragraphId: string): TreeDocOp[] => [
    { op: 'deleteText', paragraphId, start: 5, end: 11 },
    { op: 'insertText', paragraphId, offset: 5, text: 'new' },
  ];

  test('puts the insertion first with right bias', () => {
    const view = surface();
    const paragraphId = view.session.paragraphIds()[0]!;
    expect(insertBeforeReplacedText(view.session.part(), opsFor(paragraphId), false)).toEqual([
      { op: 'insertText', paragraphId, offset: 5, text: 'new', bias: 'right' },
      { op: 'deleteText', paragraphId, start: 8, end: 14 },
    ]);
  });

  test('keeps the order when asked', () => {
    const view = surface();
    const paragraphId = view.session.paragraphIds()[0]!;
    const ops = opsFor(paragraphId);
    expect(insertBeforeReplacedText(view.session.part(), ops, true)).toBe(ops);
  });

  // At the start of a hyperlink (`w:hyperlink`, §17.16.22) that holds the whole replaced
  // range, the insertion comes first, so the new text stays in the link.
  test('puts the insertion first at the start of a link that holds the range', () => {
    const linked = mount(
      `<w:p>${LEFT}<w:hyperlink w:anchor="target">${STYLED}</w:hyperlink></w:p>`
    );
    const linkedId = linked.session.paragraphIds()[0]!;
    expect(insertBeforeReplacedText(linked.session.part(), opsFor(linkedId), false)).toEqual([
      { op: 'insertText', paragraphId: linkedId, offset: 5, text: 'new', bias: 'right' },
      { op: 'deleteText', paragraphId: linkedId, start: 8, end: 14 },
    ]);
  });

  test('keeps the order when a bookmark edge is inside the replaced range', () => {
    // `w:bookmarkEnd` (§17.13.6.1) after the replaced word: the deletion first moves the end
    // to the range start, so the new text stays outside the bookmark.
    const marked = mount(
      `<w:p><w:bookmarkStart w:id="1" w:name="bm"/>${LEFT}${STYLED}<w:bookmarkEnd w:id="1"/></w:p>`
    );
    const markedId = marked.session.paragraphIds()[0]!;
    const ops = opsFor(markedId);
    expect(insertBeforeReplacedText(marked.session.part(), ops, false)).toBe(ops);
  });
});
