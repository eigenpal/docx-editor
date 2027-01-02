// Backspace and Delete of one character, and the caret after a word deletion
// (paginated-surface seam).
//
// Removed content closes up. A tracked deletion keeps the content as struck text or a struck
// paragraph mark, and content that was already deleted stays too. Backspace always lands
// before the reach, so it walks over kept content on its own. Delete moves the caret past the
// kept content, so the next Delete reaches the next live character.

import { characterReach } from '../layout/grapheme.ts';
import type { SemanticPosition, SemanticSelection } from '@docx-editor.dev/core/layout';
import {
  findNode,
  paragraphTextOf,
  parentNodeOf,
  type OoxmlPart,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { paragraphMarkDeleted } from '../layout/revision-visibility.ts';
import {
  contentControlPropertiesOf,
  contentControlsIn,
} from '../store/package/content-control-nodes.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { isShowingInlinePlaceholder } from '../store/store/tree-op-nodes.ts';
import { noteEmptiedPrompt } from './surface-prompt-deletion.ts';
import type { SurfaceCommitOptions } from './surface-commit-state.ts';
import { collapsedAt } from './surface-selection-ops.ts';

type Direction = 'backward' | 'forward';

/** The inline control kinds a reader types a value into. */
const TYPED_VALUE_KINDS: ReadonlySet<string> = new Set(['plainText', 'date', 'comboBox']);

/**
 * What Backspace or Delete does at the edge of an inline control that takes a typed value: a
 * plain text (`w:text`, ECMA-376 Part 1, §17.5.2.44), date (§17.5.2.7) or combo box (§17.5.2.5)
 * control. Backspace at the start of its value and Delete at the end of it stop there (`stop`):
 * the caret is in the field, and the text beside the field is not what the key aims at. In an
 * empty control the key removes the control (`remove`). Null for any other caret.
 */
function valueControlEdge(
  part: OoxmlPart,
  position: SemanticPosition,
  direction: Direction
): { readonly kind: 'stop' } | { readonly kind: 'remove'; readonly controlId: string } | null {
  const paragraph = findNode(part, position.paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return null;
  const controls = contentControlsIn(paragraph);
  if (controls.length === 0) return null;
  const offsets = paragraphOffsetIndex(paragraph);
  for (const { node } of controls) {
    const properties = contentControlPropertiesOf(node);
    // A prompt is not a value: the prompt rule (`surface-prompt-deletion.ts`) owns it.
    if (!TYPED_VALUE_KINDS.has(properties.type ?? '') || isShowingInlinePlaceholder(node)) continue;
    const span = offsets.spanOf(node);
    if (!span || proposedForDeletion(part, node.id)) continue;
    if (span.start === span.end && span.start === position.offset)
      return { kind: 'remove', controlId: node.id };
    const edge = direction === 'backward' ? span.start : span.end;
    if (span.start < span.end && edge === position.offset) return { kind: 'stop' };
  }
  return null;
}
/** Whether a node sits inside a proposed deletion (`w:del`), which a press steps over. */
function proposedForDeletion(part: OoxmlPart, id: string): boolean {
  for (let node = parentNodeOf(part, id); node; node = parentNodeOf(part, node.id)) {
    if (node.kind === 'revisionDelete') return true;
    if (node.kind === 'paragraph') return false;
  }
  return false;
}

/** The typed-value inline control whose whole value `start`..`end` is, or undefined. */
function wholeValueControl(
  part: OoxmlPart,
  paragraphId: string,
  start: number,
  end: number
): string | undefined {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return undefined;
  const offsets = paragraphOffsetIndex(paragraph);
  for (const { node } of contentControlsIn(paragraph)) {
    const properties = contentControlPropertiesOf(node);
    if (!TYPED_VALUE_KINDS.has(properties.type ?? '') || isShowingInlinePlaceholder(node)) continue;
    const span = offsets.spanOf(node);
    if (span?.start === start && span.end === end) return node.id;
  }
  return undefined;
}

/** Notes the emptied control when the press brought its prompt back (`w:showingPlcHdr`). */
function noteIfEmptied(part: OoxmlPart | null, paragraphId: string, controlId: string): void {
  const paragraph = part ? findNode(part, paragraphId) : null;
  if (!part || !paragraph || paragraph.kind !== 'paragraph') return;
  const control = contentControlsIn(paragraph).find(({ node }) => node.id === controlId)?.node;
  if (!control || !contentControlPropertiesOf(control).showingPlaceholder) return;
  const span = paragraphOffsetIndex(paragraph).spanOf(control);
  if (span) noteEmptiedPrompt(part, controlId, span.start);
}

type Armed = SurfaceCommitOptions['rearmPending'];

/** What the deletion lane borrows from the mount closure. `R` is the store's apply result. */
export interface SurfaceCharacterDeletionDeps<R> {
  /** Paragraph text in caret offsets, as the layout reads it. */
  textOf(paragraphId: string): string;
  /** The story part that holds a paragraph. */
  partOf(paragraphId: string): OoxmlPart | null;
  /** Applies `ops` with the selection mark, and with `caret` as the redo caret when named. */
  applyOps(ops: readonly TreeDocOp[], caret?: SemanticPosition): R;
  /** Whether edits are tracked: suggesting mode with an author. */
  tracking(): boolean;
  /** Whether two paragraphs sit in different table cells. */
  crossesTableCell(first: string, second: string): boolean;
  /**
   * Whether the text typed last ends at the caret and stays outside a control that starts there
   * (`w:sdt`, CT_SdtRun, ECMA-376 Part 1, §17.5.2.31). Backspace then deletes that text.
   */
  typedBeside(): boolean;
  /** Moves the caret without an edit. */
  select(selection: SemanticSelection): void;
  commit(
    run: () => R,
    after: (() => SemanticSelection) | undefined,
    options: SurfaceCommitOptions
  ): void;
}

export function createSurfaceCharacterDeletion<R>(deps: SurfaceCharacterDeletionDeps<R>) {
  function nodeOf(paragraphId: string) {
    const part = deps.partOf(paragraphId);
    return part ? findNode(part, paragraphId) : null;
  }

  function valueEdge(position: SemanticPosition, direction: Direction) {
    const part = deps.partOf(position.paragraphId);
    if (!part || (direction === 'backward' && deps.typedBeside())) return null;
    return valueControlEdge(part, position, direction);
  }

  /** The paragraph's length in the store. The layout is not rebuilt until after the commit. */
  function lengthOf(paragraphId: string): number | null {
    const part = deps.partOf(paragraphId);
    return part ? (paragraphTextOf(part, paragraphId)?.length ?? null) : null;
  }

  /**
   * Commits ops that delete `position.offset` to `end` forward. The caret goes past the part
   * of the reach that the paragraph still holds, or to `stay` when it holds none. A tracked
   * deletion keeps the characters (ECMA-376 Part 1, 17.13.5.14 del, `CT_RunTrackChange`).
   */
  function commitForward(
    ops: readonly TreeDocOp[],
    position: SemanticPosition,
    end: number,
    options: SurfaceCommitOptions,
    stay = position
  ): void {
    let before: number | null = null;
    deps.commit(
      () => {
        // Read inside the commit, after buffered typing has landed.
        before = lengthOf(position.paragraphId);
        return deps.applyOps(ops);
      },
      () => {
        const after = lengthOf(position.paragraphId);
        if (before === null || after === null) return collapsedAt(stay);
        const reach = end - position.offset;
        // Removed characters close up, so the reach minus the removed length stays in the
        // paragraph, on text that is struck or was already deleted.
        const kept = Math.max(0, Math.min(reach, reach - (before - after)));
        return collapsedAt(kept > 0 ? { ...position, offset: position.offset + kept } : stay);
      },
      options
    );
  }

  return {
    /**
     * Whether a press at `position` meets the edge of a typed value (`valueControlEdge`). At a
     * paragraph edge that press stays in the control instead of joining paragraphs.
     */
    atValueEdge(position: SemanticPosition, direction: Direction): boolean {
      return valueEdge(position, direction) !== null;
    },

    /** One Backspace or Delete at `position`. A forward caret falls back to `stay`. */
    deleteCharacter(
      position: SemanticPosition,
      direction: Direction,
      armed: Armed,
      stay?: SemanticPosition
    ): void {
      const part = deps.partOf(position.paragraphId);
      const edge = valueEdge(position, direction);
      if (edge?.kind === 'stop') return;
      if (edge?.kind === 'remove') {
        const ops: TreeDocOp[] = [
          { op: 'removeContentControl', controlId: edge.controlId, keepContent: false },
        ];
        deps.commit(
          () => deps.applyOps(ops, position),
          () => collapsedAt(position),
          { rearmPending: armed }
        );
        return;
      }
      const text = deps.textOf(position.paragraphId);
      const { start, end } = characterReach(text, position.offset, direction);
      const ops: TreeDocOp[] = [
        { op: 'deleteText', paragraphId: position.paragraphId, start, end },
      ];
      const options = { rearmPending: armed, deleteDirection: direction };
      const emptying = part && wholeValueControl(part, position.paragraphId, start, end);
      // An emptied value shows its prompt again, and the caret goes to the prompt's start.
      if (direction === 'forward' && !emptying) commitForward(ops, position, end, options, stay);
      else {
        const target = { ...position, offset: start };
        deps.commit(
          () => deps.applyOps(ops, target),
          () => collapsedAt(target),
          options
        );
      }
      if (emptying)
        noteIfEmptied(deps.partOf(position.paragraphId), position.paragraphId, emptying);
    },

    /** Ctrl+Backspace or Ctrl+Delete of `start` to `end`. The caret lands as for one character. */
    commitWord(
      paragraphId: string,
      start: number,
      end: number,
      direction: Direction,
      armed: Armed
    ): void {
      const ops: TreeDocOp[] = [{ op: 'deleteText', paragraphId, start, end }];
      const options = { rearmPending: armed };
      if (direction === 'forward') {
        return commitForward(ops, { paragraphId, offset: start }, end, options);
      }
      const target = { paragraphId, offset: start };
      deps.commit(
        () => deps.applyOps(ops),
        () => collapsedAt(target),
        options
      );
    },

    /**
     * Backspace or Delete across the mark that ends `first`, toward `second`, in suggesting
     * mode. A mark that is already deleted or moved away (ECMA-376 Part 1, 17.13.5.15 del and
     * 17.13.5.21 moveFrom, both `CT_TrackChange`) is stepped over, as deleted text is, instead
     * of deleted again under a new author. The caret moves to `landing`, or stays when the
     * mark ends a table cell. Returns false when the mark is live and the key deletes it.
     */
    stepOverStruckMark(first: string, second: string, landing: SemanticPosition): boolean {
      const paragraph = deps.tracking() ? nodeOf(first) : null;
      if (!paragraph || !paragraphMarkDeleted(paragraph)) return false;
      if (!deps.crossesTableCell(first, second)) deps.select(collapsedAt(landing));
      return true;
    },

    /**
     * The caret after Delete at the end of `position`'s paragraph. A join closes up and the
     * caret stays: the join removes `nextId`, which is how this tells the two apart. A tracked
     * deletion keeps both paragraphs and strikes the mark, so the caret moves to the next one.
     */
    pastKeptMark(position: SemanticPosition, nextId: string): SemanticPosition {
      const paragraph = nodeOf(position.paragraphId);
      return paragraph && paragraphMarkDeleted(paragraph) && nodeOf(nextId)
        ? { paragraphId: nextId, offset: 0 }
        : position;
    },
  };
}
