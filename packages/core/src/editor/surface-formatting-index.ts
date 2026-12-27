import { fragmentParagraphs, lineSegments, segmentOverlap } from '../layout/line-segments.ts';
import { documentOrder, documentOrderIndex } from '../layout/document-order.ts';
import { pagesHoldingRange } from '../layout/selection-rects.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';
import { pageMayNameParagraph } from '../layout/story-fragments.ts';
import { tableFormattingMembers } from '../layout/table-fragment-facts.ts';
import type {
  BlockFragmentRecord,
  PageRecord,
  ParagraphFragmentRecord,
  SemanticLayout,
  StyleSpanRecord,
} from '../layout/semantic-records.ts';

// Formatting reads, per paragraph, from the first fragment that draws it.
//
// A layout answers a paragraph from the pages before its frontier: the pages that reads so far
// have loaded, or have skipped because they do not draw the requested paragraph. Every paragraph
// sees all of them, as if the whole index of those pages were built, so a read of a late
// paragraph can expose an earlier paragraph's empty style on the pages before the frontier. A
// read builds no entry for any other paragraph: each requested paragraph catches up to the
// frontier on its own, and a page answers one paragraph by walking only the fragments and tables
// that can draw it. Past `SPARSE_READS` distinct paragraphs, a layout or a page builds the
// complete index, keeping every answer it gave.

interface Entry {
  readonly fragment: ParagraphFragmentRecord;
  readonly indent: {
    readonly indent: ParagraphFragmentRecord['indent'];
    readonly inTable: boolean;
  };
  readonly emptyStyle: ParagraphFragmentRecord['emptyParagraphStyle'];
}

/** Distinct paragraphs a layout or a page answers one by one before it indexes them all. */
const SPARSE_READS = 32;

interface PageIndex {
  /** The page's stories in reading order, read from the page once: body, header, footer, notes. */
  readonly stories: readonly (readonly BlockFragmentRecord[])[];
  /** The page's entry per paragraph read so far, or null when the page draws none. */
  readonly sparse: Map<string, Entry | null>;
  complete: ReadonlyMap<string, Entry> | null;
}

interface LayoutIndex {
  /** Every paragraph's answer comes from pages `0..frontier - 1`. A read can skip some of them. */
  frontier: number;
  readonly entries: Map<string, Entry>;
  /** Per requested paragraph, the first page not yet merged; null once complete. */
  progress: Map<string, number> | null;
}

const byPage = new WeakMap<PageRecord, PageIndex>();
const byLayout = new WeakMap<SemanticLayout, LayoutIndex>();
/**
 * One entry per fragment and context: every paragraph a merged fragment draws shares it. An
 * immutable fragment placed both outside and inside a table needs a different `inTable` in
 * each, so each context has its own cache.
 */
const outsideTables = new WeakMap<ParagraphFragmentRecord, Entry>();
const insideTables = new WeakMap<ParagraphFragmentRecord, Entry>();

let observer: { pageReads: number; completePages: number; completeLayouts: number } | null = null;

/**
 * @internal Counts one-paragraph page reads, pages indexed completely, and layouts promoted to
 * the complete index, for tests that must see the reads stay sparse.
 */
export function formattingIndexTestRecorder(): {
  readonly pageReads: number;
  readonly completePages: number;
  readonly completeLayouts: number;
  dispose(): void;
} {
  const counts = { pageReads: 0, completePages: 0, completeLayouts: 0 };
  observer = counts;
  return {
    get pageReads() {
      return counts.pageReads;
    },
    get completePages() {
      return counts.completePages;
    },
    get completeLayouts() {
      return counts.completeLayouts;
    },
    dispose() {
      if (observer === counts) observer = null;
    },
  };
}

function pageIndex(page: PageRecord): PageIndex {
  const known = byPage.get(page);
  if (known) return known;
  const stories: (readonly BlockFragmentRecord[])[] = [page.fragments];
  if (page.header) stories.push(page.header.fragments);
  if (page.footer) stories.push(page.footer.fragments);
  for (const area of [page.footnotes, page.endnotes]) {
    if (!area) continue;
    for (const note of area.notes) stories.push(note.fragments);
  }
  const index: PageIndex = { stories, sparse: new Map(), complete: null };
  byPage.set(page, index);
  return index;
}

function entryOf(fragment: ParagraphFragmentRecord, inTable: boolean): Entry {
  const entries = inTable ? insideTables : outsideTables;
  let entry = entries.get(fragment);
  if (!entry) {
    entry = {
      fragment,
      indent: { indent: fragment.indent, inTable },
      emptyStyle: fragment.emptyParagraphStyle,
    };
    entries.set(fragment, entry);
  }
  return entry;
}

/** `previous` with the first empty style it lacks: the merge every index level applies. */
function merged(previous: Entry | undefined, next: Entry): Entry {
  if (!previous) return next;
  if (!previous.emptyStyle && next.emptyStyle) return { ...previous, emptyStyle: next.emptyStyle };
  return previous;
}

function mergeEntry(entries: Map<string, Entry>, id: string, next: Entry): void {
  const previous = entries.get(id);
  const result = merged(previous, next);
  if (result !== previous) entries.set(id, result);
}

/** Every paragraph fragment of `stories`, outside repeated header rows, in reading order. */
function eachParagraphFragment(
  stories: readonly (readonly BlockFragmentRecord[])[],
  visit: (fragment: ParagraphFragmentRecord, inTable: boolean) => void
): void {
  const walk = (blocks: readonly BlockFragmentRecord[], inTable: boolean): void => {
    for (const block of blocks) {
      if (block.kind === 'paragraph') {
        visit(block, inTable);
        continue;
      }
      for (const row of block.rows) {
        if (row.isHeaderRepeat) continue;
        for (const cell of row.cells) walk(cell.blocks, true);
      }
    }
  };
  for (const story of stories) walk(story, false);
}

/** The page's entry for every paragraph it draws. Answers already given stay the answers. */
function completeEntries(index: PageIndex): ReadonlyMap<string, Entry> {
  if (index.complete) return index.complete;
  const entries = new Map<string, Entry>();
  eachParagraphFragment(index.stories, (fragment, inTable) => {
    const entry = entryOf(fragment, inTable);
    for (const id of fragmentParagraphs(fragment)) mergeEntry(entries, id, entry);
  });
  for (const [id, entry] of index.sparse) if (entry) entries.set(id, entry);
  index.sparse.clear();
  index.complete = entries;
  if (observer) observer.completePages += 1;
  return entries;
}

/**
 * True when `fragment` draws paragraph `id`. Its own paragraph always; another one only when a
 * line, span or drawing names it, and then as the line segments decide (`fragmentParagraphs`),
 * because a line range alone may not own a segment.
 */
function draws(fragment: ParagraphFragmentRecord, id: string): boolean {
  if (fragment.paragraphId === id) return true;
  for (const line of fragment.lines ?? []) {
    if (
      line.range.paragraphId === id ||
      line.spans.some((span) => span.range.paragraphId === id) ||
      (line.drawings ?? []).some((drawing) => drawing.paragraphId === id)
    )
      return fragmentParagraphs(fragment).includes(id);
  }
  return false;
}

/**
 * The page's entry for paragraph `id`, as the complete index of the page holds it: the first
 * fragment that draws it, given the first empty style of a later one on the page. Tables that
 * draw no such paragraph are not entered.
 */
function pageEntry(page: PageRecord, id: string): Entry | undefined {
  const index = pageIndex(page);
  if (index.complete) return index.complete.get(id);
  const known = index.sparse.get(id);
  if (known !== undefined) return known ?? undefined;
  if (!pageMayNameParagraph(page, id)) return;
  if (index.sparse.size >= SPARSE_READS) return completeEntries(index).get(id);
  let found: Entry | undefined;
  /** True once the entry has an empty style: no later fragment changes it. */
  const walk = (blocks: readonly BlockFragmentRecord[], inTable: boolean): boolean => {
    for (const block of blocks) {
      if (block.kind === 'paragraph') {
        if (!draws(block, id)) continue;
        found = merged(found, entryOf(block, inTable));
        if (found.emptyStyle) return true;
        continue;
      }
      if (!tableFormattingMembers(block).has(id)) continue;
      for (const row of block.rows) {
        if (row.isHeaderRepeat) continue;
        for (const cell of row.cells) if (walk(cell.blocks, true)) return true;
      }
    }
    return false;
  };
  for (const story of index.stories) if (walk(story, false)) break;
  index.sparse.set(id, found ?? null);
  if (observer) observer.pageReads += 1;
  return found;
}

/** Index every paragraph of the loaded pages, keeping the requested paragraphs' answers. */
function promote(layout: SemanticLayout, state: LayoutIndex, progress: Map<string, number>) {
  for (const [requested, next] of progress) catchUp(layout, state, requested, next);
  for (let at = 0; at < state.frontier; at += 1)
    for (const [id, entry] of completeEntries(pageIndex(layout.pages[at]!)))
      if (!progress.has(id)) mergeEntry(state.entries, id, entry);
  state.progress = null;
  if (observer) observer.completeLayouts += 1;
}

/** Merge pages `next..frontier - 1` into `id`'s entry: what the complete index already holds. */
function catchUp(layout: SemanticLayout, state: LayoutIndex, id: string, next: number): void {
  for (let at = next; at < state.frontier; at += 1) {
    const entry = pageEntry(layout.pages[at]!, id);
    if (entry) mergeEntry(state.entries, id, entry);
  }
}

/**
 * Share one immutable paragraph index across all formatting reads and editable stories.
 *
 * `openingPage` comes from `paragraphOpeningPage`: no page before it draws the paragraph, so the
 * read starts there. The frontier moves as if the earlier pages were read: they add nothing to
 * this paragraph, and another paragraph still catches up on them.
 */
export function paragraphFormattingEntry(
  layout: SemanticLayout,
  id: string,
  requireEmptyStyle = false,
  openingPage = 0
): Entry | undefined {
  let state = byLayout.get(layout);
  if (!state) {
    state = { frontier: 0, entries: new Map(), progress: new Map() };
    byLayout.set(layout, state);
  }
  const ready = (): Entry | undefined => {
    const entry = state.entries.get(id);
    return entry && (!requireEmptyStyle || entry.emptyStyle) ? entry : undefined;
  };
  const progress = state.progress;
  if (progress && !progress.has(id) && progress.size >= SPARSE_READS)
    promote(layout, state, progress);
  if (state.progress) {
    const next = Math.max(state.progress.get(id) ?? 0, openingPage);
    state.frontier = Math.max(state.frontier, next);
    catchUp(layout, state, id, next);
    let entry = ready();
    // Load each page at most once, stopping when this read has its answer. A caret read
    // must not build formatting entries for every later page in a long document.
    while (!entry && state.frontier < layout.pages.length) {
      const page = pageEntry(layout.pages[state.frontier++]!, id);
      if (page) mergeEntry(state.entries, id, page);
      entry = ready();
    }
    state.progress.set(id, state.frontier);
    return entry ?? state.entries.get(id);
  }
  let entry = ready();
  while (!entry && state.frontier < layout.pages.length) {
    for (const [other, next] of completeEntries(pageIndex(layout.pages[state.frontier++]!)))
      mergeEntry(state.entries, other, next);
    entry = ready();
  }
  return entry ?? state.entries.get(id);
}

// A toolbar read and the command that follows it share the same
// fragments. Keep only the most recent long selection per page set.
// Check exclusions on every read. They belong to the editing context.
const longSelections = new WeakMap<
  readonly PageRecord[],
  {
    first: number;
    last: number;
    start: number;
    end: number;
    order: readonly string[];
    fragments: ParagraphFragmentRecord[];
    spans: StyleSpanRecord[];
    inTable: boolean;
  }
>();

// A long selection needs both w:pPr (CT_PPr, ECMA-376 Part 1 §17.3.1.26) and
// w:rPr (CT_RPr, §17.3.2.28). Read both during one body walk. Building
// separate complete indexes for these one-time reads costs more than
// collecting the values. Keep the usual path for protected paragraphs.
export function bodyFormatting(
  layout: SemanticLayout,
  selection: SemanticSelection,
  order?: readonly string[],
  readOnly?: (id: string) => boolean
) {
  if (!order || order.length < SPARSE_READS || order !== documentOrder(layout)) return null;
  const { anchor, head } = selection;
  const index = documentOrderIndex(layout);
  const a = index.get(anchor.paragraphId),
    b = index.get(head.paragraphId);
  if (a === undefined || b === undefined || Math.abs(a - b) + 1 < SPARSE_READS) return null;
  const [from, to] = a < b ? [anchor, head] : [head, anchor];
  const first = Math.min(a, b),
    last = Math.max(a, b);
  const all = first === 0 && last === order.length - 1;
  const known = longSelections.get(layout.pages);
  if (
    known &&
    known.first === first &&
    known.last === last &&
    known.start === from.offset &&
    known.end === to.offset
  )
    return readOnly && known.order.some(readOnly) ? null : known;
  const selected = all ? order : order.slice(first, last + 1);
  if (readOnly && selected.some(readOnly)) return null;
  const fragments: ParagraphFragmentRecord[] = [];
  const spans: StyleSpanRecord[] = [];
  let inTable = false;
  let found = 0;
  const visit = (fragment: ParagraphFragmentRecord, table: boolean) => {
    const ids = fragmentParagraphs(fragment);
    let touches = false;
    for (const id of ids) {
      const i = index.get(id);
      if (i === undefined || i < first || i > last) continue;
      touches = true;
      if (!fragments[i - first]) {
        fragments[i - first] = fragment;
        found++;
      }
    }
    if (!touches) return;
    inTable ||= table;
    // Every ordinary text span of an interior paragraph is covered. Avoid
    // constructing per-line segments for it. Merges, field fragments and
    // zero-width spans keep the same overlap test as a short selection.
    const interior = ids.length === 1 && ids[0] !== from.paragraphId && ids[0] !== to.paragraphId;
    for (const line of fragment.lines) {
      if (
        interior &&
        line.spans.every(
          (span) =>
            !span.unsupported &&
            span.range.end > span.range.start &&
            span.range.start < line.range.end
        )
      ) {
        for (const span of line.spans) spans.push(span);
        continue;
      }
      for (const segment of lineSegments(line)) {
        const overlap = segmentOverlap(layout, segment, from, to, index);
        if (!overlap) continue;
        for (const span of segment.spans) {
          if (span.range.end > overlap.start && span.range.start < overlap.end) spans.push(span);
        }
      }
    }
  };
  const pages = all ? layout.pages : pagesHoldingRange(layout, from, to, index);
  for (const page of pages) eachParagraphFragment([page.fragments], visit);
  if (found !== selected.length) return null;
  const result = {
    first,
    last,
    start: from.offset,
    end: to.offset,
    order: selected,
    fragments,
    spans,
    inTable,
  };
  longSelections.set(layout.pages, result);
  return result;
}
