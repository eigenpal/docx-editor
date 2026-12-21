// A range edit during a progressive open must give the result of the same edit after the whole
// w:body (CT_Body, ECMA-376 Part 1 §17.2.2) is laid out. Generated documents mix plain w:p
// (CT_P, §17.3.1.22), which can plan from the store order, with hidden text (w:vanish,
// §17.3.2.41), list paragraphs (w:numPr, §17.3.1.19), fields (w:fldSimple, §17.16.19), tracked
// insertions (w:ins, §17.13.5.18), and tables (w:tbl, §17.4.37), which need the settled layout.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { paragraphTextOf } from '../../store/store/paragraph-model-text.ts';
import { PNG_1X1 as PNG } from './drawing-image-paste-fixture.ts';
import {
  closeOpeningRanges,
  mountOpeningRange as mount,
} from './progressive-range-edit-fixture.ts';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { completeProgressiveOpen, progressiveOpenPending } from '../surface-progressive-open.ts';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { docx } from './paginated-surface-fixtures.ts';
import { documentOrder } from '../../layout/document-order.ts';

afterEach(closeOpeningRanges);

/** A small deterministic generator, so a failure names its seed. */
function random(seed: number) {
  let state = seed >>> 0 || 1;
  return (limit: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

const WORDS = ['alpha', 'beta', 'gamma', 'δέλτα', 'שלום', '😀', 'x\ty', 'tail '];
/**
 * `head` mixes only the first paragraphs, which the opening lays out; the rest stay plain.
 * `tail` is plain except one hidden run near the end, past the laid-out prefix.
 */
type Shape = 'plain' | 'mixed' | 'head' | 'tail';

function paragraph(next: (n: number) => number, i: number, shape: Shape, count: number): string {
  const words = Array.from({ length: 1 + next(5) }, () => WORDS[next(WORDS.length)]!).join(' ');
  const text = (value: string) =>
    value
      .split('\t')
      .map((piece) => `<w:t xml:space="preserve">${piece}</w:t>`)
      .join('<w:tab/>');
  const brk = i % 7 === 0 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : '';
  const kind =
    shape === 'tail' && i === count - 3
      ? 6
      : shape === 'mixed' || (shape === 'head' && i < 12)
        ? next(12)
        : next(6);
  switch (kind) {
    case 0:
      return `<w:p>${brk}</w:p>`;
    case 1:
      return `<w:p>${brk}<w:r><w:rPr><w:b/></w:rPr>${text(words)}</w:r><w:r>${text(` ${i}`)}</w:r></w:p>`;
    case 2:
      return (
        `<w:p>${brk}<w:bookmarkStart w:id="${i}" w:name="b${i}"/><w:r>${text(words)}</w:r>` +
        `<w:bookmarkEnd w:id="${i}"/><w:proofErr w:type="spellStart"/><w:r>${text('end')}</w:r>` +
        '<w:proofErr w:type="spellEnd"/></w:p>'
      );
    case 3:
      return `<w:p>${brk}<w:r><w:rPr><w:i/><w:color w:val="FF0000"/></w:rPr>${text(`${words}  `)}</w:r></w:p>`;
    case 6:
      return `<w:p><w:r>${text(words)}</w:r><w:r><w:rPr><w:vanish/></w:rPr>${text('hidden')}</w:r></w:p>`;
    case 7:
      return `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r>${text(words)}</w:r></w:p>`;
    case 8:
      return `<w:p><w:r>${text('page ')}</w:r><w:fldSimple w:instr=" PAGE "><w:r>${text('1')}</w:r></w:fldSimple></w:p>`;
    case 9:
      return `<w:p><w:ins w:id="${9000 + i}" w:author="A" w:date="2024-01-01T00:00:00Z"><w:r>${text(words)}</w:r></w:ins></w:p>`;
    case 10:
      return `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:r>${text(words)}</w:r></w:p></w:tc></w:tr></w:tbl>`;
    case 11:
      return `<w:p><w:r><w:rPr><w:caps/></w:rPr>${text(words)}</w:r><w:r><w:br/>${text('next')}</w:r></w:p>`;
    default:
      return `<w:p>${brk}<w:r>${text(words)}</w:r></w:p>`;
  }
}

function generated(count: number, seed: number, shape: Shape, styles?: string): Uint8Array {
  const next = random(seed);
  const body = Array.from({ length: count }, (_, i) => paragraph(next, i, shape, count)).join('');
  // The last w:p stays plain, so every case has a body paragraph to end in.
  const bytes = docx(
    `${body}<w:p><w:r><w:t xml:space="preserve">last tail</w:t></w:r></w:p><w:sectPr/>`
  );
  return styles === undefined ? bytes : withStyles(bytes, styles);
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** Add a w:styles part (CT_Styles, §17.7.4.18) to a generated package. */
function withStyles(bytes: Uint8Array, styles: string): Uint8Array {
  const files = unzipSync(bytes);
  const text = (name: string) => strFromU8(files[name]!);
  files['[Content_Types].xml'] = strToU8(
    text('[Content_Types].xml').replace(
      '</Types>',
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    )
  );
  files['word/_rels/document.xml.rels'] = strToU8(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
  );
  files['word/styles.xml'] = strToU8(`<w:styles xmlns:w="${W}">${styles}</w:styles>`);
  return zipSync(files);
}

type Edit = 'type' | 'backspace' | 'delete' | 'picture';

interface Outcome {
  readonly xml: string;
  readonly selection: unknown;
  readonly undone: string;
  readonly redone: string;
  readonly pending: boolean;
  /** An endpoint was past the laid-out prefix when the edit ran. */
  readonly outside: boolean;
}

async function run(
  bytes: Uint8Array,
  edit: Edit,
  pick: (ids: readonly string[], prefix: number) => [number, number],
  offsets: (n: (limit: number) => number) => (len: number) => number,
  seed: number,
  settled: boolean
): Promise<Outcome | null> {
  const surface = mount(bytes);
  const ids = surface.session.paragraphIds();
  if (settled) completeProgressiveOpen(surface);
  const [a, b] = pick(ids, ids.length);
  const laidOut = new Set(documentOrder(surface.layout()));
  const outside = !laidOut.has(ids[a]!) || !laidOut.has(ids[b]!);
  const offsetOf = offsets(random(seed * 31 + 7));
  const at = (index: number) => {
    const id = ids[index]!;
    const length = paragraphTextOf(surface.session.part(), id)?.length ?? 0;
    return { paragraphId: id, offset: offsetOf(length) };
  };
  surface.setSelection({ anchor: at(a), head: at(b) });
  const before = serializeOoxmlPart(surface.session.part());
  if (edit === 'type') surface.type('X');
  else if (edit === 'backspace') surface.deleteBackward();
  else if (edit === 'delete') surface.deleteForward();
  else {
    const { from } = orderedOf(surface);
    const result = await surface.insertImage({
      paragraphId: from.paragraphId,
      offset: from.offset,
      bytes: PNG,
      mime: 'image/png',
      widthPoints: 10,
      heightPoints: 10,
      expectedPackageRevision: surface.session.packageRevision(),
      replaceSelection: true,
    });
    if (!result.ok) return null;
  }
  const pending = progressiveOpenPending(surface);
  const xml = serializeOoxmlPart(surface.session.part());
  const selection = surface.state().selection;
  surface.undo();
  const undone = serializeOoxmlPart(surface.session.part());
  expect(undone).toBe(before);
  surface.redo();
  const redone = serializeOoxmlPart(surface.session.part());
  return { xml, selection, undone, redone, pending, outside };
}

/** The selection in store order; both ends exist in the canonical tree. */
function orderedOf(surface: PaginatedSurface) {
  const { anchor, head } = surface.state().selection;
  const ids = surface.session.paragraphIds();
  const a = ids.indexOf(anchor.paragraphId),
    b = ids.indexOf(head.paragraphId);
  return a < b || (a === b && anchor.offset <= head.offset)
    ? { from: anchor, to: head }
    : { from: head, to: anchor };
}

const EDITS: readonly Edit[] = ['type', 'backspace', 'delete', 'picture'];

async function compare(count: number, seed: number, shape: Shape, edit: Edit, styles?: string) {
  const bytes = generated(count, seed, shape, styles);
  const next = random(seed);
  const reversed = next(2) === 1;
  const startShare = next(4);
  const back = next(3);
  const pick = (ids: readonly string[]): [number, number] => {
    const last = ids.length - 1;
    // Start in the first paragraphs, which the opening lays out, and end in the last ones.
    const start = Math.min(startShare, last);
    const end = Math.max(start, last - Math.min(back, last));
    return reversed ? [end, start] : [start, end];
  };
  const offsets = (n: (limit: number) => number) => (len: number) => n(len + 1);
  const fast = await run(bytes, edit, pick, offsets, seed, false);
  const slow = await run(bytes, edit, pick, offsets, seed, true);
  const label = `${count} paragraphs, seed ${seed}, ${shape}, ${edit}`;
  expect(fast === null, label).toBe(slow === null);
  if (!fast || !slow) return fast;
  expect(fast.xml, label).toBe(slow.xml);
  expect(fast.selection, label).toEqual(slow.selection);
  expect(fast.redone, label).toBe(slow.redone);
  expect(fast.redone, label).toBe(fast.xml);
  return fast;
}

for (const count of [2, 3, 17, 160]) {
  test(`plain range edits past the opening prefix match the settled result (${count})`, async () => {
    for (const edit of EDITS) {
      for (const seed of [1, 2, 3]) {
        const outcome = await compare(count, seed * 101 + count, 'plain', edit);
        // A long plain body keeps opening in slices: the edit did not lay out the rest.
        if (outcome && count >= 160) {
          expect(outcome.outside).toBe(true);
          expect(outcome.pending).toBe(true);
        }
      }
    }
  }, 120_000);
}

for (const count of [5, 40, 160]) {
  test(`mixed range edits past the opening prefix match the settled result (${count})`, async () => {
    for (const edit of EDITS) {
      for (const seed of [4, 5, 6]) await compare(count, seed * 113 + count, 'mixed', edit);
    }
  }, 120_000);
}

test('range edits from mixed laid-out content into plain content match the settled result', async () => {
  for (const edit of EDITS) {
    for (const seed of [8, 9, 10]) {
      const outcome = await compare(160, seed * 127, 'head', edit);
      if (outcome) expect(outcome.pending).toBe(true);
    }
  }
}, 120_000);

test('hidden text past the opening prefix settles the layout first', async () => {
  for (const edit of EDITS) {
    for (const seed of [11, 12]) {
      const outcome = await compare(160, seed * 131, 'tail', edit);
      if (outcome) expect(outcome.pending).toBe(false);
    }
  }
}, 120_000);

test('a style that can hide text settles the layout first', async () => {
  // w:vanish (§17.3.2.41) in a character style that no run names still settles.
  const styles =
    '<w:style w:type="character" w:styleId="Quiet"><w:name w:val="Quiet"/><w:rPr><w:vanish/></w:rPr></w:style>';
  for (const edit of EDITS) {
    const outcome = await compare(160, 13, 'plain', edit, styles);
    if (outcome) expect(outcome.pending).toBe(false);
  }
}, 120_000);

test('a saved fast edit reopens with the same body', async () => {
  const bytes = generated(160, 7, 'plain');
  const surface = mount(bytes);
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[1]!, offset: 1 },
    head: { paragraphId: ids.at(-1)!, offset: 2 },
  });
  surface.type('X');
  expect(progressiveOpenPending(surface)).toBe(true);
  const text = surface.session.bodyText();
  const reopened = mount(surface.session.save());
  completeProgressiveOpen(reopened);
  expect(reopened.session.bodyText()).toBe(text);
});

// Preserve formatting when the first selected w:r (CT_R, §17.3.2.25) is bold
// (w:b, CT_OnOff, §17.3.2.1) and the preceding run is plain.
for (const cross of [false, true]) {
  const name = cross ? 'across paragraphs' : 'within one paragraph';
  test('replacement preserves the first selected run past the opening pages ' + name, async () => {
    const bytes = docx(
      '<w:p><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(128) +
        '<w:p><w:r><w:t>ab</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>end</w:t></w:r></w:p><w:sectPr/>'
    );
    const runEdit = (settled: boolean) => {
      let at = 0;
      return run(
        bytes,
        'type',
        () => [128, cross ? 129 : 128],
        () => () => (at++ === 0 ? 2 : 3),
        10,
        settled
      );
    };
    const early = (await runEdit(false))!;
    const full = (await runEdit(true))!;
    expect(early.outside).toBe(true);
    expect(early.selection).toEqual(full.selection);
    expect(early.xml).toEqual(full.xml);
    expect(early.redone).toEqual(full.redone);
  });
}
