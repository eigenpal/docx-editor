// A suggesting-mode row move of rows that hold other tracked changes or block content controls,
// in the three forms other DOCX applications write (`tree-op-row-move-tracking.ts`):
//   - moved (`w:moveFrom` / `w:moveTo`, 17.13.5.21 to 17.13.5.28): another author's insertion
//     (`w:ins`, 17.13.5.16 to 17.13.5.18) stays in the source copy; a deletion (`w:del`,
//     17.13.5.14) is dropped; rejecting the move accepts the insertions in the source copy;
//   - replaced (`w:trPr/w:ins` and `w:trPr/w:del`, 17.13.5.17 and 17.13.5.12) for the moving
//     author's own insertion;
//   - locked (untracked destination, deleted source) for a content-locked block control
//     (`w:lock`, 17.5.2.23).

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyTreeOp, validateTreeOp, type TreeDocOp } from '../store/tree-ops.ts';
import { revisionItemsOf } from '../store/review-reads.ts';
import { planRevisionBatch, reviewItemKey } from '../index.ts';

const W = WML_NAMESPACE_URI;
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string) => `<w:tc>${p(text)}</w:tc>`;
const tr = (cells: string, trPr = '') =>
  `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}${cells}</w:tr>`;
const table = (rows: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="1000"/></w:tblGrid>${rows}</w:tbl>`;
const simpleRows = (labels: string) =>
  [...labels].map((label) => tr(tc(`${label}1`) + tc(`${label}2`))).join('');
const revision = { author: 'Ann', date: '2026-01-01T00:00:00Z' };
const bob = (id: number) => `w:id="${id}" w:author="Bob" w:date="2025-01-01T00:00:00Z"`;
const ann = (id: number) => `w:id="${id}" w:author="Ann" w:date="2025-06-01T00:00:00Z"`;

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${p('before')}${body}${p('after')}<w:sectPr/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

type Element = Extract<OoxmlNode, { children: unknown }>;
const text = (node: OoxmlNode): string =>
  node.kind === 'textValue' ? node.value : node.children.map(text).join('');
const tableOf = (part: OoxmlPart) =>
  (part.root.children[0] as Element).children.find((node) => node.kind === 'table') as Element;
const rowsOf = (part: OoxmlPart) =>
  tableOf(part).children.filter((node) => node.kind === 'tableRow') as Element[];
/** Each row as its cells' text joined by `|`; deleted text counts. */
const rowTexts = (part: OoxmlPart) =>
  rowsOf(part).map((row) =>
    row.children
      .filter((node) => node.kind === 'tableCell')
      .map(text)
      .join('|')
  );
const rowXml = (part: OoxmlPart) =>
  rowsOf(part).map((row) => serializeOoxmlPart({ ...part, root: row }));
const kinds = (part: OoxmlPart) =>
  revisionItemsOf(part).map((item) => `${item.revisionKind}:${item.author}`);

function apply(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.part;
}

/** Move row `from` above row `before`, in suggesting mode unless `tracked` is false. */
function moveRow(part: OoxmlPart, from: number, before: number, tracked = true): TreeDocOp {
  const rows = rowsOf(part);
  return {
    op: 'moveTableRows',
    tableId: tableOf(part).id,
    rowIds: [rows[from]!.id],
    beforeRowId: rows[before]!.id,
    ...(tracked ? { revision } : {}),
  };
}

/** Row 1 of A, row, C moved above row A in suggesting mode. */
function moved(row: string): OoxmlPart {
  const part = load(table(simpleRows('A') + row + simpleRows('C')));
  return apply(part, moveRow(part, 1, 0));
}

/** One decision on the review item of `kind` (and `author`), as the review rail makes it. */
function decide(part: OoxmlPart, action: 'accept' | 'reject', kind: string, author?: string) {
  const item = revisionItemsOf(part).find(
    (entry) => entry.revisionKind === kind && (author === undefined || entry.author === author)
  )!;
  const plan = planRevisionBatch(part, action, [reviewItemKey(item)], undefined, {
    explicit: true,
  });
  expect(plan.result.skipped).toEqual([]);
  return plan.ops.reduce(apply, part);
}

const all = (part: OoxmlPart, action: 'accept' | 'reject') =>
  apply(part, { op: action === 'accept' ? 'acceptAllRevisions' : 'rejectAllRevisions' });

const revisionIdsOf = (part: OoxmlPart) =>
  [
    ...serializeOoxmlPart(part).matchAll(
      /<w:(?:ins|del|rPrChange|moveFrom|moveTo|customXml\w+Start) [^>]*w:id="(\d+)"/g
    ),
  ].map((m) => m[1]);
const expectUniqueRevisionIds = (part: OoxmlPart) => {
  const ids = revisionIdsOf(part);
  expect(new Set(ids).size).toBe(ids.length);
};
const noTrackedMarkup = (part: OoxmlPart) =>
  expect(serializeOoxmlPart(part)).not.toMatch(/<w:(?:ins|del|moveFrom|moveTo|customXml)\b/);

describe("the moved form keeps another author's insertion in the source copy", () => {
  const insertedRow = tr(
    `<w:tc><w:p><w:r><w:t>B1</w:t></w:r><w:ins ${bob(70)}><w:r><w:t>X</w:t></w:r></w:ins></w:p></w:tc>` +
      tc('B2')
  );

  test('the source copy keeps the insertion; the destination holds its text as moved text', () => {
    const part = moved(insertedRow);
    expect(rowTexts(part)).toEqual(['B1X|B2', 'A1|A2', 'B1X|B2', 'C1|C2']);
    const [arrived, , source] = rowXml(part);
    expect(arrived).not.toContain('<w:ins');
    expect(arrived).toMatch(
      /<w:moveTo [^>]*><w:r><w:t>B1<\/w:t><\/w:r><w:r><w:t>X<\/w:t><\/w:r><\/w:moveTo>/
    );
    expect(source).toMatch(
      /<w:moveFrom [^>]*><w:r><w:t>B1<\/w:t><\/w:r><w:ins w:author="Bob" [^>]*><w:r><w:t>X<\/w:t><\/w:r><\/w:ins><\/w:moveFrom>/
    );
    expectUniqueRevisionIds(part);
    expect(kinds(part)).toEqual(['moveTo:Ann', 'moveFrom:Ann', 'insert:Bob']);
  });

  test('rejecting the move accepts the insertion; rejecting the insertion keeps the move', () => {
    for (const kind of ['moveTo', 'moveFrom']) {
      const rejected = decide(moved(insertedRow), 'reject', kind);
      expect(rowTexts(rejected)).toEqual(['A1|A2', 'B1X|B2', 'C1|C2']);
      noTrackedMarkup(rejected);
      expect(rowTexts(decide(moved(insertedRow), 'accept', kind))).toEqual([
        'B1X|B2',
        'A1|A2',
        'C1|C2',
      ]);
    }
    const noInsert = decide(moved(insertedRow), 'reject', 'insert');
    expect(rowTexts(noInsert)).toEqual(['B1X|B2', 'A1|A2', 'B1|B2', 'C1|C2']);
    expect(kinds(noInsert)).toEqual(['moveTo:Ann', 'moveFrom:Ann']);
  });

  test('accept all and reject all both keep the inserted text', () => {
    expect(rowTexts(all(moved(insertedRow), 'accept'))).toEqual(['B1X|B2', 'A1|A2', 'C1|C2']);
    const rejected = all(moved(insertedRow), 'reject');
    expect(rowTexts(rejected)).toEqual(['A1|A2', 'B1X|B2', 'C1|C2']);
    noTrackedMarkup(rejected);
  });

  test('a run formatting change stays in both copies and outlives the move decision', () => {
    const formatted = tr(
      `<w:tc><w:p><w:r><w:rPr><w:b/><w:rPrChange ${bob(71)}><w:rPr/></w:rPrChange></w:rPr><w:t>B1</w:t></w:r></w:p></w:tc>` +
        tc('B2')
    );
    const part = moved(formatted);
    expect(serializeOoxmlPart(part).match(/<w:rPrChange /g)).toHaveLength(2);
    expectUniqueRevisionIds(part);
    for (const action of ['accept', 'reject'] as const)
      expect(kinds(decide(part, action, 'moveTo'))).toEqual(['format:Bob']);
  });

  test('a paragraph mark insertion stays in the source copy, except on the last paragraph of a cell', () => {
    const marked = tr(
      `<w:tc><w:p><w:pPr><w:rPr><w:ins ${bob(72)}/></w:rPr></w:pPr><w:r><w:t>B1</w:t></w:r></w:p>${p('B3')}</w:tc>` +
        `<w:tc><w:p><w:pPr><w:rPr><w:ins ${bob(73)}/></w:rPr></w:pPr><w:r><w:t>B2</w:t></w:r></w:p></w:tc>`
    );
    const part = moved(marked);
    const [arrived, , source] = rowXml(part);
    expect(arrived).not.toContain('<w:ins');
    // `CT_ParaRPr` puts the insertion before the moved mark.
    expect(source).toMatch(
      /<w:rPr><w:ins w:author="Bob" [^>]*\/><w:moveFrom [^>]*\/><\/w:rPr><\/w:pPr><w:moveFromRangeStart [^>]*\/><w:moveFrom [^>]*><w:r><w:t>B1/
    );
    expect(source.match(/<w:ins /g)).toHaveLength(1);
    expectUniqueRevisionIds(part);
    // Rejecting the move accepts the mark insertion: both paragraphs come back.
    const rejected = all(part, 'reject');
    expect(rowsOf(rejected)[1]!.children.filter((n) => n.kind === 'tableCell')).toHaveLength(2);
    expect(serializeOoxmlPart(rejected)).toMatch(
      /B1<\/w:t><\/w:r><\/w:p><w:p[^>]*>(?:<w:pPr><w:rPr\/><\/w:pPr>)?<w:r><w:t>B3/
    );
    noTrackedMarkup(rejected);
  });
});

describe('the moved form drops a deletion', () => {
  for (const author of ['Bob', 'Ann'])
    test(`a deletion by ${author} becomes plain moved text in both copies`, () => {
      const stamp = author === 'Bob' ? bob(74) : ann(74);
      const part = moved(
        tr(
          `<w:tc><w:p><w:r><w:t>B1</w:t></w:r><w:del ${stamp}><w:r><w:delText>X</w:delText></w:r></w:del></w:p></w:tc>` +
            tc('B2')
        )
      );
      expect(serializeOoxmlPart(part)).not.toMatch(/<w:del\b|delText/);
      expect(rowTexts(part)).toEqual(['B1X|B2', 'A1|A2', 'B1X|B2', 'C1|C2']);
      expect(kinds(part)).toEqual(['moveTo:Ann', 'moveFrom:Ann']);
      expect(rowTexts(all(part, 'accept'))).toEqual(['B1X|B2', 'A1|A2', 'C1|C2']);
      expect(rowTexts(all(part, 'reject'))).toEqual(['A1|A2', 'B1X|B2', 'C1|C2']);
    });
});

describe('a row another author inserted (w:trPr/w:ins) moves in the moved form', () => {
  const insertedRow = tr(
    `<w:tc><w:p><w:pPr><w:rPr><w:ins ${bob(75)}/></w:rPr></w:pPr><w:ins ${bob(76)}><w:r><w:t>B1</w:t></w:r></w:ins></w:p></w:tc>` +
      `<w:tc><w:p><w:pPr><w:rPr><w:ins ${bob(77)}/></w:rPr></w:pPr><w:ins ${bob(78)}><w:r><w:t>B2</w:t></w:r></w:ins></w:p></w:tc>`,
    `<w:ins ${bob(79)}/>`
  );

  test('the source copy keeps the row insertion; the destination rows are plain moved rows', () => {
    const part = moved(insertedRow);
    const [arrived, , source] = rowXml(part);
    expect(arrived).not.toMatch(/<w:ins|<w:trPr/);
    expect(source).toMatch(/^<w:tr[^>]*><w:trPr><w:ins w:author="Bob" [^>]*\/><\/w:trPr>/);
    expect(source.match(/<w:ins /g)).toHaveLength(3);
    expectUniqueRevisionIds(part);
    expect(kinds(part)).toEqual(['moveTo:Ann', 'structural:Bob', 'moveFrom:Ann']);
  });

  test('rejecting the move accepts the row insertion', () => {
    for (const rejected of [
      decide(moved(insertedRow), 'reject', 'moveTo'),
      all(moved(insertedRow), 'reject'),
    ]) {
      expect(rowTexts(rejected)).toEqual(['A1|A2', 'B1|B2', 'C1|C2']);
      noTrackedMarkup(rejected);
    }
    expect(rowTexts(all(moved(insertedRow), 'accept'))).toEqual(['B1|B2', 'A1|A2', 'C1|C2']);
  });

  test('accepting either half removes the source copy with its row insertion', () => {
    for (const kind of ['moveTo', 'moveFrom']) {
      const accepted = decide(moved(insertedRow), 'accept', kind);
      expect(rowTexts(accepted)).toEqual(['B1|B2', 'A1|A2', 'C1|C2']);
      noTrackedMarkup(accepted);
    }
  });

  test("rejecting the row insertion removes the source; the destination reads as the mover's insertion", () => {
    const part = decide(moved(insertedRow), 'reject', 'structural', 'Bob');
    expect(rowTexts(part)).toEqual(['B1|B2', 'A1|A2', 'C1|C2']);
    const xml = serializeOoxmlPart(part);
    expect(xml).not.toMatch(/moveFrom|moveTo|<w:trPr/);
    expect(xml.match(/<w:ins w:author="Ann"/g)).toHaveLength(4);
    expect(kinds(part).every((kind) => kind.endsWith(':Ann'))).toBe(true);
    // No row marker arrives with them, so rejecting the insertions leaves the row empty.
    expect(rowTexts(all(part, 'reject'))).toEqual(['|', 'A1|A2', 'C1|C2']);
    // Accepting the row insertion keeps the move.
    expect(kinds(decide(moved(insertedRow), 'accept', 'structural', 'Bob'))).toEqual([
      'moveTo:Ann',
      'moveFrom:Ann',
    ]);
  });
});

describe("the mover's own insertion takes the replaced form", () => {
  const row = tr(
    `<w:tc><w:p><w:r><w:t>B1</w:t></w:r><w:ins ${ann(80)}><w:r><w:t>X</w:t></w:r></w:ins><w:ins ${bob(81)}><w:r><w:t>Y</w:t></w:r></w:ins></w:p></w:tc>` +
      tc('B2')
  );

  test('inserted rows arrive; the source rows are deleted without the own insertion', () => {
    const part = moved(row);
    const [arrived, , source] = rowXml(part);
    expect(arrived).toMatch(/^<w:tr[^>]*><w:trPr><w:ins w:author="Ann" [^>]*\/><\/w:trPr>/);
    expect(arrived).toMatch(
      /<w:pPr><w:rPr><w:ins w:author="Ann" [^>]*\/><\/w:rPr><\/w:pPr><w:ins w:author="Ann" [^>]*><w:r><w:t>B1<\/w:t><\/w:r><w:r><w:t>X<\/w:t><\/w:r><w:r><w:t>Y<\/w:t><\/w:r><\/w:ins>/
    );
    expect(arrived).not.toMatch(/moveTo|Bob/);
    expect(source).toMatch(/^<w:tr[^>]*><w:trPr><w:del w:author="Ann" [^>]*\/><\/w:trPr>/);
    expect(source).not.toContain('>X<');
    expect(source).toMatch(
      /<w:ins w:author="Bob" [^>]*><w:del w:author="Ann" [^>]*><w:r><w:delText>Y<\/w:delText><\/w:r><\/w:del><\/w:ins>/
    );
    expect(source).not.toMatch(/moveFrom/);
    expectUniqueRevisionIds(part);
    expect(rowTexts(all(part, 'accept'))).toEqual(['B1XY|B2', 'A1|A2', 'C1|C2']);
    expect(rowTexts(all(part, 'reject'))).toEqual(['A1|A2', 'B1|B2', 'C1|C2']);
  });

  test('moving the inserted rows again just moves them', () => {
    const part = moved(row);
    const again = apply(part, moveRow(part, 0, 3));
    expect(rowTexts(again)).toEqual(['A1|A2', 'B1Y|B2', 'B1XY|B2', 'C1|C2']);
  });
});

describe('a moved row that holds a block content control', () => {
  const control = (lock = '') =>
    `<w:tc><w:sdt><w:sdtPr><w:alias w:val="Box"/><w:id w:val="4242"/>${lock ? `<w:lock w:val="${lock}"/>` : ''}</w:sdtPr><w:sdtContent>${p('B1')}</w:sdtContent></w:sdt></w:tc>`;
  const controlRow = (lock = '') => tr(control(lock) + tc('B2'));

  test('the moved form keeps the control in both copies; the destination control takes a fresh id', () => {
    for (const lock of ['', 'sdtLocked']) {
      const part = moved(controlRow(lock));
      expect(rowTexts(part)).toEqual(['B1|B2', 'A1|A2', 'B1|B2', 'C1|C2']);
      const [arrived, , source] = rowXml(part);
      // The custom XML start comes first, then the range start it displaces.
      expect(arrived).toMatch(
        /<w:tc><w:customXmlMoveToRangeStart w:author="Ann" [^>]*w:id="(\d+)"\/><w:moveToRangeStart [^>]*w:displacedByCustomXml="next"[^>]*\/><w:sdt><w:sdtPr>.*<\/w:sdtPr><w:sdtContent><w:customXmlMoveToRangeEnd w:id="\1"\/><w:p><w:pPr><w:rPr><w:moveTo [^>]*\/><\/w:rPr><\/w:pPr><w:moveTo [^>]*><w:r><w:t>B1<\/w:t><\/w:r><\/w:moveTo><\/w:p><w:customXmlMoveToRangeStart [^>]*w:id="(\d+)"\/><\/w:sdtContent><\/w:sdt><w:customXmlMoveToRangeEnd w:id="\2"\/><\/w:tc>/
      );
      expect(arrived).not.toContain('w:val="4242"');
      expect(source).toContain('w:val="4242"');
      expect(source).toMatch(/<w:tc><w:customXmlMoveFromRangeStart [^>]*\/><w:moveFromRangeStart /);
      expect(kinds(part)).toEqual(['moveTo:Ann', 'moveFrom:Ann']);
      for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
        const decided = applyTreeOp(part, { op });
        // Either decision removes one copy of the control, which `sdtLocked` forbids.
        if (lock === 'sdtLocked') {
          expect(decided.ok ? null : decided.reason).toBe('locked');
          continue;
        }
        if (!decided.ok) throw new Error(decided.reason);
        noTrackedMarkup(decided.part);
        expect(serializeOoxmlPart(decided.part).match(/<w:sdt>/g)).toHaveLength(1);
      }
    }
  });

  test('a content-locked control takes the locked form: untracked destination, deleted source', () => {
    const part = moved(controlRow('contentLocked'));
    const [arrived, , source] = rowXml(part);
    expect(arrived).toMatch(
      /^<w:tr[^>]*><w:tc><w:moveToRangeStart [^>]*w:displacedByCustomXml="next"[^>]*\/><w:sdt><w:sdtPr><w:alias w:val="Box"\/><w:id w:val="\d+"\/><w:lock w:val="contentLocked"\/><\/w:sdtPr><w:sdtContent><w:p><w:r><w:t>B1<\/w:t><\/w:r><\/w:p><\/w:sdtContent><\/w:sdt><\/w:tc><w:tc><w:p><w:r><w:t>B2<\/w:t><\/w:r><\/w:p><\/w:tc><\/w:tr>$/
    );
    expect(arrived).not.toContain('w:val="4242"');
    expect(source).toMatch(
      /^<w:tr[^>]*><w:trPr><w:del w:author="Ann" [^>]*\/><\/w:trPr><w:tc><w:customXmlDelRangeStart w:author="Ann" [^>]*w:id="(\d+)"\/><w:moveFromRangeStart [^>]*w:displacedByCustomXml="next"[^>]*\/><w:sdt><w:sdtPr>.*w:val="4242".*<\/w:sdtPr><w:sdtContent><w:customXmlDelRangeEnd w:id="\1"\/><w:p[^>]*><w:pPr><w:rPr><w:del [^>]*\/><\/w:rPr><\/w:pPr><w:del [^>]*><w:r><w:delText>B1<\/w:delText><\/w:r><\/w:del><\/w:p><w:customXmlDelRangeStart [^>]*\/><\/w:sdtContent><\/w:sdt><w:customXmlDelRangeEnd [^>]*\/><\/w:tc>/
    );
    expectUniqueRevisionIds(part);
    // The review lists the move to, the move from, and the row deletion, as other DOCX
    // applications do, and each card reads its rows' text.
    expect(kinds(part)).toEqual(['moveTo:Ann', 'moveFrom:Ann', 'structural:Ann']);
    expect(revisionItemsOf(part).map((item) => item.text.replace(/\n/g, '|'))).toEqual([
      'B1|B2',
      'B1|B2',
      expect.any(String),
    ]);
  });

  test('any decision on a locked-form move decides all of it', () => {
    const outcome = (part: OoxmlPart) => {
      noTrackedMarkup(part);
      expect(serializeOoxmlPart(part).match(/<w:sdt>/g)).toHaveLength(1);
      return rowTexts(part);
    };
    for (const kind of ['moveTo', 'moveFrom', 'structural']) {
      expect(outcome(decide(moved(controlRow('contentLocked')), 'accept', kind))).toEqual([
        'B1|B2',
        'A1|A2',
        'C1|C2',
      ]);
      expect(outcome(decide(moved(controlRow('contentLocked')), 'reject', kind))).toEqual([
        'A1|A2',
        'B1|B2',
        'C1|C2',
      ]);
    }
    expect(outcome(all(moved(controlRow('contentLocked')), 'accept'))).toEqual([
      'B1|B2',
      'A1|A2',
      'C1|C2',
    ]);
    expect(outcome(all(moved(controlRow('contentLocked')), 'reject'))).toEqual([
      'A1|A2',
      'B1|B2',
      'C1|C2',
    ]);
  });

  test('a control locked against removal and edits moves, and its decisions refuse as locked', () => {
    const part = moved(controlRow('sdtContentLocked'));
    expect(rowXml(part)[2]).toMatch(/<w:trPr><w:del /);
    for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
      const decided = applyTreeOp(part, { op });
      expect(decided.ok ? null : decided.reason).toBe('locked');
    }
  });

  test('an untracked move of a content-locked row moves it', () => {
    const part = load(table(simpleRows('A') + controlRow('sdtContentLocked')));
    expect(rowTexts(apply(part, moveRow(part, 1, 0, false)))).toEqual(['B1|B2', 'A1|A2']);
  });
});

describe('rows no form can copy refuse', () => {
  const refusal = (row: string) => {
    const part = load(table(simpleRows('A') + row));
    return validateTreeOp(part, moveRow(part, 1, 0));
  };

  test('combinations and constructs the forms do not restate', () => {
    const cells: Record<string, string> = {
      // The mover's own insertion beside a deletion or a format change.
      ownAndDeleted: `<w:tc><w:p><w:ins ${ann(82)}><w:r><w:t>B1</w:t></w:r></w:ins><w:del ${bob(83)}><w:r><w:delText>X</w:delText></w:r></w:del></w:p></w:tc>`,
      paragraphMarkDeleted: `<w:tc><w:p><w:pPr><w:rPr><w:del ${bob(84)}/></w:rPr></w:pPr><w:r><w:t>B1</w:t></w:r></w:p><w:p/></w:tc>`,
      paragraphFormatChange: `<w:tc><w:p><w:pPr><w:jc w:val="center"/><w:pPrChange ${bob(85)}><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>B1</w:t></w:r></w:p></w:tc>`,
      lockedAndInserted: `<w:tc><w:sdt><w:sdtPr><w:id w:val="9"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent><w:p><w:ins ${bob(86)}><w:r><w:t>B1</w:t></w:r></w:ins></w:p></w:sdtContent></w:sdt></w:tc>`,
      inlineControl: `<w:tc><w:p><w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent><w:r><w:t>B1</w:t></w:r></w:sdtContent></w:sdt></w:p></w:tc>`,
    };
    for (const [name, cell] of Object.entries(cells))
      expect([name, refusal(tr(cell + tc('B2')))]).toEqual([name, 'unsupported-revision']);
    // A row deletion, and a cell-level control.
    expect(refusal(tr(tc('B1') + tc('B2'), `<w:del ${bob(87)}/>`))).toBe('unsupported-revision');
    expect(
      refusal(
        `<w:tr><w:sdt><w:sdtPr><w:id w:val="9"/></w:sdtPr><w:sdtContent>${tc('B1')}</w:sdtContent></w:sdt>${tc('B2')}</w:tr>`
      )
    ).toBe('unsupported-revision');
  });
});
