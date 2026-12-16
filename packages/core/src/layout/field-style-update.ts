// STYLEREF (ECMA-376 Part 1 §17.16.5.59) in document text. A style can be
// a paragraph or character style (style, CT_Style §17.7.4.17). Search in
// document order, independently of page boundaries or the selected range.
import type { OoxmlPart, OoxmlElement } from '../store/package/ooxml-tree.ts';
import type { LocatedField } from '../store/store/tree-op-field-locate.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import {
  characterStyleIndex,
  occurrenceValue,
  styleNamed,
  type Occurrence,
} from './character-style-index.ts';
import { parseCharacterStyleField } from './field-character-style.ts';
import { formatRefText } from './field-ref-format.ts';
import { positionLabels, type fieldLanguageReader } from './field-relative-update.ts';
import type { ResolvedListItem } from './list-resolve.ts';
import type { RevisionDisplayMode } from './revision-projection.ts';
import type { StyleCascadeTable } from './style-cascade.ts';

export const STYLE_INSTRUCTION = /^\s*STYLEREF(?:\s|$)/i;
interface Match {
  readonly order: number;
  readonly source: Occurrence;
}

export function bodyStyleReader(
  part: OoxmlPart,
  paragraphs: () => Iterable<OoxmlElement>,
  styleCascade: StyleCascadeTable | undefined,
  displayMode: RevisionDisplayMode | undefined,
  listItems: ReadonlyMap<string, ResolvedListItem> | undefined,
  languageOf: ReturnType<typeof fieldLanguageReader>
) {
  const named = new Map<string, ReturnType<typeof styleNamed>>();
  // Build once on first use. Successive captions do not rescan the document.
  function collect() {
    const order = new Map<string, number>();
    const matches = new Map<string, Match[]>();
    const index = characterStyleIndex(part, { styleCascade, displayMode }, 'all');
    if (index)
      for (const p of paragraphs()) {
        const at = order.size;
        order.set(p.id, at);
        for (const source of index.byParagraph.get(p.id) ?? []) {
          let entries = matches.get(source.style);
          if (!entries) matches.set(source.style, (entries = []));
          entries.push({ source, order: at });
        }
      }
    return { order, matches };
  }
  let collected: ReturnType<typeof collect> | undefined;
  return (paragraph: OoxmlElement, outer: LocatedField, field: LocatedField): string | null => {
    if (!styleCascade || paragraph.kind !== 'paragraph' || field.operands) return null;
    const query = parseCharacterStyleField(field.instruction, true);
    if (!query) return null;
    if (!named.has(query.name)) {
      if (named.size >= 128) return null;
      named.set(query.name, styleNamed(styleCascade, query.name));
    }
    const style = named.get(query.name);
    if (!style || (query.numberSwitch && style.type !== 'paragraph')) return null;
    const { order, matches } = (collected ??= collect());
    const pos = order.get(paragraph.id);
    const span = paragraphOffsetIndex(paragraph).spanOf(outer.fieldNodeId);
    const entries = matches.get(style.styleId);
    if (pos === undefined || !entries || !span) return null;
    // Find the last occurrence wholly before the field. Skip an occurrence
    // containing this field to avoid feeding its old result back into itself.
    let low = 0,
      high = entries.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const item = entries[mid]!;
      if (item.order < pos || (item.order === pos && item.source.end <= span.start)) low = mid + 1;
      else high = mid;
    }
    const prior = entries[low - 1];
    let next = entries[low];
    if (next?.order === pos && next.source.start < span.end) next = entries[low + 1];
    const chosen = query.last ? (next ?? prior) : (prior ?? next);
    if (!chosen) return null;
    // Relative numbering with two different list contexts has no unambiguous prefix.
    if (query.numberSwitch === 'r' && listItems?.has(paragraph.id)) return null;
    const value = query.position
      ? positionLabels(languageOf(paragraph, field))?.[chosen === prior ? 0 : 1]
      : occurrenceValue(chosen.source, query, listItems);
    return value == null ? null : formatRefText(value, query.textCase);
  };
}
