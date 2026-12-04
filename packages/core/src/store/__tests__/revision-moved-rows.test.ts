// Tracked table row moves in the form other DOCX applications write: no `w:trPr/w:ins` or
// `w:trPr/w:del`; each paragraph of the moved row carries `w:pPr/w:rPr/w:moveFrom` (source) or
// `w:moveTo` (destination), `CT_TrackChange`, 17.13.5.21 and 17.13.5.26. The run content sits in
// `w:moveFrom`/`w:moveTo` (`CT_RunTrackChange`, 17.13.5.22 and 17.13.5.25), inside one named
// container (`CT_MoveBookmark`, 17.13.5.24 and 17.13.5.28). Accepting removes the source rows,
// rejecting removes the destination rows, and a table left with no rows goes too.
import { describe, expect, test } from 'bun:test';
import {
  applyTreeOp,
  planRevisionBatch,
  readOoxmlPart,
  reviewItemKey,
  revisionItemsOf,
  serializeOoxmlPart,
  type OoxmlPart,
} from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const AUTHOR = 'Ada';
const DATE = '2026-01-02T03:04:00Z';
const NAME = 'move100';
let nextId = 1;
const stamp = () => `w:id="${nextId++}" w:author="${AUTHOR}" w:date="${DATE}"`;
const grid = '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
const tblPr = '<w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>';
const tcPr = (extra = '') => `<w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${extra}</w:tcPr>`;
const para = (text: string) => `<w:p>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
const plainRow = (a: string, b: string) =>
  `<w:tr><w:tc>${tcPr()}${para(a)}</w:tc><w:tc>${tcPr()}${para(b)}</w:tc></w:tr>`;

type Half = 'moveFrom' | 'moveTo';
interface MovedCell {
  readonly text: string;
  readonly merge?: string;
  /** Inserted text before the moved text, as a separate tracked change. */
  readonly inserted?: string;
}
/** A moved paragraph: moved mark, optional range start, then moved run content. */
function movedPara(half: Half, cell: MovedCell, rangeStart: string): string {
  const inserted = cell.inserted
    ? `<w:ins ${stamp()}><w:r><w:t>${cell.inserted}</w:t></w:r></w:ins>`
    : '';
  const content = cell.text
    ? `<w:${half} ${stamp()}><w:r><w:t>${cell.text}</w:t></w:r></w:${half}>`
    : '';
  return `<w:p><w:pPr><w:rPr><w:${half} ${stamp()}/></w:rPr></w:pPr>${inserted}${rangeStart}${content}</w:p>`;
}
/** Moved rows with their named container, the end written after the last row. */
function movedRows(half: Half, rows: readonly (readonly MovedCell[])[]): string {
  const rangeId = nextId++;
  const start = `<w:${half}RangeStart w:id="${rangeId}" w:author="${AUTHOR}" w:date="${DATE}" w:name="${NAME}"/>`;
  let first = true;
  const body = rows
    .map(
      (cells) =>
        `<w:tr>${cells
          .map((cell) => {
            const xml = `<w:tc>${tcPr(cell.merge ?? '')}${movedPara(half, cell, first ? start : '')}</w:tc>`;
            first = false;
            return xml;
          })
          .join('')}</w:tr>`
    )
    .join('');
  return `${body}<w:${half}RangeEnd w:id="${rangeId}"/>`;
}
const table = (rows: string) => `<w:tbl>${tblPr}${grid}${rows}</w:tbl>`;
const cells = (...texts: string[]): MovedCell[] => texts.map((text) => ({ text }));

function load(body: string): OoxmlPart {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw Error(read.reason);
  return read.part;
}

function apply(part: OoxmlPart, plan: ReturnType<typeof planRevisionBatch>): OoxmlPart {
  for (const op of plan.ops) {
    const result = applyTreeOp(part, op);
    if (!result.ok) throw Error(result.reason);
    part = result.part;
  }
  return part;
}

/** The body as blocks: `P:text` or `T[row|row]` with each row's cell texts joined by `,`. */
function shape(part: OoxmlPart): string[] {
  const xml = serializeOoxmlPart(part);
  const body = xml.slice(xml.indexOf('<w:body>'), xml.indexOf('<w:sectPr'));
  const out: string[] = [];
  const text = (s: string) => [...s.matchAll(/<w:t>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');
  for (const block of body.matchAll(/<w:tbl>.*?<\/w:tbl>|<w:p[ >].*?<\/w:p>|<w:p\/>/g)) {
    if (block[0].startsWith('<w:tbl>')) {
      const rows = [...block[0].matchAll(/<w:tr[ >].*?<\/w:tr>/g)].map((row) =>
        [...row[0].matchAll(/<w:tc>.*?<\/w:tc>/g)].map((c) => text(c[0])).join(',')
      );
      out.push(`T[${rows.join('|')}]`);
    } else out.push(`P:${text(block[0])}`);
  }
  return out;
}

const decideAll = (part: OoxmlPart, action: 'accept' | 'reject') =>
  apply(part, planRevisionBatch(part, action));
/** One explicit decision on the review item at `index`, as the review rail makes it. */
function decideOne(part: OoxmlPart, action: 'accept' | 'reject', index: number): OoxmlPart {
  const item = revisionItemsOf(part)[index]!;
  const plan = planRevisionBatch(part, action, [reviewItemKey(item)], undefined, {
    explicit: true,
  });
  expect(plan.result.skipped).toEqual([]);
  return apply(part, plan);
}

// R2 moved above R1, inside the table.
const inside = () =>
  load(
    para('B') +
      table(
        movedRows('moveTo', [cells('R2a', 'R2b')]) +
          plainRow('R1a', 'R1b') +
          movedRows('moveFrom', [cells('R2a', 'R2b')]) +
          plainRow('R3a', 'R3b')
      ) +
      para('A')
  );
// R1 moved up out of the table, past the paragraph before it, as a table of its own.
const edge = () =>
  load(
    table(movedRows('moveTo', [cells('R1a', 'R1b')])) +
      para('B') +
      table(movedRows('moveFrom', [cells('R1a', 'R1b')]) + plainRow('R2a', 'R2b')) +
      para('A')
  );
// R2 and R3 moved above R1.
const several = () =>
  load(
    table(
      movedRows('moveTo', [cells('R2a', 'R2b'), cells('R3a', 'R3b')]) +
        plainRow('R1a', 'R1b') +
        movedRows('moveFrom', [cells('R2a', 'R2b'), cells('R3a', 'R3b')])
    ) + para('A')
  );
// A vertically merged group (first column) moved above R1.
const merged = () => {
  const group = (half: Half) =>
    movedRows(half, [
      [{ text: 'G1a', merge: '<w:vMerge w:val="restart"/>' }, { text: 'G1b' }],
      [{ text: '', merge: '<w:vMerge/>' }, { text: 'G2b' }],
    ]);
  return load(
    table(group('moveTo') + plainRow('R1a', 'R1b') + group('moveFrom') + plainRow('R4a', 'R4b')) +
      para('A')
  );
};

describe('tracked row moves: accept removes the source rows, reject the destination rows', () => {
  const cases = [
    {
      name: 'inside the table',
      build: inside,
      accepted: ['P:B', 'T[R2a,R2b|R1a,R1b|R3a,R3b]', 'P:A'],
      rejected: ['P:B', 'T[R1a,R1b|R2a,R2b|R3a,R3b]', 'P:A'],
    },
    {
      name: 'at the table edge',
      build: edge,
      accepted: ['T[R1a,R1b]', 'P:B', 'T[R2a,R2b]', 'P:A'],
      rejected: ['P:B', 'T[R1a,R1b|R2a,R2b]', 'P:A'],
    },
    {
      name: 'several rows',
      build: several,
      accepted: ['T[R2a,R2b|R3a,R3b|R1a,R1b]', 'P:A'],
      rejected: ['T[R1a,R1b|R2a,R2b|R3a,R3b]', 'P:A'],
    },
    {
      name: 'a merged group',
      build: merged,
      accepted: ['T[G1a,G1b|,G2b|R1a,R1b|R4a,R4b]', 'P:A'],
      rejected: ['T[R1a,R1b|G1a,G1b|,G2b|R4a,R4b]', 'P:A'],
    },
  ];
  for (const { name, build, accepted, rejected } of cases) {
    test(`${name}: accept all and reject all`, () => {
      for (const [action, expected] of [
        ['accept', accepted],
        ['reject', rejected],
      ] as const) {
        const part = decideAll(build(), action);
        expect(shape(part)).toEqual(expected);
        expect(revisionItemsOf(part)).toEqual([]);
        expect(serializeOoxmlPart(part)).not.toMatch(/moveFrom|moveTo/);
      }
    });
    test(`${name}: one decision on any change of the move decides all of it`, () => {
      const count = revisionItemsOf(build()).length;
      for (let index = 0; index < count; index++)
        for (const [action, expected] of [
          ['accept', accepted],
          ['reject', rejected],
        ] as const) {
          const part = decideOne(build(), action, index);
          expect(shape(part)).toEqual(expected);
          expect(revisionItemsOf(part)).toEqual([]);
        }
    });
    test(`${name}: an addressed tree op decides the whole move`, () => {
      for (const [action, expected] of [
        ['accept', accepted],
        ['reject', rejected],
      ] as const) {
        const part = build();
        const first = revisionItemsOf(part)[0]!;
        const result = applyTreeOp(part, {
          op: action === 'accept' ? 'acceptRevision' : 'rejectRevision',
          revision: first.address,
        });
        if (!result.ok) throw Error(result.reason);
        expect(shape(result.part)).toEqual(expected);
        expect(revisionItemsOf(result.part)).toEqual([]);
      }
    });
  }

  test('the merged group keeps its vertical merge on both decisions', () => {
    for (const action of ['accept', 'reject'] as const) {
      const xml = serializeOoxmlPart(decideAll(merged(), action));
      expect(xml.match(/<w:vMerge w:val="restart"\/>/g)).toHaveLength(1);
      expect(xml.match(/<w:vMerge\/>/g)).toHaveLength(1);
    }
  });
});

describe('content the decision keeps keeps its row', () => {
  // The destination row holds an insertion of its own: rejecting the move alone keeps it.
  const withInsertion = () =>
    load(
      table(
        movedRows('moveTo', [[{ text: 'R2a', inserted: 'X' }, { text: 'R2b' }]]) +
          plainRow('R1a', 'R1b') +
          movedRows('moveFrom', [cells('R2a', 'R2b')])
      ) + para('A')
    );

  test('rejecting the move alone keeps the inserted text and its row', () => {
    const part = withInsertion();
    const moveIndex = revisionItemsOf(part).findIndex((item) => item.revisionKind === 'moveTo');
    const after = decideOne(part, 'reject', moveIndex);
    expect(shape(after)).toEqual(['T[X,|R1a,R1b|R2a,R2b]', 'P:A']);
    expect(revisionItemsOf(after).map((item) => item.text)).toEqual(['X']);
  });

  test('reject all removes the destination row with the insertion in it', () => {
    expect(shape(decideAll(withInsertion(), 'reject'))).toEqual(['T[R1a,R1b|R2a,R2b]', 'P:A']);
  });

  test('accept all keeps the moved row with the accepted insertion', () => {
    expect(shape(decideAll(withInsertion(), 'accept'))).toEqual(['T[XR2a,R2b|R1a,R1b]', 'P:A']);
  });

  test('an empty row with no moved marks stays', () => {
    const part = load(
      table(
        movedRows('moveTo', [cells('R2a', 'R2b')]) +
          plainRow('', '') +
          movedRows('moveFrom', [cells('R2a', 'R2b')])
      ) + para('A')
    );
    expect(shape(decideAll(part, 'accept'))).toEqual(['T[R2a,R2b|,]', 'P:A']);
    expect(shape(decideAll(part, 'reject'))).toEqual(['T[,|R2a,R2b]', 'P:A']);
  });
});

describe('the review queue lists a tracked row move as one card per half', () => {
  const cards = (part: OoxmlPart) =>
    revisionItemsOf(part).map((item) => [item.revisionKind, item.text]);
  test('one row, several rows, a merged group, and a move out of the table', () => {
    expect(cards(inside())).toEqual([
      ['moveTo', 'R2a\nR2b'],
      ['moveFrom', 'R2a\nR2b'],
    ]);
    expect(cards(several())).toEqual([
      ['moveTo', 'R2a\nR2b\nR3a\nR3b'],
      ['moveFrom', 'R2a\nR2b\nR3a\nR3b'],
    ]);
    expect(cards(merged())).toEqual([
      ['moveTo', 'G1a\nG1b\n\nG2b'],
      ['moveFrom', 'G1a\nG1b\n\nG2b'],
    ]);
    expect(cards(edge())).toEqual([
      ['moveTo', 'R1a\nR1b'],
      ['moveFrom', 'R1a\nR1b'],
    ]);
  });

  test('each card covers every paragraph of its rows', () => {
    const [to, from] = revisionItemsOf(several());
    expect(to!.ranges).toHaveLength(4);
    expect(from!.ranges).toHaveLength(4);
    expect(new Set(to!.ranges.map((range) => range.start.paragraphId)).size).toBe(4);
  });

  test('another tracked change inside a moved row keeps its own card', () => {
    const part = load(
      table(
        movedRows('moveTo', [[{ text: 'R2a', inserted: 'X' }, { text: 'R2b' }]]) +
          plainRow('R1a', 'R1b') +
          movedRows('moveFrom', [cells('R2a', 'R2b')])
      ) + para('A')
    );
    // The review surface sorts cards by position; the derivation order is not asserted.
    expect(cards(part).sort()).toEqual([
      ['insert', 'X'],
      ['moveFrom', 'R2a\nR2b'],
      ['moveTo', 'R2a\nR2b'],
    ]);
  });
});

describe('a moved row that holds a nested table', () => {
  /** A nested table in the first cell; its paragraphs carry moved marks when `marked`. */
  function nestedMove(half: Half, marked: boolean, inserted?: string): string {
    const rangeId = nextId++;
    const start = `<w:${half}RangeStart w:id="${rangeId}" w:author="${AUTHOR}" w:date="${DATE}" w:name="${NAME}"/>`;
    const inner = (text: string) =>
      `<w:tc>${tcPr()}${marked ? movedPara(half, { text, ...(text === 'N1' && inserted ? { inserted } : {}) }, '') : para(text)}</w:tc>`;
    const nestedTable = `<w:tbl>${tblPr}${grid}<w:tr>${inner('N1')}${inner('N2')}</w:tr></w:tbl>`;
    return (
      `<w:tr><w:tc>${tcPr()}${movedPara(half, { text: 'R2a' }, start)}${nestedTable}${movedPara(half, { text: '' }, '')}</w:tc>` +
      `<w:tc>${tcPr()}${movedPara(half, { text: 'R2b' }, '')}</w:tc></w:tr><w:${half}RangeEnd w:id="${rangeId}"/>`
    );
  }
  const build = (marked: boolean) =>
    load(
      table(
        nestedMove('moveTo', marked) + plainRow('R1a', 'R1b') + nestedMove('moveFrom', marked)
      ) + para('A')
    );
  /** The order of the outer rows by their first text, and how often the nested text occurs. */
  const outcome = (part: OoxmlPart) => {
    const xml = serializeOoxmlPart(part);
    expect(xml).not.toMatch(/moveFrom|moveTo/);
    return {
      first: xml.indexOf('R2a') < xml.indexOf('R1a') ? 'R2' : 'R1',
      nested: xml.match(/N1/g)?.length ?? 0,
      rows: xml.match(/<w:tr>/g)?.length ?? 0,
    };
  };

  for (const marked of [true, false])
    test(`nested paragraphs ${marked ? 'with' : 'without'} moved marks: two cards, and every decision removes one whole row`, () => {
      const items = revisionItemsOf(build(marked));
      expect(items.map((item) => item.revisionKind)).toEqual(['moveTo', 'moveFrom']);
      expect(items[0]!.text).toBe('R2a\nN1\nN2\n\nR2b');
      for (let index = 0; index < items.length; index++) {
        // Two outer rows and one nested row stay.
        expect(outcome(decideOne(build(marked), 'accept', index))).toEqual({
          first: 'R2',
          nested: 1,
          rows: 3,
        });
        expect(outcome(decideOne(build(marked), 'reject', index))).toEqual({
          first: 'R1',
          nested: 1,
          rows: 3,
        });
      }
      expect(outcome(decideAll(build(marked), 'accept'))).toEqual({
        first: 'R2',
        nested: 1,
        rows: 3,
      });
      expect(outcome(decideAll(build(marked), 'reject'))).toEqual({
        first: 'R1',
        nested: 1,
        rows: 3,
      });
    });

  test('a tracked insertion in the nested table keeps the destination row when only the move is rejected', () => {
    const build = () =>
      load(
        table(
          nestedMove('moveTo', true, 'X') + plainRow('R1a', 'R1b') + nestedMove('moveFrom', true)
        ) + para('A')
      );
    const part = build();
    const index = revisionItemsOf(part).findIndex((item) => item.revisionKind === 'moveTo');
    const after = decideOne(part, 'reject', index);
    expect(serializeOoxmlPart(after)).toContain('>X<');
    expect(revisionItemsOf(after).map((item) => item.text)).toEqual(['X']);
    // Reject all decides the insertion too, so the destination row goes.
    const all = serializeOoxmlPart(decideAll(build(), 'reject'));
    expect(all).not.toContain('>X<');
    expect(all.match(/N1/g)).toHaveLength(1);
  });
});

describe('a moved row that holds a block content control', () => {
  // Other DOCX applications keep a block `w:sdt` (`CT_SdtBlock`, 17.5.2.29) in a moved cell and
  // mark its paragraphs. They write `w:customXmlMoveFromRangeStart` / `w:customXmlMoveToRangeStart`
  // (`CT_TrackChange`, 17.13.5.9 and 17.13.5.11) and their ends around the control's own tags.
  /** The first cell holds the control; `markers` adds the custom XML move markers. */
  function controlMove(half: Half, markers: boolean, before = false): string {
    const rangeId = nextId++;
    const custom = half === 'moveFrom' ? 'customXmlMoveFrom' : 'customXmlMoveTo';
    const open = (id: number) =>
      markers ? `<w:${custom}RangeStart w:id="${id}" w:author="${AUTHOR}" w:date="${DATE}"/>` : '';
    const close = (id: number) => (markers ? `<w:${custom}RangeEnd w:id="${id}"/>` : '');
    const start = `<w:${half}RangeStart w:id="${rangeId}" w:author="${AUTHOR}" w:date="${DATE}" w:name="${NAME}"/>`;
    const [a, b] = [nextId++, nextId++];
    // As other DOCX applications write it, the move container opens right before the control.
    const control =
      `${open(a)}${before ? '' : start}<w:sdt><w:sdtPr><w:alias w:val="Box"/><w:id w:val="${4000 + a}"/></w:sdtPr>` +
      `<w:sdtContent>${close(a)}${movedPara(half, { text: 'C' }, '')}${open(b)}</w:sdtContent></w:sdt>${close(b)}`;
    const first = before ? `${movedPara(half, { text: 'R2a' }, start)}${control}` : control;
    return (
      `<w:tr><w:tc>${tcPr()}${first}</w:tc>` +
      `<w:tc>${tcPr()}${movedPara(half, { text: 'R2b' }, '')}</w:tc></w:tr><w:${half}RangeEnd w:id="${rangeId}"/>`
    );
  }
  const build = (markers: boolean, before: boolean) =>
    load(
      table(
        controlMove('moveTo', markers, before) +
          plainRow('R1a', 'R1b') +
          controlMove('moveFrom', markers, before)
      ) + para('A')
    );
  const outcome = (part: OoxmlPart) => {
    const xml = serializeOoxmlPart(part);
    expect(xml).not.toMatch(/moveFrom|moveTo|MoveFrom|MoveTo/);
    return {
      first: xml.indexOf('>C<') < xml.indexOf('R1a') ? 'R2' : 'R1',
      controls: xml.match(/<w:sdt>/g)?.length ?? 0,
      rows: xml.match(/<w:tr>/g)?.length ?? 0,
    };
  };

  for (const markers of [true, false])
    for (const before of [false, true])
      test(`${markers ? 'with' : 'without'} custom XML move markers${before ? ', after a paragraph' : ''}: two cards, and every decision removes one whole row`, () => {
        const items = revisionItemsOf(build(markers, before));
        expect(items.map((item) => item.revisionKind)).toEqual(['moveTo', 'moveFrom']);
        const kept = { controls: 1, rows: 2 };
        for (let index = 0; index < items.length; index++) {
          expect(outcome(decideOne(build(markers, before), 'accept', index))).toEqual({
            first: 'R2',
            ...kept,
          });
          expect(outcome(decideOne(build(markers, before), 'reject', index))).toEqual({
            first: 'R1',
            ...kept,
          });
        }
        expect(outcome(decideAll(build(markers, before), 'accept'))).toEqual({
          first: 'R2',
          ...kept,
        });
        expect(outcome(decideAll(build(markers, before), 'reject'))).toEqual({
          first: 'R1',
          ...kept,
        });
      });
});

describe('two row moves whose destination ranges overlap', () => {
  // Concurrent reorders can leave the first move's range end after the second move's rows.
  const range = (half: Half, name: string) => {
    const id = nextId++;
    return {
      start: `<w:${half}RangeStart w:id="${id}" w:author="${AUTHOR}" w:date="${DATE}" w:name="${name}"/>`,
      end: `<w:${half}RangeEnd w:id="${id}"/>`,
    };
  };
  const row = (half: Half, start: string, a: string, b: string) =>
    `<w:tr><w:tc>${tcPr()}${movedPara(half, { text: a }, start)}</w:tc><w:tc>${tcPr()}${movedPara(half, { text: b }, '')}</w:tc></w:tr>`;
  const build = () => {
    const to1 = range('moveTo', 'm1');
    const to2 = range('moveTo', 'm2');
    const from1 = range('moveFrom', 'm1');
    const from2 = range('moveFrom', 'm2');
    return load(
      table(
        row('moveFrom', from1.start, 'A1', 'A2') +
          from1.end +
          plainRow('B1', 'B2') +
          row('moveTo', to1.start, 'A1', 'A2') +
          row('moveTo', to2.start, 'C1', 'C2') +
          to2.end +
          to1.end +
          row('moveFrom', from2.start, 'C1', 'C2') +
          from2.end
      ) + para('Z')
    );
  };

  test('each row belongs to the innermost range of its own half', () => {
    const items = revisionItemsOf(build());
    expect(items.map((item) => [item.revisionKind, item.text])).toEqual([
      ['moveFrom', 'A1\nA2'],
      ['moveTo', 'A1\nA2'],
      ['moveTo', 'C1\nC2'],
      ['moveFrom', 'C1\nC2'],
    ]);
    // Rejecting the second move removes only its destination row.
    expect(shape(decideOne(build(), 'reject', 2))).toEqual(['T[A1,A2|B1,B2|A1,A2|C1,C2]', 'P:Z']);
    expect(shape(decideAll(build(), 'accept'))).toEqual(['T[B1,B2|A1,A2|C1,C2]', 'P:Z']);
  });
});
