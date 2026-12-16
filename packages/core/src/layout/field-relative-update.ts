// REF (ECMA-376 Part 1, 17.16.5.51) uses document order. PAGEREF
// (Part 1, 17.16.5.45) compares physical pages before formatting the
// target's section number (pgNumType, CT_PageNumber, Part 1, 17.6.12).
import { listBookmarks, type BookmarkPosition } from '../store/package/bookmark-list.ts';
import { bookmarkNameKey } from '../store/package/bookmark-names.ts';
import { isInstrText, MAX_FIELD_INSTRUCTION_CHARS } from '../store/package/field-nodes.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import type { LocatedField } from '../store/store/tree-op-field-locate.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { formatPageNumber, pageRefHost } from './field-page-furniture.ts';
import { MAX_REF_BOOKMARK_NAME_CHARS, tokenizeInstruction } from './field-ref-parse.ts';
import { createRunProofingReader } from './run-proofing.ts';
import { caretAt } from './semantic-interaction.ts';
import type { SemanticLayout } from './semantic-records.ts';
import type { StyleCascadeTable } from './style-cascade.ts';

interface RelativeReference {
  readonly bookmark: string;
  readonly page: boolean;
}

// Separate from live REF projection. Only an explicit update changes a position label.
export function parseRelativeReference(code: string): RelativeReference | null {
  if (code.length > MAX_FIELD_INSTRUCTION_CHARS || !/\\p/i.test(code)) return null;
  const tokens = tokenizeInstruction(code.trim().replace(/\s+/g, ' '));
  if (!tokens) return null;
  const keyword = tokens[0]?.toUpperCase();
  const bookmark = tokens[1];
  if (keyword !== 'REF' && keyword !== 'PAGEREF') return null;
  if (!bookmark || bookmark.startsWith('\\') || bookmark.length > MAX_REF_BOOKMARK_NAME_CHARS)
    return null;
  let position = false;
  for (let i = 2; i < tokens.length; i++) {
    const token = tokens[i]!.toUpperCase();
    if (token === '\\P' && !position) position = true;
    else if (token === '\\H' || token === '\\*MERGEFORMAT') continue;
    else if (token === '\\*' && tokens[i + 1]?.toUpperCase() === 'MERGEFORMAT') i++;
    else return null;
  }
  return position ? { bookmark, page: keyword === 'PAGEREF' } : null;
}

// Read the language of the first instruction run, or the result run of a simple field.
// lang (CT_Language, Part 1, 17.3.2.20 and ST_Lang, Part 1, 22.9.2.6) can also come from a style.
function languageRun(part: OoxmlPart, field: LocatedField): OoxmlNode | null {
  if (field.containerId === field.fieldNodeId)
    return field.resultRunIds.length ? findNode(part, field.resultRunIds[0]!) : null;
  const container = findNode(part, field.containerId);
  if (!container || container.kind === 'textValue') return null;
  let inside = false;
  for (const run of container.children) {
    if (run.kind !== 'run') continue;
    for (const node of run.children) {
      if (node.id === field.fieldNodeId) inside = true;
      if (inside && isInstrText(node)) return run;
    }
  }
  return null;
}

// bookmarkStart (CT_Bookmark, Part 1, 17.13.6.2) and bookmarkEnd
// (CT_MarkupRange, Part 1, 17.13.6.1) must enclose a range outside the field.
// Build the indexes only for a selection with a position label.
export function relativeReferenceReader(
  part: OoxmlPart,
  paragraphs: Iterable<OoxmlElement>,
  styles: StyleCascadeTable | undefined,
  layout: SemanticLayout | 'probe' | undefined
) {
  const order = new Map<string, number>();
  for (const paragraph of paragraphs) order.set(paragraph.id, order.size);
  const bookmarks = new Map(listBookmarks(part).map((mark) => [bookmarkNameKey(mark.name), mark]));
  const proofing = createRunProofingReader(styles);
  function compare(a: BookmarkPosition, b: BookmarkPosition): number | null {
    if (a.paragraphId === b.paragraphId) return a.offset - b.offset;
    const left = order.get(a.paragraphId);
    const right = order.get(b.paragraphId);
    return left === undefined || right === undefined ? null : left - right;
  }
  return (paragraph: OoxmlElement, field: LocatedField, spec: RelativeReference): string | null => {
    const target = bookmarks.get(bookmarkNameKey(spec.bookmark));
    if (paragraph.kind !== 'paragraph' || !target || target.copies !== 1) return null;
    const run = languageRun(part, field);
    if (!run) return null;
    const { lang } = proofing(paragraph, run);
    if (lang && !/^en(?:-|$)/i.test(lang)) return null;
    const span = paragraphOffsetIndex(paragraph).spanOf(field.fieldNodeId);
    if (!span) return null;
    const here = { paragraphId: paragraph.id, offset: span.start };
    const start = compare(here, target.start);
    const end = compare(here, target.end);
    if (start === null || end === null || start < end || (start >= 0 && end < 0)) return null;
    if (spec.page && layout !== 'probe') {
      if (!layout) return null;
      const at = caretAt(layout, here);
      const there = caretAt(layout, target.start);
      if (!at || !there) return null;
      if (at.pageIndex !== there.pageIndex) {
        const page = layout.pages[there.pageIndex];
        if (!page) return null;
        const host = pageRefHost(page);
        const number = formatPageNumber(host.pageNumber, host.format);
        return number ? 'on page ' + number : null;
      }
    }
    return start < 0 ? 'below' : 'above';
  };
}
