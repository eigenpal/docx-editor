// Text that replaces a selection takes the run properties of the first replaced character.
//
// `w:rPr` (Run Properties, `CT_RPr`, ECMA-376 Part 1 §17.3.2.28) of the replaced text is what
// the user sees, so the replacement keeps it. The paragraph mark's `w:rPr` (§17.3.1.29) is not
// the source: an absent element is an unformatted mark, and generated documents rarely write
// one. The replacement deleted first and inserted after, so a selection of a whole paragraph
// took the style default (12 pt Garamond became 11 pt Arial), and a selection that began at a
// run boundary took the run before it.
//
// Every lane that replaces a selection with text is covered: typing, IME composition, plain
// paste, suggesting mode, table cells, inline content controls, headers, footers and notes.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { serializeOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const STYLES =
  `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
  '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/>' +
  '<w:rPr><w:sz w:val="22"/></w:rPr></w:style></w:styles>';

/** 12 pt Garamond, the face a replacement must keep. */
const GARAMOND =
  '<w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/><w:sz w:val="24"/></w:rPr>';
const BOLD = '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr>';
const ITALIC = '<w:rPr><w:i/><w:sz w:val="28"/></w:rPr>';
const GARAMOND_RUN =
  /<w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"\/><w:sz w:val="24"\/><\/w:rPr><w:t>Justin<\/w:t><\/w:r>/;

const run = (rPr: string, text: string) =>
  `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (...content: string[]) => `<w:p>${content.join('')}</w:p>`;
const cell = (content: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
  `<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr></w:tbl><w:p/>`;

/** A body, a default header and footer, and one footnote, each holding its own content. */
function docx(stories: {
  body: string;
  header?: string;
  footer?: string;
  note?: string;
}): Uint8Array {
  const note = stories.note ?? p(run('', 'note'));
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${TYPE}.footer+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${TYPE}.footnotes+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rIdStyles" Type="${R}/styles" Target="styles.xml"/>` +
        `<Relationship Id="rIdHdr" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rIdFtr" Type="${R}/footer" Target="footer1.xml"/>` +
        `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(STYLES),
    'word/header1.xml': strToU8(
      `<w:hdr xmlns:w="${W}">${stories.header ?? p(run('', 'header'))}</w:hdr>`
    ),
    'word/footer1.xml': strToU8(
      `<w:ftr xmlns:w="${W}">${stories.footer ?? p(run('', 'footer'))}</w:ftr>`
    ),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">` +
        '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
        '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
        `<w:footnote w:id="1">${note}</w:footnote></w:footnotes>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${stories.body}` +
        '<w:p><w:r><w:t>cite</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>' +
        '<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr"/>' +
        '<w:footerReference w:type="default" r:id="rIdFtr"/></w:sectPr></w:body></w:document>'
    ),
  });
}

let mounted: { surface: PaginatedSurface; container: HTMLElement } | null = null;
afterEach(() => {
  mounted?.surface.destroy();
  mounted?.container.remove();
  mounted = null;
  document.getSelection()?.removeAllRanges();
});

function mount(bytes: Uint8Array): { surface: PaginatedSurface; container: HTMLElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, bytes, { scale: 1, author: 'Author' });
  if (!opened.ok) throw new Error(opened.reason);
  mounted = { surface: opened.surface, container };
  return mounted;
}

function select(surface: PaginatedSurface, ids: readonly string[], a: number, h: number, last = 0) {
  surface.setSelection({
    anchor: { paragraphId: ids[0]!, offset: a },
    head: { paragraphId: ids[last]!, offset: h },
  });
}

const bodyXml = (surface: PaginatedSurface) => serializeOoxmlPart(surface.session.part());
const partXml = (surface: PaginatedSurface, name: string) =>
  serializeOoxmlPart(surface.session.currentPackage().parts.get(name) as OoxmlPart);
/** The `w:r` elements of the first body paragraph, without their wrapper. */
const firstParagraph = (xml: string) => xml.match(/<w:body><w:p[^>]*>(.*?)<\/w:p>/)?.[1] ?? '';

describe('typing over a selection keeps the first replaced character’s face', () => {
  const cases: Record<
    string,
    { body: string; from: number; to: number; text: string; want: RegExp }
  > = {
    'the whole paragraph': {
      body: p(run(GARAMOND, 'Producer')),
      from: 0,
      to: 8,
      text: 'Justin',
      want: GARAMOND_RUN,
    },
    'a paragraph whose mark has its own size': {
      body: `<w:p><w:pPr><w:rPr><w:sz w:val="40"/></w:rPr></w:pPr>${run(GARAMOND, 'Producer')}</w:p>`,
      from: 0,
      to: 8,
      text: 'Justin',
      want: GARAMOND_RUN,
    },
    'a run that begins at the selection start': {
      body: p(run('', 'Hello '), run(BOLD, 'World')),
      from: 6,
      to: 11,
      text: 'Earth',
      want: /<w:r><w:t xml:space="preserve">Hello <\/w:t><\/w:r><w:r><w:rPr><w:b\/><w:sz w:val="32"\/><\/w:rPr><w:t>Earth<\/w:t><\/w:r>$/,
    },
    'two runs with different faces': {
      body: p(run(BOLD, 'Prod'), run(ITALIC, 'ucer')),
      from: 0,
      to: 8,
      text: 'Justin',
      want: /^<w:r><w:rPr><w:b\/><w:sz w:val="32"\/><\/w:rPr><w:t>Justin<\/w:t><\/w:r>$/,
    },
    'a bookmark around the run': {
      body: p(
        '<w:bookmarkStart w:id="1" w:name="x"/>',
        run(GARAMOND, 'Producer'),
        '<w:bookmarkEnd w:id="1"/>'
      ),
      from: 0,
      to: 8,
      text: 'Justin',
      want: GARAMOND_RUN,
    },
    'a field before the replaced text': {
      body: p(
        '<w:fldSimple w:instr="PAGE">',
        run('', '1'),
        '</w:fldSimple>',
        run(GARAMOND, 'Producer')
      ),
      from: 1,
      to: 9,
      text: 'Justin',
      want: GARAMOND_RUN,
    },
    'proofing marks around the run': {
      body: p(
        '<w:proofErr w:type="spellStart"/>',
        run(GARAMOND, 'Producer'),
        '<w:proofErr w:type="spellEnd"/>'
      ),
      from: 0,
      to: 8,
      text: 'Justin',
      want: GARAMOND_RUN,
    },
  };
  for (const [name, { body, from, to, text, want }] of Object.entries(cases)) {
    test(name, () => {
      const { surface } = mount(docx({ body }));
      select(surface, surface.session.paragraphIds(), from, to);
      surface.type(text);
      expect(firstParagraph(bodyXml(surface))).toMatch(want);
      // One undo step restores the original.
      surface.undo();
      expect(bodyXml(surface)).not.toContain(text);
    });
  }

  test('a selection from one paragraph into the next takes the first paragraph’s face', () => {
    const { surface } = mount(
      docx({ body: p(run(GARAMOND, 'Producer')) + p(run(BOLD, 'Second')) })
    );
    select(surface, surface.session.paragraphIds(), 0, 3, 1);
    surface.type('Justin');
    expect(firstParagraph(bodyXml(surface))).toMatch(
      /^<w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"\/><w:sz w:val="24"\/><\/w:rPr><w:t>Justin<\/w:t><\/w:r><w:r><w:rPr><w:b\/>/
    );
  });

  test('a selection across paragraphs that keeps one face adds no run split', () => {
    const { surface } = mount(
      docx({ body: p(run(GARAMOND, 'Producer')) + p(run(GARAMOND, 'Second')) })
    );
    select(surface, surface.session.paragraphIds(), 2, 3, 1);
    surface.type('xy');
    // The joined paragraph keeps its two runs; the typed text joins the first one.
    const xml = firstParagraph(bodyXml(surface));
    expect(
      xml.replace(
        /<w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"\/><w:sz w:val="24"\/><\/w:rPr>/g,
        ''
      )
    ).toBe('<w:r><w:t>Prxy</w:t></w:r><w:r><w:t>ond</w:t></w:r>');
  });

  test('a partial selection inside one run writes no extra run', () => {
    const { surface } = mount(docx({ body: p(run(GARAMOND, 'Producer')) }));
    select(surface, surface.session.paragraphIds(), 2, 5);
    surface.type('xy');
    expect(firstParagraph(bodyXml(surface))).toMatch(
      /^<w:r><w:rPr>.*?<\/w:rPr><w:t>Prxycer<\/w:t><\/w:r>$/
    );
  });

  test('a selection that crosses into a bold run keeps the plain face of its first character', () => {
    const { surface } = mount(docx({ body: p(run('', 'Hello '), run(BOLD, 'World')) }));
    select(surface, surface.session.paragraphIds(), 4, 8);
    surface.type('XY');
    expect(firstParagraph(bodyXml(surface))).toMatch(
      /^<w:r><w:t>HellXY<\/w:t><\/w:r><w:r><w:rPr><w:b\/>/
    );
  });

  test('a right-to-left run keeps its face, and its direction for text in its script', () => {
    // `w:rtl` (§17.3.2.30) marks the replaced text as right-to-left. A replacement in its script
    // keeps it; Latin letters drop it and keep the run's other formatting.
    const rtl = '<w:rPr><w:b/><w:sz w:val="32"/><w:rtl/></w:rPr>';
    const latin = '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr>';
    for (const [text, props] of [
      ['\u05e9\u05dc\u05d5\u05dd', rtl],
      ['Latin', latin],
    ] as const) {
      const { surface } = mount(
        docx({ body: `<w:p><w:pPr><w:bidi/></w:pPr>${run(rtl, '\u05e2\u05d5\u05dc\u05dd')}</w:p>` })
      );
      select(surface, surface.session.paragraphIds(), 0, 4);
      surface.type(text);
      expect(firstParagraph(bodyXml(surface))).toContain(
        `<w:r>${props}<w:t>${text}</w:t></w:r>`
      );
      mounted?.surface.destroy();
      mounted?.container.remove();
      mounted = null;
    }
  });

  test('in a table cell', () => {
    const { surface } = mount(docx({ body: cell(p(run(GARAMOND, 'Producer'))) }));
    select(surface, surface.session.paragraphIds(), 0, 8);
    surface.type('Justin');
    expect(bodyXml(surface)).toMatch(GARAMOND_RUN);
  });

  test('in an inline content control', () => {
    const body = p(
      `<w:sdt><w:sdtPr><w:alias w:val="Name"/></w:sdtPr><w:sdtContent>${run(GARAMOND, 'Producer')}</w:sdtContent></w:sdt>`
    );
    const { surface } = mount(docx({ body }));
    select(surface, surface.session.paragraphIds(), 0, 8);
    surface.type('Justin');
    expect(bodyXml(surface)).toMatch(
      /<w:sdtContent><w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"\/><w:sz w:val="24"\/><\/w:rPr><w:t>Justin<\/w:t><\/w:r><\/w:sdtContent>/
    );
  });

  test('in suggesting mode the proposed text keeps the face', () => {
    const { surface } = mount(docx({ body: p(run(GARAMOND, 'Producer')) }));
    surface.setEditingMode('suggest');
    select(surface, surface.session.paragraphIds(), 0, 8);
    surface.type('Justin');
    const xml = firstParagraph(bodyXml(surface));
    expect(xml).toMatch(
      /<w:del [^>]*><w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"\/><w:sz w:val="24"\/><\/w:rPr><w:delText>Producer<\/w:delText>/
    );
    expect(xml).toMatch(
      /<w:ins [^>]*><w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"\/><w:sz w:val="24"\/><\/w:rPr><w:t>Justin<\/w:t><\/w:r><\/w:ins>/
    );
    // The face rides the proposal: there is no separate tracked format change.
    expect(xml).not.toContain('w:rPrChange');
  });
});

describe('every story', () => {
  test('a header', () => {
    const { surface } = mount(
      docx({ body: p(run('', 'body')), header: p(run(GARAMOND, 'Producer')) })
    );
    expect(surface.enterHeaderFooter({ rId: 'rIdHdr' })).toBe(true);
    select(surface, surface.session.paragraphIdsIn({ kind: 'headerFooter', rId: 'rIdHdr' }), 0, 8);
    surface.type('Justin');
    expect(partXml(surface, '/word/header1.xml')).toMatch(GARAMOND_RUN);
  });

  test('a footer', () => {
    const { surface } = mount(
      docx({ body: p(run('', 'body')), footer: p(run(GARAMOND, 'Producer')) })
    );
    expect(surface.enterHeaderFooter({ rId: 'rIdFtr' })).toBe(true);
    select(surface, surface.session.paragraphIdsIn({ kind: 'headerFooter', rId: 'rIdFtr' }), 0, 8);
    surface.type('Justin');
    expect(partXml(surface, '/word/footer1.xml')).toMatch(GARAMOND_RUN);
  });

  test('a footnote', () => {
    const { surface } = mount(
      docx({ body: p(run('', 'body')), note: p(run(GARAMOND, 'Producer')) })
    );
    expect(surface.enterNote('footnote:1')).toBe(true);
    select(
      surface,
      surface.session.paragraphIdsIn({ kind: 'notesPart', noteKind: 'footnote' }),
      0,
      8
    );
    surface.type('Justin');
    expect(partXml(surface, '/word/footnotes.xml')).toMatch(GARAMOND_RUN);
  });
});

describe('other lanes that replace a selection with text', () => {
  test('a plain-text paste', () => {
    const { surface } = mount(docx({ body: p(run(GARAMOND, 'Producer')) }));
    select(surface, surface.session.paragraphIds(), 0, 8);
    surface.insertPlainText('Justin');
    expect(bodyXml(surface)).toMatch(GARAMOND_RUN);
  });

  test('a plain-text paste of several lines formats every line', () => {
    const { surface } = mount(docx({ body: p(run(GARAMOND, 'Producer')) }));
    select(surface, surface.session.paragraphIds(), 0, 8);
    surface.insertPlainText('Justin\nJustin');
    expect(bodyXml(surface).match(new RegExp(GARAMOND_RUN.source, 'g'))?.length).toBe(2);
  });

  test('an IME composition over a range in one paragraph', () => {
    const { surface, container } = mount(docx({ body: p(run(GARAMOND, 'Producer')) }));
    const ids = surface.session.paragraphIds();
    select(surface, ids, 0, 8);
    const pages = container.querySelector('.docx-pages')!;
    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const spans = [
      ...container.querySelectorAll<HTMLElement>('[data-paragraph-id][data-start]'),
    ].filter((element) => element.dataset.paragraphId === ids[0]);
    spans[0]!.textContent = '中文';
    for (const extra of spans.slice(1)) extra.textContent = '';
    pages.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    surface.flushPendingInput();
    expect(surface.session.bodyText().startsWith('中文')).toBe(true);
    expect(bodyXml(surface)).toMatch(
      /<w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"\/><w:sz w:val="24"\/><\/w:rPr><w:t>中文<\/w:t><\/w:r>/
    );
  });

  test('an IME composition over a range across paragraphs', () => {
    const { surface, container } = mount(
      docx({ body: p(run(GARAMOND, 'Producer')) + p(run(BOLD, 'Second')) })
    );
    select(surface, surface.session.paragraphIds(), 0, 3, 1);
    const pages = container.querySelector('.docx-pages')!;
    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const end = new CompositionEvent('compositionend', { bubbles: true });
    Object.defineProperty(end, 'data', { value: '中文', configurable: true });
    pages.dispatchEvent(end);
    surface.flushPendingInput();
    expect(firstParagraph(bodyXml(surface))).toMatch(
      /^<w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"\/><w:sz w:val="24"\/><\/w:rPr><w:t>中文<\/w:t><\/w:r>/
    );
  });
});
