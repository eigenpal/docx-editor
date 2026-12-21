// A body paragraph that a large opening has not laid out yet.
//
// A progressive opening lays out a prefix of w:body (CT_Body, ECMA-376 Part 1 §17.2.2) first.
// A jump can put the caret in a w:p (CT_P, §17.3.1.22) after that prefix, and edits there are
// valid. Selection repair that checks only the laid-out order then treats the paragraph as
// gone. This lookup answers from the store instead, with indexed reads and a bounded walk.
import { findNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import { MAX_STORY_SDT_NESTING } from '../store/package/story-blocks.ts';
import { paragraphModelTextOf } from '../store/store/paragraph-model-text.ts';
import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { bodyBlockIndexOf, bodyBlocksOf } from './resolver-glyph-font-families.ts';
import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import { MAX_TABLE_NESTING } from '../layout/semantic-table.ts';
import { paragraphIndexIn } from '../layout/document-order.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { UnplacedParagraphs } from './surface-remote-caret.ts';
import { clampedToDocument, type UnplacedParagraphLength } from './surface-selection-ops.ts';

// Each block control adds two wrappers. Each nested table adds w:tbl,
// w:tr, and w:tc (CT_Tbl, CT_Row, CT_Tc, §§17.4.37, 17.4.78, 17.4.65).
const MAX_BODY_DEPTH = MAX_STORY_SDT_NESTING * 2 + MAX_TABLE_NESTING * 3 + 1;

/**
 * The model text of the w:p with id `paragraphId` in the body story of `part`, or null when the
 * part has no such paragraph or the paragraph is in another story, as a text box
 * (w:txbxContent, CT_TxbxContent, §20.4.2.38) inside a w:r (CT_R, §17.3.2.25). Indexed
 * lookups only, never a scan of the body.
 */
export function bodyParagraphText(part: OoxmlPart, paragraphId: string): string | null {
  const node = findNode(part, paragraphId);
  if (node?.kind !== 'paragraph') return null;
  let id = paragraphId;
  for (let depth = 0; depth < MAX_BODY_DEPTH; depth++) {
    const parent = parentNodeOf(part, id);
    if (!parent || parent.kind === 'run') return null;
    if (parent.kind === 'body') return paragraphModelTextOf(node);
    id = parent.id;
  }
  return null;
}

/**
 * The body paragraphs beside one in document order, as a store read them before a change.
 * Each walk goes outward and stops at the first paragraph that `keep` accepts, so its cost
 * is the number of paragraphs it passes, such as the paragraphs a peer removed.
 */
export interface BodyParagraphWalk {
  previous(keep: (paragraphId: string) => boolean): string | null;
  next(keep: (paragraphId: string) => boolean): string | null;
}

/** The w:p ids in `node`, in document order. A paragraph's runs hold other stories only. */
function paragraphsIn(node: OoxmlElement, out: string[], depth: number): string[] {
  if (node.kind === 'paragraph') out.push(node.id);
  else if (depth < MAX_BODY_DEPTH) {
    for (const child of node.children) {
      if (child.kind !== 'textValue') paragraphsIn(child, out, depth + 1);
    }
  }
  return out;
}

/**
 * The walks from the w:p `paragraphId` over the body of `part`: body blocks, the paragraphs
 * in the cells of a w:tbl (CT_Tbl, §17.4.37) and in a w:tc (CT_Tc, §17.4.65), in the order
 * the layout reads them. Nothing is read until a walk runs. A walk reads the block index that
 * the progressive opening keeps per body, and the paragraphs of a block only when it reaches
 * that block. Null when the paragraph is not in the body story.
 */
export function bodyParagraphWalk(part: OoxmlPart, paragraphId: string): BodyParagraphWalk | null {
  return bodyParagraphText(part, paragraphId) === null ? null : walkFrom(part, paragraphId);
}

/** The walks of {@link bodyParagraphWalk}, for a paragraph the caller found in the body. */
function walkFrom(part: OoxmlPart, paragraphId: string): BodyParagraphWalk {
  let start: { readonly at: number; readonly inBlock: readonly string[] } | null = null;
  const body = { part: () => part };
  const startOf = () => {
    if (start) return start;
    // The body block that holds the paragraph: the paragraph itself, or a table around it.
    let at = bodyBlockIndexOf(body, { id: paragraphId });
    for (let id = paragraphId, depth = 0; at < 0 && depth < MAX_BODY_DEPTH; depth++) {
      const parent = parentNodeOf(part, id);
      if (!parent || parent.kind === 'body') break;
      id = parent.id;
      at = bodyBlockIndexOf(body, { id });
    }
    const block = at < 0 ? null : bodyBlocksOf(body)[at]!;
    return (start = { at, inBlock: block ? paragraphsIn(block, [], 0) : [] });
  };
  const walk = (step: 1 | -1, keep: (paragraphId: string) => boolean): string | null => {
    const { at, inBlock } = startOf();
    if (at < 0) return null;
    for (let i = inBlock.indexOf(paragraphId) + step; i >= 0 && i < inBlock.length; i += step) {
      if (keep(inBlock[i]!)) return inBlock[i]!;
    }
    const blocks = bodyBlocksOf(body);
    for (let index = at + step; index >= 0 && index < blocks.length; index += step) {
      const found = paragraphsIn(blocks[index]!, [], 0);
      if (step < 0) found.reverse();
      const kept = found.find(keep);
      if (kept !== undefined) return kept;
    }
    return null;
  };
  return { previous: (keep) => walk(-1, keep), next: (keep) => walk(1, keep) };
}

/**
 * The surface's reads of body paragraphs after the laid-out prefix of an opening. Each read
 * answers null when no opening is pending, so an opened document keeps its usual path.
 */
export function createUnplacedParagraphs(
  session: Pick<TreeDocxSessionView, 'part'>,
  /** A progressive opening is pending and the body is the story being edited. */
  active: () => boolean,
  /** The laid-out paragraph order of the story being edited. */
  order: () => readonly string[],
  layout: () => SemanticLayout
) {
  // The body as the last commit left it: a remote commit reads its caret's neighbours there.
  let priorBody: OoxmlPart | null = session.part();
  // A pending carry can outlive the next commit. Keep its old body for lazy
  // neighbour reads, while textOf always reads the current revision.
  const remote = (prior: OoxmlPart | null): UnplacedParagraphs => ({
    textOf: (id) => bodyParagraphText(session.part(), id),
    before: (id) => {
      if (!prior) return null;
      const text = bodyParagraphText(prior, id);
      if (text === null) return null;
      // A join check reads the paragraph before as it was, with one indexed lookup.
      return {
        text,
        textBefore: (other) => bodyParagraphText(prior, other),
        ...walkFrom(prior, id),
      };
    },
  });
  const length: UnplacedParagraphLength = (id) =>
    active() ? (bodyParagraphText(session.part(), id)?.length ?? null) : null;
  return {
    /** The text length of such a paragraph, for history restore and the story clamp. */
    length,
    /** The reads of the remote caret carry. */
    remote: (): UnplacedParagraphs | null => (active() ? remote(priorBody) : null),
    /** Keep the previous body only while the opening needs it. */
    rememberBody(opening: boolean): void {
      priorBody = opening ? session.part() : null;
    },
    /**
     * A last guard: a caret outside the laid-out prefix that names no paragraph of the store
     * goes to the story clamp, as after any other edit, never to a removed paragraph. The
     * remote carry already moves a caret off a removed paragraph to a paragraph that is left.
     */
    placed(next: SemanticSelection): SemanticSelection {
      if (!active()) return next;
      const laidOut = order();
      const known = (id: string) => paragraphIndexIn(laidOut, id) >= 0 || length(id) !== null;
      if (
        laidOut.length === 0 ||
        (known(next.anchor.paragraphId) &&
          (next.head.paragraphId === next.anchor.paragraphId || known(next.head.paragraphId)))
      )
        return next;
      return clampedToDocument(layout(), laidOut, next, length);
    },
  };
}
