// REF (ECMA-376 Part 1, 17.16.5.51) uses document order. PAGEREF
// (Part 1, 17.16.5.45) compares physical pages before formatting the
// target's section number (pgNumType, CT_PageNumber, Part 1, 17.6.12).
import { listBookmarks, type BookmarkPosition } from '../store/package/bookmark-list.ts';
import { bookmarkNameKey } from '../store/package/bookmark-names.ts';
import {
  isInstrText,
  instrTextValue,
  MAX_FIELD_INSTRUCTION_CHARS,
} from '../store/package/field-nodes.ts';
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
      if (inside && isInstrText(node) && instrTextValue(node).trim()) return run;
    }
  }
  return null;
}

// These strings become document text. The instruction's language determines
// the stored result, independently of the editor UI and the participant's locale.
const positions = new Map<string, readonly [string, string, string]>([
  ['en', ['above', 'below', 'on page %']],
  ['ar', ['أعلاه', 'أدناه', 'في الصفحة %']],
  ['de', ['oben', 'unten', 'auf Seite %']],
  ['es', ['arriba', 'abajo', 'en la página %']],
  ['fr', ['ci-dessus', 'ci-dessous', 'à la page %']],
  ['he', ['לעיל', 'להלן', 'בעמוד %']],
  ['hi', ['ऊपर', 'नीचे', 'पृष्ठ % पर']],
  ['id', ['di atas', 'di bawah', 'di halaman %']],
  ['it', ['sopra', 'sotto', 'a pagina %']],
  ['ja', ['上', '下', '% ページ']],
  ['pl', ['powyżej', 'poniżej', 'na stronie %']],
  ['pt', ['acima', 'abaixo', 'na página %']],
  ['ru', ['выше', 'ниже', 'на странице %']],
  ['tr', ['yukarıda', 'aşağıda', '% sayfasında']],
  ['zh', ['上方', '下方', '在第 % 页']],
  ['zh-hant', ['上方', '下方', '在第 % 頁']],
  ['nl', ['hierboven', 'hieronder', 'op pagina %']],
  ['ko', ['위', '아래', '%페이지']],
  ['cs', ['výše', 'níže', 'na straně %']],
  ['sk', ['vyššie', 'nižšie', 'na strane %']],
  ['uk', ['вище', 'нижче', 'на сторінці %']],
  ['sv', ['ovan', 'nedan', 'på sidan %']],
]);

export function positionLabels(language: string | null | undefined) {
  const lang = language?.toLowerCase();
  if (!lang || !/^[a-z]{2,3}(?:-[a-z0-9]{1,8}){0,6}$/.test(lang)) return undefined;
  return positions.get(/^zh-(?:hant|tw|hk|mo)(?:-|$)/.test(lang) ? 'zh-hant' : lang.split('-')[0]!);
}

export function fieldLanguageReader(part: OoxmlPart, styles: StyleCascadeTable | undefined) {
  const read = createRunProofingReader(styles);
  return (paragraph: OoxmlElement, field: LocatedField) => {
    const run = languageRun(part, field);
    if (paragraph.kind !== 'paragraph') return null;
    // In a simple field, the instruction is an attribute. Match the inherited
    // language used for its live value before checking the saved result run.
    if (field.containerId === field.fieldNodeId) {
      const inherited = read(paragraph, paragraph).lang;
      if (inherited) return inherited;
      // An empty fldSimple (CT_SimpleField §17.16.19) has no result
      // run yet. Use the same fallback as a run without w:lang.
      if (!run) return 'en';
    }
    return run ? read(paragraph, run).lang || 'en' : null;
  };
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
  const languageOf = fieldLanguageReader(part, styles);
  function compare(a: BookmarkPosition, b: BookmarkPosition): number | null {
    if (a.paragraphId === b.paragraphId) return a.offset - b.offset;
    const left = order.get(a.paragraphId);
    const right = order.get(b.paragraphId);
    return left === undefined || right === undefined ? null : left - right;
  }
  return (paragraph: OoxmlElement, field: LocatedField, spec: RelativeReference): string | null => {
    const target = bookmarks.get(bookmarkNameKey(spec.bookmark));
    if (paragraph.kind !== 'paragraph' || !target || target.copies !== 1) return null;
    const words = positionLabels(languageOf(paragraph, field));
    if (!words) return null;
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
        return number ? words[2].replaceAll('%', () => number) : null;
      }
    }
    return start < 0 ? words[1] : words[0];
  };
}
