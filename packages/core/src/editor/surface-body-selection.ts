// Select All addresses the whole w:body (CT_Body, ECMA-376 Part 1 §17.2.2).
// The native range can only cover pages that have been published and built.
import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import {
  caretAt,
  paragraphTextFromLayout,
  type SemanticSelection,
} from '../layout/semantic-interaction.ts';
import { cellSelectionRects, type CellSelection } from '../layout/semantic-cell-selection.ts';
import type { SemanticLayout, TextMeasurer } from '../layout/semantic-records.ts';
import { selectionRectsOnPages } from '../layout/selection-rects.ts';
import { wholeBodyRemoval } from '../store/store/whole-body-removal.ts';
import { selectionsEqual } from './dom-selection.ts';
import type { HistoryMark } from './surface-history-reveal.ts';
import { storyParagraphOrder } from './surface-scope.ts';
import { surfaceSelectionMarkRects } from './surface-selection-ops.ts';

interface BodySelectionHost {
  session: TreeDocxSessionView;
  shared: boolean;
  directBody(): boolean;
  layout(): SemanticLayout;
  selection(): SemanticSelection;
  order(): readonly string[];
  select(range: SemanticSelection): void;
  flush(): void;
  limit(): number | null;
  complete(): void;
  snapshot(): (() => void) | null;
  resume(limit: number): void;
}

interface BeforeClear {
  revision: number;
  body: object;
  cleared: object;
  limit: number | null;
  restore(): void;
}

export function createBodySelection(host: BodySelectionHost) {
  const { session } = host;
  let opening: SemanticSelection | undefined;
  let saved: BeforeClear | undefined;

  function pending(range = host.selection()): boolean {
    return host.limit() !== null && !!opening && selectionsEqual(opening, range);
  }

  function order(mark: HistoryMark | null = host.selection()) {
    return mark && 'anchor' in mark && pending(mark)
      ? storyParagraphOrder(session, { kind: 'body' })
      : host.order();
  }

  // Keep the true endpoint for editing and history. Mirror only through
  // the last available w:p (CT_P, §17.3.1.22), advancing it after each pass.
  function paintedSelection(): SemanticSelection {
    const selection = host.selection();
    if (!pending(selection)) return selection;
    const id = host.order().at(-1);
    if (!id || id === selection.head.paragraphId) return selection;
    return {
      anchor: selection.anchor,
      head: { paragraphId: id, offset: paragraphTextFromLayout(host.layout(), id).length },
    };
  }

  function selectAll() {
    if (host.limit() !== null && !host.shared && host.directBody()) {
      host.flush();
      const whole = wholeBodyRemoval(session.part());
      if (whole) {
        opening = { anchor: { paragraphId: whole.first.id, offset: 0 }, head: whole.end };
        host.select(opening);
        return;
      }
    }
    host.complete();
    const ids = host.order();
    const first = ids[0],
      last = ids.at(-1);
    if (first && last)
      host.select({
        anchor: { paragraphId: first, offset: 0 },
        head: { paragraphId: last, offset: paragraphTextFromLayout(host.layout(), last).length },
      });
  }

  function remove(): ReturnType<typeof wholeBodyRemoval> {
    if (!host.directBody()) return null;
    const whole = wholeBodyRemoval(session.part(), host.selection());
    if (!whole || host.shared) return whole;
    const restore = host.snapshot();
    if (restore)
      saved = {
        revision: session.packageRevision(),
        body: session.part().root,
        cleared: whole.remaining.root,
        limit: host.limit(),
        restore,
      };
    return whole;
  }

  // Keep one set of pagination checkpoints for this exact undo/redo pair.
  // Normal layout still checks keys, fonts and page geometry before reuse.
  function beforeLayout(revision: number) {
    if (!saved) return;
    const root = session.part().root;
    if (revision === saved.revision && root === saved.body) return;
    if (revision === saved.revision + 1 && root === saved.cleared) return;
    if (revision === saved.revision + 2 && root === saved.body) {
      saved.restore();
      saved.revision = revision;
      if (saved.limit !== null) host.resume(saved.limit);
    } else saved = undefined;
  }

  // Use the materialized set to avoid a scrollTop read on every arrow key.
  function pagesBuilt(pages: ReadonlySet<number> | undefined) {
    if (!pages) return true;
    const shown = paintedSelection();
    for (const position of [shown.anchor, shown.head]) {
      const caret = caretAt(host.layout(), position);
      if (caret && !pages.has(caret.pageIndex)) return false;
    }
    return true;
  }

  // Only materialized pages need rectangles. A scroll repaints those that enter the viewport.
  function overlay(
    layout: SemanticLayout,
    cells: CellSelection | null,
    retained: SemanticSelection | null,
    measurer: TextMeasurer,
    pages: ReadonlySet<number> | undefined
  ) {
    if (cells)
      return cellSelectionRects(layout, cells.cellIds).filter(
        (rect) => !pages || pages.has(rect.pageIndex)
      );
    if (retained)
      return selectionRectsOnPages(host.layout(), retained, host.order(), measurer, pages);
    return surfaceSelectionMarkRects(
      host.layout(),
      paintedSelection(),
      host.order,
      measurer,
      pages
    );
  }

  function settleSelectionLayout() {
    if (pending()) host.complete();
  }
  return {
    pending,
    order,
    paintedSelection,
    selectAll,
    remove,
    beforeLayout,
    pagesBuilt,
    overlay,
    settleSelectionLayout,
  };
}
