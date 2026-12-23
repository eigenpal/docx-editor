// `markRenumberedListItems: false` shows only the Proposed number, plain, on a list item that a
// tracked change elsewhere renumbers. An item whose own paragraph mark is inserted, deleted, or
// moved (`w:ins`, `w:del`, `w:moveFrom`, `w:moveTo` in CT_ParaRPr, ECMA-376 Part 1 §17.3.1.29),
// or whose `w:numPr` is a tracked insertion (CT_NumPr, §17.3.1.19), keeps its marked number.

import { describe, expect, test } from 'bun:test';
import {
  resolveRevisionMarkup,
  type RevisionMarkupOptions,
} from '../../contracts/revision-markup.ts';
import { readOoxmlPart, type OoxmlPart } from '../../store/index.ts';
import { createLayoutSession } from '../layout-session.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import type { RevisionAuthorFilter, RevisionDisplayMode } from '../revision-projection.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf, type SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const by = (author: string) => `w:author="${author}" w:date="2026-12-16T10:00:00Z"`;
const STAMP = by('Reviewer');

function part(xml: string, name = '/word/document.xml'): OoxmlPart {
  const parsed = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!parsed.ok) throw Error(parsed.reason);
  return parsed.part;
}

const numberingIndex = buildNumberingIndex(
  part(
    `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0">` +
      '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/>' +
      '<w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>' +
      '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/>' +
      '<w:lvlText w:val="%1.%2."/><w:pPr><w:ind w:left="1440" w:hanging="720"/></w:pPr></w:lvl>' +
      '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
    '/word/numbering.xml'
  ).root
);

/** A list paragraph. `mark` goes in its `w:rPr`, `num` in its `w:numPr`, `change` last. */
const item = (text: string, { level = 0, mark = '', num = '', change = '' } = {}) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/>${num}</w:numPr>` +
  `${mark && `<w:rPr>${mark}</w:rPr>`}${change}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const mark = (name: string, author = 'Reviewer') => ({
  mark: `<w:${name} w:id="9" ${by(author)}/>`,
});
const cell = (content: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr>' +
  `<w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl>`;
const document = (...blocks: string[]) =>
  part(`<w:document xmlns:w="${W}"><w:body>${blocks.join('')}<w:p/></w:body></w:document>`);

function filterFor(settings: RevisionMarkupOptions, hidden: string[] = []): RevisionAuthorFilter {
  return {
    hiddenAuthors: new Set(hidden),
    revisionMarkup: resolveRevisionMarkup(settings),
    cacheKey: JSON.stringify([settings, hidden]),
  };
}
const PLAIN = filterFor({ markRenumberedListItems: false });
const MARKED = filterFor({});

function layout(
  source: OoxmlPart,
  revisionAuthorFilter: RevisionAuthorFilter = PLAIN,
  extra: {
    displayMode?: RevisionDisplayMode;
    session?: ReturnType<typeof createLayoutSession>;
  } = {}
): SemanticLayout {
  return layoutSemanticDocument(source, 1, {
    measurer: createFixedMeasurer(6, 14),
    numberingIndex,
    displayMode: 'all-markup',
    geometry: { width: 400, height: 2000, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    revisionAuthorFilter,
    ...extra,
  });
}

const listFragments = (laid: SemanticLayout) =>
  laid.pages.flatMap((page) => [...paragraphFragmentsOf(page)].filter(({ marker }) => marker));

/** What each marker shows: `3.→1.` for a change, `~1.` and `+1.` for one marked side. */
const shown = (laid: SemanticLayout) =>
  listFragments(laid).map(({ marker }) => {
    const { text, change } = marker!;
    if (!change) return text;
    if (change.added === undefined) return `~${change.removed}`;
    if (change.removed === undefined) return `+${change.added}`;
    return `${change.removed}→${change.added}`;
  });

describe('plain numbers for renumbered list items', () => {
  test('an item after an inserted or a deleted one shows its new number plain', () => {
    const afterInsert = document(item('Alpha'), item('New', mark('ins')), item('Beta'));
    expect(shown(layout(afterInsert, MARKED))).toEqual(['1.', '+2.', '2.→3.']);
    expect(shown(layout(afterInsert))).toEqual(['1.', '+2.', '3.']);
    const afterDelete = document(item('Alpha'), item('Beta', mark('del')), item('Gamma'));
    expect(shown(layout(afterDelete, MARKED))).toEqual(['1.', '~2.', '3.→2.']);
    expect(shown(layout(afterDelete))).toEqual(['1.', '~2.', '2.']);
  });

  test('moved items keep their marked numbers', () => {
    const source = document(
      item('From', mark('moveFrom')),
      item('Between'),
      item('To', mark('moveTo')),
      item('After')
    );
    expect(shown(layout(source))).toEqual(['~1.', '1.', '+2.', '3.']);
  });

  test('the plain marker has the box and text position of the accepted document', () => {
    const source = document(item('Alpha', mark('del')), item('Beta'));
    const plain = listFragments(layout(source))[1]!;
    const accepted = listFragments(layout(source, PLAIN, { displayMode: 'proposed' })).at(-1)!;
    expect(plain.marker!.text).toBe('1.');
    expect(plain.marker!.pieces).toBeUndefined();
    expect(plain.marker!.box.width).toBe(accepted.marker!.box.width);
    expect(plain.marker!.box.x).toBe(accepted.marker!.box.x);
    expect(plain.lines[0]!.spans[0]!.box.x).toBe(accepted.lines[0]!.spans[0]!.box.x);
    // Both numbers outgrow the hanging indent, so the marked item's text starts later.
    const marked = listFragments(layout(source, MARKED))[1]!;
    expect(marked.lines[0]!.spans[0]!.box.x).toBeGreaterThan(plain.lines[0]!.spans[0]!.box.x);
  });

  test('nested levels and table cells show their new numbers plain', () => {
    const source = document(
      item('Gone', mark('del')),
      item('Parent'),
      item('Child', { level: 1 }),
      cell(item('In a cell')),
      item('Last')
    );
    expect(shown(layout(source, MARKED))).toEqual(['~1.', '2.→1.', '2.1.→1.1.', '3.→2.', '4.→3.']);
    expect(shown(layout(source))).toEqual(['~1.', '1.', '1.1.', '2.', '3.']);
  });

  test('an item with its own change in both views keeps both numbers', () => {
    // Every view counts a cell's paragraph marks as stored, so both views number these items.
    const insertedNumbering = { num: `<w:ins w:id="7" ${STAMP}/>` };
    const source = document(
      item('Gone', mark('del')),
      item('Moved up'),
      cell(item('Inserted in a cell', mark('ins'))),
      item('Numbering inserted', insertedNumbering),
      item('Kept')
    );
    expect(shown(layout(source))).toEqual(['~1.', '1.', '3.→2.', '4.→3.', '4.']);
  });

  test('a formatting change that keeps the numbering is not a numbering change', () => {
    const numPr = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
    const change = `<w:pPrChange w:id="5" ${STAMP}><w:pPr>${numPr}</w:pPr></w:pPrChange>`;
    const source = document(item('Gone', mark('del')), item('Realigned', { change }));
    expect(shown(layout(source, MARKED))).toEqual(['~1.', '2.→1.']);
    expect(shown(layout(source))).toEqual(['~1.', '1.']);
  });

  test('a change by a hidden author does not count as the item’s own change', () => {
    const source = document(
      item('Gone', mark('del')),
      item('Moved up'),
      cell(item('Accepted insertion', mark('ins', 'Hidden')))
    );
    expect(shown(layout(source))).toEqual(['~1.', '1.', '3.→2.']);
    const hidden = filterFor({ markRenumberedListItems: false }, ['Hidden']);
    expect(shown(layout(source, hidden))).toEqual(['~1.', '1.', '2.']);
  });

  test('hidden deletions leave a renumbered item plain', () => {
    const source = document(item('Gone', mark('del')), item('Kept'));
    const hide = { deletions: { mark: 'hidden' } } as const;
    expect(shown(layout(source, filterFor(hide))).at(-1)).toBe('+1.');
    const both = filterFor({ ...hide, markRenumberedListItems: false });
    expect(shown(layout(source, both)).at(-1)).toBe('1.');
  });

  test('other display modes do not change', () => {
    const source = document(item('Gone', mark('del')), item('New', mark('ins')), item('Kept'));
    for (const displayMode of ['original', 'proposed', 'simple-markup'] as const)
      expect(shown(layout(source, PLAIN, { displayMode }))).toEqual(
        shown(layout(source, MARKED, { displayMode }))
      );
  });

  test('one session follows the setting on and off and agrees with a fresh layout', () => {
    const source = document(item('Gone', mark('del')), item('Kept'), cell(item('In a cell')));
    const session = createLayoutSession();
    for (const filter of [MARKED, PLAIN, MARKED, PLAIN]) {
      const warm = layout(source, filter, { session });
      expect(listFragments(warm)).toEqual(listFragments(layout(source, filter)));
      expect(shown(warm)).toEqual(
        filter === PLAIN ? ['~1.', '1.', '2.'] : ['~1.', '2.→1.', '3.→2.']
      );
    }
  });
});
