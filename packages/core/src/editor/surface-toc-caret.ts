// Where the caret may stand in and around a generated table of contents (TOC field; ECMA-376
// Part 1, 17.16.5.68). Rows take the caret but refuse writes; the paint-only placeholder of an
// empty TOC takes no caret at all.
import { controlStartPage } from './surface-toc-boundary.ts';
import { emptyTocControlIds, emptyTocOwningParagraph } from './surface-toc-empty.ts';
import type { PaginatedSurfaceOptions } from './paginated-surface-options.ts';
import { textFormTranslate } from './text-form-field-translations.ts';
import {
  emptyTocPlaceholderParagraphIds,
  type SemanticLayout,
  type SemanticPosition,
  type SemanticSelection,
} from '@docx-editor.dev/core/layout';
import {
  detectBodyTocs,
  type DetectedToc,
  type OoxmlPart,
  type SelectionMark,
} from '@docx-editor.dev/core/store';
import type { NavigationCommand } from '../layout/semantic-interaction.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import { paragraphLength } from '../store/store/tree-op-segments.ts';
import { collapsedAt } from './surface-selection-ops.ts';
import {
  selectionTouchesTocRange,
  tocAtPosition,
  tocAtCaret,
  tocControlId,
  tocParagraphRanges,
} from './surface-toc-ranges.ts';

/** The paint-only placeholder paragraph of an empty TOC, which takes no caret. */
export function tocRefusesCaret(part: OoxmlPart, position: SemanticPosition): boolean {
  // Text before the field in the same paragraph is ordinary text, so only the field counts.
  return (
    emptyTocPlaceholderParagraphIds(part).has(position.paragraphId) &&
    tocAtPosition(part, position) !== undefined
  );
}

/** The TOC that holds an end of the selection, by the same edge rule as the write lock. */
export function tocAtSelectionEnd(
  part: OoxmlPart,
  selection: SemanticSelection
): DetectedToc | undefined {
  for (const end of [selection.head, selection.anchor]) {
    if (selectionTouchesTocRange(part, collapsedAt(end))) {
      const toc = tocAtPosition(part, end);
      if (toc) return toc;
    }
  }
  return undefined;
}

/**
 * Whether either end of `selection` is in the rows of `toc`. A rebuild replaces those rows,
 * so an end there would be left in a removed paragraph.
 */
export function selectionEndInToc(
  part: OoxmlPart,
  selection: SemanticSelection,
  toc: DetectedToc
): boolean {
  return [selection.anchor, selection.head].some(
    (end) => tocAtSelectionEnd(part, collapsedAt(end))?.id === toc.id
  );
}

/**
 * The first caret position inside a TOC's rows. The edge before a field that begins in its
 * first row is outside it, so the caret goes one step in, where a write is refused.
 */
export function firstTocRowCaret(part: OoxmlPart, toc: DetectedToc): SemanticPosition | undefined {
  const range = tocParagraphRanges(part).find(
    (entry) => entry.toc.id === toc.id && toc.resultParagraphIds.includes(entry.paragraphId)
  );
  if (!range) return undefined;
  for (const offset of [range.start, range.start + 1]) {
    const at = { paragraphId: range.paragraphId, offset };
    if (
      offset <= range.end &&
      !tocRefusesCaret(part, at) &&
      selectionTouchesTocRange(part, collapsedAt(at))
    )
      return at;
  }
  return undefined;
}

/**
 * A caret next to a TOC that has no row to take it: the start of the next body paragraph after
 * the table; at the end of the body, the end of the paragraph before it; when the table is the
 * whole body, the end of its own closing paragraph, after the field end.
 */
export function caretBesideToc(
  part: OoxmlPart,
  paragraphIds: readonly string[],
  toc: DetectedToc
): SemanticPosition | undefined {
  const endOf = (paragraphId: string): SemanticPosition | undefined => {
    const paragraph = findNode(part, paragraphId);
    return paragraph?.kind === 'paragraph'
      ? { paragraphId, offset: paragraphLength(paragraph) }
      : undefined;
  };
  const end = paragraphIds.indexOf(toc.endParagraphId);
  const after = end < 0 ? undefined : paragraphIds[end + 1];
  if (after !== undefined) return { paragraphId: after, offset: 0 };
  const begin = paragraphIds.indexOf(toc.beginParagraphId);
  const before = begin <= 0 ? undefined : paragraphIds[begin - 1];
  return before !== undefined ? endOf(before) : endOf(toc.endParagraphId);
}

/** Motions toward the start of the story. */
const BACKWARD_MOTIONS: ReadonlySet<NavigationCommand> = new Set([
  'left',
  'wordLeft',
  'lineStart',
  'up',
  'pageUp',
  'documentStart',
  'paragraphStart',
]);
/** Motions that jump to a place rather than step from the caret, so repeating them stays. */
const JUMP_MOTIONS: ReadonlySet<NavigationCommand> = new Set([
  'documentStart',
  'documentEnd',
  'pageUp',
  'pageDown',
]);
const samePosition = (a: SemanticPosition, b: SemanticPosition): boolean =>
  a.paragraphId === b.paragraphId && a.offset === b.offset;

/**
 * Where a motion that landed on an empty TOC's placeholder settles, or null to stay. It keeps
 * moving the same way, and a jump or a motion that cannot go on steps back the other way.
 */
export function pastEmptyTocPlaceholder<
  M extends { readonly position: SemanticPosition; readonly desiredX: number | null },
>(
  landed: M,
  command: NavigationCommand,
  refuses: (position: SemanticPosition) => boolean,
  step: (from: M, motion: NavigationCommand) => M | null
): M | null {
  const settle: NavigationCommand = BACKWARD_MOTIONS.has(command) ? 'right' : 'left';
  let motion: NavigationCommand = JUMP_MOTIONS.has(command) ? settle : command;
  let moved = landed;
  for (let count = 0; count < 6 && refuses(moved.position); count += 1) {
    const next = step(moved, motion);
    if (next && !samePosition(next.position, moved.position)) {
      moved = next;
      continue;
    }
    if (motion === settle) break;
    motion = settle;
  }
  return refuses(moved.position) ? null : moved;
}

/**
 * Mark the link under the pointer in a TOC row, so it shows the text cursor: it follows only
 * on Ctrl/Cmd+click. The caller resolves the row from the model, because a row that shares its
 * paragraph with text before the field is not a read-only paragraph to paint.
 */
export function markTocRowLink(target: Element | null): void {
  const link = target?.closest?.('a.docx-hyperlink');
  if (link && !link.hasAttribute('data-docx-toc-link')) link.setAttribute('data-docx-toc-link', '');
}

/**
 * The TOC a context menu addressed, while the selection is the one the menu opened on or an
 * end of it is still in that TOC. A target left from a menu closed before the caret moved
 * away addresses nothing, so a later refresh from the toolbar does not move the caret.
 */
export function liveMenuTocId(
  part: OoxmlPart,
  selection: SemanticSelection,
  menuTocId: string | null,
  menuSelection: SemanticSelection
): string | null {
  if (menuTocId === null) return null;
  const same =
    samePosition(selection.anchor, menuSelection.anchor) &&
    samePosition(selection.head, menuSelection.head);
  return same || tocAtSelectionEnd(part, selection)?.id === menuTocId ? menuTocId : null;
}

/** The undo mark of a refresh from the menu: the caret, when it is in that TOC's rows. */
export function menuUndoMark(
  part: OoxmlPart,
  selection: SemanticSelection,
  toc: DetectedToc
): SelectionMark | undefined {
  const { paragraphId, offset } = selection.head;
  return tocAtSelectionEnd(part, collapsedAt(selection.head))?.id === toc.id
    ? { paragraphId, start: offset, end: offset }
    : undefined;
}

/** The TOC whose label tab chrome carries the id `controlId`. */
export function tocOfTabControl(part: OoxmlPart, controlId: string): DetectedToc | undefined {
  return detectBodyTocs(part).find((candidate) => tocControlId(candidate, part) === controlId);
}

/**
 * Gives both buttons on the TOC label the state of the context menu command:
 * disabled, with the reason as its tooltip, when the refresh command is refused. Otherwise the
 * tooltip is the command's whole name, as a button in a narrow margin shows only its short
 * word, or the start of it.
 */
export function markTocTabRefresh(
  chrome: HTMLElement,
  refusal: string | null,
  translate?: (key: string) => string
): void {
  const tab = chrome.querySelector<HTMLElement>('.docx-toc-tab');
  if (!tab) return;
  const t = textFormTranslate(translate);
  const group = t('toc.tabLabel');
  if (tab.getAttribute('aria-label') !== group) tab.setAttribute('aria-label', group);
  for (const button of tab.querySelectorAll<HTMLButtonElement>('button')) {
    const customize = button.dataset.docxCcWidget === 'tocCustomize';
    const label = t(customize ? 'toc.customize' : 'toc.update');
    if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
    const title = refusal ?? (customize ? label : t('toc.refresh'));
    if (button.title !== title) button.title = title;
    if ((button.dataset.disabledReason ?? null) === refusal) continue;
    button.disabled = refusal !== null;
    if (refusal === null) delete button.dataset.disabledReason;
    else button.dataset.disabledReason = refusal;
  }
}

/**
 * Chrome sends `mousedown` and then `contextmenu` for one right-click. Repainting on the
 * pointermove that enters a TOC replaced the node the gesture started on, and the
 * `contextmenu` that followed fired on a detached element, so it never bubbled to this
 * layer and the first right-click on a TOC did nothing. So hover moves attributes only.
 */
export function paintTocTabState(
  controls: Iterable<HTMLElement>,
  part: OoxmlPart,
  selection: SemanticSelection,
  currentLayout: SemanticLayout,
  hoveredTocControlId: string | null,
  showAllContentControls: boolean,
  refresh: PaginatedSurfaceOptions['tocRefresh'],
  translate: PaginatedSurfaceOptions['translate']
): void {
  // The caret's TOC shows its boundary and label tab: where a write at the caret is
  // refused, and in a paragraph of the TOC's own `w:sdt` (`CT_SdtBlock`, ECMA-376
  // §17.5.2.29) with `w:docPartObj` (`CT_SdtDocPart`, §17.5.2.13) that holds no field
  // text, such as its heading, as hover does. An empty TOC has no row, so its heading
  // counts too. Set here, not painted, as hover is.

  const caretToc =
    tocAtCaret(part, selection.head) ?? emptyTocOwningParagraph(part, selection.head.paragraphId);
  const caretTocId = caretToc ? tocControlId(caretToc, part) : null;
  const emptyIds = emptyTocControlIds(part);
  // Written only when a value changes: this runs on every overlay render, typing included.
  const toggle = (element: HTMLElement, name: string, on: boolean) => {
    if (element.hasAttribute(name) !== on) element.toggleAttribute(name, on);
  };
  // A tab shows for the caret's TOC, and for a hovered empty one: each gets the refusal of
  // the refresh command, read once per TOC.
  const refusals = new Map<string, string | null>();
  const refusalOf = (controlId: string): string | null => {
    if (!refusals.has(controlId)) {
      const toc = controlId === caretTocId ? caretToc : tocOfTabControl(part, controlId);
      refusals.set(controlId, toc ? (refresh?.refusal(toc.id) ?? null) : null);
    }
    return refusals.get(controlId)!;
  };
  for (const chrome of controls) {
    const id = chrome.getAttribute('data-docx-content-control');
    const empty = id !== null && emptyIds.has(id);
    toggle(chrome, 'data-toc-empty', empty);
    toggle(chrome, 'data-active', id === caretTocId);
    const start = id === null ? null : controlStartPage(currentLayout, id);
    const pageIndex = Number(chrome.closest<HTMLElement>('.docx-page')?.dataset.pageIndex);
    toggle(chrome, 'data-toc-continued', start !== null && pageIndex !== start);
    if (id !== null && (id === caretTocId || (empty && id === hoveredTocControlId)))
      markTocTabRefresh(chrome, refusalOf(id), translate);
    toggle(chrome, 'data-hover', id === hoveredTocControlId);
    // Show-all keeps every boundary visible on its own account; only the hover- and
    // caret-owned visibility goes back off here.
    const visible = id === hoveredTocControlId || id === caretTocId;
    if (visible || !showAllContentControls) toggle(chrome, 'data-boundary-visible', visible);
  }
}
