// Select All followed by Backspace can remove many thousands of paragraphs.
// Keep the ordinary ops for command and peer checks. For a plain body,
// only the last paragraph needs an individual text edit.
import {
  isCanonicalPrimitiveCaptureActive,
  runWithoutJournalCapture,
} from '../package/canonical-primitive-capture.ts';
import { contentControlsIn } from '../package/content-control-nodes.ts';
import { readDocumentProtection } from '../package/document-protection.ts';
import { currentFieldResultsMode } from '../package/field-result-mode.ts';
import { cachedUniqueNode, findNode, parentNodeOf } from '../package/ooxml-edit.ts';
import { mintStates } from '../package/ooxml-index-storage.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlBodyNode,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
  type OoxmlTableNode,
} from '../package/ooxml-tree.ts';
import {
  BOOKMARK,
  DESCENDANT_ID,
  FIELD,
  paragraphContentFlags,
} from '../package/paragraph-content-flags.ts';
import { paragraphsRemovableWhole } from './range-paragraph-removal.ts';
import { createRecentRootCache } from './recent-root-cache.ts';
import { enclosedBookmarkDeletionsByIndex } from './tree-op-bookmarks.ts';
import { clearedRunChildren, TEXT_DEPS } from './tree-op-nodes.ts';
import { paragraphOffsetIndex, segmentsOf } from './tree-op-segments.ts';
import type { TreeDocOp, TreeOpResult } from './tree-op-types.ts';
import { applyTreeOp } from './tree-ops.ts';

interface Position {
  readonly paragraphId: string;
  readonly offset: number;
}
interface BodyRemoval {
  readonly ops: readonly TreeDocOp[];
  readonly end: Position;
  readonly collapseTo: Position;
  readonly first: OoxmlParagraphNode;
  readonly remaining: OoxmlPart;
  readonly deleted: readonly string[];
  readonly dirty: readonly string[];
}

// w:document (CT_Document, ECMA-376 Part 1 §17.2.3) has one w:body
// (CT_Body, §17.2.2). Keep its final w:sectPr (CT_SectPr, §17.6.17).
// The first and last blocks must be direct w:p elements (CT_P, §17.3.1.22).
function endpoints(part: OoxmlPart) {
  const root = part.root;
  if (root.kind !== 'document') return null;
  const body = root.children.find((node) => node.kind === 'body');
  if (!body) return null;
  const first = body.children[0];
  const end = body.children.at(-1);
  const section = end?.localName === 'sectPr' && end.namespaceUri === WML_NAMESPACE_URI;
  const at = body.children.length - (section ? 2 : 1);
  const last = body.children[at];
  if (at < 1 || first?.kind !== 'paragraph' || last?.kind !== 'paragraph') return null;
  return { body, first, last, at };
}

// While opening, the last line may have no layout yet. Only use the
// canonical offset for literal w:t (CT_Text, §17.3.3.31) without hidden
// runs (w:vanish, CT_OnOff, §17.3.2.41) or inline objects.
function plainEnd(last: OoxmlParagraphNode): number | null {
  if (paragraphContentFlags(last) !== 0 || !plainParagraph(last, false)) return null;
  for (const child of last.children) {
    if (child.kind === 'paragraphProperties') continue;
    if (child.kind !== 'run') return null;
    for (const item of child.children) {
      if (item.localName === 't') continue;
      if (
        item.kind !== 'runProperties' ||
        item.children.some((prop) => prop.localName === 'vanish')
      )
        return null;
    }
  }
  return paragraphOffsetIndex(last).length;
}

// A fully selected w:tbl (CT_Tbl, §17.4.37) leaves with every w:tr
// (CT_Row, §17.4.78) and w:tc (CT_Tc, §17.4.65). Only plain cells qualify.
// An omitted continuation still contributes its paragraph id to the effect.
function tableParagraphs(table: OoxmlTableNode, deleted: string[]): boolean {
  const before = deleted.length;
  for (const row of table.children) {
    if (row.kind === 'tableProperties' || row.kind === 'tableGrid') continue;
    if (row.kind !== 'tableRow') return false;
    for (const cell of row.children) {
      if (cell.localName === 'trPr' && cell.namespaceUri === WML_NAMESPACE_URI) continue;
      if (cell.kind !== 'tableCell') return false;
      for (const p of cell.children) {
        if (p.localName === 'tcPr' && p.namespaceUri === WML_NAMESPACE_URI) continue;
        if (p.kind !== 'paragraph' || paragraphContentFlags(p) !== 0) return false;
        if (!plainParagraph(p, false)) return false;
        deleted.push(p.id);
      }
    }
  }
  return deleted.length > before;
}

// Exclude notes, controls, drawings, revision wrappers, section boundaries,
// and any operation with side effects outside this part. The ordinary field
// check below also requires complete, editable w:fldChar (CT_FldChar,
// §17.16.18) sequences including w:instrText (CT_Text, §17.16.23).
function plainParagraph(p: OoxmlParagraphNode, allowFields: boolean): boolean {
  for (const child of p.children) {
    if (child.kind === 'paragraphProperties') {
      if (
        child.children.some((prop) => prop.localName === 'sectPr' || prop.localName === 'pPrChange')
      )
        return false;
    } else if (child.kind === 'run') {
      for (const item of child.children) {
        if (item.namespaceUri !== WML_NAMESPACE_URI) return false;
        switch (item.localName) {
          case 'rPr':
          case 't':
          case 'tab':
          case 'br':
          case 'cr':
          case 'softHyphen':
          case 'noBreakHyphen':
          case 'lastRenderedPageBreak':
            break;
          case 'fldChar':
          case 'instrText':
            if (!allowFields) return false;
            break;
          default:
            return false;
        }
      }
    } else if (child.kind !== 'bookmarkStart' && child.kind !== 'bookmarkEnd') return false;
  }
  return true;
}

const byMode = {
  editable: createRecentRootCache<BodyRemoval | null>(2),
  atomic: createRecentRootCache<BodyRemoval | null>(2),
};

function plan(
  part: OoxmlPart,
  edges: NonNullable<ReturnType<typeof endpoints>>
): BodyRemoval | null {
  const { body, first, last, at } = edges;
  if (cachedUniqueNode(part.root, first.id) !== first) return null;
  // Keep the lock and binding checks for every w:sdt (CT_SdtBlock,
  // ECMA-376 Part 1 §17.5.2.29), even inside a table property wrapper.
  if (contentControlsIn(part.root).length) return null;
  const length = plainEnd(last);
  if (length === null) return null;
  const blocks: TreeDocOp[] = [];
  const deleted: string[] = [];
  const positions = new Map<string, number>();
  const paragraphs: OoxmlElement[] = [];
  const markers = new Set<string>();
  const children: readonly OoxmlNode[] = body.children;
  for (let i = 0; i < at; i++) {
    const node = children[i]!;
    if (node.kind === 'bookmarkStart' || node.kind === 'bookmarkEnd') {
      markers.add(node.id);
      continue;
    }
    deleted.push(node.id);
    if (node.kind === 'table') {
      if (!tableParagraphs(node, deleted)) return null;
    } else if (node.kind === 'paragraph') {
      const flags = paragraphContentFlags(node);
      if (flags & ~(FIELD | BOOKMARK | DESCENDANT_ID) || !plainParagraph(node, true)) return null;
      positions.set(node.id, i);
      if (flags & (BOOKMARK | DESCENDANT_ID)) {
        const children = node.children.filter((child) => {
          if (child.kind !== 'bookmarkStart' && child.kind !== 'bookmarkEnd') return true;
          markers.add(child.id);
          return false;
        });
        paragraphs.push({ ...node, children });
      } else paragraphs.push(node);
    } else return null;
    blocks.push(Object.freeze({ op: 'deleteBlock', blockId: node.id }));
  }
  if (!paragraphsRemovableWhole(paragraphs)) return null;
  // Remove only complete, enclosed pairs. A w:bookmarkEnd (CT_MarkupRange,
  // §17.13.6.1) can follow a paragraph whose w:bookmarkStart (CT_Bookmark,
  // §17.13.6.2) is inside it. Check the same endpoint rule as a short range.
  const collapseTo = Object.freeze({ paragraphId: last.id, offset: 0 });
  const end = length ? Object.freeze({ paragraphId: last.id, offset: length }) : collapseTo;
  positions.set(last.id, at);
  const bookmarks = markers.size
    ? enclosedBookmarkDeletionsByIndex(part, { paragraphId: first.id, offset: 0 }, end, positions)
    : [];
  const dirty = new Set<string>();
  for (const op of bookmarks) {
    if (!op.pair) return null;
    for (const id of [op.pair.startNodeId, op.pair.endNodeId]) {
      if (!markers.delete(id)) return null;
      const parent = parentNodeOf(part, id);
      if (parent?.kind === 'paragraph') dirty.add(parent.id);
    }
    Object.freeze(op.pair);
    Object.freeze(op);
  }
  if (markers.size) return null;
  // The final w:p keeps its mark and w:pPr (CT_PPr, §17.3.1.26).
  return retainParagraph(part, edges, last, length, [...bookmarks, ...blocks], deleted, dirty, end);
}

function retainParagraph(
  part: OoxmlPart,
  { body, first, last, at }: NonNullable<ReturnType<typeof endpoints>>,
  paragraph: OoxmlParagraphNode,
  length: number,
  ops: TreeDocOp[],
  deleted: string[],
  dirty: Set<string>,
  end: Position
): BodyRemoval | null {
  const kept = Object.freeze({
    ...body,
    children: Object.freeze([paragraph, ...body.children.slice(at + 1)]),
  });
  let remaining = withBody(part, body, kept);
  if (length) {
    const clear = Object.freeze({
      op: 'deleteText',
      paragraphId: paragraph.id,
      start: 0,
      end: length,
    } as const);
    const result = runWithoutJournalCapture(() =>
      applyTreeOp(remaining, clear, { deferValidation: true })
    );
    if (!result.ok) return null;
    remaining = result.part;
    ops.push(clear);
    dirty.add(paragraph.id);
  }
  // Delete the last block after clearing the first. Its fallback caret is
  // then the start of the surviving paragraph, also for individual ops.
  if (paragraph.id !== last.id) ops.push(Object.freeze({ op: 'deleteBlock', blockId: last.id }));
  return {
    ops: Object.freeze(ops),
    first,
    end,
    collapseTo: Object.freeze({ paragraphId: paragraph.id, offset: 0 }),
    remaining,
    deleted,
    dirty: [...dirty],
  };
}

function withBody(part: OoxmlPart, body: OoxmlBodyNode, kept: OoxmlBodyNode): OoxmlPart {
  const children = Object.freeze(part.root.children.map((node) => (node === body ? kept : node)));
  const root = Object.freeze({ ...part.root, children }) as OoxmlElement;
  // A toolbar preview can index the retained paragraph before the edit commits.
  const mint = mintStates.get(part.root);
  if (mint) mintStates.set(root, mint);
  return Object.freeze({ ...part, root });
}

export function wholeBodyRemoval(
  part: OoxmlPart,
  selection?: { anchor: Position; head: Position }
): BodyRemoval | null {
  if (selection && selection.anchor.paragraphId === selection.head.paragraphId) return null;
  const edges = endpoints(part);
  if (!edges) return null;
  let end: Position | undefined;
  if (selection) {
    const forward = selection.anchor.paragraphId === edges.first.id;
    const start = forward ? selection.anchor : selection.head;
    end = forward ? selection.head : selection.anchor;
    if (
      start.paragraphId !== edges.first.id ||
      start.offset !== 0 ||
      end.paragraphId !== edges.last.id
    )
      return null;
  }
  const cache = byMode[currentFieldResultsMode()];
  let result = cache.get(part.root);
  if (result === undefined) {
    findNode(part, edges.first.id);
    result = plan(part, edges);
    cache.set(part.root, result);
  }
  if (end && end.offset !== result?.end.offset) return null;
  return result;
}

// A replacement joins into the FIRST w:p (CT_P, §17.3.1.22), keeping its
// w:pPr (CT_PPr, §17.3.1.26). Reuse the complete range proof. Delete the
// last paragraph only after every intervening table has left the body.
const replacements = new WeakMap<BodyRemoval, BodyRemoval>();
export function wholeBodyReplacement(
  part: OoxmlPart,
  selection: { anchor: Position; head: Position }
): BodyRemoval | null {
  const base = wholeBodyRemoval(part, selection);
  if (!base) return null;
  const cached = replacements.get(base);
  if (cached) return cached;
  const edges = endpoints(part)!;
  const { first, last } = edges;
  const children = first.children.filter(
    (child) => child.kind !== 'bookmarkStart' && child.kind !== 'bookmarkEnd'
  );
  const kept =
    children.length === first.children.length
      ? first
      : Object.freeze({ ...first, children: Object.freeze(children) });
  const length = plainEnd(kept);
  if (length === null) return null;
  const ops = base.ops.filter(
    (op) => op.op !== 'deleteText' && !(op.op === 'deleteBlock' && op.blockId === first.id)
  );
  const deleted = [...base.deleted.slice(1), last.id];
  const dirty = new Set(base.dirty);
  dirty.delete(last.id);
  const replacement = retainParagraph(part, edges, kept, length, ops, deleted, dirty, base.end);
  if (replacement) replacements.set(base, replacement);
  return replacement;
}

// A local transaction can apply this exact sequence of validated operations
// in one step. A collaboration journal must still see each primitive. Enforced
// w:documentProtection (CT_DocProtect, §17.15.1.29) uses all normal gates.
export function preparedBodyRemoval(
  part: OoxmlPart,
  settings: OoxmlPart | null | undefined,
  ops: readonly TreeDocOp[]
): TreeOpResult | null {
  const base = byMode[currentFieldResultsMode()].get(part.root);
  if (!base) return null;
  const interior = ops[0] && interiors.get(ops[0]);
  const middle =
    interior?.root === part.root && interior.mode === currentFieldResultsMode()
      ? interior
      : undefined;
  const known = [base, replacements.get(base), middle].find(
    (plan) => plan?.ops.length === ops.length && ops.every((op, i) => plan.ops[i] === op)
  );
  if (
    !known ||
    isCanonicalPrimitiveCaptureActive() ||
    readDocumentProtection(settings?.root).enforced
  )
    return null;
  const { remaining, collapseTo, dirty, deleted } = known;
  return {
    ok: true,
    part: remaining,
    effect: {
      dirty,
      deleted,
      created: [],
      dependencyKeys: TEXT_DEPS,
      impact: 'flow-structural',
      caret: collapseTo,
    },
  };
}

// A selection can leave text on a few pages at either end. Delete the
// untouched interiors of w:tbl (CT_Tbl, §17.4.37) and w:p (CT_P,
// §17.3.1.22) as blocks. Use ordinary editing for both edges and for
// paragraphs with fields or bookmarks that can survive a join.
interface Interior {
  readonly root: OoxmlElement;
  readonly mode: ReturnType<typeof currentFieldResultsMode>;
  readonly ops: readonly TreeDocOp[];
  readonly remaining: OoxmlPart;
  readonly deleted: readonly string[];
  readonly dirty: readonly string[];
  readonly collapseTo: Position;
}
const interiors = new WeakMap<TreeDocOp, Interior>();

/** Number of leading block deletions that leave both endpoints untouched. */
export function interiorOpCount(ops: readonly TreeDocOp[]): number {
  const first = ops[0];
  const plan = first?.op === 'deleteBlock' ? interiors.get(first) : undefined;
  return plan && plan.ops.every((op, i) => op === ops[i]) ? plan.ops.length : 0;
}

export function removeBodyInterior(
  part: OoxmlPart,
  from: Position,
  to: Position,
  visibleLength: (id: string) => number
) {
  const edges = endpoints(part);
  if (!edges || isCanonicalPrimitiveCaptureActive()) return null;
  const { body } = edges;
  const blocks: readonly OoxmlNode[] = body.children;
  const first = blocks.findIndex((child) => child.id === from.paragraphId);
  const last = blocks.findIndex((child) => child.id === to.paragraphId);
  if (
    first < 0 ||
    last <= first + 1 ||
    blocks[first]?.kind !== 'paragraph' ||
    blocks[last]?.kind !== 'paragraph'
  )
    return null;
  const whole = wholeBodyRemoval(part);
  if (!whole) return null;
  // A bookmark between blocks is a join boundary. Retain the first
  // paragraph after it, even when the selection empties that paragraph.
  const ops: TreeDocOp[] = [];
  const order: string[] = [];
  const children: (typeof body.children)[number][] = [];
  let keepNext = true;
  let nextParagraph: string | undefined;
  for (let i = 0; i < body.children.length; i++) {
    const node = body.children[i]!;
    const inside = i > first && i < last;
    if (node.kind === 'table') {
      // The short order below is only a direct paragraph order.
      if (!inside) return null;
    } else if (node.kind === 'paragraph') {
      const keep = !inside || keepNext || !clearsOnJoin(part, node, visibleLength);
      keepNext = i === first;
      if (keep) {
        order.push(node.id);
        children.push(node);
        nextParagraph ??= node.id;
        continue;
      }
    } else {
      keepNext = true;
      children.push(node);
      continue;
    }
    nextParagraph = undefined;
    ops.push(Object.freeze({ op: 'deleteBlock', blockId: node.id }));
  }
  if (!ops.length || !nextParagraph || order.length > 1024) return null;
  const kept = new Set(order);
  const deleted = whole.deleted.filter((id) => !kept.has(id));
  // Keep the original edge rule for two paragraphs with a selection
  // between them, even if the only intermediate block was a table.
  if (deleted.length < 4096 || order.indexOf(to.paragraphId) - order.indexOf(from.paragraphId) < 2)
    return null;
  const remaining = withBody(
    part,
    body,
    Object.freeze({ ...body, children: Object.freeze(children) })
  );
  const result: Interior = {
    root: part.root,
    mode: currentFieldResultsMode(),
    ops: Object.freeze(ops),
    deleted,
    remaining,
    dirty: [],
    collapseTo: { paragraphId: nextParagraph, offset: 0 },
  };
  interiors.set(ops[0]!, result);
  return { ops: result.ops, remaining, order };
}

function clearsOnJoin(
  part: OoxmlPart,
  p: OoxmlParagraphNode,
  visibleLength: (id: string) => number
) {
  if (p.children.every((node) => node.kind === 'paragraphProperties')) return true;
  if (paragraphContentFlags(p) !== 0) return false;
  const end = visibleLength(p.id);
  // Only fold a normal full deleteText whose surviving children are
  // w:pPr (CT_PPr, §17.3.1.26). A join drops only those properties.
  return end > 0 && clearedRunChildren(part, p, segmentsOf(p), end) !== null;
}
