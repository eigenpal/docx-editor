// Bookmarks on the paginated surface: list them, add one at the selection, delete one, jump to
// one, and show where they are.
//
// THE NAME IS DOCUMENT-WIDE. A bookmark can live in the body, a header, a footer or a note, and
// one name means one bookmark across all of them. Adding a name that another story already
// declares moves it: the other story's markers are removed and the new pair is written in the
// story the selection is in, in ONE transaction, so the move is one undo step.
//
// THE MARKS ARE FURNITURE. With "Show bookmarks" on, a gray bracket is painted at each visible
// bookmark's start and end, and an I-beam at a point bookmark, in an overlay sheet BESIDE the
// pages. Nothing is added to the editable DOM, so selection mapping, hit testing and the caret
// never see the marks, and they are never part of the document or its export. They print only
// when the host asks (`BookmarkMarkOptions.print`). Hidden bookmarks (names starting with an
// underscore) are not shown unless the host includes them. Marks are painted in the main text,
// headers and footers (on every page that shows them), footnotes and endnotes. The sheet
// takes no pointer events, but a host can turn them on for one mark (a tooltip): a press on a
// mark then never reaches the pages, so it cannot move the caret.

import type { SurfaceOverlayFrame } from './surface-overlay-sheet.ts';
import { bookmarkCells, columnContains } from '../store/package/bookmark-columns.ts';
import { bookmarkColumnRange } from '../store/package/bookmark-list.ts';
import { bookmarkCellSelection } from './bookmark-cell-selection.ts';
import type { CellSelection } from '../layout/semantic-cell-selection.ts';
import type { SemanticLayout, SemanticSelection } from '@docx-editor.dev/core/layout';
import {
  bookmarkNameKey,
  bookmarkNameProblem,
  listBookmarks,
  withoutBookmarkInPart,
  type BookmarkNameProblem,
  type OoxmlPackage,
  type BookmarkRecord,
  type OoxmlPart,
  type StoryScope,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import type {
  BookmarkPlace,
  BookmarkStory,
  BookmarkSummary,
} from '../contracts/editor-bookmarks.ts';
import type { BookmarkMarkInfo, BookmarkMarkOptions } from './docx-editor-types.ts';
import type { PaginatedSurfaceOptions } from './paginated-surface-options.ts';
import { paragraphIndexIn } from '../layout/document-order.ts';
import { createNestedFieldResultsScope, type FieldResultsScope } from './field-results-scope.ts';
import { currentFieldResultsMode } from '../store/package/field-result-mode.ts';
import {
  storyParagraphOrder,
  storyScopeOfPartName,
  type StoryScopeLookup,
} from './surface-scope.ts';
import { storyCaretAt, type StoryCaret } from './surface-story-geometry.ts';

/** What the bookmark lane reads from and writes through. */
export interface SurfaceBookmarkDeps {
  readonly session: StoryScopeLookup & {
    storyParts(): readonly OoxmlPart[];
    packageRevision(): number;
    paragraphIdsIn(scope?: StoryScope): string[];
    applyTreeOps(
      ops: readonly TreeDocOp[],
      before?: unknown,
      after?: unknown,
      scope?: StoryScope,
      options?: { readonly packageEdits?: readonly ((pkg: OoxmlPackage) => OoxmlPackage)[] }
    ): { readonly committed: boolean; readonly reason?: string };
  };
  readonly storyScope: () => StoryScope;
  readonly orderedRange: () => {
    readonly from: { readonly paragraphId: string; readonly offset: number };
    readonly to: { readonly paragraphId: string; readonly offset: number };
  };
  /**
   * Why a write cannot happen now, or null. Without `named` it is a write at the selection;
   * with it, the removal of the bookmark with that name, wherever the selection is.
   */
  readonly writeRefusal: (named?: string) => string | null;
  readonly commit: (run: () => boolean, selectionAfter?: () => SemanticSelection | null) => void;
  /** Jump; with `orShow`, a story that cannot be opened is only scrolled to (`'shown'`). */
  readonly goToPosition: (
    position: { paragraphId: string; offset: number },
    options?: { readonly orShow?: boolean; readonly center?: boolean }
  ) => boolean | 'shown';
  readonly setSelection: (selection: SemanticSelection) => void;
  readonly layout: (through?: { paragraphId: string; offset: number }) => SemanticLayout;
  readonly holdsCellSelection: () => boolean;
  readonly setCellSelection: (selection: CellSelection) => void;
  /** Settle pending input and layout before the marks change. */
  readonly beforeChange: () => void;
  readonly repaint: () => void;
  /** `showBookmarks`: whether the marks start shown; `bookmarkMarks`: the host's mark options. */
  readonly options: Pick<
    PaginatedSurfaceOptions,
    'showBookmarks' | 'bookmarkMarks' | 'fieldResults'
  >;
}

/** One painted mark: which bookmark, which edge, and where. */
export interface BookmarkMark extends BookmarkMarkInfo {
  readonly paragraphId: string;
  readonly offset: number;
  /**
   * The header or footer part of a mark painted on every page that shows that header or
   * footer. Its geometry is relative to that story's box on each page.
   */
  readonly repeats?: string;
}

/** The surface's bookmark lane. */
export interface SurfaceBookmarks {
  /** Every bookmark in the document: body first, then headers, footers and notes. */
  list(): readonly BookmarkSummary[];
  /** Why `insert(name)` would be refused now, or null. */
  insertRefusal(name: string): string | null;
  /** Bookmark the selection under `name`, moving a bookmark that already has it. */
  insert(name: string): boolean;
  /** Remove the bookmark with this name, compared without case, and its copies. */
  remove(name: string): boolean;
  /** Keep the first bookmark with this name and remove its copies, in one transaction. */
  keepFirst(name: string): boolean;
  /** Why a bookmark write cannot happen now, or null; see the dependency of this name. */
  writeRefusal(named?: string): string | null;
  /** Select the bookmark's range and scroll it into view. */
  goTo(name: string): boolean;
  /** Whether the marks are shown. */
  shown(): boolean;
  setShown(shown: boolean): void;
  /** Paint the marks for one rendered frame. */
  paint(frame: SurfaceOverlayFrame): void;
}

const PROBLEM_REASONS: Record<BookmarkNameProblem, string> = {
  empty: 'a bookmark needs a name',
  tooLong: 'a bookmark name has at most 40 characters',
  invalidStart: 'a bookmark name starts with a letter',
  invalidCharacter: 'a bookmark name holds only letters, digits and underscores',
};

/** Why a name cannot be written, as a refusal reason, or null. */
export function bookmarkNameRefusal(name: string): string | null {
  const problem = bookmarkNameProblem(name);
  if (problem) return PROBLEM_REASONS[problem];
  // Hidden names are for the application's own bookmarks; a person names a visible one.
  return name.startsWith('_') ? 'a bookmark name starts with a letter' : null;
}

export const CELL_BOOKMARK_REFUSAL =
  'a bookmark needs a text selection instead of a cell selection';

interface Located {
  readonly record: BookmarkRecord;
  readonly part: OoxmlPart;
  readonly storyKey: string;
  readonly scope: StoryScope;
  readonly partName: string;
  readonly place: BookmarkPlace;
}

interface Directory {
  readonly mode: ReturnType<typeof currentFieldResultsMode>;
  readonly entries: readonly Located[];
  readonly names: ReadonlyMap<string, { first: Located; copies: number }>;
}

// The session publishes one frozen list for the live package. The write gate
// and read facade share it. No directory follows a part into the undo stack.
const directories = new WeakMap<readonly OoxmlPart[], Directory>();

// Keep one generation of records for each live session. A package
// can have more headers and notes than fit in the shared pair reader. Replace
// the weak keys at each directory build, including after a field view change.
type StoryRecords = WeakMap<OoxmlPart, readonly BookmarkRecord[]>;
// The surface copies the session to gate writes. Both readers keep the
// same storyParts closure, which belongs to exactly one live session.
const lastStories = new WeakMap<
  StoryScopeLookup['storyParts'],
  { mode: Directory['mode']; records: StoryRecords }
>();

// Match w:bookmarkStart (CT_Bookmark, ECMA-376 Part 1 §17.13.6.2) with
// w:bookmarkEnd (CT_MarkupRange, §17.13.6.1). Preserve the first record in
// story order and count copies in the same part and across other parts.
function directory(session: StoryScopeLookup): Directory {
  const parts = session.storyParts();
  const mode = currentFieldResultsMode();
  const cached = directories.get(parts);
  if (cached?.mode === mode) return cached;
  const entries: Located[] = [];
  const names = new Map<string, { first: Located; copies: number }>();
  const previous = lastStories.get(session.storyParts);
  const records: StoryRecords | undefined = parts.length > 1 ? new WeakMap() : undefined;
  for (const part of parts) {
    const known = previous?.mode === mode ? previous.records.get(part) : undefined;
    const bookmarks = known ?? listBookmarks(part);
    records?.set(part, bookmarks);
    if (!bookmarks.length) continue;
    const scope = storyScopeOfPartName(session, part.name, { kind: 'body' });
    const place = placeOf(scope, part);
    const storyKey = JSON.stringify(scope);
    for (const record of bookmarks) {
      const entry = { record, part, scope, storyKey, partName: part.name, place };
      entries.push(entry);
      const key = bookmarkNameKey(record.name);
      const prior = names.get(key);
      if (prior) prior.copies += record.copies;
      else names.set(key, { first: entry, copies: record.copies });
    }
  }
  if (records) lastStories.set(session.storyParts, { mode, records });
  else if (previous) lastStories.delete(session.storyParts);
  const result = { mode, entries, names };
  directories.set(parts, result);
  return result;
}

// A saved w:fldSimple (CT_SimpleField, ECMA-376 Part 1 §17.16.19) can
// precede a bookmark. Use the same offset mode for the facade's command
// checks and the surface, even inside another editor's selection event.
const fieldScopes = new WeakMap<StoryScopeLookup['storyParts'], FieldResultsScope>();

export function bookmarkCount(session: StoryScopeLookup, name: string): number {
  const scope = fieldScopes.get(session.storyParts);
  const read = () => directory(session).names.get(bookmarkNameKey(name))?.copies ?? 0;
  return scope ? scope.run(read) : read();
}

/** A header or footer part's root says which; notes say their kind in the scope. */
function placeOf(scope: StoryScope, part: OoxmlPart): BookmarkPlace {
  if (scope.kind === 'body') return 'body';
  if (scope.kind === 'notesPart') return scope.noteKind;
  return part.root.localName === 'ftr' ? 'footer' : 'header';
}

function storyOf(scope: StoryScope): BookmarkStory {
  if (scope.kind === 'body') return 'body';
  return scope.kind === 'headerFooter' ? 'headerFooter' : 'note';
}

export function createSurfaceBookmarks(deps: SurfaceBookmarkDeps): SurfaceBookmarks {
  const fields = createNestedFieldResultsScope(deps.options.fieldResults ?? 'atomic');
  fieldScopes.set(deps.session.storyParts, fields);
  let visible = deps.options.showBookmarks === true;
  // The sheet of the last paint. A destroyed or parked surface has taken it out of the page,
  // and repaints itself in full when it comes back, so new options repaint only a live one.
  let sheet: HTMLElement | null = null;
  deps.options.bookmarkMarks?.onChange(() => {
    if (visible && sheet?.isConnected) deps.repaint();
  });

  const located = () => directory(deps.session).entries;
  const find = (name: string) => directory(deps.session).names.get(bookmarkNameKey(name))?.first;

  const write = (
    op: TreeDocOp,
    scope: StoryScope,
    packageEdits: readonly ((pkg: OoxmlPackage) => OoxmlPackage)[] = []
  ): boolean => {
    let committed = false;
    deps.commit(() => {
      committed = deps.session.applyTreeOps([op], undefined, undefined, scope, {
        packageEdits,
      }).committed;
      return committed;
    });
    return committed;
  };

  const insertRefusal = (name: string): string | null =>
    // The writer accepts one text interval. A rectangular selection can skip cells.
    bookmarkNameRefusal(name) ??
    deps.writeRefusal() ??
    (deps.holdsCellSelection() ? CELL_BOOKMARK_REFUSAL : null);

  type Point = ReturnType<SurfaceBookmarkDeps['orderedRange']>['from'];
  let latest:
    | {
        directory: Directory;
        paragraphId: string;
        story: string;
        lower: number;
        upper: number;
        rows: readonly BookmarkSummary[];
      }
    | undefined;

  // A move within one w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) changes
  // membership only at a start or just after an inclusive end. Record
  // the closest transitions while producing the requested rows.
  function selectionInterval(at: Point, story: string, active: StoryScope) {
    let order: readonly string[] | undefined;
    const indexOf = (paragraphId: string) =>
      paragraphIndexIn((order ??= storyParagraphOrder(deps.session, active)), paragraphId);
    let atIndex: number | undefined;
    const interval = {
      lower: -Infinity,
      upper: Infinity,
      holds({ record, part, storyKey }: Located) {
        if (storyKey !== story) return false;
        const columns = bookmarkColumnRange(part, record);
        if (columns !== undefined)
          return columns !== null && columnContains(part, columns, at.paragraphId);
        const { start, end } = record;
        if (start.paragraphId === at.paragraphId) transition(start.offset);
        if (end.paragraphId === at.paragraphId) transition(end.offset + 1);
        const startsBefore =
          start.paragraphId === at.paragraphId
            ? start.offset <= at.offset
            : indexOf(start.paragraphId) <= (atIndex ??= indexOf(at.paragraphId));
        const endsAfter =
          end.paragraphId === at.paragraphId
            ? end.offset >= at.offset
            : indexOf(end.paragraphId) >= (atIndex ??= indexOf(at.paragraphId));
        return startsBefore && endsAfter;
      },
    };
    function transition(offset: number) {
      if (offset <= at.offset) interval.lower = Math.max(interval.lower, offset);
      else interval.upper = Math.min(interval.upper, offset);
    }
    return interval;
  }

  return fields.methods<SurfaceBookmarks>({
    list() {
      const at = deps.orderedRange().from;
      const active = deps.storyScope();
      const story = JSON.stringify(active);
      const current = directory(deps.session);
      if (
        latest?.directory === current &&
        latest.story === story &&
        latest.paragraphId === at.paragraphId &&
        latest.lower <= at.offset &&
        at.offset < latest.upper &&
        Number.isInteger(at.offset)
      )
        return latest.rows;
      const interval = selectionInterval(at, story, active);
      const rows: BookmarkSummary[] = [];
      for (const { first, copies } of current.names.values()) {
        const { record, scope, place } = first;
        rows.push(
          Object.freeze({
            name: record.name,
            hidden: record.hidden,
            story: storyOf(scope),
            place,
            order: rows.length,
            empty:
              record.start.paragraphId === record.end.paragraphId &&
              record.start.offset === record.end.offset,
            atSelection: interval.holds(first),
            duplicates: copies - 1,
          })
        );
      }
      latest = {
        directory: current,
        paragraphId: at.paragraphId,
        story,
        lower: interval.lower,
        upper: Number.isInteger(at.offset) ? interval.upper : -Infinity,
        rows: Object.freeze(rows),
      };
      return latest.rows;
    },
    insertRefusal,
    insert(name) {
      if (insertRefusal(name)) return false;
      const scope = deps.storyScope();
      const range = deps.orderedRange();
      const key = bookmarkNameKey(name);
      // One name, one bookmark: the name leaves every other story in the same transaction,
      // so the move is one undo step and a refused insert takes nothing away.
      const elsewhere = new Set(
        located()
          .filter(
            (entry) =>
              bookmarkNameKey(entry.record.name) === key &&
              JSON.stringify(entry.scope) !== JSON.stringify(scope)
          )
          .map((entry) => entry.partName)
      );
      return write(
        {
          op: 'insertBookmark',
          name,
          start: { paragraphId: range.from.paragraphId, offset: range.from.offset },
          end: { paragraphId: range.to.paragraphId, offset: range.to.offset },
        },
        scope,
        [...elsewhere].map((partName) => (pkg) => withoutBookmarkInPart(pkg, partName, name))
      );
    },
    remove(name) {
      const entry = find(name);
      if (!entry || deps.writeRefusal(name) !== null) return false;
      // Copies a merge left in other stories go in the same transaction.
      const key = bookmarkNameKey(name);
      const elsewhere = new Set(
        located()
          .filter(
            (other) =>
              bookmarkNameKey(other.record.name) === key && other.partName !== entry.partName
          )
          .map((other) => other.partName)
      );
      return write(
        { op: 'deleteBookmark', name },
        entry.scope,
        [...elsewhere].map((partName) => (pkg) => withoutBookmarkInPart(pkg, partName, name))
      );
    },
    keepFirst(name) {
      const first = find(name);
      if (!first || deps.writeRefusal(name) !== null) return false;
      const key = bookmarkNameKey(name);
      const elsewhere = new Set(
        located()
          .filter(
            (other) =>
              bookmarkNameKey(other.record.name) === key && other.partName !== first.partName
          )
          .map((other) => other.partName)
      );
      const edits = [...elsewhere].map(
        (partName) => (pkg: OoxmlPackage) => withoutBookmarkInPart(pkg, partName, name)
      );
      // Copies in the first's own part go by op, which keeps the first pair's nodes, so two
      // collaborators who both do this remove the same nodes and converge on one bookmark.
      if (first.record.copies > 1)
        return write({ op: 'deleteBookmark', name, keepFirst: true }, first.scope, edits);
      if (edits.length === 0) return false;
      let committed = false;
      deps.commit(() => {
        committed = deps.session.applyTreeOps([], undefined, undefined, first.scope, {
          packageEdits: edits,
        }).committed;
        return committed;
      });
      return committed;
    },
    writeRefusal: (named) => deps.writeRefusal(named),
    goTo(name) {
      // Settle buffered typing before reading the bookmark offsets.
      deps.beforeChange();
      const entry = find(name);
      if (!entry) return false;
      const columns = bookmarkColumnRange(entry.part, entry.record);
      if (columns !== undefined) {
        const cells = columns && bookmarkCells(columns);
        if (!cells) return false;
        const rectangle = bookmarkCellSelection(deps.layout(), cells, () => deps.layout(cells.end));
        if (!rectangle) return false;
        const went = deps.goToPosition(cells.start, { orShow: true, center: true });
        if (went === true) deps.setCellSelection(rectangle);
        return !!went;
      }
      const { start, end } = entry.record;
      // A header, footer or note the document cannot open (read-only) is shown, not entered.
      // Centered, as a Find result is: a jump to the top edge lands under the chrome there.
      const went = deps.goToPosition(start, { orShow: true, center: true });
      if (!went) return false;
      if (went === true) deps.setSelection({ anchor: start, head: end });
      return true;
    },
    shown: () => visible,
    setShown(next) {
      if (next === visible) return;
      deps.beforeChange();
      visible = next;
      deps.repaint();
    },
    paint(frame) {
      sheet = frame.layer;
      if (!visible) {
        frame.layer.replaceChildren();
        return;
      }
      const options = deps.options.bookmarkMarks?.current() ?? {};
      frame.layer.classList.toggle('docx-bookmark-overlay--print', options.print === true);
      const include = options.include ?? 'visible';
      const marks: BookmarkMark[] = [];
      const seen = new Set<string>();
      for (const { record, part, scope, partName } of located()) {
        // Only the bookmark a name means: copies a merge left are not shown.
        const key = bookmarkNameKey(record.name);
        if (seen.has(key)) continue;
        seen.add(key);
        const info = { name: record.name, hidden: record.hidden, story: storyOf(scope) };
        if (include === 'visible' ? record.hidden : include !== 'all' && !include(info)) continue;
        const columns = bookmarkColumnRange(part, record);
        const repeats = scope.kind === 'headerFooter' ? partName : undefined;
        if (columns !== undefined) {
          const cells = columns && bookmarkCells(columns);
          if (cells)
            marks.push(
              { ...info, edge: 'start', ...cells.start, repeats },
              { ...info, edge: 'end', ...cells.end, repeats }
            );
          continue;
        }
        const point =
          record.start.paragraphId === record.end.paragraphId &&
          record.start.offset === record.end.offset;
        if (point) {
          marks.push({ ...info, edge: 'point', ...record.start, repeats });
          continue;
        }
        marks.push(
          { ...info, edge: 'start', ...record.start, repeats },
          { ...info, edge: 'end', ...record.end, repeats }
        );
      }
      paintBookmarkMarks(frame, marks, options.decorate, deps.options.bookmarkMarks?.reportError);
    },
  });
}

/** Caret geometry per layout: one layout object per revision, released with it. */
const placementCache = new WeakMap<object, Map<string, StoryCaret | null>>();

const guardedSheets = new WeakSet<HTMLElement>();

/**
 * Keep a press on a mark from reaching the pages. Marks ignore the pointer unless a host turns
 * it on for a tooltip; then a mousedown must not move the caret or the selection. A host form
 * control placed in a mark keeps its default.
 */
function guardSheetPresses(sheet: HTMLElement): void {
  if (guardedSheets.has(sheet)) return;
  guardedSheets.add(sheet);
  sheet.addEventListener('mousedown', (event) => {
    const target = event.target as { readonly localName?: string } | null;
    const name = target?.localName;
    if (name === 'input' || name === 'select' || name === 'textarea') return;
    event.preventDefault();
  });
}

/**
 * Paint bracket marks over the pages. Geometry comes from layout, the same `caretAt` the caret
 * uses, so a mark sits exactly where a caret at that position would. The mark's height is the
 * line's; its width and stroke come from the stylesheet (`--doc-bookmark-mark-*`), scaled by
 * the zoom the layer carries.
 */
export function paintBookmarkMarks(
  frame: Parameters<SurfaceBookmarks['paint']>[0],
  marks: readonly BookmarkMark[],
  decorate?: BookmarkMarkOptions['decorate'],
  onError?: (error: unknown) => void
): void {
  const { layer, layout, scale } = frame;
  const document = layer.ownerDocument;
  guardSheetPresses(layer);
  layer.style.setProperty('--docx-bookmark-scale', String(scale));
  const painted: HTMLElement[] = [];
  const pageIndexes = frame.pages ? [...frame.pages] : layout.pages.map((_page, index) => index);
  let placements = placementCache.get(layout);
  if (!placements) placementCache.set(layout, (placements = new Map()));
  const cached = placements;
  for (const mark of marks) {
    const position = { paragraphId: mark.paragraphId, offset: mark.offset };
    // A header or footer is laid out once and shown on each page that uses it, so its marks
    // are placed once per painted page. Each answer is kept for this layout: a scroll that
    // repaints the same layout asks again for the same places.
    const at = (offset: number, pageIndex?: number) => {
      const key = `${mark.paragraphId}:${offset}:${pageIndex ?? ''}`;
      if (cached.has(key)) return cached.get(key)!;
      const placement = storyCaretAt(
        layout,
        { paragraphId: mark.paragraphId, offset },
        {
          ...(frame.measurer ? { measurer: frame.measurer } : {}),
          ...(pageIndex !== undefined ? { preferredPageIndex: pageIndex } : {}),
        }
      );
      cached.set(key, placement);
      return placement;
    };
    const sites = mark.repeats
      ? pageIndexes.map((pageIndex) => at(position.offset, pageIndex))
      : [at(position.offset)];
    const placed = new Set<number>();
    for (const site of sites) {
      if (!site) continue;
      const { caret: geometry, storyBox } = site;
      if (!(geometry.height > 0) || placed.has(geometry.pageIndex)) continue;
      if (frame.pages && !frame.pages.has(geometry.pageIndex)) continue;
      const page = layout.pages[geometry.pageIndex];
      if (!page) continue;
      const offsetX = frame.pageOffsetX?.get(geometry.pageIndex) ?? 0;
      // Body lines measure from the content box. Header, footer and note lines measure from
      // their own story's box on this page; a note that continues measures from this page's
      // part of it.
      const origin = mark.repeats
        ? [page.header, page.footer].find((entry) => entry?.partName === mark.repeats)?.box
        : mark.story === 'note'
          ? storyBox
          : page.contentBox;
      if (!origin) continue;
      placed.add(geometry.pageIndex);
      let element: HTMLElement = document.createElement('div');
      element.className = `docx-bookmark-mark docx-bookmark-mark--${mark.edge}`;
      // In right-to-left text the bracket opens the other way: the text it encloses lies to
      // the left of a start and to the right of an end. The neighbouring character says which.
      const inward = mark.edge === 'end' ? position.offset - 1 : position.offset + 1;
      const neighbour =
        inward >= 0 ? at(inward, mark.repeats ? geometry.pageIndex : undefined)?.caret : null;
      if (
        neighbour?.lineId === geometry.lineId &&
        (mark.edge === 'end' ? neighbour.x > geometry.x : neighbour.x < geometry.x)
      ) {
        element.classList.add('docx-bookmark-mark--rtl');
      }
      const info: BookmarkMarkInfo = {
        name: mark.name,
        hidden: mark.hidden,
        story: mark.story,
        edge: mark.edge,
      };
      // A host callback that throws keeps the default mark and does not stop the paint.
      try {
        element = decorate?.(element, info) ?? element;
      } catch (error) {
        onError?.(error);
      }
      // Whatever came back is placed the same way and stays out of editing and selection.
      element.dataset.bookmarkName = mark.name;
      element.dataset.bookmarkHidden = String(mark.hidden);
      element.dataset.bookmarkEdge = mark.edge;
      element.dataset.bookmarkStory = mark.story;
      element.dataset.docxMarker = '';
      element.setAttribute('contenteditable', 'false');
      element.style.position = 'absolute';
      element.style.left = `${(origin.x + geometry.x + offsetX) * scale}px`;
      element.style.top = `${(origin.y + geometry.y) * scale}px`;
      element.style.height = `${geometry.height * scale}px`;
      painted.push(element);
    }
  }
  layer.replaceChildren(...painted);
}
