// Adjacent blocks with identical w:framePr (CT_FramePr, ECMA-376 Part 1 §17.3.1.11) share one
// frame, and a table there takes its position (w:tblpPr, CT_TblPPr, §17.4.57) from the frame.
// A frame can hold many tables. These tests count reads, so the work for a frame grows with its
// blocks and not with their square.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { framedTableAsFloat, tableTextFrame } from '../framed-table-float.ts';
import { createSharedFrameFlow } from '../framed-table-flow.ts';
import type { PendingParagraphFrame, PendingParagraphFrames } from '../paragraph-frame-flow.ts';
import type { ParagraphFrame } from '../paragraph-frame.ts';
import type { PreparedBlock } from '../section-prepass-types.ts';
import { createFixedMeasurer } from '../semantic-layout.ts';
import { requiredAnchorBand } from '../table-float-exclusion.ts';
import { positionedTableAnchors, type PositionedTableAnchor } from '../table-float-position.ts';
import type { TableFlowDeps } from '../table-flow-deps.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const ANCHOR = 'anchor';
const ROW = 24;

function childOf(node: OoxmlElement, localName: string): OoxmlElement {
  for (const child of node.children)
    if (child.kind !== 'textValue' && child.localName === localName) return child;
  throw new Error(`no ${localName}`);
}

/** A one-row table whose cell paragraph carries the frame, as layout reads it. */
function framedTable(more = '', vAnchor = 'text'): OoxmlElement {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/>` +
      '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid>' +
      `<w:tr><w:trPr><w:trHeight w:val="${ROW * 20}" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>` +
      '<w:tcW w:w="6000" w:type="dxa"/></w:tcPr><w:p><w:pPr>' +
      `<w:framePr w:w="6000" w:wrap="around" w:vAnchor="${vAnchor}" w:hAnchor="margin" w:x="0" w:y="1" ${more}/>` +
      '</w:pPr></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return childOf(childOf(result.part.root, 'body'), 'tbl');
}

type Entry = { readonly table: string } | { readonly paragraph: string };

/** Blocks with the frame of `source`: only the fields that the frame flow reads. */
function blocksOf(source: OoxmlElement, entries: readonly Entry[]): PreparedBlock[] {
  const frame = tableTextFrame(framedTableAsFloat(source));
  if (!frame) throw new Error('no frame');
  return entries.map((entry) =>
    'table' in entry
      ? {
          kind: 'table',
          key: entry.table,
          table: framedTableAsFloat({ ...source, id: entry.table } as OoxmlElement),
        }
      : paragraphBlock(entry.paragraph, frame)
  );
}

function paragraphBlock(id: string, frame?: ParagraphFrame): PreparedBlock {
  return {
    kind: 'paragraph',
    key: id,
    paragraph: { id },
    props: frame ? [{ localName: 'framePr', attributes: {} }] : [],
    ...(frame ? { frame } : {}),
  } as unknown as PreparedBlock;
}

const tableNames = (count: number): Entry[] =>
  Array.from({ length: count }, (_, index) => ({ table: `table${index}` }));

function anchorsOf(prepared: readonly PreparedBlock[]): PositionedTableAnchor[] {
  const blocks = [...prepared, paragraphBlock(ANCHOR)];
  return positionedTableAnchors(blocks, 300, undefined, 'all-markup', undefined, 15);
}

/** Waiting paragraphs, first to last, as `[id, group, top, height]`. */
function pendingOf(
  items: readonly (readonly [string, string, number, number])[],
  onVisit: () => void = () => {}
): PendingParagraphFrames | undefined {
  let pending: PendingParagraphFrames | undefined;
  for (const [paragraphId, groupId, y, height] of items) {
    const item = {
      groupId,
      fragment: { paragraphId, box: { x: 0, y, width: 300, height } },
    } as unknown as PendingParagraphFrame;
    pending = {
      get item() {
        onVisit();
        return item;
      },
      previous: pending,
      length: (pending?.length ?? 0) + 1,
      signature: '',
    };
  }
  return pending;
}

function flowOf(
  prepared: readonly PreparedBlock[],
  pending: PendingParagraphFrames | undefined,
  anchors: readonly PositionedTableAnchor[] = anchorsOf(prepared)
) {
  const state = { pending };
  const pendingTables = new Set(anchors.map(({ table }) => table.id));
  const flow = createSharedFrameFlow({
    positionedTables: anchors,
    prepared,
    pendingTables,
    pendingParagraphs: () => state.pending,
    publish: () => {},
  });
  return { flow, pendingTables, state };
}

/** Table heights by ID, with a record of each measurement. */
function heights(byId: Readonly<Record<string, number>>) {
  const measured: string[] = [];
  const heightOf = (id: string): number => {
    measured.push(id);
    return byId[id] ?? 0;
  };
  return { measured, heightOf };
}

/** Reads of `prepared` by index while the flow collects its frames. */
function collectReads(
  prepared: readonly PreparedBlock[],
  anchors: readonly PositionedTableAnchor[]
): number {
  let reads = 0;
  const counted = new Proxy(prepared, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^-?\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  flowOf(counted, undefined, anchors);
  return reads;
}

test('each run of framed blocks is read once, whatever the order of its tables', () => {
  const source = framedTable();
  for (const count of [16, 256, 1024]) {
    for (const tail of [[], [{ paragraph: 'tail' }]] as Entry[][]) {
      const prepared = blocksOf(source, [...tableNames(count), ...tail]);
      const anchors = anchorsOf(prepared);
      expect(anchors).toHaveLength(count);
      const middle = count >> 1;
      const orders = [
        anchors,
        [...anchors].reverse(),
        [...anchors.slice(middle), ...anchors.slice(0, middle)],
      ];
      // One walk back to the start, one walk forward, and the block outside each end.
      for (const order of orders)
        expect(collectReads(prepared, order)).toBeLessThanOrEqual(2 * prepared.length + 3);
    }
  }
});

test('a frame measures each waiting table and paragraph once for one band', () => {
  const source = framedTable();
  for (const count of [16, 256, 1024]) {
    const names = tableNames(count);
    const paragraphs = Array.from({ length: count }, (_, index) => `p${index}`);
    const prepared = blocksOf(source, [
      ...names,
      ...paragraphs.map((paragraph) => ({ paragraph })),
    ]);
    const byId = Object.fromEntries(names.map((_, index) => [`table${index}`, index + 1]));
    let visits = 0;
    const pending = pendingOf(
      paragraphs.map((id, index) => [id, 'group', index * 2, 2] as const),
      () => visits++
    );
    const { flow } = flowOf(prepared, pending);
    const { heightOf, measured } = heights(byId);
    const total = count * 2 + (count * (count + 1)) / 2;
    for (const [id, own] of Object.entries(byId))
      expect(flow.addedHeight(id, heightOf)).toBe(total - own);
    expect(measured).toHaveLength(count);
    expect(visits).toBeLessThanOrEqual(count);
  }
});

test('many separate frames read the waiting paragraphs once for one band', () => {
  const sources = [framedTable(), framedTable('w:hSpace="60"')];
  const count = 256;
  const prepared = Array.from({ length: count }, (_, index) =>
    blocksOf(sources[index % 2]!, [{ table: `table${index}` }, { paragraph: `p${index}` }])
  ).flat();
  let visits = 0;
  const pending = pendingOf(
    Array.from({ length: count }, (_, index) => [`p${index}`, `p${index}`, 0, index + 1] as const),
    () => visits++
  );
  const { flow } = flowOf(prepared, pending);
  const { heightOf, measured } = heights({});
  // Each table takes only the paragraph of its own frame.
  for (let index = 0; index < count; index++)
    expect(flow.addedHeight(`table${index}`, heightOf)).toBe(index + 1);
  expect(measured).toHaveLength(count);
  expect(visits).toBeLessThanOrEqual(count);
});

const MIXED: Entry[] = [
  { paragraph: 'head' },
  { table: 'one' },
  { paragraph: 'middle' },
  { table: 'two' },
];

test('paragraph groups and the other waiting tables add to each table once', () => {
  const prepared = blocksOf(framedTable(), MIXED);
  const { flow, pendingTables } = flowOf(
    prepared,
    // The second line of a group stands below the first. A new group starts at zero.
    pendingOf([
      ['head', 'head', 0, 5],
      ['head', 'head', 5, 7],
      ['middle', 'middle', 0, 3],
    ])
  );
  const all = heights({ one: 10, two: 20 });
  expect(flow.addedHeight('one', all.heightOf)).toBe(12 + 3 + 20);
  expect(flow.addedHeight('two', all.heightOf)).toBe(12 + 3 + 10);
  expect(flow.addedHeight('one', all.heightOf)).toBe(12 + 3 + 20);
  expect(all.measured.sort()).toEqual(['one', 'two']);
  // A table that is already placed adds nothing to the one that waits.
  pendingTables.delete('one');
  const rest = heights({ one: 10, two: 20 });
  expect(flow.addedHeight('two', rest.heightOf)).toBe(12 + 3);
  expect(flow.addedHeight('one', rest.heightOf)).toBe(12 + 3 + 20);
});

test('a new band measures the content that waits then', () => {
  const prepared = blocksOf(framedTable(), MIXED);
  const { flow, pendingTables, state } = flowOf(prepared, pendingOf([['head', 'head', 0, 5]]));
  const added = (one: number, two: number) =>
    flow.addedHeight('two', heights({ one, two }).heightOf);
  expect(added(10, 20)).toBe(15);
  expect(added(11, 20)).toBe(16);
  state.pending = pendingOf([
    ['head', 'head', 0, 5],
    ['middle', 'middle', 0, 3],
  ]);
  expect(added(11, 20)).toBe(19);
  pendingTables.delete('one');
  expect(added(11, 20)).toBe(8);
  state.pending = undefined;
  expect(added(11, 20)).toBe(0);
});

test('the height rule of the frame applies to each table of one band', () => {
  // The content is 42 points high. ST_HeightRule, §17.18.37.
  for (const [rule, authored, one, two] of [
    ['exact', 30, 20, 10],
    ['exact', 15, 5, 0],
    ['exact', 60, 32, 22],
    ['atLeast', 30, 32, 22],
    ['atLeast', 60, 50, 40],
  ] as const) {
    const source = framedTable(`w:hRule="${rule}" w:h="${authored * 20}"`);
    const prepared = blocksOf(source, MIXED);
    const { flow } = flowOf(prepared, pendingOf([['head', 'head', 0, 12]]));
    const { heightOf } = heights({ one: 10, two: 20 });
    expect(flow.addedHeight('one', heightOf)).toBe(one);
    expect(flow.addedHeight('two', heightOf)).toBe(two);
  }
});

test('tables that share no frame with waiting paragraphs are not measured', () => {
  let visits = 0;
  const visit = () => visits++;
  const tablesOnly = blocksOf(framedTable(), tableNames(3));
  const pageFrame = blocksOf(framedTable('', 'page'), [{ table: 'page' }, { paragraph: 'p' }]);
  for (const prepared of [tablesOnly, pageFrame]) {
    const { flow, pendingTables } = flowOf(prepared, pendingOf([['p', 'p', 0, 12]], visit));
    const { heightOf, measured } = heights({});
    expect(pendingTables.size).toBeGreaterThan(0);
    for (const id of pendingTables) expect(flow.addedHeight(id, heightOf)).toBe(0);
    expect(measured).toEqual([]);
  }
  expect(visits).toBe(0);
  // The frame has paragraphs, but none of them waits.
  const { flow } = flowOf(blocksOf(framedTable(), MIXED), pendingOf([['other', 'other', 0, 12]]));
  const { heightOf, measured } = heights({});
  expect(flow.addedHeight('one', heightOf)).toBe(0);
  expect(measured).toEqual([]);
});

/** The band of a frame with `count` tables and one paragraph, and the anchors it reads. */
function anchorBand(source: OoxmlElement, count: number) {
  const prepared = blocksOf(source, [...tableNames(count), { paragraph: 'tail' }]);
  const anchors = anchorsOf(prepared);
  const { flow, pendingTables } = flowOf(prepared, pendingOf([['tail', 'tail', 0, 14]]), anchors);
  let reads = 0;
  const counted = anchors.map(({ table, ...anchor }) => ({
    ...anchor,
    get table() {
      reads++;
      return table;
    },
  }));
  const deps: TableFlowDeps = {
    measurer: createFixedMeasurer(6, 12),
    producer: 'test',
    nextLineId: (id, start, line) => `${id}:${start}:${line}`,
    tocLinkStyleRanges: undefined,
    compatibilityMode: 15,
    floatRefusesOverlap: () => false,
  };
  const column = { left: 0, width: 300 };
  const height = { top: 0, height: 400 };
  const band = requiredAnchorBand(counted, pendingTables, ANCHOR, 300, deps, {
    anchorY: 0,
    anchorExtent: 12,
    frames: { text: column, margin: column, page: column },
    verticalFrames: { text: height, margin: height, page: height },
    earlier: [],
    addedHeight: flow.addedHeight,
  });
  return { band, reads };
}

test('the band of an anchor reads its tables in proportion to their number', () => {
  const source = framedTable();
  const small = anchorBand(source, 64);
  const large = anchorBand(source, 128);
  // The authored offset is one twip.
  expect(small.band).toBeCloseTo(64 * ROW + 14 + 1 / 20, 5);
  expect(large.band).toBeCloseTo(128 * ROW + 14 + 1 / 20, 5);
  expect(large.reads).toBeLessThanOrEqual(2 * small.reads);
});
