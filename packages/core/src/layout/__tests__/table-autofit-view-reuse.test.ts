// AutoFit widths across the revision views. A view that hides revisions measures two readings
// of each table: its own, and the one with every revision shown. An edit must keep both.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode, type OoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import {
  revisionAuthorFilter,
  type RevisionAuthorFilter,
  type RevisionDisplayMode,
} from '../revision-projection.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import type { PendingLine } from '../pending-line.ts';
import type { SemanticLayout, TextMeasurer } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STAMP = 'w:author="Ada" w:date="2026-01-01T00:00:00Z"';
const VIEWS = ['all-markup', 'proposed', 'original'] as const;
const ROWS = 12;

function part(xml: string, name = '/word/document.xml'): OoxmlPart {
  const read = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const cell = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${content}</w:tc>`;
const paragraph = (content: string) => `<w:p>${content}</w:p>`;
/** One word per cell that no other cell holds, so a measured word names its cell. */
const word = (row: number, column: number) => `cell${String.fromCharCode(97 + row)}x${column}`;
const DELETED = `<w:del w:id="5" ${STAMP}><w:r><w:delText>removedcontent</w:delText></w:r></w:del>`;
const INSERTED = `<w:ins w:id="6" ${STAMP}>${run('added')}</w:ins>`;

/** `first` fills the first cell; the last cell of the first row holds the tracked change. */
function source(first: string, revisions = DELETED + INSERTED): OoxmlPart {
  const rows = Array.from({ length: ROWS }, (_, row) => {
    const cells = [0, 1, 2].map((column) => {
      if (row === 0 && column === 0) return cell(first);
      const tracked = row === 0 && column === 2 ? revisions : '';
      return cell(paragraph(run(word(row, column)) + tracked));
    });
    return `<w:tr>${cells.join('')}</w:tr>`;
  });
  return part(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>` +
      `<w:tblGrid>${'<w:gridCol w:w="900"/>'.repeat(3)}</w:tblGrid>${rows.join('')}</w:tbl><w:p/>` +
      '<w:sectPr/></w:body></w:document>'
  );
}

/** `next` with every node of `previous` that has equal content, as an edit leaves the tree. */
function edited(previous: OoxmlPart, next: OoxmlPart): OoxmlPart {
  const reuse = (before: OoxmlNode | undefined, after: OoxmlNode): OoxmlNode => {
    if (!before || before.kind === 'textValue' || after.kind === 'textValue')
      return before?.kind === 'textValue' &&
        after.kind === 'textValue' &&
        before.value === after.value
        ? before
        : after;
    if (before.localName !== after.localName) return after;
    const children = after.children.map((child, index) => reuse(before.children[index], child));
    const same =
      children.length === before.children.length &&
      children.every((child, index) => child === before.children[index]) &&
      JSON.stringify(before.attributes) === JSON.stringify(after.attributes);
    return same ? before : ({ ...after, children } as OoxmlNode);
  };
  return { ...next, root: reuse(previous.root, next.root) as OoxmlPart['root'] };
}

/** A fixed measurer that records the cell words layout measures. */
function counting(advance = 6) {
  const fixed = createFixedMeasurer(advance, 14);
  const words: string[] = [];
  const measurer: TextMeasurer = {
    ...fixed,
    measure(text, style) {
      if (text.startsWith('cell')) words.push(text.trim());
      return fixed.measure(text, style);
    },
  };
  return { measurer, take: () => words.splice(0) };
}

/** Page, row and cell boxes with their text: everything the column widths decide. */
const geometry = (layout: SemanticLayout) =>
  layout.pages.map((page) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind !== 'table'
        ? []
        : fragment.rows.map((row) => ({
            box: row.box,
            cells: row.cells.map((placed) => ({
              box: placed.box,
              lines: placed.blocks.flatMap((block) =>
                block.kind === 'paragraph'
                  ? block.lines.map((line) => [line.box, line.spans.map((span) => span.text)])
                  : []
              ),
            })),
          }))
    )
  );

interface Inputs {
  readonly displayMode: RevisionDisplayMode;
  readonly revisionAuthorFilter?: RevisionAuthorFilter;
  readonly numberingIndex?: ReturnType<typeof buildNumberingIndex>;
  readonly styleCascade?: ReturnType<typeof buildStyleCascadeTable>;
}
const fresh = (input: OoxmlPart, options: Inputs, advance = 6) =>
  layoutSemanticDocument(input, 1, {
    ...options,
    compatibilityMode: 15,
    measurer: createFixedMeasurer(advance, 14),
  });

/** One live flow: each pass continues from the session of the last. */
function live(options: Inputs, probe = counting()) {
  const session = createLayoutSession();
  // Unchanged line breaks come from here, so a measured word means a measured width.
  const cache = createParagraphLayoutCache<readonly PendingLine[]>();
  let revision = 0;
  return {
    pass(input: OoxmlPart, change: Partial<Inputs> = {}) {
      probe.take();
      const layout = layoutSemanticDocument(input, ++revision, {
        ...options,
        ...change,
        compatibilityMode: 15,
        measurer: probe.measurer,
        session,
        cache,
      });
      return { layout, measured: new Set(probe.take()) };
    },
  };
}

const styles = (size: number) =>
  buildStyleCascadeTable(
    part(
      `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="${size}"/></w:rPr>` +
        '</w:rPrDefault></w:docDefaults></w:styles>',
      '/word/styles.xml'
    ).root
  );

describe.each(VIEWS)('AutoFit widths in the %s view', (displayMode) => {
  // A second paragraph changes the cell structure, so every cell of the table is read again.
  const before = source(paragraph(run('cellfirst')));
  const wide = 'cellfirst'.padEnd(40, 'y');
  const after = edited(before, source(paragraph(run('cellfirst')) + paragraph(run(wide))));

  test('an edit of one cell measures no other cell', () => {
    const flow = live({ displayMode });
    expect(flow.pass(before).measured.size).toBeGreaterThanOrEqual(ROWS * 3);
    for (const input of [after, before, after]) {
      const { layout, measured } = flow.pass(input);
      expect([...measured].filter((text) => !text.startsWith('cellfirst'))).toEqual([]);
      expect(geometry(layout)).toEqual(geometry(fresh(input, { displayMode })));
    }
    // The comparison can fail: the edit moves the columns.
    expect(geometry(fresh(after, { displayMode }))).not.toEqual(
      geometry(fresh(before, { displayMode }))
    );
  });

  test('a changed measurer, style, or author filter measures every cell again', () => {
    const cascade = styles(22);
    const flow = live({ displayMode, styleCascade: cascade });
    flow.pass(before);
    const larger = styles(40);
    const restyled = flow.pass(before, { styleCascade: larger });
    expect(restyled.measured.size).toBeGreaterThanOrEqual(ROWS * 3);
    expect(geometry(restyled.layout)).toEqual(
      geometry(fresh(before, { displayMode, styleCascade: larger }))
    );
    const filter = revisionAuthorFilter(['Ada']);
    const filtered = flow.pass(before, { revisionAuthorFilter: filter });
    expect(filtered.measured.size).toBeGreaterThanOrEqual(ROWS * 3);
    expect(geometry(filtered.layout)).toEqual(
      geometry(fresh(before, { displayMode, styleCascade: cascade, revisionAuthorFilter: filter }))
    );
    const other = live({ displayMode, styleCascade: cascade }, counting(9)).pass(before);
    expect(other.measured.size).toBeGreaterThanOrEqual(ROWS * 3);
    expect(geometry(other.layout)).toEqual(
      geometry(fresh(before, { displayMode, styleCascade: cascade }, 9))
    );
  });

  test('a list indent that changes with another cell widens the list column', () => {
    // The level (w:lvl, CT_Lvl, ECMA-376 Part 1 §17.9.6) sets the indent in its w:pPr/w:ind
    // (CT_Ind, §17.3.1.12), so no paragraph node of the list changes.
    const numbering = (left: number) =>
      buildNumberingIndex(
        part(
          `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">` +
            '<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
            `<w:pPr><w:ind w:left="${left}" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>` +
            '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
          '/word/numbering.xml'
        ).root
      );
    const item = `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run('cellfirst')}</w:p>`;
    const listed = source(item);
    const next = edited(listed, source(item, `${DELETED}${INSERTED}${run('more')}`));
    const flow = live({ displayMode });
    const first = flow.pass(listed, { numberingIndex: numbering(720) });
    const numberingIndex = numbering(2880);
    const { layout } = flow.pass(next, { numberingIndex });
    expect(geometry(layout)).toEqual(geometry(fresh(next, { displayMode, numberingIndex })));
    expect(geometry(layout)).not.toEqual(geometry(first.layout));
  });
});

test('views that share one measurer keep their own widths', () => {
  // The deleted words size the columns in every view, so the views differ in text alone.
  const input = source(paragraph(run('cellfirst')));
  const probe = counting();
  const flows = VIEWS.map((displayMode) => ({ displayMode, flow: live({ displayMode }, probe) }));
  for (let round = 0; round < 2; round++)
    for (const { displayMode, flow } of flows)
      expect(geometry(flow.pass(input).layout)).toEqual(geometry(fresh(input, { displayMode })));
});
