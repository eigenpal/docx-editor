// Preview the range a replacement would delete, without publishing any edits.
import { isCanonicalPrimitiveCaptureActive } from '../package/canonical-primitive-capture.ts';
import { cachedUniqueNode, parentNodeOf, replaceChildren } from '../package/ooxml-edit.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyBookmarkPairRemovals, bookmarkPairRunEnd } from './tree-op-bookmarks.ts';
import { isParagraphMarkRevision } from './tree-op-nodes.ts';
import { applyTreeOp, validateTreeOp, type TreeDocOp } from './tree-ops.ts';

const preview = { deferValidation: true } as const;

function emptyParagraph(node: OoxmlNode | null | undefined): node is OoxmlParagraphNode {
  if (node?.kind !== 'paragraph') return false;
  const [props] = node.children;
  if (!props) return true;
  return (
    node.children.length === 1 &&
    props.kind === 'paragraphProperties' &&
    props.children.every(
      (child) =>
        child.namespaceUri === WML_NAMESPACE_URI &&
        ((child.localName === 'pStyle' && child.children.length === 0) ||
          (child.localName === 'rPr' &&
            child.children.every(
              (prop) =>
                prop.kind !== 'textValue' &&
                !isParagraphMarkRevision(prop) &&
                prop.children.length === 0
            )))
    )
  );
}

// Wiping a long selection leaves consecutive empty w:p (CT_P, §17.3.1.22).
// A w:pPr (CT_PPr, §17.3.1.26) with only w:pStyle (CT_String, §17.3.1.27)
// and plain mark formatting in w:rPr (CT_ParaRPr, §17.3.1.29) contributes
// nothing to the survivor. Exclude controls, tracked marks and sections.
// Validate each join. The first paragraph and every following candidate stay
// unchanged, so the preview can remove all those siblings with one rebuild.
function emptyJoins(part: OoxmlPart, ops: readonly TreeDocOp[], start: number) {
  const op = ops[start]!;
  if (op.op !== 'joinParagraphs' || ops[start + 1]?.op !== 'joinParagraphs') return null;
  const first = cachedUniqueNode(part.root, op.firstId);
  if (!emptyParagraph(first) || part.root.kind !== 'document') return null;
  const body = parentNodeOf(part, first.id);
  if (body?.kind !== 'body' || !part.root.children.includes(body)) return null;
  const index = body.children.indexOf(first);
  if (index < 0) return null;
  let end = start;
  while (end < ops.length) {
    const join = ops[end]!;
    if (join.op !== 'joinParagraphs' || join.firstId !== first.id) break;
    const second = body.children[index + 1 + end - start];
    if (!emptyParagraph(second) || second.id !== join.secondId || validateTreeOp(part, join)) break;
    end++;
  }
  if (end - start < 2) return null;
  const children = body.children.slice();
  children.splice(index + 1, end - start);
  const applied = replaceChildren(part, body.id, children, preview);
  return applied.ok ? { part: applied.part, end } : null;
}

// Enclosed w:bookmarkStart (CT_Bookmark, §17.13.6.2) and w:bookmarkEnd
// (CT_MarkupRange, §17.13.6.1) pairs leave in one rebuild when each pair
// has an independent w:id. A run that does not qualify applies op by op, and is
// not checked again.
function bookmarkPairs(part: OoxmlPart, ops: readonly TreeDocOp[], start: number) {
  const end = bookmarkPairRunEnd(ops, start);
  if (end - start < 2) return null;
  const run = ops.slice(start, end);
  const applied = applyBookmarkPairRemovals(part, run, (op) => validateTreeOp(part, op), preview);
  return { part: applied?.ok ? applied.part : null, end };
}

export function previewRangeDeletion(part: OoxmlPart, ops: readonly TreeDocOp[]) {
  const capture = isCanonicalPrimitiveCaptureActive();
  let checkedUntil = 0;
  for (let i = 0; i < ops.length;) {
    const batch = capture ? null : emptyJoins(part, ops, i);
    if (batch) {
      part = batch.part;
      i = batch.end;
      continue;
    }
    const pairs = capture || i < checkedUntil ? null : bookmarkPairs(part, ops, i);
    if (pairs?.part) {
      part = pairs.part;
      i = pairs.end;
      continue;
    }
    if (pairs) checkedUntil = pairs.end;
    const applied = applyTreeOp(part, ops[i++]!, preview);
    if (!applied.ok) return { part, refusal: applied.reason };
    part = applied.part;
  }
  return { part, refusal: null };
}
