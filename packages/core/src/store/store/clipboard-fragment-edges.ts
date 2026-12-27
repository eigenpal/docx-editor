// The edges of a copied range: the first and last paragraphs, and the trim that leaves out what
// the range does not cover. Split out of `clipboard-fragment-extract.ts`.

import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import {
  cachedUniqueNode,
  carryIndexToHistoryRoot,
  findNode,
  nodeIndexSteps,
  parentNodeOf,
} from '../package/ooxml-edit.ts';
import { textishLength } from './clipboard-fragment-balance.ts';
import { commentsCutBy } from './clipboard-fragment-comments.ts';
import type { FragmentCoverage } from './clipboard-fragment-extract.ts';
import { completeClipboardSteps, walkNodesSteps } from './clipboard-fragment-walk.ts';
import { applyTreeOp } from './tree-op-apply.ts';
import { removeControlNode } from './tree-op-content-controls.ts';
import { wholeProtectedControlsIn } from './tree-op-inline-control-spans.ts';
import { paragraphLength } from './tree-op-segments.ts';
import type { TreeDocOp } from './tree-op-types.ts';

/**
 * The first `w:p` (CT_P, ECMA-376 Part 1 §17.3.1.22) with each of `ids`, in document order, or
 * null where there is none. A part with a unique-id index answers without a walk. Any other part
 * is walked once for all the ids.
 */
function* paragraphsByIdSteps(
  root: OoxmlElement,
  ids: readonly string[]
): Generator<void, readonly (OoxmlElement | null)[]> {
  const cached = ids.map((id) => cachedUniqueNode(root, id));
  if (!cached.includes(undefined))
    return cached.map((node) => (node?.kind === 'paragraph' ? node : null));
  const found = new Map<string, OoxmlElement>();
  const wanted = new Set(ids);
  yield* walkNodesSteps([root], (node) => {
    if (node.kind !== 'paragraph' || !wanted.delete(node.id)) return;
    found.set(node.id, node);
    if (wanted.size === 0) return 'stop';
  });
  return ids.map((id) => found.get(id) ?? null);
}

/** Build the id index of `root` in short steps when it has none. The trim needs one. */
function* indexSteps(root: OoxmlElement): Generator<void, void> {
  const step = nodeIndexSteps(root);
  while (!step(() => true)) yield;
}

/**
 * Trim `[start, end)` off an edge paragraph of the working copy, or null when the store refuses.
 *
 * A whole inline control (`w:sdt`, ECMA-376 Part 1, 17.5.2.31) in the range whose characters
 * are protected goes as a node, and the text between such controls goes as text. Protected means
 * `w:lock` (Part 1, 17.5.2.23; `ST_Lock`, Part 1, 17.18.49) set to `contentLocked` or
 * `sdtContentLocked`, or a `w:dataBinding` (Part 1, 17.5.2.6). Deleting the range as text alone
 * touched the protected characters, so the store refused the trim, and the copy wrote plain text
 * only. The working copy is private and never committed, so the removal does not ask the
 * control's locks: `sdtContentLocked` forbids deleting the control in the document, not leaving
 * it out of a copy. Ops run from the end of the range back, so no op shifts the offsets of the
 * ops after it.
 */
function trimEdge(
  part: OoxmlPart,
  paragraphId: string,
  start: number,
  end: number
): OoxmlPart | null {
  const paragraph = completeClipboardSteps(paragraphsByIdSteps(part.root, [paragraphId]))[0];
  if (!paragraph) return null;
  const controls = wholeProtectedControlsIn(paragraph as never, start, end).sort(
    (a, b) => b.start - a.start
  );
  let trimmed = part;
  const deleteText = (from: number, to: number): boolean => {
    if (from >= to) return true;
    const op: TreeDocOp = { op: 'deleteText', paragraphId, start: from, end: to };
    const applied = applyTreeOp(trimmed, op, { deferValidation: true });
    if (applied.ok) trimmed = applied.part;
    return applied.ok;
  };
  let cursor = end;
  for (const span of controls) {
    if (!deleteText(span.end, cursor)) return null;
    const control = findNode(trimmed, span.controlId);
    if (control?.kind !== 'contentControl') return null;
    const removed = removeControlNode(trimmed, control, false, { deferValidation: true });
    if (!removed.ok) return null;
    trimmed = removed.part;
    cursor = span.start;
  }
  return deleteText(start, cursor) ? trimmed : null;
}

// A partial w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) can contribute
// only if it holds a selected w:p (CT_P, §17.3.1.22). Use the existing
// unique-id index for short copies. Headless callers need no extra index.
function copyAncestors(part: OoxmlPart, ids: readonly string[]): Set<string> | undefined {
  if (ids.length > 256 || !cachedUniqueNode(part.root, ids[0]!)) return;
  const ancestors = new Set<string>();
  for (const id of ids) {
    for (let node = parentNodeOf(part, id); node; node = parentNodeOf(part, node.id)) {
      if (ancestors.has(node.id)) break;
      ancestors.add(node.id);
    }
  }
  return ancestors;
}

export interface TrimmedRange {
  readonly ok: true;
  /** The source part, or a private copy whose edge paragraphs hold only the range. */
  readonly part: OoxmlPart;
  /** Text lengths of the edge paragraphs' inline controls before the trim, by control id. */
  readonly preTrimSdtLengths: ReadonlyMap<string, number>;
  /** The comments whose range reaches out of the copied range, before the trim closed it. */
  readonly cutComments: ReadonlySet<string>;
  /** Every element that holds a selected paragraph, when a short copy can tell. */
  readonly ancestors?: ReadonlySet<string>;
}

/** Find the edge paragraphs of `coverage` and trim them, yielding inside each search. */
export function* trimRangeEdgesSteps(
  sourcePart: OoxmlPart,
  coverage: FragmentCoverage
): Generator<
  void,
  TrimmedRange | { readonly ok: false; readonly reason: 'empty-range' | 'trim-refused' }
> {
  const { paragraphIds, startOffset, endOffset } = coverage;
  const firstId = paragraphIds[0]!;
  const lastId = paragraphIds[paragraphIds.length - 1]!;
  const { root } = sourcePart;
  // A cut start always trims, and the trim reads the index. Build it before the search, which
  // then needs no walk of its own.
  if (startOffset > 0) yield* indexSteps(root);
  const [first, last] = yield* paragraphsByIdSteps(root, [firstId, lastId]);
  if (!first || !last) return { ok: false, reason: 'empty-range' };

  // Pre-trim inline-SDT lengths on the edge paragraphs, for the shrink/empty rule.
  const preTrimSdtLengths = new Map<string, number>();
  for (const paragraph of new Set<OoxmlNode>([first, last])) {
    if (paragraph.kind === 'textValue') continue;
    for (const child of paragraph.children)
      if (child.kind === 'contentControl') preTrimSdtLengths.set(child.id, textishLength(child));
  }

  // Trim the edges through the ordinary op machinery, so runs split, wrappers divide and
  // atoms hold exactly as they do for every other range gesture.
  // `deferValidation`: the trimmed part is only serialized into the fragment zip, and the
  // paste side re-validates through `readOoxmlPackage` + `validateInsertFragment` + commit.
  // A full-part revalidation per trim made every copy O(document), the copy floor for a
  // small drag in a large doc.
  const lastLength = paragraphLength(last as never);
  if (startOffset > 0 || endOffset < lastLength) yield* indexSteps(root);
  const cutComments = commentsCutBy(first, startOffset, last, endOffset);
  // From here to the return there is no yield: the trim borrows the source's id index, and an
  // edit between steps must find it in its place.
  const ancestors = copyAncestors(sourcePart, paragraphIds);
  let part = sourcePart;
  try {
    if (endOffset < lastLength) {
      const trimmed = trimEdge(part, lastId, endOffset, lastLength);
      if (!trimmed) return { ok: false, reason: 'trim-refused' };
      part = trimmed;
    }
    if (startOffset > 0) {
      const trimmed = trimEdge(part, firstId, 0, startOffset);
      if (!trimmed) return { ok: false, reason: 'trim-refused' };
      part = trimmed;
    }
  } finally {
    // The preview borrows the id index. Return it before cut or the next keystroke.
    if (part !== sourcePart) carryIndexToHistoryRoot(part.root, sourcePart.root);
  }
  return { ok: true, part, preTrimSdtLengths, cutComments, ...(ancestors ? { ancestors } : {}) };
}
