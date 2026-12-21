import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

// The write lock asks on each selection change if typing over the range is refused by a table
// of contents (`w:fldChar`, ECMA-376 Part 1, 17.16.18; the TOC field, 17.16.5.68). A range that
// covers a whole TOC removes it first, so the check plans that removal. A selection change must
// not validate the whole part for it: on a long document that cost was about 100 ms for each
// step of a drag. Its own file, because it replaces a module for every editor the file mounts.

import { afterEach, expect, mock, test } from 'bun:test';
import * as validation from '../../store/package/ooxml-validate.ts';

const realFull = validation.validateOoxmlPart;
const realDelta = validation.validateOoxmlPartDelta;
let full = 0;
let delta = 0;
void mock.module('../../store/package/ooxml-validate.ts', () => ({
  ...validation,
  validateOoxmlPart: (...args: Parameters<typeof realFull>) => {
    full += 1;
    return realFull(...args);
  },
  validateOoxmlPartDelta: (...args: Parameters<typeof realDelta>) => {
    delta += 1;
    return realDelta(...args);
  },
}));

const { createDocxEditor } = await import('../docx-editor.ts');
const { docx } = await import('./paginated-surface-fixtures.ts');
const { documentOrder } = await import('../../layout/document-order.ts');
const { planRangeDeletion, tocsRemovedByRangeDeletion } =
  await import('../surface-selection-ops.ts');
const { tocsRemovedBy } = await import('../surface-toc-ranges.ts');
const { applyTreeOp, paragraphTextOf, serializeOoxmlPart } =
  await import('@docx-editor.dev/core/store');
const { coveredTocRemoval } = await import('../range-toc-removal.ts');
const { detectBodyTocs } = await import('../../store/package/toc-detect.ts');

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (text: string) => `<w:p>${run(text)}</w:p>`;
const fieldToc = (row: string) =>
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\o "1-1" \\h </w:instrText></w:r>' +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(row)}</w:p>` +
  `${para(`${row} next`)}<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
// A TOC in a content control (`w:sdt`, 17.5.2.29) with a heading paragraph.
const controlToc = (row: string) =>
  '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr>' +
  `<w:sdtContent>${para('Contents')}${fieldToc(row)}</w:sdtContent></w:sdt>`;
// A TOC that shares its first and last paragraphs with text: the removal keeps those
// paragraphs with the text around the field.
const sharedToc =
  '<w:p>' +
  run('Intro ') +
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\o "1-1" </w:instrText></w:r>' +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('Third row')}</w:p>` +
  `${para('Third row next')}<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r>${run(' Tail')}</w:p>`;
// A TOC in a content-locked control (`w:lock`, 17.5.2.23): the store refuses its removal.
const lockedToc =
  '<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr>' +
  `<w:sdtContent>${fieldToc('Locked row')}</w:sdtContent></w:sdt>`;
const filler = (name: string, count: number) =>
  Array.from({ length: count }, (_, index) => para(`${name} ${String(index)}`)).join('');
const BODY =
  para('Cover') +
  fieldToc('First row') +
  filler('Middle', 6) +
  controlToc('Second row') +
  filler('Body', 30) +
  sharedToc +
  filler('After', 4) +
  lockedToc +
  filler('End', 4);

const editors: { destroy(): void }[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function open(body = BODY) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body) });
  editors.push({
    destroy: () => {
      editor.destroy();
      container.remove();
    },
  });
  return editor;
}

test('extending a selection over a whole TOC validates no whole part', () => {
  const editor = open();
  const surface = editor.surface!;
  const ids = surface.session.paragraphIds();
  const cover = { paragraphId: ids[0]!, offset: 0 };
  // A range inside the first TOC: typing there is refused.
  surface.setSelection({ anchor: cover, head: { paragraphId: ids[2]!, offset: 1 } });
  expect(editor.snapshot().writeLock?.code).toBe('tableOfContents');
  full = 0;
  delta = 0;
  // Extend past the first TOC, one paragraph for each step, as Shift+Down does: through the
  // middle paragraphs, and then past the second TOC.
  const heads = [5, 6, 7, 8, 9, 16, 17, 18, 19, 20, 21, 22];
  for (const index of heads) {
    const head = { paragraphId: ids[index]!, offset: 0 };
    surface.setSelection({ anchor: cover, head });
    // The range covers whole TOCs: typing removes them, so nothing is refused.
    expect([index, editor.snapshot().writeLock]).toEqual([index, null]);
  }
  expect(full).toBe(0);
  // Each TOC removal is checked once for the part, not once for each selection change.
  expect(delta).toBeLessThanOrEqual(2);
});

test('the TOC step names the TOCs that the whole deletion plan removes', () => {
  const editor = open();
  const surface = editor.surface!;
  const layout = surface.layout();
  const part = surface.session.part();
  const order = documentOrder(layout);
  const length = (id: string) => paragraphTextOf(part, id)?.length ?? 0;
  let compared = 0;
  let removedSome = 0;
  // Ranges from the cover, the middle, the body, and around the last two TOCs.
  const firsts = [...Array.from({ length: 16 }, (_, index) => index), 44, 45, 46, 50, 51, 52];
  for (const first of firsts) {
    for (let last = first + 1; last < Math.min(order.length, first + 20); last += 1) {
      for (const [fromOffset, toAtEnd] of [
        [0, true],
        [0, false],
        [1, true],
      ] as const) {
        const from = { paragraphId: order[first]!, offset: fromOffset };
        const to = { paragraphId: order[last]!, offset: toAtEnd ? length(order[last]!) : 0 };
        const expected = [...tocsRemovedBy(planRangeDeletion(layout, part, from, to, order).ops)];
        const actual = tocsRemovedByRangeDeletion(layout, part, from, to, order);
        expect(actual).toEqual(expected);
        compared += 1;
        if (actual.length > 0) removedSome += 1;
      }
    }
  }
  expect(compared).toBeGreaterThan(800);
  // Both TOCs are removed in some of the ranges, so the comparison covers the TOC step.
  expect(removedSome).toBeGreaterThan(50);
});

test('a TOC removal checked against the part before it gives the same part as a full check', () => {
  const editor = open();
  const surface = editor.surface!;
  const part = surface.session.part();
  const order = documentOrder(surface.layout());
  const tocs = detectBodyTocs(part);
  expect(tocs.length).toBe(4);
  const outcomes: string[] = [];
  for (const toc of tocs) {
    // Validated in full: the reference the cached, delta-checked removal must agree with.
    const full = applyTreeOp(part, { op: 'removeToc', tocId: toc.id });
    const covered = coveredTocRemoval(part, new Set(order), order);
    const planned = covered?.ops.some((op) => op.op === 'removeToc' && op.tocId === toc.id);
    outcomes.push(`${String(full.ok)}:${String(planned)}`);
    if (!full.ok) expect(planned).toBe(false);
  }
  // Three TOCs are removed; the store refuses the locked one, and the plan skips it.
  expect(outcomes).toEqual(['true:true', 'true:true', 'true:true', 'false:false']);
  // Removed one at a time, the TOCs give the same part as the full check does.
  let reference = part;
  for (const toc of tocs.slice(0, 3)) {
    const step = applyTreeOp(reference, { op: 'removeToc', tocId: toc.id });
    expect(step.ok).toBe(true);
    if (step.ok) reference = step.part;
  }
  const covered = coveredTocRemoval(part, new Set(order), order)!;
  expect(serializeOoxmlPart(covered.part)).toBe(serializeOoxmlPart(reference));
  // The shared TOC keeps the text around its field in the one paragraph that stays.
  expect([...covered.kept.values()]).toEqual(['Intro  Tail']);
});

test('warm TOC reads check different ranges, orders and field modes independently', async () => {
  const { withFieldResultsMode } = await import('../../store/package/field-result-mode.ts');
  const surface = open().surface!;
  const part = surface.session.part();
  const order = documentOrder(surface.layout());
  const tocs = detectBodyTocs(part);
  const covered = new Set(order);
  const read = () => coveredTocRemoval(part, covered, order);
  const expected = tocs.slice(0, 3).map((toc) => ({ op: 'removeToc', tocId: toc.id }));
  const first = read()!;
  expect(first.ops).toEqual(expected);
  const missing = tocs[1]!.resultParagraphIds[0]!;
  covered.delete(missing);
  expect(read()?.ops).toEqual([expected[0], expected[2]]);
  // Excluding a paragraph from the whole selectable order changes coverage.
  expect(
    coveredTocRemoval(
      part,
      covered,
      order.filter((id) => id !== missing)
    )?.ops
  ).toEqual(expected);
  covered.add(missing);
  const editable = withFieldResultsMode('editable', read)!;
  expect(editable.ops).toEqual(expected);
  expect(editable.part).not.toBe(first.part);
  expect(serializeOoxmlPart(editable.part)).toEqual(serializeOoxmlPart(first.part));
  expect([...editable.kept.values()]).toEqual(['Intro  Tail']);
  expect(read()?.part).toBe(first.part);
  covered.clear();
  expect(read()).toBeNull();
});

for (const [kind, suffix] of [
  ['single', ''],
  ['another outside the range', controlToc('Later')],
  ['locked at the end', lockedToc],
] as const) {
  test('the write guard reads only the needed order positions on a long range: ' + kind, () => {
    const middle = 1024;
    const surface = open(
      para('Cover') + controlToc('Row') + filler('Text', middle) + suffix
    ).surface!;
    const part = surface.session.part();
    const layout = surface.layout();
    const original = documentOrder(layout);
    let visits = 0;
    const order = new Proxy(original, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) visits++;
        return Reflect.get(target, key, receiver);
      },
    });
    const from = { paragraphId: original[0]!, offset: 0 };
    const last = 4 + middle;
    const read = (index: number) =>
      tocsRemovedByRangeDeletion(
        layout,
        part,
        from,
        { paragraphId: original[index]!, offset: 0 },
        order
      );
    const id = detectBodyTocs(part)[0]!.id;
    expect(read(last)).toEqual([id]);
    expect(visits).toBeGreaterThanOrEqual(original.length);
    visits = 0;
    expect(read(last - 1)).toEqual([id]);
    expect(visits).toBeLessThanOrEqual(8);
    expect(read(2)).toEqual([]);
    expect(visits).toBeLessThanOrEqual(12);
  });
}

// A w:sdtContent (CT_SdtContentBlock, ECMA-376 Part 1 §17.5.2.34)
// holds two TOC fields (§17.16.5.68). The remaining field can become
// the only field in its control after the first removal.
test('a second removal uses the remaining paragraph positions in a shared control', () => {
  const block = controlToc('first').replace(
    '</w:sdtContent>',
    fieldToc('second') + '</w:sdtContent>'
  );
  const surface = open(para('Cover') + block + para('Tail')).surface!;
  const part = surface.session.part();
  const layout = surface.layout();
  const order = documentOrder(layout);
  const from = { paragraphId: order[0]!, offset: 0 };
  const to = { paragraphId: order.at(-1)!, offset: 0 };
  const body = part.root.children.find((node) => node.kind === 'body');
  if (body?.kind !== 'body') throw new Error('Missing fixture body');
  const first = detectBodyTocs(part)[0]!;
  const ids = [first.beginNodeId, body.children[1]!.id];
  expect(coveredTocRemoval(part, new Set(order), order)?.ops).toEqual([
    { op: 'removeToc', tocId: ids[0] },
  ]);
  expect(tocsRemovedByRangeDeletion(layout, part, from, to, order)).toEqual(ids);
  expect([...tocsRemovedBy(planRangeDeletion(layout, part, from, to, order).ops)]).toEqual(ids);
  let current = part;
  for (const id of ids) {
    const next = applyTreeOp(current, { op: 'removeToc', tocId: id });
    if (!next.ok) throw new Error('Refused a covered field');
    current = next.part;
  }
  expect(detectBodyTocs(current)).toHaveLength(0);
  expect(paragraphTextOf(current, from.paragraphId)).toBe('Cover');
  expect(paragraphTextOf(current, to.paragraphId)).toBe('Tail');
});
