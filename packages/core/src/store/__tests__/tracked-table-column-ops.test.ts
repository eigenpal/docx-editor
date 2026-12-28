import { describe, expect, test } from 'bun:test';
import {
  applyTreeOp,
  readOoxmlPart,
  reviewItemKey,
  revisionItemsOf,
  serializeOoxmlPart,
  validateTreeOp,
  type OoxmlPart,
  type TreeDocOp,
} from '../index.ts';
import { planRevisionBatch } from '../store/revision-batch.ts';
import { readEditableTableTopology } from '../store/tree-op-table-topology.ts';

// A suggested column marks each of its cells `w:cellIns` (ECMA-376 Part 1 §17.13.5.2) or
// `w:cellDel` (§17.13.5.1). Rejecting it gives the table before the suggestion. Accepting it gives
// the cells of the direct edit. An accepted deletion also leaves the width to a neighbour.

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const ADA = { author: 'Ada', date: '2026-01-02T03:04:05Z' };
const BOB = { author: 'Bob', date: '2026-01-02T03:04:05Z' };

const mark = (name: string, author: string, id: number) =>
  `<w:${name} w:id="${id}" w:author="${author}" w:date="2026-01-02T03:04:05Z"/>`;
const cell = (text: string, width: number, pr = '', runs?: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${pr}</w:tcPr><w:p>${runs ?? `<w:r><w:t>${text}</w:t></w:r>`}</w:p></w:tc>`;
const row = (cells: string, pr = '') =>
  `<w:tr>${pr ? `<w:trPr>${pr}</w:trPr>` : ''}${cells}</w:tr>`;
const table = (rows: string, widths: number[], tblPr = '') =>
  `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows}</w:tbl>`;
const span = (value: number) => `<w:gridSpan w:val="${value}"/>`;
const vMerge = (value: 'restart' | 'continue') => `<w:vMerge w:val="${value}"/>`;

const PLAIN = table(
  row(cell('a1', 1000) + cell('b1', 2000) + cell('c1', 3000)) +
    row(cell('a2', 1000) + cell('b2', 2000) + cell('c2', 3000)),
  [1000, 2000, 3000]
);

function load(body: string): OoxmlPart {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

function topologyOf(part: OoxmlPart) {
  const body = part.root.children[0]!;
  if (body.kind === 'textValue') throw new Error('no body');
  const found = body.children.find((child) => child.kind === 'table')!;
  const read = readEditableTableTopology(part.root, found.id);
  if (!read.ok) throw new Error(read.reason);
  return read.topology;
}

const insertAt = (
  part: OoxmlPart,
  column: number,
  where: 'left' | 'right',
  revision?: typeof ADA
): TreeDocOp => {
  const topology = topologyOf(part);
  return {
    op: 'insertTableColumn',
    tableId: topology.table.id,
    where,
    gridColumnId: topology.gridColumns[column]!.id,
    ...(revision ? { revision } : {}),
  };
};
const deleteAt = (part: OoxmlPart, column: number, revision?: typeof ADA): TreeDocOp => {
  const topology = topologyOf(part);
  return {
    op: 'deleteTableColumn',
    tableId: topology.table.id,
    gridColumnId: topology.gridColumns[column]!.id,
    ...(revision ? { revision } : {}),
  };
};

function apply(part: OoxmlPart, op: TreeDocOp) {
  expect(validateTreeOp(part, op)).toBeNull();
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(result.reason);
  return result;
}

function decide(part: OoxmlPart, action: 'accept' | 'reject'): OoxmlPart {
  const batch = planRevisionBatch(part, action);
  expect(batch.result.skipped).toEqual([]);
  expect(batch.result.remaining).toBe(0);
  const result = applyTreeOp(part, batch.ops[0]!);
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** One card's decision, as the review panel makes it. */
function decideOne(part: OoxmlPart, index: number, action: 'accept' | 'reject'): OoxmlPart {
  const batch = planRevisionBatch(
    part,
    action,
    [reviewItemKey(revisionItemsOf(part)[index]!)],
    undefined,
    { explicit: true }
  );
  expect(batch.result.skipped).toEqual([]);
  const result = applyTreeOp(part, batch.ops[0]!);
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** The saved part. A decision on a row leaves an empty `w:trPr`, which means nothing. */
const xmlOf = (part: OoxmlPart) => serializeOoxmlPart(part).replaceAll('<w:trPr/>', '');
const reopened = (part: OoxmlPart) => {
  const read = readOoxmlPart(xmlOf(part), { name: part.name, contentType: part.contentType });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
};
const marksOf = (part: OoxmlPart) =>
  [...xmlOf(part).matchAll(/<w:(cellIns|cellDel) ([^>]*)\/>/g)].map((match) => ({
    name: match[1],
    id: /w:id="(\d+)"/.exec(match[2]!)?.[1],
    author: /w:author="([^"]*)"/.exec(match[2]!)?.[1],
  }));

/**
 * The suggestion, saved and reopened, decided both ways. Accepting it gives the table of
 * `accepted`, or of the direct edit.
 */
function expectDecisions(
  body: string,
  op: (part: OoxmlPart, revision?: typeof ADA) => TreeDocOp,
  accepted?: string
) {
  const part = load(body);
  const tracked = reopened(apply(part, op(part, ADA)).part);
  expect(revisionItemsOf(tracked)).toHaveLength(1);
  expect(xmlOf(decide(tracked, 'accept'))).toBe(
    xmlOf(accepted ? load(accepted) : apply(part, op(part)).part)
  );
  expect(xmlOf(decide(tracked, 'reject'))).toBe(xmlOf(part));
  return tracked;
}

describe('a suggested column insertion', () => {
  for (const [column, where] of [
    [0, 'left'],
    [1, 'left'],
    [2, 'right'],
  ] as const) {
    test(`${where} of column ${column + 1} is one suggestion`, () => {
      const tracked = expectDecisions(PLAIN, (part, revision) =>
        insertAt(part, column, where, revision)
      );
      const marks = marksOf(tracked);
      expect(marks.map((entry) => entry.name)).toEqual(['cellIns', 'cellIns']);
      expect(marks.map((entry) => entry.author)).toEqual(['Ada', 'Ada']);
      expect(new Set(marks.map((entry) => entry.id)).size).toBe(1);
      expect(xmlOf(tracked)).not.toContain('w:tcPrChange');
      expect(xmlOf(tracked)).not.toContain('w:tblGridChange');
    });
  }

  test('continues a vertical merge beside it', () => {
    expectDecisions(
      table(
        row(cell('a1', 1000, vMerge('restart')) + cell('b1', 2000)) +
          row(cell('', 1000, vMerge('continue')) + cell('b2', 2000)),
        [1000, 2000]
      ),
      (part, revision) => insertAt(part, 0, 'right', revision)
    );
  });

  test('goes beside a horizontally merged cell', () => {
    expectDecisions(
      table(
        row(cell('wide', 3000, span(2)) + cell('c1', 3000)) +
          row(cell('a2', 1000) + cell('b2', 2000) + cell('c2', 3000)),
        [1000, 2000, 3000]
      ),
      (part, revision) => insertAt(part, 1, 'right', revision)
    );
  });

  test('is refused through a horizontally merged cell, which has no tracked form', () => {
    const part = load(
      table(
        row(cell('wide', 3000, span(2)) + cell('c1', 3000)) +
          row(cell('a2', 1000) + cell('b2', 2000) + cell('c2', 3000)),
        [1000, 2000, 3000]
      )
    );
    expect(validateTreeOp(part, insertAt(part, 0, 'right'))).toBeNull();
    expect(validateTreeOp(part, insertAt(part, 0, 'right', ADA))).toBe(
      'merged-cell-crosses-column'
    );
    expect(applyTreeOp(part, insertAt(part, 0, 'right', ADA))).toEqual({
      ok: false,
      reason: 'merged-cell-crosses-column',
    });
  });

  test('works in a table with no grid', () => {
    const body = PLAIN.replace(/<w:tblGrid>.*?<\/w:tblGrid>/, '');
    const part = load(body);
    const topology = topologyOf(part);
    const result = apply(part, {
      op: 'insertTableColumn',
      tableId: topology.table.id,
      where: 'right',
      referenceCellId: topology.rows[0]!.cells[0]!.id,
      revision: ADA,
    });
    expect(marksOf(result.part)).toHaveLength(2);
    expect(revisionItemsOf(result.part)).toHaveLength(1);
  });

  test('puts the caret in the new column', () => {
    const part = load(PLAIN);
    const result = apply(part, insertAt(part, 0, 'right', ADA));
    const first = topologyOf(result.part).rows[0]!.cells[1]!;
    const paragraph = first.children.find((child) => child.kind === 'paragraph')!;
    expect(result.effect.caret?.paragraphId).toBe(paragraph.id);
  });

  test('refuses attribution with no author', () => {
    const part = load(PLAIN);
    const revision = { author: ' ', date: ADA.date };
    expect(validateTreeOp(part, insertAt(part, 0, 'right', revision))).toBe(
      'invalid-property-value'
    );
    expect(validateTreeOp(part, deleteAt(part, 0, revision))).toBe('invalid-property-value');
  });
});

describe('a suggested column deletion', () => {
  for (const [column, kept, widths] of [
    [0, ['b', 'c'], [3000, 3000]],
    [1, ['a', 'c'], [3000, 3000]],
    [2, ['a', 'b'], [1000, 5000]],
  ] as const) {
    test(`of column ${column + 1} is one suggestion and keeps the text`, () => {
      const rowOf = (at: number) =>
        row(kept.map((name, index) => cell(`${name}${at}`, widths[index]!)).join(''));
      const tracked = expectDecisions(
        PLAIN,
        (part, revision) => deleteAt(part, column, revision),
        table(rowOf(1) + rowOf(2), [...widths])
      );
      const marks = marksOf(tracked);
      expect(marks.map((entry) => entry.name)).toEqual(['cellDel', 'cellDel']);
      expect(new Set(marks.map((entry) => entry.id)).size).toBe(1);
      expect(topologyOf(tracked).gridColumns).toHaveLength(3);
      for (const text of ['a1', 'b1', 'c1', 'a2', 'b2', 'c2'])
        expect(xmlOf(tracked)).toContain(`<w:t>${text}</w:t>`);
    });
  }

  test('of cells with no properties of their own', () => {
    const bare = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
    const part = load(
      table(row(bare('a1') + bare('b1')) + row(bare('a2') + bare('b2')), [1000, 2000])
    );
    const tracked = apply(part, deleteAt(part, 1, ADA)).part;
    expect(marksOf(tracked)).toHaveLength(2);
    // A decision leaves empty cell properties, which mean nothing.
    const decided = (action: 'accept' | 'reject') =>
      xmlOf(decide(tracked, action)).replaceAll('<w:tcPr/>', '');
    expect(decided('accept')).toBe(xmlOf(load(table(row(bare('a1')) + row(bare('a2')), [3000]))));
    expect(decided('reject')).toBe(xmlOf(part));
  });

  test('of a vertically merged column', () => {
    expectDecisions(
      table(
        row(cell('a1', 1000, vMerge('restart')) + cell('b1', 2000)) +
          row(cell('', 1000, vMerge('continue')) + cell('b2', 2000)),
        [1000, 2000]
      ),
      (part, revision) => deleteAt(part, 0, revision),
      table(row(cell('b1', 3000)) + row(cell('b2', 3000)), [3000])
    );
  });

  test('beside a merged cell, and refused under one', () => {
    const body = table(
      row(cell('wide', 3000, span(2)) + cell('c1', 3000)) +
        row(cell('a2', 1000) + cell('b2', 2000) + cell('c2', 3000)),
      [1000, 2000, 3000]
    );
    expectDecisions(
      body,
      (part, revision) => deleteAt(part, 2, revision),
      table(
        row(cell('wide', 6000, span(2))) + row(cell('a2', 1000) + cell('b2', 5000)),
        [1000, 5000]
      )
    );
    const part = load(body);
    expect(validateTreeOp(part, deleteAt(part, 0))).toBeNull();
    expect(validateTreeOp(part, deleteAt(part, 0, ADA))).toBe('merged-cell-crosses-column');
  });

  test('names only the cells of the column as changed', () => {
    const part = load(PLAIN);
    const { rows, table: before } = topologyOf(part);
    const result = apply(part, deleteAt(part, 1, ADA));
    expect(new Set(result.effect.dirty)).toEqual(
      new Set([before.id, ...rows.flatMap((entry) => [entry.row.id, entry.cells[1]!.id])])
    );
    expect(result.effect.created).toEqual([]);
    expect(result.effect.deleted).toEqual([]);
  });

  test('puts the caret in the next column that stays', () => {
    const part = load(PLAIN);
    const caretCell = (from: OoxmlPart, id: string | undefined) =>
      topologyOf(from).rows[0]!.cells.findIndex((entry) =>
        entry.children.some((child) => child.id === id)
      );
    const first = apply(part, deleteAt(part, 1, ADA));
    expect(caretCell(first.part, first.effect.caret?.paragraphId)).toBe(2);
    const second = apply(first.part, deleteAt(first.part, 0, ADA));
    expect(caretCell(second.part, second.effect.caret?.paragraphId)).toBe(2);
    const last = apply(part, deleteAt(part, 2, ADA));
    expect(caretCell(last.part, last.effect.caret?.paragraphId)).toBe(1);
  });

  test('is refused for the last column that stays', () => {
    let part = load(PLAIN);
    part = apply(part, deleteAt(part, 0, ADA)).part;
    part = apply(part, deleteAt(part, 1, BOB)).part;
    expect(validateTreeOp(part, deleteAt(part, 2, ADA))).toBe('block-required');
    expect(revisionItemsOf(part)).toHaveLength(2);
  });

  test('is refused for your own suggested column when no other column stays', () => {
    let part = load(PLAIN);
    part = apply(part, insertAt(part, 2, 'right', ADA)).part;
    for (const column of [0, 1, 2]) part = apply(part, deleteAt(part, column, BOB)).part;
    expect(validateTreeOp(part, deleteAt(part, 3, ADA))).toBe('block-required');
  });

  test('is refused for a row with no other cell', () => {
    const part = load(
      table(
        row(cell('a1', 1000) + cell('b1', 2000)) +
          row(cell('a2', 1000), '<w:gridAfter w:val="1"/><w:wAfter w:w="2000" w:type="dxa"/>'),
        [1000, 2000]
      )
    );
    expect(applyTreeOp(part, deleteAt(part, 0, ADA)).ok).toBe(false);
  });
});

describe('a table that hides cells from its grid', () => {
  // A row or cell inside a content control takes no mark, so a decision could not reach it.
  const control = (content: string) =>
    `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
  const plainRow = (at: number) => row(cell(`a${at}`, 1000) + cell(`b${at}`, 2000));

  for (const [where, hidden, reason] of [
    ['row', control(plainRow(2)), 'row-hides-cell'],
    ['cell', row(cell('a2', 1000) + control(cell('b2', 2000))), 'tree-invariant'],
  ] as const) {
    test(`refuses a suggestion through a ${where} in a content control`, () => {
      const part = load(table(plainRow(1) + hidden + plainRow(3), [1000, 2000]));
      for (const op of [
        deleteAt(part, 0, ADA),
        deleteAt(part, 1, ADA),
        insertAt(part, 0, 'left', ADA),
        insertAt(part, 1, 'right', ADA),
      ]) {
        expect(validateTreeOp(part, op)).toBe(reason);
        expect(applyTreeOp(part, op)).toMatchObject({ ok: false, reason });
      }
    });
  }

  test('refuses a suggestion that no cell could hold', () => {
    // The last grid column lies past the end of every row.
    const part = load(
      table(
        row(cell('wide', 3000, span(2)) + cell('c1', 1000)) +
          row(cell('a2', 1000) + cell('b2', 2000) + cell('c2', 1000)),
        [1000, 2000, 1000, 3000]
      )
    );
    for (const op of [deleteAt(part, 3, ADA), insertAt(part, 3, 'right', ADA)]) {
      expect(validateTreeOp(part, op)).toBe('unsupported-revision');
    }
    for (const op of [
      deleteAt(part, 2, ADA),
      insertAt(part, 2, 'right', ADA),
      insertAt(part, 3, 'left', ADA),
      insertAt(part, 0, 'left', ADA),
    ]) {
      expect(marksOf(apply(part, op).part)).toHaveLength(2);
    }
  });
});

describe('a column that is already pending', () => {
  test('deleting your own suggested column takes it back', () => {
    const part = load(PLAIN);
    const inserted = apply(part, insertAt(part, 1, 'right', ADA)).part;
    const back = apply(inserted, deleteAt(inserted, 2, ADA)).part;
    expect(xmlOf(back)).toBe(xmlOf(part));
  });

  test('a suggested column of another author is refused', () => {
    const part = load(PLAIN);
    const inserted = apply(part, insertAt(part, 1, 'right', BOB)).part;
    expect(validateTreeOp(inserted, deleteAt(inserted, 2, ADA))).toBe('cell-has-revision');
  });

  test('your own suggested column that holds the text of another author is refused', () => {
    const typed = `<w:ins w:id="90" w:author="Bob"><w:r><w:t>theirs</w:t></w:r></w:ins>`;
    const part = load(
      table(
        row(cell('a1', 1000) + cell('', 2000, mark('cellIns', 'Ada', 7), typed)) +
          row(cell('a2', 1000) + cell('b2', 2000, mark('cellIns', 'Ada', 7))),
        [1000, 2000]
      )
    );
    expect(validateTreeOp(part, deleteAt(part, 1, ADA))).toBe('cell-has-revision');
  });

  test('a column pending deletion is refused', () => {
    const part = load(PLAIN);
    const deleted = apply(part, deleteAt(part, 1, ADA)).part;
    expect(validateTreeOp(deleted, deleteAt(deleted, 1, ADA))).toBe('cell-has-revision');
    expect(validateTreeOp(deleted, deleteAt(deleted, 1, BOB))).toBe('cell-has-revision');
  });

  test('a column with one cell pending on its own, or merged, is refused', () => {
    for (const pr of [
      mark('cellIns', 'Ada', 7),
      mark('cellDel', 'Ada', 7),
      '<w:cellMerge w:id="7" w:author="Ada" w:vMerge="rest"/>',
    ]) {
      const part = load(
        table(
          row(cell('a1', 1000) + cell('b1', 2000, pr)) + row(cell('a2', 1000) + cell('b2', 2000)),
          [1000, 2000]
        )
      );
      expect(validateTreeOp(part, deleteAt(part, 1, ADA))).toBe('cell-has-revision');
    }
  });

  test('two suggested columns are two suggestions, decided in any order', () => {
    const part = load(PLAIN);
    const first = apply(part, insertAt(part, 0, 'right', ADA)).part;
    const both = apply(first, insertAt(first, 3, 'right', BOB)).part;
    expect(revisionItemsOf(both)).toHaveLength(2);
    expect(xmlOf(decide(both, 'reject'))).toBe(xmlOf(part));
    const direct = apply(part, insertAt(part, 0, 'right')).part;
    expect(xmlOf(decide(both, 'accept'))).toBe(
      xmlOf(apply(direct, insertAt(direct, 3, 'right')).part)
    );
  });
});

describe('a table that is your own pending insertion', () => {
  const ins = (id: number) => mark('ins', 'Ada', id);
  const PROPOSED = table(
    row(
      cell('a1', 1000, mark('cellIns', 'Ada', 5)) + cell('b1', 2000, mark('cellIns', 'Ada', 5)),
      ins(5)
    ) +
      row(
        cell('a2', 1000, mark('cellIns', 'Ada', 5)) + cell('b2', 2000, mark('cellIns', 'Ada', 5)),
        ins(5)
      ),
    [1000, 2000]
  );

  test('an inserted column joins the insertion', () => {
    const part = load(PROPOSED);
    const result = apply(part, insertAt(part, 1, 'right', ADA)).part;
    expect(revisionItemsOf(result)).toHaveLength(revisionItemsOf(part).length);
    expect(marksOf(result).map((entry) => entry.id)).toEqual(Array(6).fill('5'));
    expect(xmlOf(decide(result, 'reject'))).not.toContain('<w:tbl>');
  });

  test('a deleted column goes', () => {
    const part = load(PROPOSED);
    const result = apply(part, deleteAt(part, 1, ADA)).part;
    expect(topologyOf(result).gridColumns).toHaveLength(1);
    expect(marksOf(result).map((entry) => entry.name)).toEqual(['cellIns', 'cellIns']);
  });

  test('a column through a merged cell widens it, as nothing is there to restore', () => {
    const part = load(
      table(
        row(cell('wide', 3000, span(2)), ins(5)) + row(cell('a2', 1000) + cell('b2', 2000), ins(5)),
        [1000, 2000]
      )
    );
    const result = apply(part, insertAt(part, 0, 'right', ADA)).part;
    expect(xmlOf(result)).toContain('<w:gridSpan w:val="3"/>');
  });

  test('another author suggests a column of their own in it', () => {
    const part = load(PROPOSED);
    const result = apply(part, insertAt(part, 1, 'right', BOB)).part;
    expect(revisionItemsOf(result)).toHaveLength(revisionItemsOf(part).length + 1);
  });
});

describe('a suggested row through a suggested column', () => {
  const insertRow = (part: OoxmlPart, index: number, revision?: typeof ADA): TreeDocOp => {
    const topology = topologyOf(part);
    return {
      op: 'insertTableRow',
      tableId: topology.table.id,
      rowId: topology.rows[index]!.row.id,
      where: 'below',
      ...(revision ? { revision } : {}),
    };
  };
  const deleteRow = (part: OoxmlPart, index: number, revision?: typeof ADA): TreeDocOp => {
    const topology = topologyOf(part);
    return {
      op: 'deleteTableRow',
      tableId: topology.table.id,
      rowId: topology.rows[index]!.row.id,
      ...(revision ? { revision } : {}),
    };
  };

  type Step = (part: OoxmlPart, revision?: typeof ADA) => TreeDocOp;

  /** A step on its own: the direct edit, or the accepted deletion, which also gives width away. */
  function settled(part: OoxmlPart, step: Step): OoxmlPart {
    const direct = step(part);
    return direct.op === 'deleteTableColumn'
      ? decide(apply(part, step(part, ADA)).part, 'accept')
      : apply(part, direct).part;
  }

  /** Suggests the steps, and compares both decisions with the steps one after the other. */
  function expectBoth(steps: readonly Step[]) {
    const start = load(PLAIN);
    let tracked = start;
    let direct = start;
    for (const step of steps) {
      tracked = apply(tracked, step(tracked, ADA)).part;
      direct = settled(direct, step);
    }
    tracked = reopened(tracked);
    expect(revisionItemsOf(tracked)).toHaveLength(steps.length);
    expect(xmlOf(decide(tracked, 'reject'))).toBe(xmlOf(start));
    expect(xmlOf(decide(tracked, 'accept'))).toBe(xmlOf(direct));
  }

  test('a row inserted after a column', () => {
    expectBoth([
      (part, revision) => insertAt(part, 1, 'right', revision),
      (part, revision) => insertRow(part, 0, revision),
    ]);
  });

  test('a column inserted after a row', () => {
    expectBoth([
      (part, revision) => insertRow(part, 0, revision),
      (part, revision) => insertAt(part, 1, 'right', revision),
    ]);
  });

  test('a row deleted after a column is inserted', () => {
    expectBoth([
      (part, revision) => insertAt(part, 1, 'right', revision),
      (part, revision) => deleteRow(part, 1, revision),
    ]);
  });

  test('a row deleted after a column is deleted', () => {
    expectBoth([
      (part, revision) => deleteAt(part, 1, revision),
      (part, revision) => deleteRow(part, 1, revision),
    ]);
  });

  test('a column deleted after a row is inserted', () => {
    expectBoth([
      (part, revision) => insertRow(part, 0, revision),
      (part, revision) => deleteAt(part, 1, revision),
    ]);
  });

  test('a row inserted while a column is pending deletion', () => {
    expectBoth([
      (part, revision) => deleteAt(part, 1, revision),
      (part, revision) => insertRow(part, 0, revision),
    ]);
  });

  for (const [name, crossing] of [
    [
      'column insertion',
      (part: OoxmlPart, revision?: typeof ADA) => insertAt(part, 1, 'right', revision),
    ],
    ['column deletion', (part: OoxmlPart, revision?: typeof ADA) => deleteAt(part, 1, revision)],
  ] as const) {
    for (const [rowName, rowOp] of [
      ['row insertion', insertRow],
      ['row deletion', deleteRow],
    ] as const) {
      for (const columnFirst of [true, false]) {
        test(`a ${name} and a ${rowName}, ${columnFirst ? 'column' : 'row'} first, decide apart`, () => {
          const start = load(PLAIN);
          const rowIndex = 0;
          const steps = [
            { is: 'column', of: crossing },
            { is: 'row', of: (part: OoxmlPart, by?: typeof ADA) => rowOp(part, rowIndex, by) },
          ];
          if (!columnFirst) steps.reverse();
          let both = start;
          for (const step of steps) both = apply(both, step.of(both, ADA)).part;
          both = reopened(both);
          expect(revisionItemsOf(both)).toHaveLength(2);
          for (const actions of [
            { column: 'accept', row: 'reject' },
            { column: 'reject', row: 'accept' },
            { column: 'accept', row: 'accept' },
            { column: 'reject', row: 'reject' },
          ] as const) {
            // The steps that are accepted, whichever card is decided first.
            let direct = start;
            for (const step of steps)
              if (actions[step.is as 'column' | 'row'] === 'accept')
                direct = settled(direct, step.of);
            for (const order of [
              ['column', 'row'],
              ['row', 'column'],
            ] as const) {
              let part = both;
              for (const which of order) {
                const at = revisionItemsOf(part).findIndex(
                  (item) =>
                    (item.structuralChanges ?? []).some((change) => change.startsWith('row')) ===
                    (which === 'row')
                );
                part = decideOne(part, at, actions[which]);
              }
              expect(revisionItemsOf(part)).toEqual([]);
              expect({ actions, order, xml: xmlOf(part) }).toEqual({
                actions,
                order,
                xml: xmlOf(direct),
              });
            }
          }
        });
      }
    }
  }

  test('a direct row through a suggested column joins the column', () => {
    const start = load(PLAIN);
    const column = apply(start, insertAt(start, 1, 'right', ADA)).part;
    const both = apply(column, insertRow(column, 0)).part;
    expect(revisionItemsOf(both)).toHaveLength(1);
    expect(xmlOf(decide(both, 'reject'))).toBe(xmlOf(apply(start, insertRow(start, 0)).part));
  });

  test('a direct row joins the suggestion of each author for one column', () => {
    const start = load(PLAIN);
    const twice = mark('cellDel', 'Ada', 7) + mark('cellDel', 'Bob', 8);
    const part = load(
      table(
        row(cell('a1', 1000) + cell('b1', 2000, twice) + cell('c1', 3000)) +
          row(cell('a2', 1000) + cell('b2', 2000, twice) + cell('c2', 3000)),
        [1000, 2000, 3000]
      )
    );
    const added = reopened(apply(part, insertRow(part, 0)).part);
    expect(marksOf(added).map((entry) => entry.author)).toEqual([
      'Ada',
      'Bob',
      'Ada',
      'Bob',
      'Ada',
      'Bob',
    ]);
    const plain = apply(start, insertRow(start, 0)).part;
    const deleted = decide(apply(plain, deleteAt(plain, 1, ADA)).part, 'accept');
    for (const first of [0, 1]) {
      expect(xmlOf(decideOne(added, first, 'accept'))).toBe(xmlOf(deleted));
      const left = decideOne(added, first, 'reject');
      expect(revisionItemsOf(left)).toHaveLength(1);
      expect(xmlOf(decide(left, 'accept'))).toBe(xmlOf(deleted));
      expect(xmlOf(decide(left, 'reject'))).toBe(xmlOf(plain));
    }
  });

  test('a row beside one cell marked on its own does not repeat its mark', () => {
    const part = load(
      table(
        row(cell('a1', 1000) + cell('b1', 2000, mark('cellIns', 'Ada', 7))) +
          row(cell('a2', 1000) + cell('b2', 2000)),
        [1000, 2000]
      )
    );
    expect(marksOf(apply(part, insertRow(part, 0)).part)).toHaveLength(1);
    expect(validateTreeOp(part, deleteRow(part, 0, ADA))).toBe('unsupported-revision');
  });

  for (const [name, step] of [
    ['inserted', (part: OoxmlPart, by?: typeof ADA) => insertAt(part, 1, 'right', by)],
    ['deleted', (part: OoxmlPart, by?: typeof ADA) => deleteAt(part, 2, by)],
  ] as const) {
    test(`the rows of a direct cell split join a column suggested to be ${name}`, () => {
      const split = (part: OoxmlPart): TreeDocOp => {
        const { table: found, rows } = topologyOf(part);
        const cellId = rows[0]!.cells[0]!.id;
        return { op: 'splitTableCell', tableId: found.id, cellId, rows: 3, columns: 1 };
      };
      const start = load(PLAIN);
      const pending = apply(start, step(start, ADA)).part;
      const part = reopened(apply(pending, split(pending)).part);
      expect(revisionItemsOf(part)).toHaveLength(1);
      expect(marksOf(part)).toHaveLength(4);
      const plain = apply(start, split(start)).part;
      expect(xmlOf(decide(part, 'reject'))).toBe(xmlOf(plain));
      expect(xmlOf(decide(part, 'accept'))).toBe(xmlOf(settled(plain, step)));
    });
  }

  test('a cell that spans past a pending column is not part of it', () => {
    // `w1` covers both columns, and its mark is read where it starts: no column is pending there.
    const part = load(
      table(
        row(cell('w1', 3000, span(2) + mark('cellIns', 'Ada', 7))) +
          row(cell('a2', 1000) + cell('b2', 2000, mark('cellIns', 'Ada', 7))),
        [1000, 2000]
      )
    );
    expect(marksOf(apply(part, insertRow(part, 0)).part)).toHaveLength(2);
    expect(marksOf(apply(part, insertRow(part, 1)).part)).toHaveLength(3);
  });

  test('a direct row takes the mark of every pending column', () => {
    const columns = 30;
    const rows = 60;
    const pending = Array.from({ length: columns }, (_, column) =>
      column === 0 ? '' : mark('cellIns', 'Ada', column)
    );
    const body = Array.from({ length: rows }, (_, at) =>
      row(pending.map((pr, column) => cell(`${at}.${column}`, 100, pr)).join(''))
    ).join('');
    const part = load(
      table(
        body,
        pending.map(() => 100)
      )
    );
    expect(marksOf(apply(part, insertRow(part, 10)).part)).toHaveLength((rows + 1) * (columns - 1));
  });
});
