// A deletion across paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) records which old text it
// deleted and which it joined. A collaboration edit then merges the text elements (w:t,
// CT_Text, §17.3.3.31) of each run (w:r, CT_R, §17.3.2.25) in the same transaction. That
// package write keeps the text of each paragraph, so the record stays. A package write that
// changes a paragraph's text, or a paragraph the transaction did not edit, leaves no record.

import { describe, expect, test } from 'bun:test';
import {
  flushPendingCanonicalJournals,
  observeCanonicalPrimitiveJournal,
  splitCutsOfJournal,
} from '../../collaboration/primitive-journal.ts';
import { normalizeCollaborationTextPackage } from '../../collaboration/document-port.ts';
import type { CanonicalSplitCut } from '../package/canonical-primitive-journal.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlNode } from '../package/ooxml-tree.ts';
import { replaceNode, withPart } from '../package/index.ts';
import type { TreeDocOp } from '../store/tree-ops.ts';
import { changedParagraphs } from '../store/split-cut-package-edit.ts';
import {
  openStore,
  paragraphIds,
  plainDoc,
} from './canonical-primitive-journal-coverage-support.ts';

const BODY = { kind: 'body' } as const;

/** "Hello", "Wo" + "rld" in two text elements of one run, and "Last". */
const BODY_XML =
  '<w:p><w:r><w:t>Hello</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>Wo</w:t><w:t>rld</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>Last</w:t></w:r></w:p><w:sectPr/>';

/** "llo" and "W" deleted, then the paragraphs joined: "He" stays and "orld" joins it. */
const deleteAcross = ([first, second]: readonly string[]): TreeDocOp[] => [
  { op: 'deleteText', paragraphId: first!, start: 2, end: 5 },
  { op: 'deleteText', paragraphId: second!, start: 0, end: 1 },
  { op: 'joinParagraphs', firstId: first!, secondId: second! },
];

function cutsOf(
  edit: (pkg: OoxmlPackage, partName: string, ids: readonly string[]) => OoxmlPackage
): { ids: readonly string[]; cuts: readonly CanonicalSplitCut[] } {
  const store = openStore(plainDoc(BODY_XML));
  const ids = paragraphIds(store);
  const partName = store.bodyStore().part.name;
  const cuts: (readonly CanonicalSplitCut[])[] = [];
  const stop = observeCanonicalPrimitiveJournal(store, (journal) =>
    cuts.push(splitCutsOfJournal(journal))
  );
  const result = store.transact(BODY, (ctx) => {
    for (const op of deleteAcross(ids)) expect(ctx.apply(op)).toBe(true);
    ctx.applyPackage((pkg) => edit(pkg, partName, ids));
  });
  flushPendingCanonicalJournals(store);
  stop();
  expect(result.ok).toBe(true);
  expect(cuts).toHaveLength(1);
  return { ids, cuts: cuts[0]! };
}

/** Replace the text of the paragraph's first text value. */
function retext(pkg: OoxmlPackage, partName: string, paragraphId: string, value: string) {
  const part = pkg.parts.get(partName)!;
  let paragraph: OoxmlNode | null = null;
  const find = (node: OoxmlNode): void => {
    if (node.id === paragraphId) paragraph = node;
    if (!paragraph && node.kind !== 'textValue') node.children.forEach(find);
  };
  find(part.root);
  let done = false;
  const swap = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue') {
      if (done) return node;
      done = true;
      return { ...node, value };
    }
    return { ...node, children: node.children.map(swap) } as OoxmlNode;
  };
  const edited = replaceNode(part, paragraphId, swap(paragraph!), { deferValidation: true });
  if (!edited.ok) throw new Error('replace failed');
  return withPart(pkg, edited.part);
}

describe('split cuts across a package write', () => {
  test('merging the text elements of the joined run keeps the record', () => {
    const { ids, cuts } = cutsOf((pkg, partName, ids) => {
      const next = normalizeCollaborationTextPackage(pkg, partName, deleteAcross(ids));
      // The write changes the part: the joined run's two text elements become one.
      expect(next).not.toBe(pkg);
      return next;
    });
    expect(cuts).toEqual([
      expect.objectContaining({
        paragraphId: ids[0],
        nodeId: null,
        joined: [{ paragraphId: ids[1], nodeId: null, offset: 0 }],
        products: [],
      }),
    ]);
    expect(cuts[0]!.deleted.map((text) => [text.paragraphId, text.offset, text.length])).toEqual([
      [ids[0], 2, 3],
      [ids[1], 0, 1],
    ]);
  });

  test('a write that changes the joined paragraph text leaves no record', () => {
    const { cuts } = cutsOf((pkg, partName, ids) => retext(pkg, partName, ids[0]!, 'Ha'));
    expect(cuts).toEqual([]);
  });

  test('a write that changes a paragraph the transaction did not edit leaves no record', () => {
    // The text stays the same, but the tracker never read the paragraph's old text.
    const { cuts } = cutsOf((pkg, partName, ids) => retext(pkg, partName, ids[2]!, 'Last'));
    expect(cuts).toEqual([]);
  });
});

describe('changed paragraphs', () => {
  const store = () => openStore(plainDoc(BODY_XML));

  test('pairs each changed paragraph and skips unchanged ones', () => {
    const opened = store();
    const pkg = opened.currentPackage();
    const partName = opened.bodyStore().part.name;
    const [first, second, third] = paragraphIds(opened);
    const edited = retext(pkg, partName, second!, 'Xo');
    const changed = changedParagraphs(
      pkg.parts.get(partName)!.root,
      edited.parts.get(partName)!.root
    );
    expect(changed?.map((entry) => entry.id)).toEqual([second]);
    expect([first, third].every((id) => !changed?.some((entry) => entry.id === id))).toBe(true);
  });

  test('gives null when the write adds a block', () => {
    const opened = store();
    const pkg = opened.currentPackage();
    const part = pkg.parts.get(opened.bodyStore().part.name)!;
    const body = part.root.children.find((child) => child.kind !== 'textValue')!;
    if (body.kind === 'textValue') throw new Error('no body');
    const grown = { ...body, children: [body.children[0]!, ...body.children] } as OoxmlNode;
    const root = {
      ...part.root,
      children: part.root.children.map((child) => (child === body ? grown : child)),
    } as typeof part.root;
    expect(changedParagraphs(part.root, root)).toBeNull();
  });
});
