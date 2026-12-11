// Table of contents commands that need no layout: whether a refresh can run, and removal.
//
// Removal is one store op that takes the field, or the table of contents control around it,
// out whole. The text before and after the field stays.

import type { TreeApplyResult, TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SemanticPosition } from '@docx-editor.dev/core/layout';
import {
  validateTreeOp,
  type DetectedToc,
  type SelectionMark,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { resolveTocSources, tocListsCaptions } from '../store/package/toc-sources.ts';
import { detectBodyTocs, tocSimpleFieldId } from '../store/package/toc-detect.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';

export interface TocCommandDeps {
  readonly session: Pick<
    TreeDocxSessionView,
    'part' | 'documentOutline' | 'editable' | 'subscribe' | 'paragraphIds'
  >;
  readonly editingMode: () => SurfaceEditingMode;
  /** The addressed table of contents, or the one at the right-click or the caret. */
  readonly target: (tocId?: string) => DetectedToc | null;
  /** Why the surface would refuse these ops now, or null. */
  readonly writeRefusal: (ops: readonly TreeDocOp[]) => string | null;
  /**
   * Commit body ops as one undo step. `before` is where undo puts the caret back: the table
   * of contents itself, so undo returns the view to the edit rather than to wherever the
   * caret was when the menu opened.
   */
  readonly apply: (ops: readonly TreeDocOp[], before: SelectionMark | undefined) => TreeApplyResult;
  /** Called after a removal commits: the table of contents is gone, so is its menu. */
  readonly removed: () => void;
  /** Put the caret where the table of contents was. */
  readonly select: (at: SemanticPosition) => void;
  /** The table of contents the last right-click landed on, or null. */
  readonly pointedTocId: () => string | null;
  /** Publish a refusal, with a reason the user reads. */
  readonly refuse: (reason: string, raw: string) => void;
}

/** Why a table of contents cannot be removed: none is addressed, or it cannot go now. @public */
export interface TocRemovalRefusal {
  readonly code: 'notFound' | 'unsupported';
  readonly reason: string;
}

/**
 * Why Insert › Table of contents refuses: the document already has a table of contents, and a
 * second one built from the same headings repeats it.
 */
export const TOC_EXISTS_REFUSAL =
  'the document already has a table of contents; refresh it instead';

/**
 * Why Refresh table of contents refuses a table of contents it found: its switches or sources
 * are ones the editor cannot rebuild, or the field cannot be written now.
 */
export const TOC_NOT_REFRESHABLE = 'the editor cannot refresh this table of contents';

/** Why Refresh table of contents refuses in a document with no table of contents. */
export const NO_TOC_IN_DOCUMENT = 'the document has no table of contents';

const NO_TOC = 'there is no table of contents to remove';
const CANNOT_REMOVE = 'the table of contents cannot be removed';

/** Store rejections, reworded for the user. */
const REMOVAL_REFUSALS: Readonly<Record<string, string>> = {
  locked: 'the table of contents is locked',
  bound: 'the table of contents is bound to data',
  'carries-section-mark': 'the table of contents holds a section break',
  'not-a-block': 'the table of contents holds a table or a content control',
};

/**
 * A collapsed mark just outside a table of contents, for the caret and for undo: the start of
 * the paragraph after it, or the start of the paragraph before it when nothing follows.
 * Undefined when the table of contents is the whole body, so the caret stays where it is.
 */
export function tocSelectionMark(
  toc: DetectedToc,
  bodyParagraphIds: readonly string[]
): SelectionMark | undefined {
  const end = bodyParagraphIds.indexOf(toc.endParagraphId);
  const begin = bodyParagraphIds.indexOf(toc.beginParagraphId);
  const paragraphId =
    (end >= 0 ? bodyParagraphIds[end + 1] : undefined) ??
    (begin > 0 ? bodyParagraphIds[begin - 1] : undefined);
  return paragraphId === undefined ? undefined : { paragraphId, start: 0, end: 0 };
}

/**
 * Whether a refresh in `mode` rebuilds the whole result. A TOC written as a simple field
 * (`w:fldSimple`, §17.16.19) holds its result inside one paragraph, so it has no rows whose
 * page numbers could be rewritten: a page-number refresh rebuilds it.
 */
export function refreshesWhole(toc: DetectedToc, mode: 'entire' | 'pageNumbers'): boolean {
  return mode === 'entire' || tocSimpleFieldId(toc) !== undefined;
}

/**
 * `previous` after a whole refresh. A refresh rewrites a simple field as a complex field with
 * a new begin marker, so a TOC outside a content control is found by its first paragraph.
 */
export function refreshedToc(
  tocs: readonly DetectedToc[],
  previous: DetectedToc
): DetectedToc | null {
  const same = tocs.find((toc) => toc.id === previous.id);
  if (same || tocSimpleFieldId(previous) === undefined) return same ?? null;
  return tocs.find((toc) => toc.beginParagraphId === previous.beginParagraphId) ?? null;
}

export function createTocCommands(deps: TocCommandDeps) {
  /**
   * The undo mark for a command on `toc`, just outside it. A command from the table of
   * contents' own menu acts where the user pointed, so the caret moves there first. Undo then
   * returns there, in a collaboration session too, where undo restores the selection the
   * session recorded with the step.
   */
  function pointAtToc(toc: DetectedToc): SelectionMark | undefined {
    const mark = tocSelectionMark(toc, deps.session.paragraphIds());
    if (mark && deps.pointedTocId() === toc.id)
      deps.select({ paragraphId: mark.paragraphId, offset: 0 });
    return mark;
  }

  function canRefreshToc(tocId?: string): boolean {
    if (deps.editingMode() === 'view' || !deps.session.editable) return false;
    const toc = deps.target(tocId);
    if (
      !toc ||
      !resolveTocSources(deps.session.part(), deps.session.documentOutline(), toc.instruction)
    )
      return false;
    const op: TreeDocOp = { op: 'rewriteTocPageNumbers', tocId: toc.id, updates: [] };
    return validateTreeOp(deps.session.part(), op) === null;
  }

  /** The removal op and why it cannot run, if it cannot. */
  function removal(tocId?: string): {
    op?: TreeDocOp;
    toc?: DetectedToc;
    refusal: TocRemovalRefusal | null;
  } {
    const toc = deps.target(tocId);
    if (!toc) return { refusal: { code: 'notFound', reason: NO_TOC } };
    const op: TreeDocOp = { op: 'removeToc', tocId: toc.id };
    const rejection = validateTreeOp(deps.session.part(), op);
    const reason = rejection
      ? (REMOVAL_REFUSALS[rejection] ?? CANNOT_REMOVE)
      : deps.writeRefusal([op]);
    return { op, toc, refusal: reason ? { code: 'unsupported', reason } : null };
  }

  function removeTocRefusal(tocId?: string): TocRemovalRefusal | null {
    if (!deps.session.editable) return { code: 'unsupported', reason: CANNOT_REMOVE };
    return removal(tocId).refusal;
  }

  /** Remove the addressed table of contents; false, with a published refusal, when it cannot. */
  function removeToc(tocId?: string): boolean {
    const { op, toc, refusal } = removal(tocId);
    if (!op || !toc || refusal) {
      deps.refuse(refusal?.reason ?? CANNOT_REMOVE, 'table-of-contents-refused');
      return false;
    }
    // The store names where the cut was; the caret goes there, as after a deletion.
    let caret: SelectionMark | undefined;
    const stop = deps.session.subscribe((change) => {
      if (change.caret) caret = change.caret;
    });
    let applied: TreeApplyResult;
    try {
      applied = deps.apply([op], pointAtToc(toc));
    } finally {
      stop();
    }
    if (!applied.committed) {
      const reason = applied.reason ?? CANNOT_REMOVE;
      deps.refuse(REMOVAL_REFUSALS[reason] ?? reason, reason);
      return false;
    }
    if (caret) deps.select({ paragraphId: caret.paragraphId, offset: caret.start });
    deps.removed();
    return true;
  }

  /**
   * Whether the body holds a table of contents built from the document outline or `TC`
   * fields: a `TOC` field (ECMA-376 §17.16.5.68) without the `\a` or `\c` switch. A list
   * of figures or tables does not count.
   */
  function hasTableOfContents(): boolean {
    return detectBodyTocs(deps.session.part()).some((toc) => !tocListsCaptions(toc.instruction));
  }

  /** Whether a table of contents resolves for the id, the right-click, or the caret. */
  const hasTocTarget = (tocId?: string): boolean => deps.target(tocId) !== null;

  return {
    canRefreshToc,
    hasTableOfContents,
    hasTocTarget,
    pointAtToc,
    removal: { removeTocRefusal, removeToc },
  };
}
