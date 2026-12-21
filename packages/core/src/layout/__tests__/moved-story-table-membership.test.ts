// Each story keeps its own table membership: the body, w:hdr and w:ftr (CT_HdrFtr, ECMA-376
// Part 1 §§17.10.4 and 17.10.3), w:footnote and w:endnote (CT_FtnEdn, §§17.11.10 and 17.11.3),
// and w:txbxContent (CT_TxbxContent, §20.4.2.38). A moved sheet or new furniture must not
// make the editor read the unchanged stories again.
import { expect, test } from 'bun:test';
import { tableContextAt } from '../semantic-cell-selection.ts';
import type { BlockFragmentRecord, PageRecord, SemanticLayout } from '../semantic-records.ts';
import { paragraphFragmentsOfBlocks } from '../semantic-record-queries.ts';
import { remapPage } from '../hf-layout.ts';
import type { AnchoredDrawingRecord, InlineDrawingRecord } from '../drawing-layout.ts';
import { carryPageTableContributions } from '../table-caret-context.ts';
import { sameTextboxStories } from '../textbox-story-origins.ts';
import { lay, load, para, row, table } from './table-row-keep-fixtures.ts';

const visits = new Map<string, number>();
const reads = (name: string) => visits.get(name) ?? 0;
const reset = () => visits.clear();

/** A block list that counts each block read under `name`. */
function counted(name: string, blocks: readonly BlockFragmentRecord[]) {
  return new Proxy(blocks, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) visits.set(name, reads(name) + 1);
      return Reflect.get(target, key, receiver);
    },
  });
}

/** A one-table story. Leading empty paragraphs give its w:tbl a node id of its own. */
function story(slot: number, name: string) {
  const laid = lay(load('<w:p/>'.repeat(slot) + table([row(name + 'a'), row(name + 'b')])));
  // A table can continue on the next page. The story holds each of its pieces.
  const blocks = laid.pages.flatMap((page) => page.fragments.filter((b) => b.kind === 'table'));
  const fragments = counted(name, blocks);
  return { fragments, target: paragraphFragmentsOfBlocks(fragments)[0]!.paragraphId };
}

const box = { x: 0, y: 0, width: 300, height: 40 };
const furniture = (kind: 'header' | 'footer', fragments: readonly BlockFragmentRecord[]) => ({
  kind,
  variant: 'default' as const,
  partName: '/word/' + kind + '1.xml',
  box,
  fragments,
});
const textbox = (fragments: readonly BlockFragmentRecord[], hidden = false) =>
  ({
    x: 0,
    y: 0,
    accessibility: { hidden },
    textboxStory: { contentOffset: { x: 0, y: 0 }, fragments },
  }) as unknown as AnchoredDrawingRecord;

function document() {
  const body = lay(
    load(table(Array.from({ length: 128 }, (_, i) => row('line-' + i, { header: i === 0 }))))
  );
  expect(body.pages.length).toBeGreaterThan(8);
  const header = story(1, 'header');
  const footer = story(2, 'footer');
  const footnote = story(3, 'footnote');
  const endnote = story(4, 'endnote');
  const box1 = story(5, 'textbox');
  const notes = (noteKind: 'footnote' | 'endnote', fragments: readonly BlockFragmentRecord[]) => [
    { noteKind, noteId: 1, scopeId: noteKind + '-1', mark: '1', box, fragments },
  ];
  const pages: PageRecord[] = body.pages.map((page, index) => ({
    ...page,
    fragments: counted('body-' + index, page.fragments),
    header: furniture('header', header.fragments),
    footer: furniture('footer', footer.fragments),
    footnotes: {
      kind: 'footnotes',
      placement: 'pageBottom',
      notes: notes('footnote', footnote.fragments),
      box,
    },
    endnotes: {
      kind: 'endnotes',
      placement: 'docEnd',
      notes: notes('endnote', endnote.fragments),
      box,
    },
    anchoredDrawings: [textbox(box1.fragments)],
  }));
  const layout: SemanticLayout = { ...body, pages };
  const bodyTarget = paragraphFragmentsOfBlocks(pages[0]!.fragments)[0]!.paragraphId;
  return { layout, bodyTarget, header, footer, footnote, endnote, textbox: box1 };
}

const bodyReads = () =>
  [...visits].reduce((sum, [name, count]) => sum + (name.startsWith('body-') ? count : 0), 0);
const moved = (layout: SemanticLayout, edit: (page: PageRecord) => PageRecord = (page) => page) => {
  const leading = lay(load(para('cover'))).pages[0]!;
  return {
    ...layout,
    pages: [
      leading,
      ...layout.pages.map((page, i) =>
        edit(remapPage(page, i + 1, page.box.y + leading.box.height + 12))
      ),
    ],
  };
};

test('a moved sheet reuses every story when it has furniture, notes, and a text box', () => {
  const doc = document();
  const want = { rows: 2, columns: 2, rowIndex: 0, columnIndex: 0 };
  const targets = [doc.header, doc.footer, doc.footnote, doc.endnote, doc.textbox];
  const before = [doc.bodyTarget, ...targets.map((s) => s.target)].map((id) =>
    tableContextAt(doc.layout, id)
  );
  expect(before[0]).toMatchObject({ rows: 128, columns: 2, rowIndex: 0, columnIndex: 0 });
  for (const context of before.slice(1)) expect(context).toMatchObject(want);
  expect(bodyReads()).toBeGreaterThan(0);
  // remapPage makes new header, footer, and note records. Their blocks stay the same.
  const shifted = moved(doc.layout);
  expect(shifted.pages[1]!.header).not.toBe(doc.layout.pages[0]!.header);
  reset();
  const after = [doc.bodyTarget, ...targets.map((s) => s.target)].map((id) =>
    tableContextAt(shifted, id)
  );
  expect(after).toEqual(before);
  expect([...visits]).toEqual([]);
});

test('new furniture reads only the new story and drops the old one', () => {
  const doc = document();
  expect(tableContextAt(doc.layout, doc.header.target)).not.toBeNull();
  const next = story(6, 'next-header');
  const shifted = moved(doc.layout, (page) => ({
    ...page,
    header: furniture('header', next.fragments),
  }));
  reset();
  expect(tableContextAt(shifted, doc.header.target)).toBeNull();
  expect(tableContextAt(shifted, next.target)).toMatchObject({ rows: 2, rowIndex: 0 });
  expect(tableContextAt(shifted, doc.bodyTarget)).toMatchObject({ rows: 128, rowIndex: 0 });
  // The new header's blocks are read once. The body and other stories are not read again.
  expect(reads('next-header')).toBeGreaterThan(0);
  expect(bodyReads()).toBe(0);
  for (const name of ['header', 'footer', 'footnote', 'endnote', 'textbox'])
    expect(reads(name)).toBe(0);
});

test('a removed, hidden, or replaced story gives no stale table', () => {
  const doc = document();
  const ids = [doc.textbox.target, doc.footnote.target, doc.bodyTarget];
  for (const id of ids) expect(tableContextAt(doc.layout, id)).not.toBeNull();
  const without = (edit: (page: PageRecord) => PageRecord) => moved(doc.layout, edit);
  expect(
    tableContextAt(
      without((p) => ({ ...p, anchoredDrawings: [] })),
      ids[0]!
    )
  ).toBeNull();
  const hidden = without((p) => ({
    ...p,
    anchoredDrawings: [textbox(doc.textbox.fragments, true)],
  }));
  expect(tableContextAt(hidden, ids[0]!)).toBeNull();
  const { footnotes: _, ...noNotes } = doc.layout.pages[0]!;
  expect(
    tableContextAt(
      without(() => noNotes),
      ids[1]!
    )
  ).toBeNull();
  const plain = lay(load(para('plain'))).pages[0]!.fragments;
  expect(
    tableContextAt(
      without((p) => ({ ...p, fragments: plain })),
      ids[2]!
    )
  ).toBeNull();
});

test('a carry copies each story only when the other stories keep their inputs', () => {
  const doc = document();
  const from = doc.layout.pages[0]!;
  tableContextAt({ ...doc.layout, pages: [from] }, doc.bodyTarget);
  const copy = (name: string, blocks: readonly BlockFragmentRecord[]) => counted(name, [...blocks]);
  const read = (page: PageRecord) => tableContextAt({ ...doc.layout, pages: [page] }, 'missing');

  // Only the body blocks are new: the body result moves to them.
  const same = { ...from, fragments: copy('same', from.fragments) };
  carryPageTableContributions(from, same);
  reset();
  read(same);
  expect(reads('same')).toBe(0);

  // The text box moves from the body to the header. The page draws the same text boxes, but
  // the body's list no longer follows from them, so the body is read again.
  const header = { ...from.header!, anchoredDrawings: from.anchoredDrawings };
  const moved = { ...from, fragments: copy('moved', from.fragments), header, anchoredDrawings: [] };
  expect(sameTextboxStories(from, moved)).toBe(true);
  carryPageTableContributions(from, moved);
  reset();
  read(moved);
  expect(reads('moved')).toBeGreaterThan(0);

  // A note keeps its result only under the same note id.
  const area = (noteId: number) => ({
    ...from.footnotes!,
    notes: [
      {
        ...from.footnotes!.notes[0]!,
        noteId,
        fragments: copy('note-' + noteId, doc.footnote.fragments),
      },
    ],
  });
  const kept = { ...from, footnotes: area(1) };
  const renumbered = { ...from, footnotes: area(2) };
  carryPageTableContributions(from, kept);
  carryPageTableContributions(from, renumbered);
  reset();
  read(kept);
  read(renumbered);
  expect(reads('note-1')).toBe(0);
  expect(reads('note-2')).toBeGreaterThan(0);
});

// A wp:inline drawing (CT_Inline, ECMA-376 Part 1 §20.4.2.8) can contain
// another table in its text box. Only an upright story takes a caret.
test('a restack keeps inline tables in the body and header and ignores turned text', () => {
  const bodyBox = story(8, 'inline-body');
  const headerBox = story(9, 'inline-header');
  const rotated = story(10, 'inline-turned');
  const original = lay(load(para('text')));
  const first = original.pages[0]!;
  const paragraph = first.fragments[0]!;
  if (paragraph.kind !== 'paragraph') throw new Error('expected a paragraph');
  const inline = (content: ReturnType<typeof story>, turned = false) =>
    ({
      kind: 'inlineDrawing',
      accessibility: { hidden: false },
      textboxStory: {
        contentOffset: { x: 0, y: 0 },
        fragments: content.fragments,
        ...(turned ? { contentRotation: 90 } : {}),
      },
    }) as unknown as InlineDrawingRecord;
  const blocks = (drawings: InlineDrawingRecord[]) => [
    { ...paragraph, lines: paragraph.lines.map((line) => ({ ...line, drawings })) },
  ];
  const layout: SemanticLayout = {
    ...original,
    pages: [
      {
        ...first,
        fragments: blocks([inline(bodyBox), inline(rotated, true)]),
        header: furniture('header', blocks([inline(headerBox)])),
      },
    ],
  };
  const expectContext = (source: SemanticLayout) => {
    for (const id of [bodyBox.target, headerBox.target]) {
      expect(tableContextAt(source, id)).toMatchObject({
        rows: 2,
        columns: 2,
        rowIndex: 0,
        columnIndex: 0,
      });
    }
    expect(tableContextAt(source, rotated.target)).toBeNull();
  };
  reset();
  expectContext(layout);
  expect(reads('inline-body')).toBeGreaterThan(0);
  expect(reads('inline-header')).toBeGreaterThan(0);
  expect(reads('inline-turned')).toBe(0);
  const shifted = moved(layout);
  reset();
  expectContext(shifted);
  expect([...visits]).toEqual([]);
});
