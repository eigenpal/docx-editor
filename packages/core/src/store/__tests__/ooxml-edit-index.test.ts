// The node index survives edits exactly (incremental patch differential).
//
// Edit primitives keep a per-tree node/parent index and PATCH it across a rebuild instead
// of re-walking the document. The patch is only worth having if it is indistinguishable
// from a fresh walk — a stale entry surfaces as a caret landing in a paragraph that no
// longer exists, arbitrarily far from the edit that corrupted it. So this drives long
// randomized op sequences through the real op layer and, after every single op, compares
// the index-backed reads against a hand-walk of the tree.

import {
  indexRetainedBlocks,
  nodeAtParsedPath,
  partIndexes,
} from '../package/ooxml-index-storage.ts';
import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode, type OoxmlPart } from '../package/ooxml-tree.ts';
import {
  carryIndexToRebuiltRoot,
  carryIndexToHistoryRoot,
  collectNodeIds,
  createNodeIdAllocator,
  findNode,
  nodeIndexSteps,
  nodeIndexTestRecorder,
  parentNodeOf,
} from '../package/ooxml-edit.ts';
import { TreeDocumentStore } from '../store/tree-store.ts';
import { applyTreeOp, paragraphTextOf, type TreeDocOp } from '../store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** With `formatted`, every paragraph and run carries property leaves the index reads through. */
function load(paragraphs: readonly string[], formatted = false): OoxmlPart {
  const pPr = formatted ? '<w:pPr><w:jc w:val="left"/><w:spacing w:after="0"/></w:pPr>' : '';
  const rPr = formatted ? '<w:rPr><w:b/><w:sz w:val="20"/></w:rPr>' : '';
  const body = paragraphs
    .map((text) => `<w:p>${pPr}<w:r>${rPr}<w:t>${text}</w:t></w:r></w:p>`)
    .join('');
  const xml = `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`;
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(`read failed: ${result.reason}`);
  return result.part;
}

/** The same tree under a root no reader built, so its first lookup walks the whole part. */
const unread = (part: OoxmlPart): OoxmlPart => ({ ...part, root: { ...part.root } });

/** Ground truth, computed the slow way every time: a full walk of the actual tree. */
function walk(part: OoxmlPart): { nodes: Map<string, OoxmlNode>; parents: Map<string, OoxmlNode> } {
  const nodes = new Map<string, OoxmlNode>();
  const parents = new Map<string, OoxmlNode>();
  const visit = (node: OoxmlNode, parent: OoxmlNode | null): void => {
    if (!nodes.has(node.id)) {
      nodes.set(node.id, node);
      if (parent) parents.set(node.id, parent);
    }
    if (node.kind === 'textValue') return;
    for (const child of node.children) visit(child, node);
  };
  visit(part.root, null);
  return { nodes, parents };
}

function expectIndexMatchesTree(part: OoxmlPart, context: string): void {
  const truth = walk(part);
  // Membership: the index must hold exactly the ids the tree holds.
  const indexed = collectNodeIds(part);
  expect([...indexed].sort()).toEqual([...truth.nodes.keys()].sort());
  // Identity and parentage: every id resolves to the very object the tree holds.
  for (const [id, node] of truth.nodes) {
    if (findNode(part, id) !== node) {
      throw new Error(`${context}: findNode(${id}) returned a stale object`);
    }
    const parent = truth.parents.get(id) ?? null;
    const viaIndex = parentNodeOf(part, id);
    if ((viaIndex ?? null) !== (parent && parent.kind !== 'textValue' ? parent : null)) {
      throw new Error(`${context}: parentNodeOf(${id}) disagrees with the tree`);
    }
    // A path read can miss a moved or minted node. It must never return a different one.
    const atPath = nodeAtParsedPath(part.root, id);
    if (atPath !== undefined && atPath !== node) {
      throw new Error(`${context}: nodeAtParsedPath(${id}) returned a different object`);
    }
  }
}

/** Deterministic PRNG, so a failure names a reproducible seed. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function paragraphIdsOf(part: OoxmlPart): string[] {
  const body = (part.root.children as readonly OoxmlNode[]).find(
    (child) => child.kind !== 'textValue' && child.localName === 'body'
  );
  if (!body || body.kind === 'textValue') return [];
  return body.children.filter((child) => child.kind === 'paragraph').map((child) => child.id);
}

/** A random op that is VALID for the current tree, so the sequence keeps running. */
function randomOp(part: OoxmlPart, random: () => number): TreeDocOp | null {
  const ids = paragraphIdsOf(part);
  if (ids.length === 0) return null;
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const paragraphId = pick(ids);
  const length = (paragraphTextOf(part, paragraphId) ?? '').length;
  const offset = Math.floor(random() * (length + 1));
  const roll = random();
  if (roll < 0.3) {
    return { op: 'insertText', paragraphId, offset, text: `x${Math.floor(random() * 10)}` };
  }
  if (roll < 0.45) {
    if (length === 0) return null;
    const start = Math.floor(random() * length);
    return {
      op: 'deleteText',
      paragraphId,
      start,
      end: Math.min(length, start + 1 + Math.floor(random() * 3)),
    };
  }
  if (roll < 0.55) return { op: 'splitParagraph', paragraphId, offset };
  if (roll < 0.6) {
    if (length < 3) return null;
    const first = 1 + Math.floor(random() * (length - 2));
    const second = first + 1 + Math.floor(random() * (length - first - 1));
    return { op: 'splitParagraphMany', paragraphId, offsets: [first, second] };
  }
  if (roll < 0.7) {
    const index = ids.indexOf(paragraphId);
    const second = ids[index + 1];
    if (!second) return null;
    return { op: 'joinParagraphs', firstId: paragraphId, secondId: second };
  }
  if (roll < 0.8) return { op: 'insertTab', paragraphId, offset };
  if (roll < 0.85) return { op: 'insertHardBreak', paragraphId, offset };
  if (roll < 0.95) {
    if (length < 2) return null;
    return {
      op: 'setRunProperties',
      paragraphId,
      start: 0,
      end: 1 + Math.floor(random() * (length - 1)),
      properties: random() < 0.5 ? [{ localName: 'b' }] : [],
    };
  }
  return {
    op: 'setParagraphProperties',
    paragraphId,
    properties: random() < 0.5 ? [{ localName: 'jc', attributes: { val: 'center' } }] : [],
  };
}

describe('the patched node index is indistinguishable from a fresh walk', () => {
  for (const [seed, formatted, walked, blocks] of [
    [1, false, true, 4],
    [42, false, true, 4],
    [7, true, true, 4],
    [20260730, false, false, 4],
    [99, true, false, 4],
    [3, false, false, 60],
    [11, true, false, 60],
  ] as const) {
    const index = walked ? 'walked index' : 'reader index';
    test(`400 random ops, seed ${seed}${formatted ? ', property leaves' : ''}, ${index}, ${blocks} blocks`, () => {
      const random = mulberry32(seed);
      const texts = ['alpha bravo charlie', 'delta echo', 'foxtrot golf hotel india', ''];
      const read = load(
        Array.from({ length: blocks }, (_, at) => texts[at % texts.length]!),
        formatted
      );
      let part = walked ? unread(read) : read;
      expect(findNode(part, part.root.id)).toBe(part.root);
      expect(partIndexes.get(part.root)?.sparse === true).toBe(!walked);
      // Prime the index through the public reads, so every later op patches rather than
      // rebuilding — the case under test.
      expectIndexMatchesTree(part, 'initial');
      let applied = 0;
      for (let step = 0; step < 400; step += 1) {
        const op = randomOp(part, random);
        if (!op) continue;
        const result = applyTreeOp(part, op, { deferValidation: true });
        if (!result.ok) continue;
        part = result.part;
        applied += 1;
        // Every id is unique, and the index must know it: the fast edit paths depend on it.
        expect(partIndexes.get(part.root)?.uniqueIds).toBe(true);
        // Reading every node keeps every node, so a wide part also runs edits between reads.
        if (blocks === 4 || step % 7 === 0)
          expectIndexMatchesTree(part, `seed ${seed} step ${step} op ${op.op}`);
      }
      expectIndexMatchesTree(part, `seed ${seed} end`);
      // The sequence must have actually exercised the patch, not skipped everything.
      expect(applied).toBeGreaterThan(200);
    });
  }
});

test('preview and restored roots never reuse reserved node IDs', () => {
  const original = load(['Draft']);
  const mintOriginal = createNodeIdAllocator(original);
  const reserved = mintOriginal();
  const result = applyTreeOp(original, {
    op: 'splitParagraph',
    paragraphId: paragraphIdsOf(original)[0]!,
    offset: 5,
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const mintPreview = createNodeIdAllocator(result.part);
  const preview = mintPreview();
  // Rebuilding the old root index must retain reservations from the preview.
  const mintRestored = createNodeIdAllocator(original);
  const restored = mintRestored();
  const lateOriginal = mintOriginal();
  expect(new Set([reserved, preview, restored, lateOriginal]).size).toBe(4);
  expect(collectNodeIds(result.part).has(restored)).toBe(false);
  expect(collectNodeIds(result.part).has(lateOriginal)).toBe(false);
});

test('external root rebuilds retain allocations after a preview steals the index', () => {
  const original = load(['Draft']);
  const allocate = createNodeIdAllocator(original);
  const reserved = allocate();
  const preview = applyTreeOp(original, {
    op: 'splitParagraph',
    paragraphId: paragraphIdsOf(original)[0]!,
    offset: 2,
  });
  expect(preview.ok).toBe(true);
  if (!preview.ok) return;
  const previewId = createNodeIdAllocator(preview.part)();
  const rebuilt = { ...original, root: { ...original.root } };
  carryIndexToRebuiltRoot(original.root, rebuilt.root);
  const next = createNodeIdAllocator(rebuilt)();
  expect(new Set([reserved, previewId, next]).size).toBe(3);
  expect(collectNodeIds(preview.part).has(next)).toBe(false);
});

test('redo of a document replacement rebuilds only the small index and preserves reserved ids', () => {
  const full = load(Array.from({ length: 1_600 }, (_, i) => `Block ${i}`));
  const short = unread(load(['Replacement']));
  const tailId = paragraphIdsOf(full).at(-1)!;
  const before = createNodeIdAllocator(full)();
  carryIndexToRebuiltRoot(full.root, short.root);
  const after = createNodeIdAllocator(short)();
  carryIndexToHistoryRoot(short.root, full.root);
  expectIndexMatchesTree(full, 'undo replacement');
  const undo = createNodeIdAllocator(full)();

  const recorder = nodeIndexTestRecorder();
  recorder.reset();
  carryIndexToHistoryRoot(full.root, short.root);
  expect(findNode(short, tailId)).toBeNull();
  expectIndexMatchesTree(short, 'redo replacement');
  expect(recorder.completeVisits).toBe(walk(short).nodes.size);
  const redo = createNodeIdAllocator(short)();
  expect(new Set([before, after, undo, redo]).size).toBe(4);
  expectIndexMatchesTree(full, 'detached original');
});

test('a short list of blocks can still have a large subtree to restore', () => {
  const prior = load(
    Array.from({ length: 60 }, (_, i) => `Block ${i}`),
    true
  );
  const expanded = load(Array.from({ length: 1_600 }, (_, i) => `Block ${i}`));
  expect(findNode(prior, prior.root.id)).toBe(prior.root);
  carryIndexToRebuiltRoot(prior.root, expanded.root);
  const recorder = nodeIndexTestRecorder();
  recorder.reset();
  carryIndexToHistoryRoot(expanded.root, prior.root);
  expectIndexMatchesTree(prior, 'undo expansion');
  expect(recorder.completeVisits).toBe(0);
});

test('history reuses node indexes while restoring exact nodes and parents', () => {
  const store = new TreeDocumentStore(
    load(Array.from({ length: 256 }, (_, i) => `Paragraph ${i}`))
  );
  const random = mulberry32(73);
  const roots: OoxmlPart[] = [store.part];
  for (let step = 0; step < 60; step += 1) {
    const op = randomOp(store.part, random);
    if (!op) continue;
    const result = store.transact((transaction) => transaction.apply(op));
    if (result.ok && result.change) roots.push(store.part);
  }
  expect(roots.length).toBeGreaterThan(30);
  expectIndexMatchesTree(store.part, 'before undo');
  const recorder = nodeIndexTestRecorder();
  recorder.reset();
  for (let index = roots.length - 2; index >= 0; index -= 1) {
    expect(store.undo()).not.toBeNull();
    expect(store.part).toBe(roots[index]!);
    expectIndexMatchesTree(store.part, `undo ${index}`);
  }
  for (let index = 1; index < roots.length; index += 1) {
    expect(store.redo()).not.toBeNull();
    expect(store.part).toBe(roots[index]!);
    expectIndexMatchesTree(store.part, `redo ${index}`);
  }
  expect(recorder.completeBuilds).toBe(0);
  expect(recorder.completeVisits).toBe(0);
});

test('a package paste and its undo move lookup storage with the story', () => {
  const store = new TreeDocumentStore(load(['Text', 'More']));
  const before = store.part;
  const paragraphId = paragraphIdsOf(before)[0]!;
  expect(
    store.transact((tx) =>
      tx.apply({
        op: 'insertText',
        paragraphId,
        offset: 2,
        text: 'X',
      })
    ).ok
  ).toBe(true);
  const after = store.part;
  expectIndexMatchesTree(after, 'paste');
  const recorder = nodeIndexTestRecorder();
  recorder.reset();
  store.replacePart(before);
  expectIndexMatchesTree(before, 'package undo');
  store.replacePart(after);
  expectIndexMatchesTree(after, 'package redo');
  expect(recorder.completeBuilds).toBe(0);
});

test('undo branches preserve allocator reservations and detached snapshot reads', () => {
  const store = new TreeDocumentStore(load(['Draft', 'Tail']));
  const original = store.part;
  const reserved = createNodeIdAllocator(original)();
  const paragraphId = paragraphIdsOf(original)[0]!;
  expect(
    store.transact((transaction) =>
      transaction.apply({
        op: 'splitParagraph',
        paragraphId,
        offset: 2,
      })
    ).ok
  ).toBe(true);
  const split = store.part;
  const splitReservation = createNodeIdAllocator(split)();
  store.undo();
  const undoReservation = createNodeIdAllocator(store.part)();
  expectIndexMatchesTree(split, 'detached split');
  expectIndexMatchesTree(original, 'restored original');
  expect(
    store.transact((transaction) =>
      transaction.apply({
        op: 'splitParagraph',
        paragraphId,
        offset: 1,
      })
    ).ok
  ).toBe(true);
  const branchReservation = createNodeIdAllocator(store.part)();
  expect(new Set([reserved, splitReservation, undoReservation, branchReservation]).size).toBe(4);
  expect(store.canRedo).toBe(false);
  expectIndexMatchesTree(store.part, 'new branch');
  expectIndexMatchesTree(split, 'detached split after branching');
  expectIndexMatchesTree(original, 'original after branching');
});

test('history does not transfer indexes between independently parsed roots', () => {
  const first = load(['First']);
  const second = load(['Second']);
  expect(first.root.id).toBe(second.root.id);
  const firstMint = createNodeIdAllocator(first);
  const secondMint = createNodeIdAllocator(second);
  firstMint();
  for (let index = 0; index < 20; index += 1) secondMint();
  carryIndexToHistoryRoot(first.root, second.root);
  const recorder = nodeIndexTestRecorder();
  recorder.reset();
  expectIndexMatchesTree(first, 'independent first');
  expectIndexMatchesTree(second, 'independent second');
  expect(recorder.completeBuilds).toBe(0);
  expect(createNodeIdAllocator(second)()).toBe(`${second.name}#new:20`);
  expect(createNodeIdAllocator(first)()).toBe(`${first.name}#new:1`);
});

describe('node index built in steps', () => {
  test('equals the index one walk builds, in the same order', () => {
    const texts = Array.from({ length: 2_000 }, (_, index) => `p${index}`);
    const stepped = unread(load(texts));
    const step = nodeIndexSteps(stepped.root);
    let steps = 0;
    while (!step(() => true)) steps += 1;
    // Stopping at every check builds a thousand nodes per step, so the build took many steps.
    expect(steps).toBeGreaterThan(1);
    const truth = walk(stepped);
    expect([...collectNodeIds(stepped)]).toEqual([...truth.nodes.keys()]);
    for (const [id, node] of truth.nodes) {
      expect(findNode(stepped, id)).toBe(node);
      expect(parentNodeOf(stepped, id)).toBe(truth.parents.get(id) ?? null);
    }
  });

  test('a read in between builds the index at once and ends the steps', () => {
    const part = unread(load(Array.from({ length: 2_000 }, (_, index) => `p${index}`)));
    const step = nodeIndexSteps(part.root);
    expect(step(() => true)).toBe(false);
    const recorder = nodeIndexTestRecorder();
    recorder.reset();
    const paragraph = walk(part).nodes.values().next().value!;
    expect(findNode(part, paragraph.id)).toBe(paragraph);
    expect(recorder.completeBuilds).toBe(1);
    expect(step(() => true)).toBe(true);
    expect(recorder.completeBuilds).toBe(1);
  });
});

describe('the index of a part straight from the reader', () => {
  const recorder = nodeIndexTestRecorder();

  test('reads nodes, parents, and absent ids without a walk', () => {
    const part = load(
      Array.from({ length: 500 }, (_, at) => `p${at}`),
      true
    );
    recorder.reset();
    expect(nodeIndexSteps(part.root)(() => true)).toBe(true);
    const last = paragraphIdsOf(part).at(-1)!;
    expect(findNode(part, last)?.id).toBe(last);
    expect(parentNodeOf(part, last)?.kind).toBe('body');
    expect(partIndexes.get(part.root)!.nodes.size).toBeLessThan(10);
    for (const id of [`${last}.99`, `${part.root.id}.0.500`, `${part.name}#new:0`, 'x', ''])
      expect(findNode(part, id)).toBeNull();
    expect(recorder.completeVisits).toBe(0);
    expect(partIndexes.get(part.root)!.readNodes).toBe(walk(part).nodes.size);
    expectIndexMatchesTree(part, 'reader index');
  });

  test('finds properties the reader put in schema order', () => {
    // CT_PPrBase (ECMA-376 Part 1 §17.3.1.26) puts w:spacing before w:jc.
    const part = load(['First', 'Second'], true);
    recorder.reset();
    expectIndexMatchesTree(part, 'reordered properties');
    expect(recorder.completeBuilds).toBe(0);
  });

  test('walks a part when a repair added a node its id does not place', () => {
    // A w:body (CT_Body, §17.2.2) that ends with a table gets a last paragraph.
    const xml =
      `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr/><w:tblGrid/><w:tr><w:tc>` +
      `<w:p/></w:tc></w:tr></w:tbl></w:body></w:document>`;
    const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
    if (!read.ok) throw new Error(read.reason);
    recorder.reset();
    expectIndexMatchesTree(read.part, 'repaired body');
    expect(recorder.completeBuilds).toBe(1);
  });

  test('an edit near the start of a long body keeps later lookups exact and cheap', () => {
    let part = load(Array.from({ length: 2_000 }, (_, at) => `p${at}`));
    const ids = paragraphIdsOf(part);
    recorder.reset();
    for (const op of [
      { op: 'splitParagraph', paragraphId: ids[0]!, offset: 1 },
      { op: 'joinParagraphs', firstId: ids[1]!, secondId: ids[2]! },
    ] as const) {
      const result = applyTreeOp(part, op, { deferValidation: true });
      if (!result.ok) throw new Error('Expected an edit');
      part = result.part;
    }
    expect(findNode(part, ids[2]!)).toBeNull();
    for (const id of ids.slice(3)) expect(findNode(part, id)?.id).toBe(id);
    expect(recorder.completeVisits).toBe(0);
    expectIndexMatchesTree(part, 'after edits');
  });
});

test('the retained body index follows edits without restoring any discarded descendant', () => {
  const part = load(['First', 'Discard', 'Many', 'Selected', 'Blocks', 'Six', 'End'], true);
  const old = part.root.children.find((n) => n.kind === 'body');
  if (old?.kind !== 'body') throw new Error('Missing body');
  const removed = old.children.slice(1, 5);
  const body = { ...old, children: [old.children[0]!, ...old.children.slice(5)] };
  const root = {
    ...part.root,
    children: part.root.children.map((n) => (n === old ? body : n)),
  } as typeof part.root;
  expectIndexMatchesTree(part, 'before');
  indexRetainedBlocks(part.root, root, body);
  expect(partIndexes.get(root)?.sparse).toBe(true);
  let current = { ...part, root };
  const random = mulberry32(57);
  const gone = [...walk(part).nodes.keys()].filter((id) =>
    removed.some((p) => id === p.id || id.startsWith(p.id + '.'))
  );
  for (let i = 0; i < 120; i++) {
    const op = randomOp(current, random);
    if (!op) continue;
    const applied = applyTreeOp(current, op, { deferValidation: true });
    if (!applied.ok) continue;
    current = applied.part;
    expectIndexMatchesTree(current, `retained step ${i} ${op.op}`);
    for (const id of gone) expect(findNode(current, id)).toBeNull();
  }
  expectIndexMatchesTree(part, 'unchanged source');
});

test('the retained index checks moved and newly allocated ids against their surviving parent', () => {
  let part = load(['First', 'Second', 'Third', 'Last'], true);
  // One split survives. The second split and its new runs are discarded.
  for (const i of [1, 0]) {
    const split = applyTreeOp(part, {
      op: 'splitParagraph',
      paragraphId: paragraphIdsOf(part)[i]!,
      offset: 2,
    });
    if (!split.ok) throw new Error('Expected split');
    part = split.part;
  }
  expectIndexMatchesTree(part, 'two splits');
  const old = part.root.children.find((n) => n.kind === 'body');
  if (old?.kind !== 'body') throw new Error('Missing body');
  const body = { ...old, children: [...old.children.slice(0, 2), ...old.children.slice(4)] };
  const root = {
    ...part.root,
    children: part.root.children.map((n) => (n === old ? body : n)),
  } as typeof part.root;
  expect(partIndexes.get(part.root)!.parents.size).toBeGreaterThan(0);
  indexRetainedBlocks(part.root, root, body);
  expect(partIndexes.get(root)?.sparse).toBe(true);
  const retained = { ...part, root };
  const truth = walk(retained);
  for (const id of walk(part).nodes.keys()) {
    if (!truth.nodes.has(id)) {
      expect(findNode(retained, id)).toBeNull();
      expect(parentNodeOf(retained, id)).toBeNull();
      expect(partIndexes.get(root)?.parents.has(id)).toBe(false);
    }
  }
  expectIndexMatchesTree(retained, 'retained split');
  expectIndexMatchesTree(part, 'both original splits');
});

test('a parsed path resolves the nodes of an unindexed part and never a wrong one', () => {
  // The reader puts properties in schema order, so a property can leave its parsed place.
  const formatted = load(['First'], true);
  let missed = 0;
  for (const [id, node] of walk(formatted).nodes) {
    const found = nodeAtParsedPath(formatted.root, id);
    if (found === undefined) missed += 1;
    else expect(found).toBe(node);
  }
  expect(missed).toBeGreaterThan(0);

  const part = load(['First', 'Second', 'Third']);
  const before = nodeIndexTestRecorder().completeBuilds;
  const { nodes } = walk(part);
  for (const [id, node] of nodes) expect(nodeAtParsedPath(part.root, id)).toBe(node);
  const root = part.root.id;
  for (const id of [
    '',
    '#0',
    `${root}.`,
    `${root}.9`,
    `${root}.-1`,
    `${root}.00`,
    `${root}.0.length`,
    `${root}0`,
    `${root}.0.constructor`,
    `${[...nodes.keys()].at(-1)!}.0`,
    '/word/other.xml#0.0',
    'lid:generated:1',
  ])
    expect({ id, node: nodeAtParsedPath(part.root, id) }).toEqual({ id, node: undefined });

  // A removed paragraph moves the ones after it. Their old places hold other nodes.
  const body = part.root.children.find((node) => node.kind === 'body');
  if (body?.kind !== 'body') throw new Error('Missing body');
  const [first, second, third] = body.children;
  const moved = {
    ...part.root,
    children: part.root.children.map((node) =>
      node === body ? { ...body, children: [first, third] } : node
    ),
  } as typeof part.root;
  expect(nodeAtParsedPath(moved, first!.id)).toBe(first!);
  expect(nodeAtParsedPath(moved, second!.id)).toBeUndefined();
  expect(nodeAtParsedPath(moved, third!.id)).toBeUndefined();
  expect(nodeIndexTestRecorder().completeBuilds).toBe(before);
  expect(findNode({ ...part, root: moved }, third!.id)).toBe(third!);
});
