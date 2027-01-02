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
// The order changes only for a visible, editable run.
// At the start of a content control or a tracked change, the deletion stays first: right
// bias would put the new text inside that container, for example in another author's
// `w:ins` (§17.13.5.18). At the start of a hyperlink (`w:hyperlink`, `CT_Hyperlink`,
// §17.16.22) or an inline wrapper that contains the whole range, insert first to keep
// the new text in the same container. A hidden run (`w:vanish`,
// §17.3.2.41) that the view does not paint also keeps the deletion first, so the new text
// does not become hidden text.

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import { promptInsertionLanding } from './content-control-prompt-landing.ts';
import { partOfNodeId } from './surface-scope.ts';
import { interiorOpCount } from '../store/store/whole-body-removal.ts';
import type { OoxmlParagraphNode, OoxmlPart, TreeDocOp } from '@docx-editor.dev/core/store';
import { findNode } from '../store/package/ooxml-edit.ts';
import { isInlineControl } from '../store/store/content-control-checkbox.ts';
import {
  isParagraph,
  paragraphOffsetIndex,
  segmentAncestryNodeId,
} from '../store/store/tree-op-segments.ts';
import { inlineContainersOf, isShowingInlinePlaceholder } from '../store/store/tree-op-nodes.ts';
import { leavesEmptiedControl } from '../store/store/covered-control-delete.ts';
import { leadingControlSite } from '../store/store/tree-op-leading-prompt-site.ts';
import { inComplexField } from '../store/store/cross-paragraph-field.ts';
import { bookmarkMarkerWithin } from '../store/store/tree-op-bookmark-edits.ts';
import { isBeforeControlBias } from '../store/store/tree-op-before-control.ts';
import { promptsIn } from './surface-prompt-deletion.ts';
import { isStruckControl } from '../store/store/struck-control-owner.ts';
import { strikesWholeControl } from '../store/store/tree-op-control-strike.ts';
import {
  contentControlPropertiesOf,
  contentControlsIn,
  resolveContentControlLock,
} from '../store/package/content-control-nodes.ts';
import { paragraphLinesFor } from '../layout/paragraph-lines.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { InlineInsertionBias } from '../store/store/text-edit-op-types.ts';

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
  painted: (paragraphId: string, offset: number) => boolean = () => true,
  edgeBias?: InlineInsertionBias
): readonly TreeDocOp[] {
  if (keepOrder || ops.length < 2) return ops;
  const insert = ops[ops.length - 1]!;
  if (
    insert.op !== 'insertText' ||
    insert.revision ||
    insert.textFormFieldId !== undefined ||
    insert.inside !== undefined ||
    insert.bias !== undefined ||
    insert.text.length === 0
  )
    return ops;
  const { paragraphId, offset: start } = insert;
  const removal = leadingRemoval(part, ops.slice(0, -1), paragraphId);
  if (!removal || removal.start !== start) return ops;
  const { removes, end } = removal;
  const between = ops.slice(removes.length, -1);
  // Only ops that do not address text in the paragraph by offset may come between.
  if (between.some((op) => 'paragraphId' in op && op.paragraphId === paragraphId)) return ops;
  if (!painted(paragraphId, start)) return ops;
  const site = replacementSite(part, paragraphId, start, end);
  // A deletion that joins paragraphs can extend beyond the wrapper in the first paragraph.
  if (!site || (site === 'wrapperStart' && between.length)) return ops;
  // A bookmark edge (`w:bookmarkStart`/`w:bookmarkEnd`, §17.13.6.2, §17.13.6.1) inside the
  // range: the deletion first moves it to the range start, ahead of the new text, so text
  // typed over a bookmark's end stays outside the bookmark. The insertion can then be at the
  // start of a control that the range only touches, so it names its side: before that control,
  // and in the container that holds the text before the range when the range ends it. When
  // another container starts with the range and holds that control too, no side of the control
  // is in that container, so the insertion comes first.
  if (bookmarkMarkerWithin(part, paragraphId, start, end)) {
    if (site === 'wrapperStart') return ops;
    const bias = biasBeforeControlAt(part, paragraphId, end, edgeBias);
    if (!bias) return ops;
    if (rangeStartsContainer(part, paragraphId, start, end))
      return [...insertFirst(removes, insert), ...between];
    const endsContainer = rangeEndsContainer(part, paragraphId, start, end);
    return withInsert(ops, { ...insert, bias: endsContainer ? 'preceding' : bias });
  }
  return [...insertFirst(removes, insert), ...between];
}

/** An untracked deletion of text, or of a content control with its content. */
type RemoveOp = Extract<TreeDocOp, { op: 'deleteText' | 'removeContentControl' }>;

function isRemoveOp(op: TreeDocOp | undefined): op is RemoveOp {
  if (op?.op === 'removeContentControl') return op.keepContent === false;
  return (
    op?.op === 'deleteText' &&
    !op.revision &&
    op.textFormFieldId === undefined &&
    !op.continuesBefore &&
    !op.continuesAfter
  );
}

/**
 * The deletions at the start of `ops` that take one range of the paragraph, from its end back.
 * A control that the range covers goes as a node, so one range can need more than one op
 * (`covered-control-delete.ts`). Null when the ops do not start with such a deletion, or when a
 * control that the range empties stays: the new text goes in it.
 */
function leadingRemoval(
  part: OoxmlPart,
  ops: readonly TreeDocOp[],
  paragraphId: string
): { readonly removes: readonly RemoveOp[]; readonly start: number; readonly end: number } | null {
  const paragraph = findNode(part, paragraphId);
  if (!isParagraph(paragraph)) return null;
  const spanOf = (op: RemoveOp) => {
    if (op.op === 'deleteText') return op.paragraphId === paragraphId ? op : null;
    const control = contentControlsIn(paragraph).find(({ node }) => node.id === op.controlId);
    return control ? paragraphOffsetIndex(paragraph).spanOf(control.node) : null;
  };
  const removes: RemoveOp[] = [];
  let start = -1;
  let end = -1;
  for (const op of ops) {
    if (!isRemoveOp(op)) break;
    const span = spanOf(op);
    if (!span || span.end <= span.start || (removes.length > 0 && span.end !== start)) break;
    if (removes.length === 0) end = span.end;
    start = span.start;
    removes.push(op);
  }
  if (removes.length === 0 || leavesEmptiedControl(paragraph, removes, start, end)) return null;
  return { removes, start, end };
}

/** The insertion in the run of the first replaced character, and then the shifted deletions. */
function insertFirst(
  removes: readonly RemoveOp[],
  insert: Extract<TreeDocOp, { op: 'insertText' }>,
  bias: 'left' | 'right' = 'right'
): readonly TreeDocOp[] {
  const shift = insert.text.length;
  return [
    { ...insert, bias },
    ...removes.map((op) =>
      op.op === 'deleteText' ? { ...op, start: op.start + shift, end: op.end + shift } : op
    ),
  ];
}

/**
 * The ops of a replacement that starts where a placeholder (`w:showingPlcHdr`, §17.5.2.39) ends
 * and another control starts. After the deletion, text at that offset would replace the
 * placeholder. So the insertion comes first: `bias: 'left'` puts it between the two controls.
 * One deletion for each control the range touches can follow it.
 *
 * Null for other ops. A control that stays and takes the text is named instead (`inside`).
 */
function insertBetweenControls(
  part: OoxmlPart,
  ops: readonly TreeDocOp[]
): readonly TreeDocOp[] | null {
  const insert = ops[ops.length - 1];
  if (insert?.op !== 'insertText' || insert.revision || insert.textFormFieldId !== undefined)
    return null;
  if (insert.inside !== undefined || insert.bias !== undefined) return null;
  const { paragraphId, offset } = insert;
  const removal = leadingRemoval(part, ops.slice(0, -1), paragraphId);
  if (!removal || removal.removes.length < ops.length - 1 || removal.start < offset) return null;
  const paragraph = findNode(part, paragraphId);
  const between =
    isParagraph(paragraph) &&
    promptsIn(part, paragraphId).some((prompt) => prompt.end === offset && !prompt.struck) &&
    leadingControlSite(paragraph, offset, paragraphOffsetIndex(paragraph)) !== null;
  return between ? insertFirst(removal.removes, insert, 'left') : null;
}

/**
 * Where a right-biased insertion at `offset` would join the first selected run.
 * Return null to keep the deletion first in these cases:
 *
 * - The character is an atom outside a run, or it is in a complex field result.
 * - Placeholder text holds the character.
 * - The character is struck (`w:del`, §17.13.5.14, or `w:moveFrom`): the store moves an
 *   insert past the deletion.
 * - An inline container that holds the character begins at `offset`, unless it is a
 *   hyperlink or run wrapper that contains the range, or a content control that goes past
 *   `end` and holds another control there.
 */
function replacementSite(
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  end: number
): 'run' | 'wrapperStart' | null {
  const paragraph = findNode(part, paragraphId);
  if (!isParagraph(paragraph)) return null;
  const index = paragraphOffsetIndex(paragraph);
  const first = index.segments.find((segment) => segment.start <= offset && offset < segment.end);
  if (!first || !first.runId || first.removeNodeIds) return null;
  // Text typed into placeholder text replaces the whole placeholder (`w:showingPlcHdr`,
  // §17.5.2.39), so the shifted deletion would miss. A placeholder that ends at `offset` stays:
  // right bias puts the text in the run after it.
  if (promptsIn(part, paragraphId).some((prompt) => prompt.start <= offset && offset < prompt.end))
    return null;
  // A complex field result (`w:fldChar`, §17.16.18): a replacement of the whole field must
  // not leave the new text inside the result it removes.
  if (inComplexField(part, paragraph, first.runId)) return null;
  let site: 'run' | 'wrapperStart' = 'run';
  for (const container of inlineContainersOf(paragraph, segmentAncestryNodeId(first))) {
    if (container.kind === 'revisionDelete' || container.kind === 'revisionMoveFrom') return null;
    const span = index.spanOf(container);
    if (span?.start !== offset) continue;
    if (container.kind === 'contentControl') {
      if (span.end <= end || !biasBeforeControlAt(part, paragraphId, end)) return null;
      continue;
    }
    if (span.end < end) return null;
    if (container.kind === 'hyperlink') continue;
    // inlineContainersOf already checked the namespace and excluded block content.
    // Keep w:r (CT_R, §17.3.2.25) inside w:customXml (CT_CustomXmlRun, §17.5.1.3),
    // w:smartTag (CT_SmartTagRun, §17.5.1.9), w:dir (CT_DirContentRun, §17.3.2.8)
    // or w:bdo (CT_BdoContentRun, §17.3.2.3). Fields and revisions have separate rules.
    if (
      container.kind !== 'generic' ||
      (container.localName !== 'customXml' &&
        container.localName !== 'smartTag' &&
        container.localName !== 'dir' &&
        container.localName !== 'bdo')
    )
      return null;
    site = 'wrapperStart';
  }
  return site;
}

/** Whether a hyperlink or content control holds the range and the text before it, and ends with it. */
function rangeEndsContainer(
  part: OoxmlPart,
  paragraphId: string,
  start: number,
  end: number
): boolean {
  return holderSpans(part, paragraphId, start).some(
    (span) => span.start < start && span.end === end
  );
}

/** Whether a hyperlink or content control starts with the range and goes past its end. */
function rangeStartsContainer(
  part: OoxmlPart,
  paragraphId: string,
  start: number,
  end: number
): boolean {
  return holderSpans(part, paragraphId, start).some(
    (span) => span.start === start && end < span.end
  );
}

/** The spans of the hyperlinks and content controls that hold the character at `offset`. */
function holderSpans(
  part: OoxmlPart,
  paragraphId: string,
  offset: number
): readonly { start: number; end: number }[] {
  const paragraph = findNode(part, paragraphId);
  if (!isParagraph(paragraph)) return [];
  const index = paragraphOffsetIndex(paragraph);
  const first = index.segments.find((segment) => segment.start <= offset && offset < segment.end);
  if (!first) return [];
  return inlineContainersOf(paragraph, segmentAncestryNodeId(first)).flatMap((container) => {
    if (container.kind !== 'hyperlink' && container.kind !== 'contentControl') return [];
    const span = index.spanOf(container);
    return span ? [span] : [];
  });
}

/**
 * The side that keeps an insertion before a content control (`w:sdt`, §17.5.2.31) that starts at
 * `offset`, or undefined when none starts there. A rich text control takes text with
 * `bias: 'left'`, so that text joins the run before it. An `edgeBias` that names the control goes
 * first, because it is also before a control that holds the one at `offset`.
 */
function biasBeforeControlAt(
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  edgeBias?: InlineInsertionBias
): InlineInsertionBias | 'preceding' | undefined {
  const paragraph = findNode(part, paragraphId);
  if (!isParagraph(paragraph)) return undefined;
  const offsets = paragraphOffsetIndex(paragraph);
  const starting = contentControlsIn(paragraph).filter(
    ({ node }) => offsets.spanOf(node)?.start === offset
  );
  if (starting.length === 0) return undefined;
  if (isBeforeControlBias(edgeBias)) return edgeBias;
  return leadingControlSite(paragraph, offset, offsets) ? 'left' : 'preceding';
}

/**
 * Suggesting mode: the insertion of a replacement, told which side of the replaced text's
 * container to join. The deletion comes first and keeps its order,
 * except where the new text must join the author's own insertion before it is taken back.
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
 *   (`bias: 'right'`), unless another control starts there: it stays before that control.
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
  author: string,
  painted: (paragraphId: string, offset: number) => boolean = () => true,
  edgeBias?: InlineInsertionBias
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
  if (containers.some((node) => node.kind === 'contentControl' && isShowingInlinePlaceholder(node)))
    return ops;
  for (const holder of containers) {
    if (holder.kind !== 'hyperlink' && holder.kind !== 'contentControl') continue;
    const span = index.spanOf(holder);
    if (!span || span.end < remove.end) continue;
    if (remove.start > span.start) return withInsert(ops, { ...insert, bias: 'preceding' });
    if (remove.end < span.end) {
      const beside = biasBeforeControlAt(part, remove.paragraphId, remove.end, edgeBias);
      // With no struck text left in the container, both sides of the control can be outside it.
      // So the new text goes in first, in the insertion that the deletion takes back. An insert
      // offset past the range start means that struck text stays, such as another author's
      // `w:del` in that insertion. A hidden run would hide the new text (`w:vanish`, §17.3.2.41).
      if (
        beside &&
        ops.length === 2 &&
        insert.offset === remove.start &&
        ownInsertionOnly(paragraph, remove.start, remove.end, author)
      )
        return painted(remove.paragraphId, remove.start)
          ? insertFirst([remove], insert)
          : withInsert(ops, { ...insert, bias: 'right' });
      return withInsert(ops, { ...insert, bias: beside ?? 'right' });
    }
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

/** How many ops at the start of `ops` unwrap a block control and keep its content. */
function blockUnwrapCount(part: OoxmlPart, ops: readonly TreeDocOp[]): number {
  const first = ops.findIndex(
    (op) =>
      op.op !== 'removeContentControl' ||
      op.keepContent === false ||
      isInlineControl(part, op.controlId)
  );
  return first < 0 ? ops.length : first;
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
  painted: (paragraphId: string, offset: number) => boolean,
  edgeBias?: InlineInsertionBias
): readonly TreeDocOp[] {
  // Whole blocks between the endpoints do not change the first
  // replaced w:r (CT_R, §17.3.2.25). Preserve its formatting exactly.
  const count = interiorOpCount(ops);
  if (count && !author && isRemoveOp(ops[count])) {
    const edges = insertBeforeReplacedText(part, ops.slice(count), inTextForm, painted, edgeBias);
    return [...ops.slice(0, count), ...edges];
  }
  // A direct edit unwraps each covered block control first (`w:sdt`, §17.5.2.29). That does not
  // change the first replaced run either.
  const unwraps = author ? 0 : blockUnwrapCount(part, ops);
  if (unwraps) {
    const rest = ops.slice(unwraps);
    return [
      ...ops.slice(0, unwraps),
      ...replacementOps(part, rest, author, inTextForm, painted, edgeBias),
    ];
  }
  if (ops.length < 2 || (ops[0]?.op !== 'deleteText' && !isRemoveOp(ops[0]))) return ops;
  if (author !== undefined && !inTextForm)
    return anchorReplacementInContainer(part, ops, author, painted, edgeBias);
  return (
    (inTextForm || typeof edgeBias === 'object' ? null : insertBetweenControls(part, ops)) ??
    insertBeforeReplacedText(part, ops, inTextForm, painted, edgeBias)
  );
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
  /**
   * A replacement's ops, ordered or anchored in its container (`surface-replacement-order.ts`).
   * `edgeBias`: the side of the control that starts where the range ends (`w:sdt`, §17.5.2.31).
   * When the deletion stays first, the insertion is at that control, so it names its side.
   */
  function orderReplacement(
    paragraphId: string,
    ops: readonly TreeDocOp[],
    edgeBias?: InlineInsertionBias
  ): readonly TreeDocOp[] {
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
    const ordered = replacementOps(
      part,
      ops,
      trackedAuthorOrNone(),
      host.inTextForm(),
      painted,
      edgeBias
    );
    const last = ordered[ordered.length - 1];
    if (!edgeBias || last?.op !== 'insertText' || last.bias || last.inside !== undefined)
      return ordered;
    return withInsert(ordered, { ...last, bias: edgeBias });
  }

  /**
   * Where typed or composed text leaves the caret. A tracked insertion keeps the prompt, and so
   * does one that `ops` put on a side of the prompt (`bias`).
   */
  function typedLanding(
    paragraphId: string,
    offset: number,
    length: number,
    inside?: string,
    ops: readonly TreeDocOp[] = []
  ) {
    if (ops.some((op) => op.op === 'insertText' && op.bias && op.bias !== 'preceding'))
      return offset + length;
    const part = partOfNodeId(session, paragraphId) ?? session.part();
    const tracked = !!trackedAuthorOrNone();
    return promptInsertionLanding(part, paragraphId, offset, length, tracked, inside);
  }

  return { orderReplacement, typedLanding };
}
