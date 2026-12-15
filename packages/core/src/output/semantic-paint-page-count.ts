import type { HeaderFooterStoryRecord, PageRecord } from '../layout/semantic-records.ts';
import { sameDataWithin } from './semantic-paint-record-equality.ts';

interface Update {
  readonly node: Text;
  readonly value: string;
}

/**
 * A NUMPAGES field (ECMA-376 Part 1 §17.16.5.42, w:fldChar CT_FldChar
 * §17.16.18 or w:fldSimple CT_SimpleField §17.16.19) can change on every
 * sheet at once. For a single line of ordinary page numbers, check the
 * entire record with the old digits substituted. Changed widths, links,
 * styles, line breaks or other content all require normal layer paint.
 */
function collectUpdates(
  sheet: HTMLElement,
  before: HeaderFooterStoryRecord,
  after: HeaderFooterStoryRecord,
  updates: Update[]
): boolean {
  const block = before.fragments[0];
  const next = after.fragments[0];
  if (
    before.fragments.length !== 1 ||
    after.fragments.length !== 1 ||
    block?.kind !== 'paragraph' ||
    next?.kind !== 'paragraph' ||
    block.lines.length !== 1 ||
    next.lines.length !== 1
  )
    return false;
  const line = block.lines[0]!;
  const replacement = next.lines[0]!;
  if (line.spans.length !== replacement.spans.length || line.spans.length > 64) return false;
  const spans = [...replacement.spans];
  const changes: number[] = [];
  for (const [i, span] of line.spans.entries()) {
    const value = spans[i]!.text;
    if (span.text === value) continue;
    if (
      !span.projected ||
      !span.fieldAtom ||
      span.fieldAtom.formField ||
      span.noteNav ||
      span.glyphOffsetPt !== undefined ||
      span.optionalHyphenBreak ||
      span.link ||
      span.text.length !== value.length ||
      !/^[0-9]{1,10}$/.test(span.text) ||
      !/^[0-9]{1,10}$/.test(value)
    )
      return false;
    changes.push(i);
    spans[i] = { ...spans[i]!, text: span.text };
  }
  const normalized = { ...after, fragments: [{ ...next, lines: [{ ...replacement, spans }] }] };
  if (!sameDataWithin(before, normalized, 2000)) return false;
  if (!changes.length) return true;
  const band = Array.from(sheet.children).find(
    (child) => (child as HTMLElement).dataset.docxHf === before.kind
  );
  if (!band) return false;
  const fields = band.querySelectorAll<HTMLElement>('[data-docx-field][data-field-atom="field"]');
  for (const index of changes) {
    const { range, text } = line.spans[index]!;
    let found: Text | undefined;
    for (const field of fields) {
      if (
        field.dataset.paragraphId !== range.paragraphId ||
        field.dataset.start !== String(range.start) ||
        field.dataset.end !== String(range.end)
      )
        continue;
      const child = field.firstChild;
      if (found || !child || child.nodeType !== 3 || child.nextSibling || child.nodeValue !== text)
        return false;
      found = child as Text;
    }
    if (!found) return false;
    updates.push({ node: found, value: replacement.spans[index]!.text });
  }
  return true;
}

/**
 * Validate both w:hdr and w:ftr (CT_HdrFtr, ECMA-376 Part 1 §§17.10.4,
 * 17.10.3) before touching either band. Keep selection and paint targets.
 */
export function updatePageCountText(
  sheet: HTMLElement,
  before: PageRecord,
  after: PageRecord
): boolean {
  const updates: Update[] = [];
  for (const kind of ['header', 'footer'] as const) {
    const a = before[kind];
    const b = after[kind];
    if (a === b || sameDataWithin(a, b, 2000)) continue;
    if (!a || !b || !collectUpdates(sheet, a, b, updates)) return false;
  }
  for (const { node, value } of updates) node.data = value;
  return true;
}
