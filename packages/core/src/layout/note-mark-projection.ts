// Publish the final marks of note references on pages that layout already placed.
//
// Body layout measures a w:footnoteReference or w:endnoteReference (CT_FtnEdnRef, ECMA-376
// Part 1 §17.11.14 and §17.11.7) with a provisional mark. Note layout then assigns the
// references to pages and derives the final marks, which can differ for w:numRestart
// (CT_NumRestart, §17.11.19). Every publication of a long document and every edit projects
// all pages, so an unchanged page must not cost a walk over its spans.

import type { NoteMarkContext } from './note-projection.ts';
import { recordNoteMarkProjection } from './note-reserve-search.ts';
import type {
  BlockFragmentRecord,
  LineRecord,
  PageRecord,
  ParagraphFragmentRecord,
  SemanticLayout,
  StyleSpanRecord,
} from './semantic-records.ts';

type Fragments = PageRecord['fragments'];

/** The marks that one projection read, by note scope id. An absent mark is `undefined`. */
type ReadMarks = Map<string, string | null | undefined>;

interface PageProjection {
  readonly read: ReadMarks;
  readonly fragments: Fragments;
  /** The last page object with these fragments, and the page published for it. */
  page: PageRecord;
  shown: PageRecord;
}

/**
 * The last projection of each page body.
 *
 * A projection depends only on the immutable fragments and on the marks it read. Weak keys
 * drop an entry together with its fragments, and a body holds at most one entry.
 */
const projections = new WeakMap<Fragments, PageProjection>();

/**
 * Replace provisional body citation digits with page-aware marks after attach.
 *
 * Body layout runs with provisional marks (no page index, so `eachPage` behaves like
 * continuous). `attachNotesToLayout` then derives final marks with page assignment. This
 * updates only `to-note` projected span *display* text — source ranges, box geometry
 * (reserved width), and note areas stay untouched — so digit refinement cannot reflow or
 * corrupt interaction offsets.
 *
 * Structural sharing: unchanged spans/lines/fragments/pages keep identity, and a page that
 * was projected with the same marks before returns the same published page.
 */
export function reprojectBodyNoteMarks(
  layout: SemanticLayout,
  noteMarks: NoteMarkContext
): SemanticLayout {
  const { marks } = noteMarks;
  if (marks.size === 0) return layout;

  let anyPageChanged = false;
  const pages = layout.pages.map((page) => {
    const shown = projectPage(page, marks);
    if (shown !== page) anyPageChanged = true;
    return shown;
  });
  return anyPageChanged ? { ...layout, pages } : layout;
}

function projectPage(page: PageRecord, marks: NoteMarkContext['marks']): PageRecord {
  const known = projections.get(page.fragments);
  if (known && sameMarks(known.read, marks)) {
    if (known.page !== page) {
      known.page = page;
      known.shown = pageWith(page, known.fragments);
    }
    return known.shown;
  }
  const read: ReadMarks = new Map();
  const fragments = projectBlocks(page.fragments, marks, read);
  if (fragments !== page.fragments) recordNoteMarkProjection(page.fragments, fragments);
  const shown = pageWith(page, fragments);
  projections.set(page.fragments, { read, fragments, page, shown });
  return shown;
}

function pageWith(page: PageRecord, fragments: Fragments): PageRecord {
  return fragments === page.fragments ? page : { ...page, fragments };
}

/** A body without a note reference read no mark, so its projection never changes. */
function sameMarks(read: ReadMarks, marks: NoteMarkContext['marks']): boolean {
  for (const [scopeId, mark] of read) {
    if (marks.get(scopeId) !== mark) return false;
  }
  return true;
}

function projectBlocks(
  blocks: readonly BlockFragmentRecord[],
  marks: NoteMarkContext['marks'],
  read: ReadMarks
): readonly BlockFragmentRecord[] {
  let changed = false;
  const next = blocks.map((block) => {
    if (block.kind === 'paragraph') {
      const updated = projectParagraph(block, marks, read);
      if (updated !== block) changed = true;
      return updated;
    }
    let rowsChanged = false;
    const rows = block.rows.map((row) => {
      let cellsChanged = false;
      const cells = row.cells.map((cell) => {
        const nested = projectBlocks(cell.blocks, marks, read);
        if (nested === cell.blocks) return cell;
        cellsChanged = true;
        return { ...cell, blocks: nested };
      });
      if (!cellsChanged) return row;
      rowsChanged = true;
      return { ...row, cells };
    });
    if (!rowsChanged) return block;
    changed = true;
    return { ...block, rows };
  });
  return changed ? next : blocks;
}

function projectParagraph(
  fragment: ParagraphFragmentRecord,
  marks: NoteMarkContext['marks'],
  read: ReadMarks
): ParagraphFragmentRecord {
  let linesChanged = false;
  const lines = fragment.lines.map((line) => {
    const updated = projectLine(line, marks, read);
    if (updated !== line) linesChanged = true;
    return updated;
  });
  return linesChanged ? { ...fragment, lines } : fragment;
}

function projectLine(
  line: LineRecord,
  marks: NoteMarkContext['marks'],
  read: ReadMarks
): LineRecord {
  let spansChanged = false;
  const spans = line.spans.map((span) => {
    const updated = projectCitationSpan(span, marks, read);
    if (updated !== span) spansChanged = true;
    return updated;
  });
  return spansChanged ? { ...line, spans } : line;
}

function projectCitationSpan(
  span: StyleSpanRecord,
  marks: NoteMarkContext['marks'],
  read: ReadMarks
): StyleSpanRecord {
  if (!span.projected || span.noteNav?.direction !== 'to-note') return span;
  const mark = marks.get(span.noteNav.scopeId);
  read.set(span.noteNav.scopeId, mark);
  // Absent key: leave provisional text (dangling / unknown). null = customMarkFollows.
  if (mark === undefined) return span;
  const text = mark ?? '';
  if (span.text === text) return span;
  // Keep box.width — eachPage reserved measurement already sized for the widest mark.
  return { ...span, text };
}
