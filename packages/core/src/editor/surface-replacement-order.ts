// Text that replaces a range goes into the run of the first replaced character.
//
// A replacement is a deletion and an insertion. When the deletion comes first, the insertion
// sits at a run boundary, and the store gives the new text the run on its LEFT. That run can
// have a character style (`w:rStyle`, ECMA-376 Part 1 §17.3.2.29), run shading (`w:shd`,
// §17.3.2.32), or a language (`w:lang`, §17.3.2.20) that a run property write cannot copy.
//
// When the insertion comes first, with `bias: 'right'`, the new text goes into the run that
// holds the first replaced character, with all of its `w:rPr` (§17.3.2.28). The deletion then
// removes the replaced range after the new text. The automation lane replaces text in the
// same order (`automation/text-edit-ledger.ts`).
//
// The order changes only where the first replaced character's run is a plain, painted run.
// At the start of a content control or a tracked change, the deletion stays first: right
// bias would put the new text inside that container, for example in another author's
// `w:ins` (§17.13.5.18). At the start of a hyperlink (`w:hyperlink`, `CT_Hyperlink`,
// §17.16.22) that holds the whole replaced range, the insertion comes first, so the new
// text stays in the link, as it does in suggesting mode. A hidden run (`w:vanish`,
// §17.3.2.41) that the view does not paint also keeps the deletion first, so the new text
// does not become hidden text.

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import { promptInsertionLanding } from './content-control-prompt-landing.ts';
import { partOfNodeId } from './surface-scope.ts';
import { interiorOpCount } from '../store/store/whole-body-removal.ts';
import type { OoxmlParagraphNode, OoxmlPart, TreeDocOp } from '@docx-editor.dev/core/store';
import { findNode } from '../store/package/ooxml-edit.ts';
import {
  isParagraph,
  paragraphOffsetIndex,
  segmentAncestryNodeId,
} from '../store/store/tree-op-segments.ts';
import { inlineContainersOf, isShowingPlaceholder } from '../store/store/tree-op-nodes.ts';
import { inComplexField } from '../store/store/cross-paragraph-field.ts';
import { bookmarkMarkerWithin } from '../store/store/tree-op-bookmark-edits.ts';
import { promptsIn } from './surface-prompt-deletion.ts';
import { isStruckControl } from '../store/store/struck-control-owner.ts';
import { strikesWholeControl } from '../store/store/tree-op-control-strike.ts';
import {
  contentControlPropertiesOf,
  resolveContentControlLock,
} from '../store/package/content-control-nodes.ts';
import { paragraphLinesFor } from '../layout/paragraph-lines.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';

/** Whether the layout paints the character at `offset` of the paragraph: the `painted` test. */
export function paintsOffset(layout: SemanticLayout, paragraphId: string, offset: number): boolean {
  return paragraphLinesFor(layout, paragraphId).some(({ line }) =>
    line.spans.some(
      (span) =>
        span.range.paragraphId === paragraphId &&
        span.range.start <= offset &&
        offset < span.range.end
    )
  );
}

/**
 * The ops of a replacement, with the insertion first. The replacement is a deletion that
 * starts at the insertion point, maybe more ops that do not edit text in that paragraph (a
 * deletion across paragraphs joins the later paragraphs into it), and then the insertion.
 * Returns `ops` unchanged when `keepOrder` is set, when they do not have that shape, or when
 * the insert could land outside the first replaced character's run. The ops are not applied
 * ahead: on a large document each apply costs a whole-part rebuild per keystroke.
 *
 * Callers set `keepOrder` in suggesting mode, where the replacement lands after the struck
 * text, and in a protected text form field, whose fill rules own the edit. `painted` tells
 * whether the view paints the character at an offset.
 */
export function insertBeforeReplacedText(
  part: OoxmlPart,
  ops: readonly TreeDocOp[],
  keepOrder: boolean,
  painted: (paragraphId: string, offset: number) => boolean = () => true
): readonly TreeDocOp[] {
  if (keepOrder || ops.length < 2) return ops;
  const remove = ops[0]!;
  const insert = ops[ops.length - 1]!;
  const between = ops.slice(1, -1);
  if (
    remove.op !== 'deleteText' ||
    insert.op !== 'insertText' ||
    remove.revision ||
    remove.textFormFieldId !== undefined ||
    remove.continuesBefore ||
    remove.continuesAfter ||
    insert.revision ||
    insert.textFormFieldId !== undefined ||
    insert.inside !== undefined ||
    insert.bias !== undefined ||
    insert.paragraphId !== remove.paragraphId ||
    insert.offset !== remove.start ||
    remove.end <= remove.start ||
    insert.text.length === 0 ||
    // Only ops that do not address text in the paragraph by offset may come between.
    between.some((op) => 'paragraphId' in op && op.paragraphId === remove.paragraphId)
  )
    return ops;
  if (!painted(remove.paragraphId, remove.start)) return ops;
  if (insertLandsElsewhere(part, remove.paragraphId, remove.start, remove.end)) return ops;
  // A bookmark edge (`w:bookmarkStart`/`w:bookmarkEnd`, §17.13.6.2, §17.13.6.1) inside the
  // range: the deletion first moves it to the range start, ahead of the new text, so text
  // typed over a bookmark's end stays outside the bookmark.
  if (bookmarkMarkerWithin(part, remove.paragraphId, remove.start, remove.end)) return ops;
  const shift = insert.text.length;
  return [
    { ...insert, bias: 'right' },
    { ...remove, start: remove.start + shift, end: remove.end + shift },
    ...between,
  ];
}

/**
 * Whether a right-bias insert at `offset` could land anywhere but in the run of the character
 * at `offset`, or join a container the replaced text does not own. Then the deletion stays
 * first. That is so in these cases:
 *
 * - The character is an atom outside a run, or it is in a complex field result.
 * - Placeholder text holds the character or ends at `offset`.
 * - The character is struck (`w:del`, §17.13.5.14, or `w:moveFrom`): the store moves an
 *   insert past the deletion.
 * - An inline container that holds the character begins at `offset`, unless it is a
 *   hyperlink that holds the whole range up to `end`.
 */
function insertLandsElsewhere(
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  end: number
): boolean {
  const paragraph = findNode(part, paragraphId);
  if (!isParagraph(paragraph)) return true;
  const index = paragraphOffsetIndex(paragraph);
  const first = index.segments.find((segment) => segment.start <= offset && offset < segment.end);
  if (!first || !first.runId || first.removeNodeIds) return true;
  // Text typed into or at the end of placeholder text replaces the whole placeholder
  // (`w:showingPlcHdr`, §17.5.2.39), so the shifted deletion would miss.
  if (promptsIn(part, paragraphId).some((prompt) => prompt.start <= offset && offset <= prompt.end))
    return true;
  // A complex field result (`w:fldChar`, §17.16.18): a replacement of the whole field must
  // not leave the new text inside the result it removes.
  if (inComplexField(part, paragraph, first.runId)) return true;
  return inlineContainersOf(paragraph, segmentAncestryNodeId(first)).some((container) => {
    if (container.kind === 'revisionDelete' || container.kind === 'revisionMoveFrom') return true;
    const span = index.spanOf(container);
    if (span?.start !== offset) return false;
    return container.kind !== 'hyperlink' || span.end < end;
  });
}

/**
 * Suggesting mode: the insertion of a replacement, told which side of the replaced text's
 * container to join. The deletion comes first and keeps its order.
 *
 * Text that replaces a range lands in the hyperlink (`w:hyperlink`, `CT_Hyperlink`,
 * §17.16.22) or inline content control (`w:sdt`, `CT_SdtRun`, §17.5.2.31) that holds the
 * whole range. Another author's text stays struck, and the store already puts the new text
 * after it, in that container. The author's own pending insertion (`w:ins`, §17.13.5.18) is
 * taken back instead, so no struck text is left. The insertion then sits at the container's
 * edge, where the default rule puts it outside. So, for the innermost container:
 *
 * - A range that starts after the container's start joins the text before it
 *   (`bias: 'preceding'`). Struck text before the offset makes the store ignore that bias.
 * - A range at the container's start that ends before its end joins the text after it
 *   (`bias: 'right'`).
 * - A range that fills a content control names the control (`inside`), unless a tracked
 *   deletion strikes the control whole.
 * - A range that fills a hyperlink with the author's own insertion takes the link away, so
 *   the next container out decides. Otherwise the store follows the struck text into the link.
 *
 * Placeholder text (`w:showingPlcHdr`, §17.5.2.39) keeps its own replace rule.
 */
export function anchorReplacementInContainer(
  part: OoxmlPart,
  ops: readonly TreeDocOp[],
  author: string
): readonly TreeDocOp[] {
  const remove = ops[0];
  const insert = ops[ops.length - 1];
  if (
    ops.length < 2 ||
    remove?.op !== 'deleteText' ||
    insert?.op !== 'insertText' ||
    remove.textFormFieldId !== undefined ||
    remove.continuesBefore ||
    remove.continuesAfter ||
    insert.textFormFieldId !== undefined ||
    insert.inside !== undefined ||
    insert.bias !== undefined ||
    insert.paragraphId !== remove.paragraphId ||
    remove.end <= remove.start
  )
    return ops;
  const paragraph = findNode(part, remove.paragraphId);
  if (!isParagraph(paragraph)) return ops;
  const index = paragraphOffsetIndex(paragraph);
  const first = index.segments.find(
    (segment) => segment.start <= remove.start && remove.start < segment.end
  );
  if (!first) return ops;
  const containers = inlineContainersOf(paragraph, segmentAncestryNodeId(first));
  if (containers.some((node) => node.kind === 'contentControl' && isShowingPlaceholder(node)))
    return ops;
  for (const holder of containers) {
    if (holder.kind !== 'hyperlink' && holder.kind !== 'contentControl') continue;
    const span = index.spanOf(holder);
    if (!span || span.end < remove.end) continue;
    if (remove.start > span.start) return withInsert(ops, { ...insert, bias: 'preceding' });
    if (remove.end < span.end) return withInsert(ops, { ...insert, bias: 'right' });
    if (holder.kind === 'contentControl') {
      // A control that a tracked deletion strikes whole takes no text: the store refuses to
      // name it, and the plain insertion lands beside the deletion (`isStruckControl`). That
      // holds for a control struck whole before this edit, and for one this deletion strikes
      // whole, such as a `contentLocked` control (`strikesWholeControl`).
      const locks = containers
        .slice(containers.indexOf(holder))
        .filter((node) => node.kind === 'contentControl')
        .map((node) => contentControlPropertiesOf(node).lock);
      if (
        isStruckControl(part, holder.id) ||
        strikesWholeControl(span, remove, resolveContentControlLock(locks), holder)
      )
        return ops;
      return withInsert(ops, { ...insert, inside: holder.id });
    }
    if (!ownInsertionOnly(paragraph, remove.start, remove.end, author)) return ops;
  }
  return ops;
}

function withInsert(ops: readonly TreeDocOp[], insert: TreeDocOp): readonly TreeDocOp[] {
  return [...ops.slice(0, -1), insert];
}

/** Whether every character of `[start, end)` is in a `w:ins` by `author`, so a deletion takes it back. */
function ownInsertionOnly(
  paragraph: OoxmlParagraphNode,
  start: number,
  end: number,
  author: string
): boolean {
  return paragraphOffsetIndex(paragraph)
    .segments.filter((segment) => segment.start < end && start < segment.end)
    .every((segment) =>
      inlineContainersOf(paragraph, segmentAncestryNodeId(segment)).some(
        (node) =>
          node.kind === 'revisionInsert' &&
          node.attributes.some(
            (attribute) => attribute.localName === 'author' && attribute.value === author
          )
      )
    );
}

/**
 * The ops of a typed or composed replacement in one paragraph. Suggesting mode (an `author`
 * outside a text form field) anchors the insertion in the replaced text's container
 * ({@link anchorReplacementInContainer}). Otherwise the insertion may come first
 * ({@link insertBeforeReplacedText}).
 */
export function replacementOps(
  part: OoxmlPart,
  ops: readonly TreeDocOp[],
  author: string | undefined,
  inTextForm: boolean,
  painted: (paragraphId: string, offset: number) => boolean
): readonly TreeDocOp[] {
  // Whole blocks between the endpoints do not change the first
  // replaced w:r (CT_R, §17.3.2.25). Preserve its formatting exactly.
  const count = interiorOpCount(ops);
  if (count && !author && ops[count]?.op === 'deleteText') {
    const edges = insertBeforeReplacedText(part, ops.slice(count), inTextForm, painted);
    return [...ops.slice(0, count), ...edges];
  }
  if (ops.length < 2 || ops[0]?.op !== 'deleteText') return ops;
  if (author !== undefined && !inTextForm) return anchorReplacementInContainer(part, ops, author);
  return insertBeforeReplacedText(part, ops, inTextForm, painted);
}

/** Share the current story and review mode between typing and composition. */
export function createReplacementOrder(host: {
  session: TreeDocxSessionView;
  editingLayout(): SemanticLayout;
  trackedAuthorOrNone(): string | undefined;
  inTextForm(): boolean;
  storeRangeTexts(): ReadonlyMap<string, string> | null;
}) {
  const { session, trackedAuthorOrNone } = host;
  /** A replacement's ops, ordered or anchored in its container (`surface-replacement-order.ts`). */
  function orderReplacement(paragraphId: string, ops: readonly TreeDocOp[]): readonly TreeDocOp[] {
    const part = partOfNodeId(session, paragraphId) ?? session.part();
    const painted = (id: string, at: number) => {
      // A replacement over an unplaced w:r (CT_R, ECMA-376 Part 1 §17.3.2.25)
      // inherits its w:rPr (CT_RPr, §17.3.2.28). Only text that the range
      // already proved visible can stand in for the missing spans.
      const text = host.storeRangeTexts()?.get(id);
      return text === undefined
        ? paintsOffset(host.editingLayout(), id, at)
        : at >= 0 && at < text.length;
    };
    return replacementOps(part, ops, trackedAuthorOrNone(), host.inTextForm(), painted);
  }

  /** Where typed or composed text leaves the caret; a tracked insertion keeps the prompt. */
  function typedLanding(paragraphId: string, offset: number, length: number, inside?: string) {
    const part = partOfNodeId(session, paragraphId) ?? session.part();
    const tracked = !!trackedAuthorOrNone();
    return promptInsertionLanding(part, paragraphId, offset, length, tracked, inside);
  }

  return { orderReplacement, typedLanding };
}
