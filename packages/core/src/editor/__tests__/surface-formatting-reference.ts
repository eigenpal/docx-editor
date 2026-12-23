// The formatting reads of one layout, answered by a scan of every page from the first one.
// Tests compare each shorter read with this one, in the same order of reads.

import { expect } from 'bun:test';
import type { paragraphFormattingEntry } from '../surface-formatting-index.ts';
import { fragmentParagraphs } from '../../layout/line-segments.ts';
import type {
  BlockFragmentRecord,
  PageRecord,
  ParagraphFragmentRecord,
  SemanticLayout,
} from '../../layout/semantic-records.ts';

/** The previous complete index, restated: the oracle every sparse read must match. */
export function formattingReference() {
  const byPage = new WeakMap<PageRecord, Map<string, OracleEntry>>();
  const byLayout = new WeakMap<
    SemanticLayout,
    { entries: Map<string, OracleEntry>; next: number }
  >();
  interface OracleEntry {
    readonly fragment: ParagraphFragmentRecord;
    readonly indent: { readonly indent: unknown; readonly inTable: boolean };
    readonly emptyStyle: unknown;
  }
  const merge = (entries: Map<string, OracleEntry>, id: string, next: OracleEntry) => {
    const previous = entries.get(id);
    if (!previous) entries.set(id, next);
    else if (!previous.emptyStyle && next.emptyStyle)
      entries.set(id, { ...previous, emptyStyle: next.emptyStyle });
  };
  const pageEntries = (target: PageRecord) => {
    const known = byPage.get(target);
    if (known) return known;
    const entries = new Map<string, OracleEntry>();
    const walk = (blocks: readonly BlockFragmentRecord[], inTable: boolean): void => {
      for (const block of blocks) {
        if (block.kind === 'paragraph') {
          const entry = {
            fragment: block,
            indent: { indent: block.indent, inTable },
            emptyStyle: block.emptyParagraphStyle,
          };
          for (const id of fragmentParagraphs(block)) merge(entries, id, entry);
          continue;
        }
        for (const row of block.rows) {
          if (row.isHeaderRepeat) continue;
          for (const cell of row.cells) walk(cell.blocks, true);
        }
      }
    };
    walk(target.fragments, false);
    if (target.header) walk(target.header.fragments, false);
    if (target.footer) walk(target.footer.fragments, false);
    for (const area of [target.footnotes, target.endnotes]) {
      if (!area) continue;
      for (const note of area.notes) walk(note.fragments, false);
    }
    byPage.set(target, entries);
    return entries;
  };
  return (layout: SemanticLayout, id: string, requireEmptyStyle = false) => {
    let state = byLayout.get(layout);
    if (!state) byLayout.set(layout, (state = { entries: new Map(), next: 0 }));
    const ready = () => {
      const entry = state.entries.get(id);
      return entry && (!requireEmptyStyle || entry.emptyStyle) ? entry : undefined;
    };
    let entry = ready();
    while (!entry && state.next < layout.pages.length) {
      for (const [other, next] of pageEntries(layout.pages[state.next++]!))
        merge(state.entries, other, next);
      entry = ready();
    }
    return entry ?? state.entries.get(id);
  };
}

export const expectSameEntry = (
  actual: ReturnType<typeof paragraphFormattingEntry>,
  expected: unknown
): void => {
  const reference = expected as ReturnType<typeof paragraphFormattingEntry>;
  if (reference === undefined) {
    expect(actual).toBeUndefined();
    return;
  }
  expect(actual).toBeDefined();
  expect(actual!.fragment).toBe(reference.fragment);
  expect(actual!.emptyStyle).toBe(reference.emptyStyle);
  expect(actual!.indent).toEqual(reference.indent);
};
