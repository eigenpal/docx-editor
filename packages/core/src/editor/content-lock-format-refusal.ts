// Run formatting over a content lock, answered BEFORE the write, so `can`, the toolbar and
// `exec` all say the same thing. The store refuses the transaction either way; asking here
// first is what keeps a button from looking available and then doing nothing.

import type { EditorCommand, ExecResult } from '../contracts/editor.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { paragraphTextFromLayout, type SemanticPosition } from '@docx-editor.dev/core/layout';
import type { ContentLockPolicy } from '../store/package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import {
  bindingLocksContent,
  controlAccessProperties,
  contentControlsIn,
  lockForbidsEdit,
  resolveContentControlLock,
} from '../store/package/content-control-nodes.ts';
import { effectiveContentLockAt } from '../store/store/tree-op-nodes.ts';
import { enclosingContentControls } from '../store/store/tree-op-content-controls.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import { paragraphsInCells } from '../layout/semantic-cell-selection.ts';
import { indexPositions, paragraphIndexIn } from '../layout/document-order.ts';
import { partOfNodeId, storyScopeOfNodeId, storyParagraphOrder } from './surface-scope.ts';
import { heldByControl, LOCKED_CONTENT_BREAK_REFUSAL } from './surface-section-breaks.ts';
import { DATA_BOUND_REASON } from './command-protection.ts';
import { lockedBlockControlsHeldWhole } from './locked-block-control-removal.ts';

export const LOCKED_FORMAT_REASON = 'this content is locked';

const RUN_FORMAT_COMMANDS: ReadonlySet<EditorCommand['type']> = new Set([
  'toggleMark',
  'setMarkAttr',
  'increaseFontSize',
  'decreaseFontSize',
  'clearFormatting',
  // The painter writes the captured run formatting over the selection: the same write as a
  // mark toggle, so it meets the same lock.
  'pasteFormatting',
]);

/**
 * Commands that change the TEXT or structure at the selection. A content lock refuses these
 * whatever the host's formatting policy says: `contentLocked` and `sdtContentLocked` forbid
 * editing the contents (`lock`, ECMA-376 §17.5.2.23; `ST_Lock`, §17.18.49).
 */
const CONTENT_EDIT_COMMANDS: ReadonlySet<EditorCommand['type']> = new Set([
  'insertText',
  'deleteText',
  'cut',
  'paste',
  'pasteWithoutFormatting',
  'insertHyperlink',
  'removeHyperlink',
  'insertBreak',
  'insertBookmark',
  'insertNote',
  'splitParagraph',
]);

/**
 * Edits that take a `contentLocked` control whose whole content the selection holds, as the
 * control's lock allows (`ST_Lock`, §17.18.49): a deletion removes the control, and a
 * replacement puts its content in the control's place (`locked-control-replacement.ts`).
 */
const TAKES_WHOLE: ReadonlySet<EditorCommand['type']> = new Set([
  'deleteText',
  'cut',
  'insertText',
  'paste',
  'pasteWithoutFormatting',
]);

/** One paragraph's selected span: `[start, end)` in its own offsets. */
interface SelectedSpan {
  readonly paragraphId: string;
  readonly start: number;
  readonly end: number;
}

const WHOLE = Number.MAX_SAFE_INTEGER;

// Each toolbar command checks the same immutable w:p order (CT_P,
// ECMA-376 Part 1 §17.3.1.22). Remember only the interval whose ids
// we proved name the same part. Check control facts on the live part.
const samePartSpans = new WeakMap<
  readonly string[],
  { first: number; last: number; prefix: string }
>();

function withinPart(
  order: readonly string[],
  first: number,
  last: number,
  prefix: string
): boolean {
  const known = samePartSpans.get(order);
  let next = first + 1;
  if (known?.prefix === prefix && known.first <= first) next = Math.max(next, known.last + 1);
  if (next > last) return true;
  while (next <= last && order[next]!.startsWith(prefix)) next++;
  if (next <= last) return false;
  samePartSpans.set(order, { first, last, prefix });
  return true;
}

/** The paragraphs a format write reaches, with the same coverage rule the writer uses. */
export function selectedSpans(
  surface: PaginatedSurface,
  range?: { readonly from: SemanticPosition; readonly to: SemanticPosition } | null,
  required?: keyof StoryControlFacts
): SelectedSpan[] {
  const state = surface.state();
  const cells = state.cellSelection;
  if (cells && !range) {
    return [...paragraphsInCells(surface.layout(), cells.cellIds)].map((paragraphId) => ({
      paragraphId,
      start: 0,
      end: WHOLE,
    }));
  }
  const { anchor, head } = range ? { anchor: range.from, head: range.to } : state.selection;
  if (anchor.paragraphId === head.paragraphId) {
    // A collapsed caret arms a run format for the next characters typed, and the eraser
    // clears the paragraph's own properties: both are refused where typing would be.
    if (anchor.offset === head.offset) {
      return [{ paragraphId: head.paragraphId, start: head.offset, end: head.offset }];
    }
    return [
      {
        paragraphId: anchor.paragraphId,
        start: Math.min(anchor.offset, head.offset),
        end: Math.max(anchor.offset, head.offset),
      },
    ];
  }
  const scope = storyScopeOfNodeId(surface.session, anchor.paragraphId, { kind: 'body' });
  const order = storyParagraphOrder(surface.session, scope);
  const a = paragraphIndexIn(order, anchor.paragraphId);
  const b = paragraphIndexIn(order, head.paragraphId);
  if (a === -1 || b === -1) {
    return [
      { paragraphId: anchor.paragraphId, start: 0, end: WHOLE },
      { paragraphId: head.paragraphId, start: 0, end: WHOLE },
    ];
  }
  const [from, to] = a < b ? [anchor, head] : [head, anchor];
  const [first, last] = a < b ? [a, b] : [b, a];
  // Every id with the same part prefix resolves to the same part in
  // partOfNodeId. Read w:dataBinding (CT_DataBinding, §17.5.2.6) or
  // w:lock (CT_Lock, §17.5.2.23) once for an unrestricted story. Keep
  // individual checks for logical ids, mixed stories, and possible locks.
  if (required && last - first > 1) {
    const hash = from.paragraphId.indexOf('#');
    const part = hash > 0 ? partOfNodeId(surface.session, from.paragraphId) : null;
    if (part && !storyControlFacts(part)[required]) {
      const prefix = from.paragraphId.slice(0, hash + 1);
      if (withinPart(order, first, last, prefix)) return [];
    }
  }
  const spans = order.slice(first, last + 1).map((paragraphId, index, all) => ({
    paragraphId,
    start: index === 0 ? from.offset : 0,
    end: index === all.length - 1 ? to.offset : WHOLE,
  }));
  // A range that ENDS at the start of a paragraph writes nothing there (the writer's rule).
  const tail = spans[spans.length - 1];
  return tail && tail.end === 0 ? spans.slice(0, -1) : spans;
}

/**
 * The refusal for a text or run write into a read-only data-bound control: a rich text or
 * other control whose content mirrors a custom XML node that one edit cannot write back
 * (`dataBinding`, ECMA-376 §17.5.2.6; `CT_DataBinding`), so the store refuses the write.
 * A bound plain text, date, list or check box control is two-way and is not refused. Paragraph properties stay free. The reason
 * is the sentence the store's own `bound` refusal reads (`STORE_REJECTION_REASONS`), so `can`,
 * `exec`, `lastRejection`, and `snapshot().writeLock` name the binding in the same words.
 */
const BOUND_REFUSAL = { ok: false, code: 'locked', reason: DATA_BOUND_REASON } as const;

function isBound(control: OoxmlNode): boolean {
  return bindingLocksContent(controlAccessProperties(control));
}

/**
 * Whether the selection reaches the content of a data-bound control. A caret at the edge of a
 * bound inline control is free: text typed there lands outside it. No removal exemption
 * applies, because the store keeps a bound control unless an op names that control.
 */
function selectionReachesBoundContent(
  surface: PaginatedSurface,
  range?: { readonly from: SemanticPosition; readonly to: SemanticPosition } | null
): boolean {
  for (const span of selectedSpans(surface, range, 'bound')) {
    const part = partOfNodeId(surface.session, span.paragraphId) ?? surface.session.part();
    if (!storyControlFacts(part).bound) continue;
    if (enclosingContentControls(part, span.paragraphId).some(isBound)) return true;
    const paragraph = findNode(part, span.paragraphId);
    if (!paragraph || paragraph.kind !== 'paragraph') continue;
    const offsets = paragraphOffsetIndex(paragraph);
    const caret = span.start === span.end;
    for (const entry of contentControlsIn(paragraph)) {
      const at = offsets.spanOf(entry.node);
      if (!at) continue;
      const reached = caret
        ? at.start < span.start && span.start < at.end
        : at.end > span.start && at.start < span.end;
      if (reached && enclosingContentControls(part, entry.node.id).some(isBound)) return true;
    }
  }
  return false;
}

interface StoryControlFacts {
  /** A control in the story has a read-only binding to custom XML (`dataBinding`, §17.5.2.6). */
  readonly bound: boolean;
  /** A control in the story locks its content (`lock`, §17.5.2.23; `ST_Lock`, §17.18.49). */
  readonly contentLock: boolean;
}

/**
 * The story-wide control facts, kept per part root. A tree revision replaces the root, so a
 * stale answer is never read, the same rule `contentControlsIn` caches by. Toolbar state asks
 * these for every selected paragraph and every slot: a whole-document selection would read
 * every control's properties once per paragraph without the cache.
 */
const storyControlFactsCache = new WeakMap<OoxmlNode, StoryControlFacts>();

function storyControlFacts(part: OoxmlPart): StoryControlFacts {
  const cached = storyControlFactsCache.get(part.root);
  if (cached) return cached;
  let bound = false;
  let contentLock = false;
  for (const entry of contentControlsIn(part.root)) {
    const properties = controlAccessProperties(entry.node);
    bound ||= bindingLocksContent(properties);
    contentLock ||= lockForbidsEdit(properties.lock);
    if (bound && contentLock) break;
  }
  const facts = { bound, contentLock };
  storyControlFactsCache.set(part.root, facts);
  return facts;
}

/** Whether any control in the story locks its content: most documents have none. */
function storyHasContentLock(part: OoxmlPart): boolean {
  return storyControlFacts(part).contentLock;
}

/**
 * The refusal a formatting command meets because the selection reaches content a control
 * locks, or null.
 *
 * Run formatting passes a lock when the host's policy allows it. The eraser also clears
 * PARAGRAPH properties, which no policy lets through a block content lock.
 */
export function contentLockFormatRefusal(
  command: EditorCommand,
  surface: PaginatedSurface,
  policy: ContentLockPolicy | undefined
): Exclude<ExecResult, { ok: true }> | null {
  if (!RUN_FORMAT_COMMANDS.has(command.type)) return null;
  const clearing = command.type === 'clearFormatting';
  // The policy lets an UNTRACKED restyle through; a proposed one is still an edit to locked
  // content, so suggesting mode keeps the lock unless the document asks for formatting
  // changes to go untracked.
  const tracked =
    surface.editingMode() === 'suggest' &&
    Boolean(surface.author()?.trim()) &&
    !surface.session.trackingSettings().doNotTrackFormatting;
  const runsPass = policy?.allowFormattingInLockedContent === true && !tracked;
  // The painter at a caret paints the WORD under it, so its lock is judged on that word.
  const range = command.type === 'pasteFormatting' ? surface.formatPainter.targetRange() : null;
  // A caret only arms a format for text typed next, and no policy lets typing into a lock.
  const { selection, cellSelection } = surface.state();
  const from = range?.from ?? selection.anchor;
  const to = range?.to ?? selection.head;
  const atCaret =
    (range !== null || !cellSelection) &&
    from.paragraphId === to.paragraphId &&
    from.offset === to.offset;
  // The eraser also writes paragraph properties, which a binding leaves free, so it is judged
  // by the store alone.
  if (!clearing && selectionReachesBoundContent(surface, range)) return BOUND_REFUSAL;
  if (runsPass && !clearing && !atCaret) return null;
  return selectionReachesContentLock(surface, runsPass, atCaret, range)
    ? { ok: false, code: 'locked', reason: LOCKED_FORMAT_REASON }
    : null;
}

/**
 * The refusal a content edit meets because the selection reaches content a control locks,
 * or null. `can` and `exec` both ask it, so a menu row that would do nothing is disabled.
 *
 * A caret at the edge of a locked inline control is free: text typed there lands outside.
 */
export function contentLockEditRefusal(
  command: EditorCommand,
  surface: PaginatedSurface
): Exclude<ExecResult, { ok: true }> | null {
  if (!CONTENT_EDIT_COMMANDS.has(command.type)) return null;
  // A section break keeps the section-break lane's own reason. That lane judges a paragraph
  // a control holds; an inline control the selection reaches is judged here, with the code
  // and reason the write returns there (`exec-document-refusal.ts`).
  if (
    command.type === 'insertBreak' &&
    (command.kind === 'section' || command.kind === 'sectionContinuous')
  ) {
    const spans = selectedSpans(surface);
    const blockHeld = spans.some((span) => {
      const part = partOfNodeId(surface.session, span.paragraphId) ?? surface.session.part();
      return heldByControl(part, span.paragraphId);
    });
    if (blockHeld) return null;
    const held =
      selectionReachesBoundContent(surface) ||
      selectionReachesContentLock(surface, false, false, null);
    return held ? { ok: false, code: 'locked', reason: LOCKED_CONTENT_BREAK_REFUSAL } : null;
  }
  if (selectionReachesBoundContent(surface)) return BOUND_REFUSAL;
  return selectionReachesContentLock(surface, false, false, null, TAKES_WHOLE.has(command.type))
    ? { ok: false, code: 'locked', reason: LOCKED_FORMAT_REASON }
    : null;
}

/**
 * Whether the selection reaches content a control locks.
 *
 * `runsPass` skips inline controls for a range (the host lets run formatting through), and
 * `atCaret` says the caret is collapsed, which no policy lets through. `removesWhole` lets a
 * deletion or a replacement through a `contentLocked` control that the range covers whole: an
 * inline control whose content it holds, or a block control whose every paragraph it holds.
 */
function selectionReachesContentLock(
  surface: PaginatedSurface,
  runsPass: boolean,
  atCaret: boolean,
  range?: { readonly from: SemanticPosition; readonly to: SemanticPosition } | null,
  removesWhole = false
): boolean {
  const spans = selectedSpans(surface, range, 'contentLock');
  const removed = removesWhole ? paragraphsOfLockedBlocksHeld(surface, spans) : NONE;
  for (const span of spans) {
    // A pure ancestry read of the story that holds the paragraph.
    const part = partOfNodeId(surface.session, span.paragraphId) ?? surface.session.part();
    if (!storyHasContentLock(part)) continue;
    // The paragraph goes with a locked block control that the removal holds whole.
    if (removed.has(span.paragraphId)) continue;
    const paragraph = findNode(part, span.paragraphId);
    if (!paragraph || paragraph.kind !== 'paragraph') continue;
    if (effectiveContentLockAt(part, span.paragraphId).content) return true;
    if (runsPass && !atCaret) continue;
    const inside = contentControlsIn(paragraph);
    if (inside.length === 0) continue;
    const offsets = paragraphOffsetIndex(paragraph);
    const caret = span.start === span.end;
    for (const entry of inside) {
      const at = offsets.spanOf(entry.node);
      if (!at) continue;
      // A caret strictly INSIDE a locked control arms a format for text that cannot be typed
      // there; at its edge the text lands outside, so the caret is free.
      const reached = caret
        ? at.start < span.start && span.start < at.end
        : at.end > span.start && at.start < span.end;
      if (!reached) continue;
      const locks = enclosingContentControls(part, entry.node.id).map(
        (control) => controlAccessProperties(control).lock
      );
      const lock = resolveContentControlLock(locks);
      // `contentLocked` lets the control be deleted, but only in its entirety (ST_Lock,
      // §17.18.49): a removal that covers the whole control is not an edit of its contents.
      if (
        removesWhole &&
        lock === 'contentLocked' &&
        span.start <= at.start &&
        at.end <= span.end
      ) {
        continue;
      }
      if (lockForbidsEdit(lock)) return true;
    }
  }
  return false;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The paragraphs of the `contentLocked` block controls that the selection holds whole, by the
 * coverage rule of the deletion planner: a paragraph counts when the selection holds all of its
 * painted text. Empty for a tracked deletion.
 */
function paragraphsOfLockedBlocksHeld(
  surface: PaginatedSurface,
  spans: readonly SelectedSpan[]
): ReadonlySet<string> {
  const first = spans[0];
  if (!first) return NONE;
  // A tracked deletion has no struck form of a whole block control: the lock refuses the
  // marks it would write inside, so a suggestion keeps the refusal.
  if (surface.editingMode() === 'suggest' && surface.author()?.trim()) return NONE;
  // A cell selection clears the text of each cell and removes no block.
  if (surface.state().cellSelection) return NONE;
  const part = partOfNodeId(surface.session, first.paragraphId) ?? surface.session.part();
  if (!storyHasContentLock(part)) return NONE;
  const layout = surface.layout();
  const covered = new Set(
    spans
      .filter(
        (span) =>
          span.start === 0 &&
          (span.end === WHOLE ||
            span.end >= paragraphTextFromLayout(layout, span.paragraphId).length)
      )
      .map((span) => span.paragraphId)
  );
  if (covered.size === 0) return NONE;
  const scope = storyScopeOfNodeId(surface.session, first.paragraphId, { kind: 'body' });
  const known = indexPositions(storyParagraphOrder(surface.session, scope));
  const held = lockedBlockControlsHeldWhole(part, covered, known);
  return new Set([...held.values()].flat());
}
