import { createBodyFormatDraft } from '../store/store/body-format-draft.ts';
import { previewRangeDeletion } from '../store/store/range-deletion-preview.ts';
import { orderedRangeOf, planRangeDeletion } from './surface-selection-ops.ts';
import { documentOrder, indexPositions } from '../layout/document-order.ts';
import type { RangeFormat } from './surface-format-batch.ts';
import { allParagraphs } from '../binding/story-paragraphs.ts';
import { interiorPreviewPart, planInteriorDeletion } from './surface-body-interior.ts';
import { wordDeletionTarget, type WordDeletionCommand } from './surface-word-deletion.ts';
import { trailingPart } from './surface-format-preview.ts';
import { formattedWindow, type EditWindow } from './surface-format-window.ts';
import { openTreeSessionViewFromPackage } from '../binding/tree-session.ts';
import { backspaceBoundary, nextGraphemeBoundary } from '../layout/grapheme.ts';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import { withPart, type OoxmlPackage } from '../store/package/ooxml-package.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { paragraphTextOf } from '../store/store/paragraph-model-text.ts';
import { applyTreeOp } from '../store/store/tree-ops.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import {
  wholeBodyRemoval,
  wholeBodyReplacement,
  withBody,
} from '../store/store/whole-body-removal.ts';
import { routePaste } from './clipboard-paste-router.ts';
import { expandWordRemoval, type LinkedCut } from './clipboard-cut-link.ts';
import { wordPasteLanding } from './clipboard-word-spacing.ts';
import { insertableText, paragraphSplitOffsets } from './clipboard-plain-text.ts';
import { typedInsertText } from './content-control-prompt-landing.ts';
import { selectionsEqual } from './dom-selection.ts';
import { replacementFormatOps } from './surface-replacement-format.ts';
import type { ArmedFormat, PendingFormat } from './caret-format-state.ts';
import { armedTypingOp } from './surface-pending-format-ops.ts';
import type { createTypedDirectionOps } from './surface-typed-direction.ts';
import type { createSplitFaceReader } from './surface-next-style.ts';
import { pageBreakOps } from './surface-page-break-ops.ts';

type TypedDirectionOps = ReturnType<typeof createTypedDirectionOps>;
export interface InputFormat {
  direction: TypedDirectionOps;
  splitFace: ReturnType<typeof createSplitFaceReader>;
  complexScript(id: string, offset: number, part: OoxmlPart): boolean;
}

export type BreakCommand = 'splitParagraph' | 'insertLineBreak' | 'insertPageBreak';
export type InputCommand =
  BreakCommand | WordDeletionCommand | 'cut' | 'deleteBackward' | 'deleteForward';
export type FollowUp = { replay(): void; readonly word?: LinkedCut['word'] } & (
  | { readonly command: InputCommand }
  | { readonly command: 'format'; ops(part: OoxmlPart): readonly TreeDocOp[] }
  | { readonly command: 'style'; readonly edited: Preview; readonly caretOnly: boolean }
  | {
      readonly command: 'paste';
      readonly text: string;
      readonly html: string | null;
      readonly spaceWords: boolean;
    }
);

export interface Preview {
  readonly part: OoxmlPart;
  readonly caret: SemanticSelection;
  /** Styles and other parts imported by an earlier clipboard fragment. */
  readonly resources?: OoxmlPackage;
  readonly typing?: { armed: NonNullable<PendingFormat>; complexScript: boolean };
  /** A caret edit on the first screen keeps all the unedited pages. */
  readonly keepTail: boolean;
  readonly tailStart?: string;
  readonly shortenedTable?: boolean;
  readonly window?: EditWindow;
}

export interface Input extends Preview {
  /** Addresses of Find results follow the typing step across coalescing and Redo. */
  searchPositions?: Set<string>;
  /** Live selection before the first edit. Later edits can have provisional ids. */
  readonly before: SemanticSelection;
  /** Caret immediately after the edit, before any navigation. */
  readonly after: SemanticSelection;
  /** Cursor on the preceding preview when this edit was accepted. */
  readonly previous?: {
    readonly caret: SemanticSelection;
    readonly moves: readonly (() => void)[];
  };
  /** Real selection after that preview lands, including ids created by a split. */
  target?: SemanticSelection;
  /** Restore the style consumed by a Redo after its earlier input was published. */
  restoreTyping?: NonNullable<PendingFormat>['properties'];
  caret: SemanticSelection;
  moves: (() => void)[];
  readonly text: string;
  readonly action?: FollowUp;
  readonly layout: SemanticLayout;
}
export function caretOnly(input: Input) {
  return input.action?.command === 'style' && input.action.caretOnly;
}

export function recordInput(
  next: Preview,
  previous: Input | undefined,
  merged: Input | undefined,
  state: Pick<Input, 'before' | 'text' | 'action' | 'layout'>
): Input {
  return {
    ...next,
    ...state,
    searchPositions: merged?.searchPositions,
    resources: next.resources ?? previous?.resources,
    moves: [],
    after: next.caret,
    previous: previous ? { caret: previous.caret, moves: previous.moves.slice() } : undefined,
  };
}

export function undoInput(step: Input, previous: Input | undefined, clear: () => void): Input {
  // Undo of an insertion does not arm its consumed style again. Redo
  // must still write the characters with their original w:rPr (CT_RPr,
  // ECMA-376 Part 1 §17.3.2.28), even after the preceding edit publishes.
  const armed = previous?.typing?.armed;
  const redo = { ...step, caret: step.after, moves: [] };
  if (previous && armed && !previous.moves.length && !caretOnly(step)) {
    redo.restoreTyping = armed.properties;
    previous.moves.push(clear);
  }
  return redo;
}

interface Prefix {
  readonly range: SemanticSelection;
  readonly prefix: OoxmlPart;
  readonly prefixIds: readonly string[];
}

function placed(part: OoxmlPart, at: SemanticPosition, keepTail: boolean): Preview {
  return { part, caret: { anchor: at, head: at }, keepTail };
}

// The draft needs only the formatted ends of the selection. The live
// w:body (CT_Body, §17.2.2) and its preview must reserve ids together.
// Otherwise Undo and a second split can reuse a previous Find result's id.
// Replacement keeps the first w:p (CT_P, ECMA-376 Part 1 §17.3.1.22).
// Delete keeps the last one and its paragraph mark.
function bookends(job: Prefix, live: OoxmlPart) {
  const part = job.prefix;
  const body = part.root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') return null;
  const first = body.children[0];
  if (first?.kind !== 'paragraph') return null;
  const plain = {
    ...first,
    children: first.children.filter(
      (child) => child.kind !== 'bookmarkStart' && child.kind !== 'bookmarkEnd'
    ),
  };
  const tail = body.children.at(-1)?.localName === 'sectPr' ? -2 : -1;
  const ends = { ...body, children: [plain, ...body.children.slice(tail)] };
  const original = live.root.children.find((n) => n.kind === 'body');
  return original?.kind === 'body' ? withBody(live, original, ends) : null;
}

function joinAtEdge(previous: Preview, back: boolean): Preview | null {
  const {
    part,
    caret: { head },
    keepTail,
  } = previous;
  const body = part.root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') return null;
  const i = body.children.findIndex((p) => p.id === head.paragraphId);
  const first = body.children[back ? i - 1 : i];
  const second = body.children[back ? i : i + 1];
  if (first?.kind !== 'paragraph' || second?.kind !== 'paragraph') return null;
  // Backspace can remove an indent or a number before joining.
  if (
    back &&
    second.children.some(
      (child) =>
        child.kind === 'paragraphProperties' &&
        child.children.some((p) => p.localName === 'numPr' || p.localName === 'ind')
    )
  )
    return null;
  const offset = paragraphTextOf(part, first.id)?.length;
  if (offset === undefined) return null;
  const joined = applyTreeOp(part, {
    op: 'joinParagraphs',
    firstId: first.id,
    secondId: second.id,
  });
  return joined.ok ? placed(joined.part, { paragraphId: first.id, offset }, keepTail) : null;
}

// Read w:rPr from the original split point, including an armed caret.
// At an end split the mark (CT_ParaRPr, §17.3.1.29) survives a later
// caret move. Rearm the tail for the first character typed after Enter.
function splitPreview(
  format: InputFormat,
  previous: Preview,
  command: 'splitParagraph' | 'insertPageBreak',
  source: OoxmlPart,
  end: SemanticPosition,
  typing?: Preview['typing']
): Preview | null {
  const at = previous.caret.head;
  const face = format.splitFace(at, { part: source, end, armed: typing?.armed });
  const ops: TreeDocOp[] =
    command === 'insertPageBreak'
      ? pageBreakOps([], at, face).withFace
      : [...face.markOps, { op: command, ...at, tailStyleId: face.tailStyleId }];
  let part = previous.part;
  let position = at;
  for (const op of ops) {
    const next = applyTreeOp(part, op);
    if (!next.ok) return null;
    part = next.part;
    const { caret, split } = next.effect;
    if (caret) position = { paragraphId: caret.paragraphId, offset: caret.offset ?? 0 };
    else if (split) position = { paragraphId: split.tail, offset: 0 };
  }
  return rearm(format, placed(part, position, previous.keepTail), face.armed);
}

// A deletion or break keeps the caret format. Re-anchor the face to the
// resulting paragraph before the next character consumes it.
function rearm(format: InputFormat, next: Preview, armed?: ArmedFormat): Preview {
  if (!armed?.properties.length) return next;
  const position = next.caret.head;
  return {
    ...next,
    typing: {
      armed: { properties: armed.properties, base: armed.base, position },
      complexScript: format.complexScript(position.paragraphId, position.offset, next.part),
    },
  };
}

function editAt(
  format: InputFormat,
  previous: Preview,
  text: string,
  command?: InputCommand,
  typing?: Preview['typing'],
  layout?: SemanticLayout
): Preview | null {
  const {
    part,
    keepTail,
    caret: { head: at },
  } = previous;
  const anchor = previous.caret.anchor;
  if (anchor.paragraphId !== at.paragraphId) return null;
  if (anchor.offset !== at.offset) {
    if (!command && layout) {
      const plan = replacementRange({ part, caret: previous.caret, layout }, false);
      const typed = plan && replaceText(part, plan, [text], format.direction);
      return typed && { ...typed, keepTail };
    }
    const start = Math.min(anchor.offset, at.offset);
    const clipped = applyTreeOp(part, {
      op: 'deleteText',
      paragraphId: at.paragraphId,
      start,
      end: Math.max(anchor.offset, at.offset),
    });
    if (!clipped.ok) return null;
    const collapsed = placed(clipped.part, { ...at, offset: start }, keepTail);
    if (command === 'splitParagraph' || command === 'insertPageBreak')
      return splitPreview(
        format,
        collapsed,
        command,
        part,
        anchor.offset > at.offset ? anchor : at
      );
    return command?.startsWith('delete') ? collapsed : editAt(format, collapsed, text, command);
  }
  let op: TreeDocOp;
  switch (command) {
    case 'deleteWordBackward':
    case 'deleteWordForward': {
      const current = paragraphTextOf(part, at.paragraphId);
      if (current === null || !layout) return null;
      const back = command === 'deleteWordBackward';
      const target = wordDeletionTarget(layout, at, current, back);
      if (target === at.offset)
        return editAt(format, previous, text, back ? 'deleteBackward' : 'deleteForward', typing);
      op = {
        op: 'deleteText',
        paragraphId: at.paragraphId,
        start: Math.min(at.offset, target),
        end: Math.max(at.offset, target),
      };
      break;
    }
    case 'deleteBackward':
    case 'deleteForward': {
      const current = paragraphTextOf(part, at.paragraphId);
      if (current === null) return null;
      const start =
        command === 'deleteBackward' ? backspaceBoundary(current, at.offset) : at.offset;
      const end =
        command === 'deleteForward' ? nextGraphemeBoundary(current, at.offset) : at.offset;
      if (start === end) {
        const joined = joinAtEdge(previous, command === 'deleteBackward');
        return joined && rearm(format, joined, typing?.armed);
      }
      op = { op: 'deleteText', paragraphId: at.paragraphId, start, end };
      break;
    }
    case 'insertPageBreak':
    case 'splitParagraph':
      return splitPreview(format, previous, command, part, at, typing);
    case 'insertLineBreak':
      // w:br (CT_Br, ECMA-376 Part 1 §17.3.3.1).
      op = { op: 'insertHardBreak', ...at };
      break;
    case 'cut':
      return null;
    default:
      if (!text) return null;
      op = typedInsertText(at, text, undefined);
  }
  const edited = applyTreeOp(part, op);
  if (!edited.ok) return null;
  let result = edited.part;
  if (!command) {
    // Both the preview and the clipboard need the committed w:rtl and w:cs
    // properties (CT_OnOff, ECMA-376 Part 1 §17.3.2.30 and §17.3.2.7).
    const armed = typing
      ? [armedTypingOp(typing.armed, at.paragraphId, at.offset, text.length, typing.complexScript)]
      : [];
    for (const write of format.direction(at, at.offset + text.length, text, armed, part)) {
      const styled = applyTreeOp(result, write);
      if (!styled.ok) return null;
      result = styled.part;
    }
  }
  const { caret, split } = edited.effect;
  const offset =
    op.op === 'deleteText'
      ? op.start
      : op.op === 'insertHardBreak'
        ? at.offset + 1
        : !command
          ? at.offset + text.length
          : 0;
  const next = placed(
    result,
    {
      paragraphId: caret?.paragraphId ?? split?.tail ?? at.paragraphId,
      offset: caret?.offset ?? offset,
    },
    keepTail
  );
  return command ? rearm(format, next, typing?.armed) : next;
}

type Replacement = Pick<
  NonNullable<ReturnType<typeof wholeBodyReplacement>>,
  'ops' | 'remaining' | 'collapseTo' | 'end'
>;

interface SelectionContext {
  format: InputFormat;
  part: OoxmlPart;
  layout: SemanticLayout;
  jobs: readonly { plan: RangeFormat }[];
}

function previewRemoval(
  pkg: OoxmlPackage,
  job: Prefix,
  deleting: boolean,
  context: SelectionContext
) {
  const last = context.jobs.at(-1)?.plan;
  if (!last?.bounds) {
    const source = bookends(job, context.part);
    if (!source) return null;
    const plan = (deleting ? wholeBodyRemoval : wholeBodyReplacement)(source, job.range);
    return plan && { source, plan, shortenedTable: false };
  }
  const { from, to } = last.bounds;
  const index = indexPositions(last.ids);
  const edges = planInteriorDeletion(context.part, context.layout, from, to, index, !deleting);
  if (!edges) return null;
  // A join keeps the first w:pPr (CT_PPr, §17.3.1.26). Interior
  // paragraphs that lose both text and mark need no preview style.
  // Both boundaries still determine the replacement's w:rPr.
  const short = interiorPreviewPart(edges.source, to, edges.ops);
  const surviving = new Set(short ? allParagraphs(short).map((p) => p.id) : edges.order);
  for (const op of edges.ops) {
    if (op.op === 'deleteBlock') surviving.delete(op.blockId);
    if (op.op === 'joinParagraphs') surviving.delete(op.secondId);
  }
  surviving.add(from.paragraphId);
  surviving.add(to.paragraphId);
  const draft = createBodyFormatDraft(pkg, short ?? edges.source);
  for (const { plan } of context.jobs) {
    const ops: TreeDocOp[] = [];
    for (const id of surviving) {
      const at = index.get(id);
      if (at === undefined || plan.ids[at] !== id) return null;
      for (const op of plan.ops(at, at + 1, draft.part())) ops.push(op);
    }
    if (ops.length && !draft.apply(ops)) return null;
  }
  const source = draft.part();
  const result = previewRangeDeletion(source, edges.ops);
  if (result.refusal) return null;
  return {
    source,
    shortenedTable: !!short,
    plan: { remaining: result.part, collapseTo: edges.collapseTo, end: to, ops: edges.ops },
  };
}

function replaceText(
  source: OoxmlPart,
  plan: Replacement,
  lines: string[],
  direction?: TypedDirectionOps
): Preview | null {
  const from = plan.collapseTo;
  const text = lines.join('');
  let result = plan.remaining;
  if (text) {
    const insert = typedInsertText(from, text, undefined);
    const format = replacementFormatOps({
      part: source,
      from,
      to: plan.end,
      ops: [...plan.ops, insert],
      landing: from,
      length: text.length,
    });
    // Plain paste keeps the copied script. Only typing infers a new direction.
    const ops = direction
      ? direction(from, from.offset + text.length, text, format, source)
      : format;
    for (const op of [insert, ...ops]) {
      const applied = applyTreeOp(result, op);
      if (!applied.ok) return null;
      result = applied.part;
    }
  }
  if (lines.length > 1) {
    const edited = applyTreeOp(result, {
      op: 'splitParagraphMany',
      paragraphId: from.paragraphId,
      offsets: paragraphSplitOffsets(lines, from.offset),
    });
    if (!edited.ok) return null;
    const body = edited.part.root.children.find((n) => n.kind === 'body');
    if (body?.kind !== 'body') return null;
    const start = body.children.findIndex((p) => p.id === from.paragraphId);
    const last = body.children[start + lines.length - 1];
    if (start < 0 || last?.kind !== 'paragraph') return null;
    return placed(edited.part, { paragraphId: last.id, offset: lines.at(-1)!.length }, false);
  }
  return placed(result, { ...from, offset: from.offset + text.length }, false);
}

function pastePreview(
  pkg: OoxmlPackage,
  source: OoxmlPart,
  plan: Replacement,
  action: Extract<FollowUp, { command: 'paste' }>
): Preview | null {
  // A full clipboard export or a large external import belongs to the
  // ordinary paste path. Do not decode it twice to show an interim frame.
  if (action.text.length > 4096 || (action.html?.length ?? 0) > 65536) return null;
  let preview: Preview | null = null;
  routePaste(
    {
      richLaneOpen: true,
      pasteFragment(fragmentBytes, lastMarkCovered) {
        const opened = openTreeSessionViewFromPackage({ ok: true, package: withPart(pkg, source) });
        if (!opened.ok) return 'refused';
        const landed = opened.session.applyFragmentPaste(
          { kind: 'body' },
          {
            ...plan.collapseTo,
            fragmentBytes,
            lastMarkCovered,
            ...(action.spaceWords && !lastMarkCovered && !plan.ops.length
              ? { landing: (part: OoxmlPart) => wordPasteLanding(part, plan.collapseTo) }
              : {}),
            priorOps: plan.ops,
          }
        );
        if (!landed.ok || !landed.end) return 'refused';
        preview = {
          ...placed(opened.session.part(), landed.end, false),
          resources: opened.session.currentPackage(),
        };
        return true;
      },
      insertPlainText(plain) {
        preview = replaceText(source, plan, insertableText(plain).split('\n'));
      },
    },
    { html: action.html, text: action.text, forcePlain: false }
  );
  return preview;
}

// Both ends of the selection must be present in the draft. Its w:p ids
// (CT_P, §17.3.1.22) can be provisional after a split. Recompute the range
// against the live selection on replay, never pass these ops to the host.
function replacementRange(
  input: Pick<Input, 'part' | 'layout' | 'caret'>,
  removal: boolean,
  word?: LinkedCut['word']
): Replacement | null {
  const { part, layout, caret } = input;
  const order = documentOrder(layout);
  const { from, to } = orderedRangeOf(layout, caret, order);
  if (from.paragraphId === to.paragraphId && from.offset === to.offset)
    return removal ? null : { ops: [], remaining: part, collapseTo: from, end: to };
  const plan = planRangeDeletion(
    layout,
    part,
    from,
    to,
    order,
    undefined,
    undefined,
    undefined,
    removal,
    !removal
  );
  const { ops, collapseTo } = expandWordRemoval(plan, word);
  if (!ops.length) return null;
  const edited = previewRangeDeletion(part, ops);
  return edited.refusal ? null : { ops, collapseTo, remaining: edited.part, end: to };
}

function replaceRange(
  format: InputFormat,
  pkg: OoxmlPackage,
  source: OoxmlPart,
  plan: Replacement,
  text: string,
  action: Exclude<FollowUp, { command: 'format' | 'style' }> | undefined
): Preview | null {
  if (!action) return text ? replaceText(source, plan, [text], format.direction) : null;
  if (action.command === 'paste') return pastePreview(pkg, source, plan, action);
  const cleared = placed(plan.remaining, plan.collapseTo, false);
  if (action.command === 'cut' || action.command.startsWith('delete')) return cleared;
  if (action.command === 'splitParagraph' || action.command === 'insertPageBreak')
    return splitPreview(format, cleared, action.command, source, plan.end);
  return editAt(format, cleared, text, action.command);
}

// A move left from an empty final paragraph can reach the paragraph
// before it. Apply pending w:rPr (CT_RPr, §17.3.2.28) to that small
// suffix before making the visible edit. Keep the saved jobs untouched.
function formattedTail(pkg: OoxmlPackage, context: SelectionContext, id: string) {
  const part = trailingPart(context.part, id);
  if (!part) return null;
  const ids = allParagraphs(part).map((p) => p.id);
  if (ids[0] !== id) return null;
  const draft = createBodyFormatDraft(pkg, part);
  for (const { plan } of context.jobs) {
    const start = plan.ids.length - ids.length;
    if (!ids.every((key, index) => plan.ids[start + index] === key)) return null;
    const ops = plan.ops(start, plan.ids.length, draft.part());
    if (ops.length && !draft.apply(ops)) return null;
  }
  return draft.part();
}

export function previewInput(
  pkg: OoxmlPackage,
  job: Prefix,
  range: SemanticSelection,
  previous: Input | undefined,
  text: string,
  action: FollowUp | undefined,
  context: SelectionContext
): Preview | null {
  if (action?.command === 'style') return action.edited;
  if (action?.command === 'format') {
    // Apply the same w:rPr (CT_RPr, §17.3.2.28) edits to the preview
    // and rebuild the ops on the committed part when replaying.
    let part = job.prefix;
    const ops = action.ops(part);
    if (!ops.length) return null;
    for (const op of ops) {
      const result = applyTreeOp(part, op);
      if (!result.ok) return null;
      part = result.part;
    }
    return { part, caret: range, keepTail: true };
  }
  const partial = context.jobs.at(-1)?.plan.bounds;
  const { format } = context;
  const command = action?.command;
  const deleting = command === 'cut' || command?.startsWith('delete') === true;
  function localEdit(
    part: OoxmlPart,
    window: EditWindow,
    caret: SemanticSelection,
    layout: SemanticLayout
  ) {
    if (command === 'paste' || (command && !command.startsWith('delete'))) return null;
    if (caret.anchor.paragraphId !== window.id || caret.head.paragraphId !== window.id) return null;
    const changed = editAt(
      format,
      { part, caret, keepTail: true },
      text,
      command,
      undefined,
      layout
    );
    if (!changed || changed.caret.head.paragraphId !== window.id) return null;
    // At a paragraph boundary a deletion may join paragraphs. A window
    // only represents an edit within one w:p (CT_P, §17.3.1.22).
    if (allParagraphs(changed.part).length !== allParagraphs(part).length) return null;
    return { ...changed, window };
  }
  if (previous) {
    if (previous.window)
      return localEdit(previous.part, previous.window, previous.caret, previous.layout);
    const full = !partial && !previous.keepTail && !previous.tailStart && !previous.shortenedTable;
    if (
      command === 'paste' ||
      command === 'cut' ||
      (full && previous.caret.anchor.paragraphId !== previous.caret.head.paragraphId)
    ) {
      if (!full) {
        const { anchor, head } = previous.caret;
        if (
          !previous.keepTail ||
          partial ||
          previous.shortenedTable ||
          anchor.paragraphId !== head.paragraphId ||
          paragraphTextOf(previous.part, head.paragraphId) === null
        )
          return null;
      }
      const plan = replacementRange(previous, deleting, action?.word);
      if (!plan) return null;
      const next = replaceRange(
        format,
        previous.resources ?? pkg,
        previous.part,
        plan,
        text,
        action
      );
      return next && { ...next, keepTail: previous.keepTail };
    }
    const next = editAt(
      format,
      previous,
      text,
      command,
      previous.moves.length ? undefined : previous.typing,
      previous.layout
    );
    return (
      next && { ...next, tailStart: previous.tailStart, shortenedTable: previous.shortenedTable }
    );
  }
  if (!selectionsEqual(job.range, range)) {
    const { head, anchor } = range;
    const leading = job.prefixIds.includes(head.paragraphId);
    if (!leading && anchor.paragraphId === head.paragraphId && command !== 'paste') {
      if (anchor.offset === head.offset) {
        const suffix =
          trailingPart(job.prefix, head.paragraphId) ??
          formattedTail(pkg, context, head.paragraphId);
        if (suffix) {
          const next = editAt(
            format,
            placed(suffix, head, false),
            text,
            command,
            undefined,
            context.layout
          );
          return next && { ...next, tailStart: head.paragraphId };
        }
      }
      const local = formattedWindow(
        pkg,
        context.part,
        context.layout,
        context.jobs,
        head.paragraphId
      );
      return local ? localEdit(local.part, local.window, range, context.layout) : null;
    }
    if (
      command === 'paste' ||
      anchor.paragraphId !== head.paragraphId ||
      anchor.offset !== head.offset
    ) {
      if (!job.prefixIds.includes(anchor.paragraphId) || !job.prefixIds.includes(head.paragraphId))
        return null;
      const plan = replacementRange(
        { part: job.prefix, layout: context.layout, caret: range },
        deleting,
        action?.word
      );
      if (!plan) return null;
      const next = replaceRange(format, pkg, job.prefix, plan, text, action);
      return next && { ...next, keepTail: true };
    }
    return editAt(format, placed(job.prefix, head, true), text, command, undefined, context.layout);
  }
  const removal = previewRemoval(pkg, job, deleting, context);
  if (!removal) return null;
  const { source, plan, shortenedTable } = removal;
  const next = replaceRange(format, pkg, source, plan, text, action);
  return next && shortenedTable ? { ...next, shortenedTable } : next;
}
