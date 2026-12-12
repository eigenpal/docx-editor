// A list button continues a nearby list of the same kind (`w:numId`, §17.9.18, in
// `w:numPr`, CT_NumPr, §17.3.1.19). Besides the item just above, it continues the item just
// below, and the nearest earlier item on the definition the button makes, across plain
// paragraphs, tables, and breaks. An earlier item that ends a run of its list closes it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const DOC_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** numId 1: a decimal list the document authored, with its own look ("%1)"). */
const NUMBERING =
  `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0">` +
  '<w:multiLevelType w:val="hybridMultilevel"/>' +
  '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1)"/>' +
  '<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>' +
  '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';

const STYLES =
  `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal">` +
  '<w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/>' +
  '<w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>' +
  '</w:styles>';

/** NUMBERING plus numId 2: a heading numbering whose level 0 links Heading1. */
const HEADING_NUMBERING = NUMBERING.replace(
  '<w:num w:numId="1">',
  '<w:abstractNum w:abstractNumId="5"><w:multiLevelType w:val="multilevel"/>' +
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading1"/>' +
    '<w:lvlText w:val="%1"/><w:lvlJc w:val="left"/></w:lvl></w:abstractNum>' +
    '<w:num w:numId="1">'
).replace(
  '</w:numbering>',
  '<w:num w:numId="2"><w:abstractNumId w:val="5"/></w:num></w:numbering>'
);
const HEADING_STYLES = STYLES.replace(
  '</w:styles>',
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
    '<w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr>' +
    '<w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>'
);

const p = (text: string, pPr = '', after = '') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r>${after}</w:p>`;
/** An item of the document's own list, numId 1. */
const item = (text: string) =>
  p(text, '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
const table = (...cells: string[]) =>
  '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/>' +
  `</w:tblGrid>${cells.map((cell) => `<w:tr><w:tc>${cell}</w:tc></w:tr>`).join('')}</w:tbl>`;
const SECTION_BREAK =
  '<w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>';
const PAGE_BREAK = '<w:r><w:br w:type="page"/></w:r>';

function docx(body: string, styles = STYLES, numbering = NUMBERING): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="${MAIN}.styles+xml"/>` +
        `<Override PartName="/word/numbering.xml" ContentType="${MAIN}.numbering+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId1" Type="${DOC_REL}/styles" Target="styles.xml"/>` +
        `<Relationship Id="rId2" Type="${DOC_REL}/numbering" Target="numbering.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(styles),
    'word/numbering.xml': strToU8(numbering),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

function withSurface(bytes: Uint8Array, run: (surface: PaginatedSurface) => void): void {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, bytes);
  if (!opened.ok) throw new Error(opened.reason);
  try {
    run(opened.surface);
  } finally {
    opened.surface.destroy();
    container.remove();
  }
}

/** The paragraph id whose text is `text`. */
function idOf(surface: PaginatedSurface, text: string): string {
  const layout = surface.layout();
  for (const page of layout.pages) {
    for (const fragment of walk(page.fragments)) {
      const spans = fragment.lines.flatMap((line) => line.spans.map((span) => span.text));
      if (spans.join('').replace(/\f/g, '') === text) return fragment.paragraphId;
    }
  }
  throw new Error(`no paragraph ${text}`);
}

type Fragment = ReturnType<PaginatedSurface['layout']>['pages'][number]['fragments'][number];
type ParagraphFragment = Extract<Fragment, { kind: 'paragraph' }>;

/** Paragraph fragments in reading order, table cells included. */
function* walk(fragments: readonly Fragment[]): Generator<ParagraphFragment> {
  for (const fragment of fragments) {
    if (fragment.kind === 'paragraph') yield fragment;
    else if (fragment.kind === 'table') {
      for (const row of fragment.rows) {
        for (const cell of row.cells) yield* walk(cell.blocks as readonly Fragment[]);
      }
    }
  }
}

/** Toggle `kind` over the paragraphs from `from` to `to`, by their text. */
function toggle(
  surface: PaginatedSurface,
  kind: 'bullet' | 'ordered',
  from: string,
  to = from
): void {
  surface.setSelection({
    anchor: { paragraphId: idOf(surface, from), offset: 0 },
    head: { paragraphId: idOf(surface, to), offset: to.length },
  });
  expect(surface.toggleList(kind)).toBe(true);
}

/** Marker text per paragraph text, for the painted list items. */
function markers(surface: PaginatedSurface): Record<string, string> {
  const found: Record<string, string> = {};
  for (const page of surface.layout().pages) {
    for (const fragment of walk(page.fragments)) {
      if (!fragment.marker) continue;
      const text = fragment.lines.flatMap((line) => line.spans.map((span) => span.text)).join('');
      found[text.replace(/\f/g, '')] = fragment.marker.text;
    }
  }
  return found;
}

/** `w:numId` per paragraph text in the saved document. */
function savedNumIds(bytes: Uint8Array): Record<string, string> {
  const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
  const found: Record<string, string> = {};
  for (const paragraph of xml.match(/<w:p[ >].*?<\/w:p>/g) ?? []) {
    const numId = /<w:numId w:val="(\d+)"\/>/.exec(paragraph)?.[1];
    const text = [...paragraph.matchAll(/<w:t(?: [^>]*)?>([^<]*)</g)].map((m) => m[1]).join('');
    if (numId) found[text] = numId;
  }
  return found;
}

describe('a list button continues an earlier list of its own across paragraphs', () => {
  test('one plain paragraph between: Second shows 2. on the same numId', () => {
    let saved: Uint8Array | null = null;
    withSurface(docx(p('First') + p('Note') + p('Second')), (surface) => {
      toggle(surface, 'ordered', 'First');
      toggle(surface, 'ordered', 'Second');
      expect(markers(surface)).toEqual({ First: '1.', Second: '2.' });
      saved = surface.save();
    });
    const numIds = savedNumIds(saved!);
    expect(numIds.Second).toBe(numIds.First!);
    withSurface(saved!, (reopened) => {
      expect(markers(reopened)).toEqual({ First: '1.', Second: '2.' });
    });
  });

  test('bullets continue the same way', () => {
    let saved: Uint8Array | null = null;
    withSurface(docx(p('First') + p('Note') + p('Second')), (surface) => {
      toggle(surface, 'bullet', 'First');
      toggle(surface, 'bullet', 'Second');
      saved = surface.save();
    });
    const numIds = savedNumIds(saved!);
    expect(numIds.Second).toBe(numIds.First!);
  });

  test.each([
    ['five plain paragraphs', [1, 2, 3, 4, 5].map((n) => p(`Gap ${n}`)).join('')],
    ['an empty paragraph', '<w:p/>'],
    ['a table', table(p('Cell'))],
    ['a section break', p('Note', SECTION_BREAK)],
    ['a page break', p('Note', '', PAGE_BREAK)],
    ['a paragraph with its own indent', p('Note', '<w:ind w:left="1440" w:hanging="360"/>')],
  ])('continues across %s', (_, gap) => {
    withSurface(docx(p('First') + gap + p('Second')), (surface) => {
      toggle(surface, 'ordered', 'First');
      toggle(surface, 'ordered', 'Second');
      expect(markers(surface)).toMatchObject({ First: '1.', Second: '2.' });
    });
  });

  test('each item of a chain continues: 1., 2., 3.', () => {
    withSurface(
      docx(p('First') + p('Note') + p('Second') + p('Note 2') + p('Third')),
      (surface) => {
        toggle(surface, 'ordered', 'First');
        toggle(surface, 'ordered', 'Second');
        toggle(surface, 'ordered', 'Third');
        expect(markers(surface)).toEqual({ First: '1.', Second: '2.', Third: '3.' });
      }
    );
  });

  test('items of another kind or another list between do not count', () => {
    withSurface(
      docx(p('First') + p('Note') + p('Middle') + item('Own') + p('Note 2') + p('Third')),
      (surface) => {
        toggle(surface, 'ordered', 'First');
        toggle(surface, 'bullet', 'Middle');
        toggle(surface, 'ordered', 'Third');
        expect(markers(surface)).toMatchObject({ First: '1.', Own: '1)', Third: '2.' });
      }
    );
  });

  test('a selection of plain paragraphs continues together', () => {
    withSurface(docx(p('First') + p('Note') + p('A') + p('B')), (surface) => {
      toggle(surface, 'ordered', 'First');
      toggle(surface, 'ordered', 'A', 'B');
      expect(markers(surface)).toEqual({ First: '1.', A: '2.', B: '3.' });
    });
  });

  test('items in the cells of a one-column table continue across a plain cell', () => {
    let saved: Uint8Array | null = null;
    withSurface(docx(table(p('Cell 1'), p('Cell 2'), p('Cell 3'))), (surface) => {
      toggle(surface, 'ordered', 'Cell 1');
      toggle(surface, 'ordered', 'Cell 3');
      expect(markers(surface)).toEqual({ 'Cell 1': '1.', 'Cell 3': '2.' });
      saved = surface.save();
    });
    const numIds = savedNumIds(saved!);
    expect(numIds['Cell 3']).toBe(numIds['Cell 1']!);
  });

  test('undo takes the paragraph out of the list again', () => {
    withSurface(docx(p('First') + p('Note') + p('Second')), (surface) => {
      toggle(surface, 'ordered', 'First');
      toggle(surface, 'ordered', 'Second');
      surface.undo();
      expect(markers(surface)).toEqual({ First: '1.' });
      surface.redo();
      expect(markers(surface)).toEqual({ First: '1.', Second: '2.' });
    });
  });

  test('in suggesting mode the continued item is a revision that reject takes back', () => {
    withSurface(docx(p('First') + p('Note') + p('Second')), (surface) => {
      toggle(surface, 'ordered', 'First');
      surface.setAuthor('Reviewer');
      surface.setEditingMode('suggest');
      toggle(surface, 'ordered', 'Second');
      expect(markers(surface)).toEqual({ First: '1.', Second: '2.' });
      expect(surface.applyAutomationOps(() => [{ op: 'rejectAllRevisions' }]).rejected).toBe(false);
      expect(markers(surface)).toEqual({ First: '1.' });
    });
  });

  test('an earlier item after a deeper item of its list ends a run and starts a new list', () => {
    withSurface(docx(p('A') + p('Sub') + p('B') + p('Note') + p('Target')), (surface) => {
      toggle(surface, 'ordered', 'A', 'B');
      toggle(surface, 'ordered', 'Sub');
      toggle(surface, 'ordered', 'Sub');
      expect(surface.adjustIndent('increase')).toBe(true);
      toggle(surface, 'ordered', 'Target');
      expect(markers(surface)).toEqual({ A: '1.', Sub: 'a.', B: '2.', Target: '1.' });
    });
  });

  test('an item of a heading numbering just below does not stop the earlier list', () => {
    const body = p('First') + p('Note') + p('Second') + p('Scope', '<w:pStyle w:val="Heading1"/>');
    withSurface(docx(body, HEADING_STYLES, HEADING_NUMBERING), (surface) => {
      toggle(surface, 'ordered', 'First');
      toggle(surface, 'ordered', 'Second');
      expect(markers(surface)).toMatchObject({ First: '1.', Second: '2.', Scope: '1' });
    });
  });
});

describe('a list button starts a new list', () => {
  test('after a list of the other kind', () => {
    let saved: Uint8Array | null = null;
    withSurface(docx(p('First') + p('Note') + p('Second')), (surface) => {
      toggle(surface, 'bullet', 'First');
      toggle(surface, 'ordered', 'Second');
      expect(markers(surface).Second).toBe('1.');
      saved = surface.save();
    });
    const numIds = savedNumIds(saved!);
    expect(numIds.Second).not.toBe(numIds.First!);
  });

  test('after a run of two or more items, which closes that list', () => {
    withSurface(docx(p('A') + p('B') + p('Note') + p('Target')), (surface) => {
      toggle(surface, 'ordered', 'A', 'B');
      toggle(surface, 'ordered', 'Target');
      expect(markers(surface)).toEqual({ A: '1.', B: '2.', Target: '1.' });
    });
  });

  test('after a list the document authored with its own look', () => {
    withSurface(docx(item('Own') + p('Note') + p('Target')), (surface) => {
      toggle(surface, 'ordered', 'Target');
      expect(markers(surface)).toEqual({ Own: '1)', Target: '1.' });
    });
  });

  test('after an earlier item on a deeper level', () => {
    withSurface(docx(p('First') + p('Note') + p('Target')), (surface) => {
      toggle(surface, 'ordered', 'First');
      expect(surface.adjustIndent('increase')).toBe(true);
      toggle(surface, 'ordered', 'Target');
      expect(markers(surface)).toEqual({ First: 'a.', Target: '1.' });
    });
  });
});

describe('a list button continues the item just below', () => {
  test('a paragraph right above an item joins its list', () => {
    let saved: Uint8Array | null = null;
    withSurface(docx(p('Top') + item('Own')), (surface) => {
      toggle(surface, 'ordered', 'Top');
      expect(markers(surface)).toEqual({ Top: '1)', Own: '2)' });
      saved = surface.save();
    });
    expect(savedNumIds(saved!)).toEqual({ Top: '1', Own: '1' });
  });

  test('two plain paragraphs right above an item join its list together', () => {
    withSurface(docx(p('One') + p('Two') + item('Own')), (surface) => {
      toggle(surface, 'ordered', 'One', 'Two');
      expect(markers(surface)).toEqual({ One: '1)', Two: '2)', Own: '3)' });
    });
  });

  test('the item just below wins over an earlier list of the button', () => {
    withSurface(docx(p('First') + p('Note') + p('Top') + item('Own')), (surface) => {
      toggle(surface, 'ordered', 'First');
      toggle(surface, 'ordered', 'Top');
      expect(markers(surface)).toEqual({ First: '1.', Top: '1)', Own: '2)' });
    });
  });

  test("a paragraph joins an item below at that item's level", () => {
    withSurface(docx(p('Top') + p('Deep')), (surface) => {
      toggle(surface, 'ordered', 'Deep');
      expect(surface.adjustIndent('increase')).toBe(true);
      toggle(surface, 'ordered', 'Top');
      expect(markers(surface)).toEqual({ Top: 'a.', Deep: 'b.' });
    });
  });

  test('but not across a paragraph, nor for the other kind', () => {
    withSurface(docx(p('Top') + p('Note') + item('Own') + p('Bul') + item('Own 2')), (surface) => {
      toggle(surface, 'ordered', 'Top');
      toggle(surface, 'bullet', 'Bul');
      const painted = markers(surface);
      expect(painted.Top).toBe('1.');
      expect(painted.Own).toBe('1)');
      expect(painted['Own 2']).toBe('2)');
    });
  });
});
