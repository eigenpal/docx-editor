// Paragraph, list, and Clear Formatting writes find the selection ends through the order's
// shared position index. They read only the selected ids and their neighbours, so the work
// does not grow with the document.
//
// ECMA-376 Part 1: w:p (CT_P, §17.3.1.22), w:jc (CT_Jc, ST_Jc, §17.3.1.13), w:numPr
// (CT_NumPr, §17.3.1.19) with w:numId (CT_DecimalNumber, §17.9.18), and w:b (CT_OnOff,
// §17.3.2.1).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { documentOrder, indexPositions } from '../../layout/document-order.ts';
import type { ListMarkerRecord } from '../../layout/semantic-records.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-serialize.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { adjacentListMarker, nearbyListMarker } from '../surface-list-switch.ts';
import { paragraphsInRange } from '../surface-formatting.ts';
import { runToolbarCommand } from '../toolbar-commands.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(size: number): Uint8Array {
  const body = Array.from(
    { length: size },
    (_, i) => `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Paragraph ${i}</w:t></w:r></w:p>`
  ).join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

/** Count element reads on `order` during `run`, then restore every slot. */
function countReads<T>(order: readonly string[], run: () => T): { result: T; reads: number } {
  const slots = order.map((_, i) => Object.getOwnPropertyDescriptor(order, i)!);
  let reads = 0;
  slots.forEach((slot, i) =>
    Object.defineProperty(order, i, {
      configurable: true,
      enumerable: slot.enumerable,
      get: () => {
        reads += 1;
        return slot.value;
      },
    })
  );
  try {
    return { result: run(), reads };
  } finally {
    slots.forEach((slot, i) => Object.defineProperty(order, i, slot));
  }
}

const at = (paragraphId: string, offset: number) => ({ paragraphId, offset });

test('paragraphsInRange keeps the indexOf answer and reads only the range', () => {
  const order = Array.from({ length: 2000 }, (_, i) => `p${i}`);
  // A duplicate id keeps its first position, as indexOf does.
  order[1500] = 'p10';
  indexPositions(order);
  const range = { from: at('p1990', 2), to: at('p1992', 4) };
  const { result, reads } = countReads(order, () => paragraphsInRange(order, range));
  expect(result).toEqual(['p1990', 'p1991', 'p1992']);
  expect(reads).toBe(3);
  expect(paragraphsInRange(order, { from: at('p10', 0), to: at('p11', 1) })).toEqual([
    'p10',
    'p11',
  ]);
  // A range that ends at offset 0 of the next paragraph does not touch it.
  expect(paragraphsInRange(order, { from: at('p5', 1), to: at('p6', 0) })).toEqual(['p5']);
  // An id the order does not hold (a stale or generated paragraph) gives no range.
  expect(paragraphsInRange(order, { from: at('gone', 0), to: at('p3', 1) })).toEqual([]);
  // A new order of another story answers the same without a warm index.
  const story = ['h0', 'h1', 'h2'];
  expect(paragraphsInRange(story, { from: at('h1', 0), to: at('h2', 1) })).toEqual(['h1', 'h2']);
});

test('list neighbour lookups read only the neighbours of the selection', () => {
  const order = Array.from({ length: 2000 }, (_, i) => `p${i}`);
  indexPositions(order);
  const marker = (numId: string, level = 0) =>
    ({ numId, level, numFmt: 'bullet' }) as unknown as ListMarkerRecord;
  const markers = new Map<string, ListMarkerRecord>([
    ['p1989', marker('1')],
    ['p1994', marker('2')],
  ]);
  const deps = {
    order: () => order,
    markerOf: (id: string) => markers.get(id) ?? null,
    headingLevel: () => false,
    listAbstractOf: () => 'a',
    stockListAbstractOf: () => null,
  };
  const above = countReads(order, () => adjacentListMarker(deps, ['p1990', 'p1991'], 'bullet'));
  expect(above.result?.numId).toBe('1');
  expect(above.reads).toBe(1);
  const below = countReads(order, () => nearbyListMarker(deps, ['p1992', 'p1993'], 'bullet'));
  expect(below.result?.numId).toBe('2');
  expect(below.reads).toBe(2);
  // An id the order does not hold has no neighbour.
  expect(adjacentListMarker(deps, ['gone'], 'bullet')).toBeNull();
  expect(nearbyListMarker(deps, ['gone'], 'bullet')).toBeNull();
});

for (const size of [64, 640]) {
  test(`paragraph, list, and clear writes do not scan the order with ${size} paragraphs`, () => {
    const container = document.createElement('div');
    using cleanup = new DisposableStack();
    cleanup.defer(() => container.remove());
    document.body.append(container);
    const editor = createDocxEditor({ container, fonts: [], document: docx(size), mode: 'edit' });
    cleanup.defer(() => editor.destroy());
    cleanup.defer(() => {
      const selection = document.getSelection();
      if (
        container.contains(selection?.anchorNode ?? null) ||
        container.contains(selection?.focusNode ?? null)
      )
        selection?.removeAllRanges();
    });
    const surface = editor.surface!;
    const ids = surface.session.paragraphIds();
    // Three whole paragraphs near the end of the document.
    const first = size - 5;
    const end = `Paragraph ${first + 2}`.length;
    surface.setSelection({ anchor: at(ids[first]!, 0), head: at(ids[first + 2]!, end) });
    const paragraphs = () =>
      serializeOoxmlPart(surface.session.part()).match(/<w:p(?=[\s>])[\s\S]*?<\/w:p>/g) ?? [];
    const run = (slot: Parameters<typeof runToolbarCommand>[1]) => {
      const order = documentOrder(surface.layout());
      expect(order).toHaveLength(size);
      const { result, reads } = countReads(order, () => runToolbarCommand(editor, slot));
      expect(result, slot).toMatchObject({ ok: true, changed: true });
      return reads;
    };
    const selected = (check: (xml: string) => boolean) => {
      const all = paragraphs();
      return all
        .map((xml, i) => [i, check(xml)] as const)
        .filter(([, hit]) => hit)
        .map(([i]) => i);
    };
    const range = [first, first + 1, first + 2];

    // The write reads the three selected ids twice: the staged ids and the slice it formats.
    expect(run('alignment.center')).toBeLessThanOrEqual(2 * range.length);
    expect(selected((xml) => /<w:jc w:val="center"\/>/.test(xml))).toEqual(range);

    // The toggle reads the selected ids and the neighbour above and below them.
    expect(run('list.bullet')).toBeLessThanOrEqual(range.length + 2);
    expect(selected((xml) => xml.includes('<w:numPr>'))).toEqual(range);

    // Clear Formatting reads the selected ids three times: the range it clears, and the
    // formatting and span reads over the selection. It drops each paragraph and run property.
    expect(run('format.clear')).toBeLessThanOrEqual(3 * range.length);
    const cleared = selected((xml) => !/<w:(jc|numPr|b)\b/.test(xml));
    expect(cleared).toEqual(range);
  });
}
