// Independent full traversals for navigation tests. Keep the two original
// questions separate so a bug in the resumable walk cannot change the oracle.
// ECMA-376 Part 1: w:p (CT_P, §17.3.1.22) and w:br (CT_Br, §17.3.3.1).
import { PAGE_BREAK_CHAR } from '@docx-editor.dev/core/store';
import type { PageRecord, ParagraphFragmentRecord } from '../semantic-records.ts';
import { paragraphFragmentsOf } from '../semantic-record-queries.ts';

type Point = { paragraphId: string; offset: number };

function breaks(fragment: ParagraphFragmentRecord) {
  return (
    fragment.lines.length > 0 &&
    fragment.lines.every((line) => {
      if (!line.breakAfter || line.drawings?.length) return false;
      const mark = line.breakAfter === 'page' ? PAGE_BREAK_CHAR : '\n';
      return line.spans.every((span) => span.text === '' || span.text === mark);
    })
  );
}

export function fullBreakReference(pages: readonly PageRecord[]) {
  // Check a possible empty tail against the preceding fragment of its own
  // paragraph. Compute this independently of the point reader and its cursor.
  const prior = new Map<string, ParagraphFragmentRecord>();
  const tails = new Set<ParagraphFragmentRecord>();
  for (const page of pages) {
    for (const f of paragraphFragmentsOf(page)) {
      const previous = prior.get(f.paragraphId);
      if (
        previous &&
        breaks(previous) &&
        previous.lines.at(-1)?.breakAfter === 'column' &&
        f.paragraphEnd &&
        f.range.start === f.range.end &&
        !f.lines.some(
          (line) => line.drawings?.length || line.spans.some((span) => span.text.length)
        )
      )
        tails.add(f);
      prior.set(f.paragraphId, f);
    }
  }
  const starts = new Map<string, { fragmentIndex: number; offset: number }>();
  const opened = new Set<string>();
  for (const page of pages) {
    for (const fragment of paragraphFragmentsOf(page)) {
      const id = fragment.paragraphId;
      if (opened.has(id) || breaks(fragment)) continue;
      opened.add(id);
      if (fragment.fragmentIndex > 0)
        starts.set(id, { fragmentIndex: fragment.fragmentIndex, offset: fragment.range.start });
    }
  }

  opened.clear();
  const targets = new Map<string, Point>();
  const pending = new Set<string>();
  for (const page of pages) {
    for (const fragment of paragraphFragmentsOf(page)) {
      const id = fragment.paragraphId;
      if (opened.has(id)) continue;
      if (breaks(fragment) || tails.has(fragment)) {
        pending.add(id);
        continue;
      }
      opened.add(id);
      for (const waiting of pending) {
        if (waiting === id) continue;
        const start = fragment.lines.at(0)?.range ?? fragment.range;
        targets.set(waiting, { paragraphId: start.paragraphId, offset: start.start });
      }
      pending.clear();
    }
  }
  const firstPages = new Map<string, PageRecord>();
  for (const page of pages) {
    for (const { paragraphId, fragmentIndex } of paragraphFragmentsOf(page)) {
      if (
        !firstPages.has(paragraphId) &&
        fragmentIndex >= (starts.get(paragraphId)?.fragmentIndex ?? 0)
      )
        firstPages.set(paragraphId, page);
    }
  }
  const tailIds = new Set([...tails].map((fragment) => fragment.paragraphId));
  function point(at: Point) {
    const start = starts.get(at.paragraphId);
    if (start && at.offset >= start.offset) return at;
    if (start && !tailIds.has(at.paragraphId))
      return { paragraphId: at.paragraphId, offset: start.offset };
    return targets.get(at.paragraphId) ?? at;
  }
  return { starts, firstPages, point };
}
