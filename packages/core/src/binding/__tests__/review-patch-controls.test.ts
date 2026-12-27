// `controlsChangedIn` compares the controls of an edited paragraph with the ones it held before
// (inline `w:sdt`, `CT_SdtRun`, ECMA-376 Part 1 §17.5.2.31). The edit moves the node index to
// the new tree, so a lookup by id in the old one indexes all of it. Only a paragraph that moved,
// or an index that cannot tell that its ids are unique, may cost that.

import { describe, expect, test } from 'bun:test';
import { controlsChangedIn } from '../review-patch.ts';
import {
  bodyStoryRoot,
  findNode,
  readOoxmlPart,
  storyParagraphs,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPackage,
  type OoxmlPart,
} from '../../store/index.ts';
import {
  cachedUniqueNode,
  carryIndexToRebuiltRoot,
  nodeIndexTestRecorder,
} from '../../store/package/ooxml-edit.ts';
import { partIndexes } from '../../store/package/ooxml-index-storage.ts';
import { applyTreeOp } from '../../store/store/tree-op-apply.ts';
import type { TreeDocOp } from '../../store/store/tree-op-types.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const sdt = (inner: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
/** `At [one] end`: offset 1 is beside the control and offset 4 is inside it. */
const LINE = `<w:p>${run('At ')}${sdt(run('one'))}${run(' end')}</w:p>`;
const BESIDE = 1;
const INSIDE = 4;
const recorder = nodeIndexTestRecorder();

function parse(body: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
    {
      name: '/word/document.xml',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    }
  );
  if (!result.ok) throw new Error(result.reason);
  // An editor has read the document before the first key.
  findNode(result.part, result.part.root.id);
  return result.part;
}

const paragraphs = (part: OoxmlPart) => storyParagraphs(bodyStoryRoot(part)!);
const packageOf = (part: OoxmlPart) =>
  ({ parts: new Map([[part.name, part]]) }) as unknown as OoxmlPackage;

function apply(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.part;
}
const type = (part: OoxmlPart, paragraphId: string, offset: number) =>
  apply(part, { op: 'insertText', paragraphId, offset, text: 'x' });

/** The same tree with a body that counts reads of its children. The index moves to it. */
function counted(part: OoxmlPart, count: () => void): OoxmlPart {
  const { root } = part;
  const children = root.children.map((child) => {
    if (child.kind !== 'body') return child;
    const blocks = new Proxy(child.children, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) count();
        return Reflect.get(target, key, receiver);
      },
    });
    return { ...child, children: blocks } as OoxmlNode;
  });
  const copy = { ...root, children } as OoxmlElement;
  carryIndexToRebuiltRoot(root, copy);
  return { ...part, root: copy };
}

type Question = (before: OoxmlPart, after: OoxmlPart, paragraph: OoxmlNode) => boolean;
const controlsChanged: Question = (before, after, paragraph) =>
  controlsChangedIn(packageOf(before), after, paragraph);

/** Ask a question once, and count its block reads and the node indexes that it builds. */
function measure(before: OoxmlPart, after: OoxmlPart, paragraphId: string, question: Question) {
  let reads = 0;
  const old = counted(before, () => (reads += 1));
  const next = counted(after, () => (reads += 1));
  const paragraph = findNode(next, paragraphId)!;
  // In an editor, only the new tree has an index.
  partIndexes.delete(old.root);
  recorder.reset();
  reads = 0;
  const changed = question(old, next, paragraph);
  return { changed, reads, builds: recorder.completeBuilds, indexed: partIndexes.has(old.root) };
}

/** Whether a control changed. `lookups` is the most node indexes that the answer may build. */
function ask(before: OoxmlPart, after: OoxmlPart, paragraphId: string, lookups: 0 | 1 = 0) {
  const { changed, reads, builds, indexed } = measure(before, after, paragraphId, controlsChanged);
  expect(builds, 'node indexes for binding.changedControls').toBeLessThanOrEqual(lookups);
  if (!lookups) expect(indexed, 'an index of the previous tree').toBe(false);
  return { changed, reads };
}

describe('controlsChangedIn', () => {
  // The limits below are upper limits, so check that the counters see a lookup by id.
  test('the counters see a lookup that indexes the previous tree', () => {
    const size = 64;
    const before = parse(LINE.repeat(size));
    const { id } = paragraphs(before)[1]!;
    const lookup: Question = (old, _, paragraph) => findNode(old, paragraph.id) !== null;
    const seen = measure(before, type(before, id, BESIDE), id, lookup);
    expect(seen).toMatchObject({ changed: true, builds: 1, indexed: true });
    expect(seen.reads).toBeGreaterThanOrEqual(size);
  });

  for (const size of [8, 1024])
    for (const [place, at] of [
      ['first', 0],
      ['middle', size / 2],
      ['last', size - 1],
    ] as const)
      test(`reads one block of each tree for the ${place} of ${size} paragraphs`, () => {
        const before = parse(LINE.repeat(size));
        const id = paragraphs(before)[at]!.id;
        const inside = type(before, id, INSIDE);
        const first = ask(before, inside, id);
        expect(first.changed).toBe(true);
        expect(first.reads).toBeLessThanOrEqual(2);
        // The second key has the same cost as the first.
        const beside = type(inside, id, BESIDE);
        const second = ask(inside, beside, id);
        expect(second.changed).toBe(false);
        expect(second.reads).toBeLessThanOrEqual(2);
      });

  test('reads about twice the blocks inserted before the paragraph', () => {
    const size = 1024;
    let before = parse(LINE.repeat(size));
    const ids = paragraphs(before).map((node) => node.id);
    for (let split = 1; split <= 4; split += 1) {
      before = apply(before, { op: 'splitParagraph', paragraphId: ids[0]!, offset: 1 });
      const after = type(before, ids[600]!, BESIDE);
      const { changed, reads } = ask(before, after, ids[600]!);
      expect(changed).toBe(false);
      expect(reads).toBeLessThanOrEqual(2 * split + 2);
      before = after;
    }
  });

  test('reads each block at most once for a paragraph whose id names no position', () => {
    const size = 64;
    const start = parse(LINE.repeat(size));
    const ids = paragraphs(start).map((node) => node.id);
    const split = apply(start, { op: 'splitParagraph', paragraphId: ids[40]!, offset: 1 });
    // The tail of the split holds the control and takes a new id.
    const tail = paragraphs(split)[41]!.id;
    expect(ids).not.toContain(tail);
    const after = type(split, tail, 0);
    const { changed, reads } = ask(split, after, tail);
    expect(changed).toBe(false);
    // The search order can change. It reads the siblings once, and then one earlier block.
    expect(reads).toBeLessThanOrEqual(paragraphs(after).length + 2);
    expect(ask(after, type(after, tail, INSIDE - 1), tail).changed).toBe(true);
  });

  test('follows a paragraph in a cell and in a block control', () => {
    const cell = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${LINE}</w:tc></w:tr></w:tbl>`;
    const before = parse(LINE + cell + sdt(LINE));
    for (const { id } of paragraphs(before).slice(1)) {
      expect(ask(before, type(before, id, INSIDE), id).changed).toBe(true);
      const again = parse(LINE + cell + sdt(LINE));
      expect(ask(again, type(again, id, BESIDE), id).changed).toBe(false);
    }
  });

  test('a paragraph with no control needs no earlier paragraph', () => {
    const before = parse(`<w:p>${run('Plain')}</w:p>`.repeat(8));
    const id = paragraphs(before)[7]!.id;
    expect(ask(before, type(before, id, 1), id)).toEqual({ changed: false, reads: 0 });
  });

  /** The part with its body blocks replaced. Only the new tree has an index. */
  function rebuilt(part: OoxmlPart, edit: (blocks: OoxmlNode[]) => OoxmlNode[]): OoxmlPart {
    const children = part.root.children.map((child) =>
      child.kind === 'body'
        ? ({ ...child, children: edit([...child.children]) } as OoxmlNode)
        : child
    );
    const next = { ...part, root: { ...part.root, children } as OoxmlElement };
    partIndexes.delete(part.root);
    findNode(next, next.root.id);
    return next;
  }

  test('looks up a paragraph that is not at its earlier place', () => {
    const before = parse(LINE.repeat(4));
    const [, second, third] = paragraphs(before);
    const swap = ([a, b, c, ...rest]: OoxmlNode[]) => [a!, c!, b!, ...rest];
    const drop = ([, ...rest]: OoxmlNode[]) => rest;
    for (const [move, id] of [
      [swap, second!.id],
      [drop, third!.id],
    ] as const)
      for (const [offset, changed] of [
        [BESIDE, false],
        [INSIDE, true],
      ] as const) {
        const start = parse(LINE.repeat(4));
        const typed = type(start, id, offset);
        const after = rebuilt(typed, move);
        expect(ask(start, after, id, 1).changed).toBe(changed);
      }
    const renamed = rebuilt(before, ([a, b, ...rest]) => [
      a!,
      { ...b!, id: '/word/document.xml#new:9' } as OoxmlNode,
      ...rest,
    ]);
    expect(ask(before, renamed, '/word/document.xml#new:9', 1).changed).toBe(true);
  });

  // A vertical cell merge moves nodes to an earlier branch, and the index then drops its mark
  // that ids are unique. The answer must stay exact, or each later key reads the whole queue.
  for (const size of [8, 1024])
    test(`answers exactly for ${size} paragraphs after the index drops its mark`, () => {
      const start = parse(LINE.repeat(size));
      const { id } = paragraphs(start)[size / 2]!;
      const marked = (part: OoxmlPart) => {
        findNode(part, id);
        partIndexes.get(part.root)!.uniqueIds = false;
        return part;
      };
      const beside = marked(type(start, id, BESIDE));
      expect(ask(start, beside, id, 1).changed).toBe(false);
      const inside = marked(type(beside, id, INSIDE));
      expect(ask(beside, inside, id, 1).changed).toBe(true);
    });

  test('a repeated id never hides a changed control', () => {
    const start = parse(LINE.repeat(4));
    const { id } = paragraphs(start)[1]!;
    for (const twin of [0, 3])
      for (const old of [false, true]) {
        const repeat = (part: OoxmlPart) =>
          rebuilt(part, (blocks) =>
            blocks.map((block, at) => (at === twin ? ({ ...block, id } as OoxmlNode) : block))
          );
        const part = parse(LINE.repeat(4));
        const before = old ? repeat(part) : part;
        const paragraph = paragraphs(part)[1]!;
        const edited = type(parse(LINE.repeat(4)), id, INSIDE);
        const changed = paragraphs(edited)[1]!;
        const after = rebuilt(before, (blocks) =>
          blocks.map((block, at) =>
            at === 1 ? changed : at === twin ? ({ ...block, id } as OoxmlNode) : block
          )
        );
        expect(cachedUniqueNode(after.root, id)).toBeUndefined();
        // A paragraph that the caller passes does not make the id certain.
        for (const known of [undefined, paragraph])
          expect(controlsChangedIn(packageOf(before), after, changed, known)).toBe(true);
      }
  });

  test('a control replaced by a new one with the same id is a change', () => {
    const before = parse(LINE.repeat(4));
    const { id } = paragraphs(before)[1]!;
    const after = rebuilt(before, (blocks) =>
      blocks.map((block) =>
        block.id === id && block.kind !== 'textValue'
          ? ({
              ...block,
              children: block.children.map((child) =>
                child.kind === 'contentControl' ? { ...child } : child
              ),
            } as OoxmlNode)
          : block
      )
    );
    expect(ask(before, after, id).changed).toBe(true);
  });
});
