import { createParagraphLayoutCache, layoutNodeTokenVisitTestRecorder } from '../layout-cache.ts';
import { applyTreeOp } from '../../store/index.ts';
import { revisionAuthorFilter } from '../revision-projection.ts';
import { createLayoutSession } from '../layout-session.ts';
import { resolveStoryListItems } from '../list-resolve.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import { carryTableAutofitScope } from '../table-autofit-context.ts';
import { registerTableWidthReuseScope, tableWidthReuseScope } from '../table-width-reuse-scope.ts';
import { placeNestedRow } from '../nested-row-reuse.ts';
import { bodyLineId } from '../body-line-id.ts';
import { finalizeTableRows } from '../table-fragment-finalize.ts';
import {
  rememberRowPlacement,
  isSettledPreviousRow,
  withFragmentPlace,
} from '../table-row-placement-reuse.ts';
import { expect, test } from 'bun:test';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { squareWrapZone } from './float-over-table-harness.ts';
import { createRowProbeReuse } from '../table-row-probe-reuse.ts';
import {
  initialCellCursors,
  layoutRowFragmentBounded,
  layoutRowFragment,
  type TableFlowDeps,
} from '../semantic-table-layout.ts';
import { readTableStructure } from '../semantic-table.ts';
import {
  W,
  read,
  lay,
  load,
  row,
  table,
  para,
  measurer,
  styleCascade,
} from './table-row-keep-fixtures.ts';

function fixture(xml = row('text', { first: para('first', 3) + para('second', 2) })) {
  const part = load(table([xml]));
  const node = part.root.children
    .find((n) => n.kind === 'body')!
    .children.find((n) => n.kind === 'table')! as OoxmlElement;
  return readTableStructure(node, 310, 0, styleCascade)!;
}
function deps(): TableFlowDeps {
  let n = 0;
  return {
    measurer,
    styleCascade,
    producer: 'test',
    nextLineId: (id, start, index) => `${id}:${start}:${index}:${n++}`,
  };
}

test('one-line cells keep exact line ids, break keys, and page cuts across repeated probes', () => {
  const structure = fixture(
    row('label', {
      first:
        '<w:p><w:pPr><w:jc w:val="right"/><w:spacing w:before="18" w:after="36"/></w:pPr></w:p>',
    })
  );
  const source = structure.rows[0]!;
  const cache: TableFlowDeps['cache'] = createParagraphLayoutCache();
  const place = (
    top: number,
    height: number,
    warm: boolean,
    extra: Partial<TableFlowDeps> = {}
  ) => {
    const keys: string[] = [];
    let ids = 0;
    const d: TableFlowDeps = {
      ...deps(),
      ...extra,
      cache: warm ? cache : createParagraphLayoutCache(),
      nextLineId: () => String(ids++),
      onCellBreakKey: (key) => keys.push(key),
    };
    const placed = layoutRowFragmentBounded(
      source,
      structure.columnWidthsPt,
      0.25,
      top,
      top + height,
      false,
      false,
      0,
      d,
      initialCellCursors(source)
    );
    return { placed, keys, ids };
  };
  const initial = place(0, 80, true);
  const again = place(0, 80, true);
  expect(again).toEqual(initial);
  expect(again.placed.record.cells[0]!.blocks[0]).toBe(initial.placed.record.cells[0]!.blocks[0]);
  expect(again.ids).toBe(2);
  expect(again.keys).toHaveLength(2);
  for (const height of [80, 14, 1]) {
    const at = 37.123456789;
    expect(place(at, height, true)).toEqual(place(at, height, false));
  }
  for (const extra of [
    { defaultTabStopPt: 60 },
    { projectionTokenForParagraph: () => 'updated' },
    { producer: 'changed' },
  ]) {
    expect(place(0, 80, true, extra)).toEqual(place(0, 80, false, extra));
  }
  cache.clear();
  expect(place(0, 80, true)).toEqual(initial);
});

test('a complete row with no cache builds no paragraph digests', () => {
  const structure = fixture();
  const recorder = layoutNodeTokenVisitTestRecorder();
  try {
    layoutRowFragment(structure.rows[0]!, structure.columnWidthsPt, 0, 0, false, 0, deps());
    expect(recorder.nodeVisits).toBe(0);
  } finally {
    recorder.dispose();
  }
});

for (const top of [0, 14.123456789, 83.33333333333333]) {
  test(`reused row has exact placement and line identities at ${top}`, () => {
    const s = fixture();
    const p = createRowProbeReuse(s.columnWidthsPt, s.cellSpacingPt);
    const d = deps();
    p.measure(s.rows[0]!, 2.3456789, top, d);
    const actual = p.take(s.rows[0]!, 2.3456789, top, { ...d, rowAtPageStart: false });
    expect(actual).not.toBeNull();
    expect(actual).toEqual(
      layoutRowFragment(
        s.rows[0]!,
        s.columnWidthsPt,
        2.3456789,
        top,
        false,
        0,
        deps(),
        s.cellSpacingPt
      )
    );
    expect(p.take(s.rows[0]!, 2.3456789, top, d)).toBeNull();
  });
}

test('placement reuses only the same page position and immutable row inputs', () => {
  const s = fixture(row('plain'));
  const source = s.rows[0]!;
  const probe = createRowProbeReuse(s.columnWidthsPt, s.cellSpacingPt);
  const d = deps();
  const inside = probe.placementDeps(d, false);
  expect(inside.rowAtPageStart).toBe(false);
  expect(d.rowAtPageStart).toBeUndefined();
  expect(probe.placementDeps(d, false)).toBe(inside);
  probe.measure(source, 0, 0, d);
  expect(probe.take(source, 0, 0, inside)).not.toBeNull();
  probe.measure(source, 0, 0, d);
  expect(probe.take(source, 0, 0, probe.placementDeps(d, true))).toBeNull();
  probe.measure(source, 0, 0, d);
  const changed = probe.placementDeps({ ...d, defaultTabStopPt: 90 }, false);
  expect(probe.take(source, 0, 0, changed)).toBeNull();
  expect(probe.placementDeps(inside, false)).toBe(inside);
});

test('a measured inline row keeps the exact wrap zones of its page', () => {
  const s = fixture();
  const source = s.rows[0]!;
  const probe = createRowProbeReuse(s.columnWidthsPt, s.cellSpacingPt);
  const zone = squareWrapZone({
    anchorParagraphId: 'earlier',
    top: 0,
    left: 0,
    height: 95,
    width: 65,
    contentWidth: 310,
  });
  let zones: readonly (typeof zone)[] = [zone];
  const d = { ...deps(), pageExclusionZones: () => zones };
  probe.measure(source, 0, 0, d);
  const placed = probe.take(source, 0, 0, d);
  const fresh = layoutRowFragment(
    source,
    s.columnWidthsPt,
    0,
    0,
    false,
    0,
    { ...deps(), pageExclusionZones: () => zones },
    s.cellSpacingPt
  );
  expect(placed).toEqual(fresh);
  expect(placed).not.toEqual(
    layoutRowFragment(source, s.columnWidthsPt, 0, 0, false, 0, deps(), s.cellSpacingPt)
  );
  probe.measure(source, 0, 0, d);
  zones = [zone];
  expect(probe.take(source, 0, 0, d)).toBeNull();
  probe.measure(source, 0, 0, d);
  zones = [];
  expect(probe.take(source, 0, 0, d)).toBeNull();
});

test('changed geometry, inputs, and page admission invalidate a probe', () => {
  const s = fixture();
  const p = createRowProbeReuse(s.columnWidthsPt, s.cellSpacingPt);
  const d = deps();
  for (const change of [
    { defaultTabStopPt: 80 },
    { rowAtPageStart: true },
    { producer: 'other' },
    { pageExclusionZones: () => [{}] },
  ]) {
    p.measure(s.rows[0]!, 0, 0, d);
    expect(p.take(s.rows[0]!, 0, 0, { ...d, ...change } as TableFlowDeps)).toBeNull();
  }
  p.measure(s.rows[0]!, 0, 0, d);
  expect(p.take(s.rows[0]!, 0, 0.001, d)).toBeNull();
  p.measure(s.rows[0]!, 0, 0, d);
  expect(p.take(s.rows[0]!, 1, 0, d)).toBeNull();
});

for (const xml of [
  row('header', { header: true }),
  row('nested', { first: table([row('inside')]) }),
  row('field', {
    first: '<w:p><w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>',
  }),
]) {
  test('complex row keeps the regular placement path', () => {
    const s = fixture(xml);
    const p = createRowProbeReuse(s.columnWidthsPt, s.cellSpacingPt);
    const d = deps();
    p.measure(s.rows[0]!, 0, 0, d);
    expect(p.take(s.rows[0]!, 0, 0, d)).toBeNull();
  });
}

for (const code of ['FORMTEXT', 'FORMCHECKBOX', 'FORMDROPDOWN']) {
  test(`a ${code} row uses its measurement once and keeps the complete field`, () => {
    const first =
      '<w:p><w:pPr><w:suppressAutoHyphens/></w:pPr>' +
      '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Test"/>' +
      '<w:enabled/><w:calcOnExit w:val="0"/></w:ffData></w:fldChar></w:r>' +
      `<w:r><w:instrText> ${code} </w:instrText></w:r>` +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>AAA</w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
    const s = fixture(row('form', { first }));
    const probe = createRowProbeReuse(s.columnWidthsPt, s.cellSpacingPt);
    const source = s.rows[0]!;
    const d = deps();
    probe.measure(source, 2.25, 7.5, d);
    const placed = probe.take(source, 2.25, 7.5, d);
    expect(placed).toEqual(
      layoutRowFragment(source, s.columnWidthsPt, 2.25, 7.5, false, 0, deps(), s.cellSpacingPt)
    );
    expect(probe.take(source, 2.25, 7.5, d)).toBeNull();
    probe.measure(source, 2.25, 7.5, d);
    expect(probe.take(source, 2.25, 7.5, { ...d, showFieldCodes: true })).toBeNull();
  });
}

test('semantic merge continuations and vertical text cannot reuse probes', () => {
  const s = fixture();
  for (const change of [{ vMergeContinue: true }, { textDirection: 'btLr' as const }]) {
    const r = { ...s.rows[0]!, cells: s.rows[0]!.cells.map((c) => ({ ...c, ...change })) };
    const p = createRowProbeReuse(s.columnWidthsPt, s.cellSpacingPt);
    const d = deps();
    p.measure(r, 0, 0, d);
    expect(p.take(r, 0, 0, d)).toBeNull();
  }
});

test('matching line ids preserve a settled previous placement and still call the id allocator', () => {
  const structure = fixture(row('plain'));
  const source = structure.rows[0]!;
  let calls = 0;
  const d: TableFlowDeps = {
    ...deps(),
    cache: createParagraphLayoutCache(),
    nextLineId: (id, start, index) => {
      calls++;
      return bodyLineId(id, start, index);
    },
  };
  const initial = layoutRowFragment(source, structure.columnWidthsPt, 0, 0, false, 0, d, 0);
  rememberRowPlacement(source, initial, 0, d);
  const finalized = finalizeTableRows([initial.record], structure, [source])[0]!;
  const probe = createRowProbeReuse(
    structure.columnWidthsPt,
    0,
    new Map([[source.id, withFragmentPlace(finalized, false, false)]])
  );
  probe.measure(source, 0, 0, d);
  calls = 0;
  const answer = probe.take(source, 0, 0, d);
  expect(answer).not.toBeNull();
  expect(isSettledPreviousRow(answer!.record, false, false)).toBe(true);
  // A row that now opens or closes its fragment is finalized again.
  expect(isSettledPreviousRow(answer!.record, false, true)).toBe(false);
  expect(isSettledPreviousRow(answer!.record, true, false)).toBe(false);
  expect(calls).toBe(
    finalized.cells.reduce(
      (sum, cell) =>
        sum +
        cell.blocks.reduce(
          (n, block) => n + (block.kind === 'paragraph' ? block.lines.length : 0),
          0
        ),
      0
    )
  );
  const changed = {
    ...d,
    nextLineId: (id: string, start: number, index: number) =>
      'changed:' + bodyLineId(id, start, index),
  };
  probe.measure(source, 0, 0, changed);
  const remapped = probe.take(source, 0, 0, changed);
  expect(remapped).not.toBeNull();
  expect(isSettledPreviousRow(remapped!.record, false, false)).toBe(false);
  for (const cell of remapped!.record.cells)
    for (const block of cell.blocks) {
      if (block.kind === 'paragraph')
        for (const line of block.lines) expect(line.id.startsWith('changed:')).toBe(true);
    }
});

test('probe dependency comparison handles removed, undefined, and inherited keys', () => {
  const s = fixture();
  const source = s.rows[0]!;
  const probe = createRowProbeReuse(s.columnWidthsPt, s.cellSpacingPt);
  const base = deps();
  probe.measure(source, 0, 0, { ...base, defaultTabStopPt: 80 });
  expect(probe.take(source, 0, 0, base)).toBeNull();
  probe.measure(source, 0, 0, { ...base, defaultTabStopPt: undefined });
  expect(probe.take(source, 0, 0, base)).not.toBeNull();
  const inherited = Object.assign(Object.create({ unrelated: 'ignored' }), base) as TableFlowDeps;
  probe.measure(source, 0, 0, base);
  expect(probe.take(source, 0, 0, inherited)).not.toBeNull();
});

test('proofing anchors and optional hyphens keep the same line ranges in the reused row', () => {
  const first =
    '<w:p><w:proofErr w:type="spellStart"/>' +
    '<w:r><w:t>doc</w:t><w:softHyphen/><w:t>ument</w:t></w:r>' +
    '<w:proofErr w:type="spellEnd"/></w:p>';
  const s = fixture(row('proof', { first }));
  const source = s.rows[0]!;
  const probe = createRowProbeReuse(s.columnWidthsPt, s.cellSpacingPt);
  const d = deps();
  probe.measure(source, 2.25, 7.5, d);
  expect(probe.take(source, 2.25, 7.5, d)).toEqual(
    layoutRowFragment(source, s.columnWidthsPt, 2.25, 7.5, false, 0, deps(), s.cellSpacingPt)
  );
});

test('complete nested rows replay all break keys and line ids only at a matching origin', () => {
  const structure = fixture();
  const source = structure.rows[0]!;
  const cols = structure.columnWidthsPt;
  const cache: TableFlowDeps['cache'] = createParagraphLayoutCache();
  const place = (
    prefix: string,
    extra: Partial<TableFlowDeps> = {},
    top = 18,
    columns = cols,
    floor = 0,
    fresh = false
  ) => {
    const keys: string[] = [];
    let ids = 0;
    const actual: TableFlowDeps = {
      ...deps(),
      cache,
      parentTableFixed: true,
      nestedRowScope: 'first',
      ...extra,
      onCellBreakKey: (key) => keys.push(key),
      nextLineId: (id, start, index) => `${prefix}:${id}:${start}:${index}:${ids++}`,
    };
    const f = fresh ? layoutRowFragment : placeNestedRow;
    const result = f(source, columns, 7, top, false, 1, actual, 0, { heightFloorPt: floor });
    return { result, keys, ids };
  };
  const first = place('real');
  expect(first.keys.length).toBe(3);
  expect(first.ids).toBeGreaterThan(first.keys.length);
  expect(place('real').result).toBe(first.result);
  const probe = place('probe');
  expect(probe).toEqual(place('probe', {}, 18, cols, 0, true));
  expect(probe.result).not.toBe(first.result);
  const insets = new Map([[source.cells[0]!.id, { left: 2, top: 4, right: 3, bottom: 5 }]]);
  const check = (input: Partial<TableFlowDeps>, y = 18, columns = cols, floor = 0) => {
    const next = place('real', input, y, columns, floor);
    expect(next.result).not.toBe(first.result);
    expect(next).toEqual(place('real', input, y, columns, floor, true));
  };
  check({ cellContentInsets: insets });
  check({ rowAtPageStart: true });
  check({}, 18, [120, 180]);
  check({}, 19);
  check({}, 18, cols, 150);
  check({ nestedRowScope: 'next' });
  const last = place('real');
  // A second pass with its own scope must not evict the first pass.
  expect(last.result).toBe(first.result);
  cache.clear();
  const restored = place('real');
  expect(restored.result).not.toBe(last.result);
  expect(restored).toEqual(last);

  const firstCell = source.cells[0]!.id;
  const inputs = (style: string | undefined, top: number, bottom: number) => ({
    tableTopLeads: new Map([[source.id, { style }]]),
    cellContentInsets: new Map([[firstCell, { left: 2, top, right: 3, bottom: 5 }]]),
    cellMinimumContentInsets: new Map([[firstCell, { top: 3, bottom }]]),
  });
  const opening = place('real', inputs('Body', 4, 7));
  expect(place('real', inputs('Body', 4, 7)).result).toBe(opening.result);
  for (const changed of [
    inputs('Next', 4, 7),
    inputs(undefined, 4, 7),
    inputs('Body', 5, 7),
    inputs('Body', 4, 8),
    { ...inputs(undefined, 4, 7), tableTopLeads: undefined },
  ]) {
    const next = place('real', changed);
    expect(next.result).not.toBe(opening.result);
    expect(next).toEqual(place('real', changed, 18, cols, 0, true));
  }
});

test('a numbered nested row can repeat within one list but follows a new start', () => {
  const first =
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
    '<w:r><w:t>Label</w:t></w:r></w:p>';
  const structure = fixture(row('item', { first }));
  const source = structure.rows[0]!;
  const paragraph = source.cells[0]!.blocks[0]! as OoxmlElement;
  const cache: TableFlowDeps['cache'] = createParagraphLayoutCache();
  let previous: object | undefined;
  const place = (start: number) => {
    const numbering = read(
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
        `<w:start w:val="${start}"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>` +
        '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
      '/word/numbering.xml'
    );
    const listItems = resolveStoryListItems(
      [paragraph],
      buildNumberingIndex(numbering.root),
      styleCascade
    );
    expect(listItems.get(paragraph.id)?.markerText).toBe(`${start}.`);
    const input: TableFlowDeps = { ...deps(), listItems, cache };
    const next = {};
    carryTableAutofitScope(previous, next, true, input);
    previous = next;
    registerTableWidthReuseScope(input, true);
    const nestedRowScope = tableWidthReuseScope(input);
    expect(nestedRowScope).toBeDefined();
    const draw = (fresh = false) =>
      (fresh ? layoutRowFragment : placeNestedRow)(
        source,
        structure.columnWidthsPt,
        7,
        18,
        false,
        1,
        {
          ...input,
          parentTableFixed: true,
          nestedRowScope,
          nextLineId: bodyLineId,
        }
      );
    const result = draw();
    expect(draw()).toBe(result);
    expect(result).toEqual(draw(true));
    return result.record;
  };
  const original = place(1);
  expect(place(123)).not.toEqual(original);
  expect(place(1)).toEqual(original);
});

test('a nested table that splits after editing retains the lines of a fresh layout', () => {
  const rows = Array.from({ length: 26 }, (_, i) => row('N' + i, { lines: i === 7 ? 2 : 1 }));
  const nested = table(rows).replaceAll('3000', '1500').replace('6000', '3000');
  let part = load(table([row('H'), row('M', { first: nested + '<w:p/>' }), row('T')]));
  const outer = part.root.children
    .find((n) => n.kind === 'body')!
    .children.find((n) => n.kind === 'table')! as OoxmlElement;
  const inner = readTableStructure(outer, 310, 0, styleCascade)!.rows[1]!.cells[0]!
    .blocks[0]! as OoxmlElement;
  const structure = readTableStructure(inner, 150, 1, styleCascade)!;
  const options = { session: createLayoutSession(), cache: createParagraphLayoutCache() };
  const original = part;
  const initial = lay(original, 15, options);
  expect(initial.pages.length).toBeGreaterThan(2);
  for (const [index, text] of [
    [7, 'X'],
    [7, 'abcd'],
    [18, 'ŷ'],
    [7, 'wide words '.repeat(10)],
    [23, 'E'],
  ] as const) {
    const paragraphId = structure.rows[index]!.cells[0]!.blocks[0]!.id;
    const edit = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 1, text });
    if (!edit.ok) throw Error(edit.reason);
    part = edit.part;
    expect(lay(part, 15, options).pages).toEqual(lay(part).pages);
  }
  expect(lay(original, 15, options).pages).toEqual(initial.pages);
});

const tracked = (kind: 'ins' | 'del') =>
  `<w:${kind} w:id="7" w:author="Reviewer" w:date="2020-01-01T00:00:00Z">`;

test('a row with tracked run content places its measured probe once, exactly', () => {
  const first =
    '<w:p><w:r><w:t xml:space="preserve">Keep </w:t></w:r>' +
    tracked('del') +
    '<w:r><w:delText xml:space="preserve">old words </w:delText></w:r></w:del>' +
    tracked('ins') +
    '<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">new words that wrap in the cell </w:t></w:r></w:ins>' +
    '<w:r><w:t>tail</w:t></w:r></w:p>';
  const s = fixture(row('tracked', { first }));
  const source = s.rows[0]!;
  for (const displayMode of ['all-markup', 'proposed', 'original'] as const) {
    const probe = createRowProbeReuse(s.columnWidthsPt, s.cellSpacingPt);
    const d = { ...deps(), displayMode };
    probe.measure(source, 2.25, 7.5, d);
    expect(probe.take(source, 2.25, 7.5, d)).toEqual(
      layoutRowFragment(
        source,
        s.columnWidthsPt,
        2.25,
        7.5,
        false,
        0,
        { ...deps(), displayMode },
        s.cellSpacingPt
      )
    );
    probe.measure(source, 2.25, 7.5, d);
    const other = displayMode === 'original' ? 'proposed' : 'original';
    expect(probe.take(source, 2.25, 7.5, { ...d, displayMode: other })).toBeNull();
  }
});

for (const [name, first] of [
  [
    'a field in an insertion',
    '<w:p>' + tracked('ins') + '<w:r><w:fldChar w:fldCharType="begin"/></w:r></w:ins></w:p>',
  ],
  ['plain text in a deletion', '<w:p>' + tracked('del') + '<w:r><w:t>x</w:t></w:r></w:del></w:p>'],
  ['deleted text outside a deletion', '<w:p><w:r><w:delText>x</w:delText></w:r></w:p>'],
  [
    'a hyperlink in an insertion',
    '<w:p>' +
      tracked('ins') +
      '<w:hyperlink w:anchor="a"><w:r><w:t>x</w:t></w:r></w:hyperlink></w:ins></w:p>',
  ],
] as const) {
  test(`${name} keeps the regular placement path`, () => {
    const s = fixture(row('tracked', { first }));
    const p = createRowProbeReuse(s.columnWidthsPt, s.cellSpacingPt);
    const d = deps();
    p.measure(s.rows[0]!, 0, 0, d);
    expect(p.take(s.rows[0]!, 0, 0, d)).toBeNull();
  });
}

test('a split tracked row keeps fresh placement across author filters and a new hyperlink', () => {
  // w:ins (CT_RunTrackChange, §17.13.5.18) inside a w:tc (CT_Tc, §17.4.65).
  const first =
    '<w:p><w:r><w:t>Link</w:t></w:r>' +
    tracked('ins') +
    '<w:r><w:t>inserted words</w:t></w:r></w:ins></w:p>' +
    para('long', 25);
  const original = load(table([row('first'), row('middle', { first }), row('last')]));
  const readRows = (part: typeof original) => {
    const node = part.root.children
      .find((n) => n.kind === 'body')!
      .children.find((n) => n.kind === 'table')! as OoxmlElement;
    return readTableStructure(node, 310, 0, styleCascade)!;
  };
  const structure = readRows(original);
  const probe = createRowProbeReuse(structure.columnWidthsPt, structure.cellSpacingPt);
  const take = (tablePart: typeof original) => {
    const source = readRows(tablePart).rows[1]!;
    const dependency = deps();
    probe.measure(source, 0, 0, dependency);
    return probe.take(source, 0, 0, dependency);
  };
  expect(take(original)).not.toBeNull();
  const options = { session: createLayoutSession(), cache: createParagraphLayoutCache() };
  const initial = lay(original, 15, options);
  expect(
    initial.pages.some((page) =>
      page.fragments.some(
        (fragment) =>
          fragment.kind === 'table' &&
          fragment.rows.some((item) => item.rowIndex === 1 && item.isContinuation)
      )
    )
  ).toBe(true);
  // A w:hyperlink (CT_Hyperlink, §17.16.22) makes the text-only probe ineligible.
  const paragraphId = structure.rows[1]!.cells[0]!.blocks[0]!.id;
  const edit = applyTreeOp(original, {
    op: 'insertHyperlink',
    paragraphId,
    start: 0,
    end: 4,
    anchor: 'target',
  });
  if (!edit.ok) throw Error(edit.reason);
  expect(take(edit.part)).toBeNull();
  for (const displayMode of ['all-markup', 'proposed', 'original'] as const) {
    for (const authors of [['Reviewer'], ['Other']]) {
      const view = { displayMode, revisionAuthorFilter: revisionAuthorFilter(authors) };
      for (const part of [original, edit.part, original]) {
        expect(lay(part, 15, { ...options, ...view }).pages).toEqual(lay(part, 15, view).pages);
      }
    }
  }
});
