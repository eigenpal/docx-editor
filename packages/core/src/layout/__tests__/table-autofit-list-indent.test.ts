// A numbering level indents its paragraphs (w:lvl/w:pPr/w:ind; CT_Lvl, CT_PPrGeneral, CT_Ind;
// ECMA-376 Part 1 §17.9.6, §17.9.22, §17.3.1.12). A changed indent leaves every table node as it
// was, and an AutoFit table (w:tblLayout, CT_TblLayoutType, §17.4.52) must still fit it.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode, type OoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { buildNumberingIndex, type NumberingIndex } from '../numbering-index.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import type { PendingLine } from '../pending-line.ts';
import type { RevisionDisplayMode } from '../revision-projection.ts';
import type { BlockFragmentRecord, SemanticLayout, TextMeasurer } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STAMP = 'w:author="Ada" w:date="2026-01-01T00:00:00Z"';
const VIEWS = ['all-markup', 'proposed', 'original'] as const;

function part(xml: string, name = '/word/document.xml'): OoxmlPart {
  const read = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const paragraph = (text: string) => `<w:p>${run(text)}</w:p>`;
const item = (text: string) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run(text)}</w:p>`;
const cell = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${content}</w:tc>`;
const table = (rows: readonly (readonly string[])[], layout = '') =>
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/>${layout}</w:tblPr><w:tblGrid>` +
  `${'<w:gridCol w:w="900"/>'.repeat(rows[0]!.length)}</w:tblGrid>` +
  `${rows.map((cells) => `<w:tr>${cells.map(cell).join('')}</w:tr>`).join('')}</w:tbl>`;
const TRACKED =
  `<w:p>${run('cellkept')}<w:del w:id="5" ${STAMP}><w:r><w:delText>cellremoved</w:delText></w:r></w:del>` +
  `<w:ins w:id="6" ${STAMP}>${run('celladded')}</w:ins></w:p>`;
const document = (body: string) =>
  part(`<w:document xmlns:w="${W}"><w:body>${body}<w:p/><w:sectPr/></w:body></w:document>`);

const numbering = (left: number, unrelated = false): NumberingIndex => {
  const definition = (id: number, indent: number) =>
    `<w:abstractNum w:abstractNumId="${id}"><w:lvl w:ilvl="0"><w:start w:val="1"/>` +
    '<w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
    `<w:pPr><w:ind w:left="${indent}" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>`;
  const instance = (id: number) =>
    `<w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`;
  return buildNumberingIndex(
    part(
      `<w:numbering xmlns:w="${W}">${definition(1, left)}${unrelated ? definition(2, 5000) : ''}` +
        `${instance(1)}${unrelated ? instance(2) : ''}</w:numbering>`,
      '/word/numbering.xml'
    ).root
  );
};

const boxes = (blocks: readonly BlockFragmentRecord[]): unknown[] =>
  blocks.map((block) =>
    block.kind === 'paragraph'
      ? block.lines.map((line) => [line.box, line.spans.map((span) => span.text)])
      : block.rows.map((row) => [row.box, row.cells.map((c) => [c.box, boxes(c.blocks)])])
  );
const geometry = (layout: SemanticLayout) => layout.pages.map((page) => boxes(page.fragments));

const textOf = (node: OoxmlNode): string =>
  node.kind === 'textValue' ? node.value : node.children.map(textOf).join('');

/**
 * One session across passes. `measured` names the cell words whose widths a pass measured, and
 * `fitted` counts the cell paragraphs a pass read to fit columns or to lay out rows.
 */
function live(displayMode: RevisionDisplayMode, compatibilityMode = 15) {
  const fixed = createFixedMeasurer(6, 14);
  const words = new Set<string>();
  const measurer: TextMeasurer = {
    ...fixed,
    measure(text, style) {
      if (text.startsWith('cell')) words.add(text);
      return fixed.measure(text, style);
    },
  };
  const session = createLayoutSession();
  // Unchanged line breaks come from here, so a measured word means a measured width.
  const cache = createParagraphLayoutCache<readonly PendingLine[]>();
  let revision = 0;
  let fitted = 0;
  return (input: OoxmlPart, numberingIndex: NumberingIndex) => {
    words.clear();
    fitted = 0;
    const options = { displayMode, numberingIndex, compatibilityMode };
    const layout = layoutSemanticDocument(input, ++revision, {
      ...options,
      measurer,
      session,
      cache,
      projectionEpoch: 'same',
      projectionTokenForTable: () => '',
      projectionTokenForParagraph: (node) => {
        if (textOf(node).startsWith('cell')) fitted += 1;
        return '';
      },
    });
    const measured = [...words].sort();
    const fresh = layoutSemanticDocument(input, 1, {
      ...options,
      measurer: createFixedMeasurer(6, 14),
    });
    expect(geometry(layout)).toEqual(geometry(fresh));
    return { shown: geometry(layout), measured, fitted };
  };
}

/** `rest` below a paragraph that becomes a list item. Every later node stays, as in an edit. */
function toggled(rest: string): { readonly plain: OoxmlPart; readonly listed: OoxmlPart } {
  const plain = document(paragraph('above') + rest);
  const body = plain.root.children[0]!;
  const source = document(item('above')).root.children[0]!;
  if (body.kind === 'textValue' || source.kind === 'textValue') throw new Error('no body');
  const children = [source.children[0]!, ...body.children.slice(1)];
  const root = { ...plain.root, children: [{ ...body, children }] };
  return { plain, listed: { ...plain, root } as OoxmlPart };
}

/** `rest` as it is, and below a new first paragraph. Every node of `rest` stays. */
function lengthened(rest: string): { readonly short: OoxmlPart; readonly long: OoxmlPart } {
  const long = document(paragraph('above') + rest);
  const body = long.root.children[0]!;
  if (body.kind === 'textValue') throw new Error('no body');
  const root = { ...long.root, children: [{ ...body, children: body.children.slice(1) }] };
  return { short: { ...long, root } as OoxmlPart, long };
}

/** `input` with one text replaced. Every node outside its ancestors stays, as an edit leaves it. */
function retyped(input: OoxmlPart, from: string, to: string): OoxmlPart {
  const visit = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue') return node.value === from ? { ...node, value: to } : node;
    const children = node.children.map(visit);
    return children.some((child, index) => child !== node.children[index])
      ? ({ ...node, children } as OoxmlNode)
      : node;
  };
  return { ...input, root: visit(input.root) as OoxmlPart['root'] };
}

const FIXED = '<w:tblLayout w:type="fixed"/>';
const nested = table([[item('cellitem'), paragraph('cellinner')]]) + '<w:p/>';
const SHAPES = {
  'a table': table([
    [item('cellitem'), paragraph('cellb')],
    [paragraph('cellc'), TRACKED],
  ]),
  'a nested table': table([[nested, paragraph('cellb') + TRACKED]]),
  'a nested table in a fixed table': table([[nested, paragraph('cellb')]], FIXED),
};

describe.each(VIEWS)('a list indent in the %s view', (displayMode) => {
  test.each(Object.entries(SHAPES))('sizes the columns of %s', (_name, body) => {
    // The second table has no list: its widths stay valid.
    const input = document(body + paragraph('between') + table([[paragraph('cellother')]]));
    const pass = live(displayMode);
    const narrow = pass(input, numbering(720));
    const wide = pass(input, numbering(2880));
    expect(wide.shown).not.toEqual(narrow.shown);
    expect(wide.measured).toContain('cellitem');
    expect(wide.measured).not.toContain('cellother');
    // The same objects change back and forth, as undo and redo leave them.
    expect(pass(input, numbering(720)).shown).toEqual(narrow.shown);
    expect(pass(input, numbering(2880)).shown).toEqual(wide.shown);
  });

  // An earlier compatibility mode fits the grid lines of a table by other rules.
  test.each(Object.entries(SHAPES))('sizes the columns of %s in mode 14', (_name, body) => {
    const input = document(body + paragraph('between') + table([[paragraph('cellother')]]));
    const pass = live(displayMode, 14);
    const narrow = pass(input, numbering(720));
    const wide = pass(input, numbering(2880));
    expect(wide.shown).not.toEqual(narrow.shown);
    expect(wide.measured).toContain('cellitem');
    expect(wide.measured).not.toContain('cellother');
    expect(pass(input, numbering(720)).shown).toEqual(narrow.shown);
    expect(pass(input, numbering(2880)).shown).toEqual(wide.shown);
  });

  test.each(Object.entries(SHAPES))(
    'sizes the columns of %s when a paragraph above it is added in the same update',
    (_name, body) => {
      const { short, long } = lengthened(body + paragraph('between') + body);
      const pass = live(displayMode);
      const narrow = pass(short, numbering(720));
      const wide = pass(long, numbering(2880));
      expect(wide.measured).toContain('cellitem');
      expect(pass(short, numbering(720)).shown).toEqual(narrow.shown);
      expect(pass(long, numbering(2880)).shown).toEqual(wide.shown);
    }
  );

  test.each([
    ['another cell of the table', 'cellb'],
    ['another table', 'cellother'],
  ])('sizes the list column when %s changes in the same update', (_name, text) => {
    const before = document(
      SHAPES['a table'] + paragraph('between') + table([[paragraph('cellother')]])
    );
    const after = retyped(before, text, `${text}longer`);
    const pass = live(displayMode);
    const narrow = pass(before, numbering(720));
    const wide = pass(after, numbering(2880));
    expect(wide.measured).toContain('cellitem');
    expect(pass(before, numbering(720)).shown).toEqual(narrow.shown);
    expect(pass(after, numbering(2880)).shown).toEqual(wide.shown);
  });

  test('a new list item above the table reuses its widths until a definition is added', () => {
    const { plain, listed } = toggled(SHAPES['a table']);
    const before = numbering(720);
    const change = (after: NumberingIndex) => {
      const pass = live(displayMode);
      pass(plain, before);
      return pass(listed, after);
    };
    const renumbered = change(before);
    const defined = change(numbering(720, true));
    expect(renumbered.measured).toEqual([]);
    expect(defined.measured).toEqual([]);
    // The new definition fits the table again: it checks the list of each of the four cells.
    expect(defined.fitted).toBe(renumbered.fitted + 4);
  });
});
