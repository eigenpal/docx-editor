// Paragraph writes whose OOXML spelling depends on the paragraph's direction.
//
// `w:jc` `left`/`right` read as the LEADING and TRAILING sides of a bidi paragraph, so
// a physical alignment request ("align right") needs a per-paragraph spelling, and a direction
// request needs to know what the paragraph inherits. Every writer that takes one goes through
// here, so the toolbar, the keyboard and the Paragraph dialog cannot disagree about one
// paragraph.

import type {
  FormattingDisplayMode,
  FormattingRevisionAuthorFilter,
  OoxmlProperty,
} from '@docx-editor.dev/core/store';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import { propertyContainer } from '../store/store/direct-properties.ts';
import { buildStyleCascadeTable, cascadeParagraphWithNumbering } from '../layout/style-cascade.ts';
import { createFormattingCellStyles } from '../layout/complex-script-table-context.ts';
import { readNumPr, withNumberingStyleLinks } from '../layout/list-resolve.ts';
import { buildNumberingIndex, resolveNumberingLevel } from '../layout/numbering-index.ts';
import { numberingParagraphProperties } from '../layout/numbering-paragraph-properties.ts';
import { jcValueForAlignment } from '../layout/paragraph-alignment.ts';
import { paragraphIsRtl } from '../layout/rtl-paragraph.ts';
import type { ParagraphPropertyEdit } from './paragraph-format-contract.ts';

const isPhysicalAlignment = (
  value: string | null | undefined
): value is 'left' | 'center' | 'right' | 'both' =>
  value === 'left' || value === 'center' || value === 'right' || value === 'both';

/**
 * The cascade without the paragraph's own `w:bidi`. The layout flattens the cascade lowest
 * precedence first, so a direct statement is the LAST `bidi` entry in it.
 */
function inheritedOnly(
  cascaded: readonly OoxmlProperty[],
  direct: readonly OoxmlProperty[]
): readonly OoxmlProperty[] {
  if (!direct.some((property) => property.localName === 'bidi')) return cascaded;
  const last = cascaded.map((property) => property.localName).lastIndexOf('bidi');
  return last === -1 ? cascaded : cascaded.filter((_, index) => index !== last);
}

/**
 * `entry` spelled for one paragraph, or null when the paragraph needs no write for it.
 *
 * - A `physicalAlignment` `w:jc` entry becomes the value that reaches that physical edge.
 * - A `paragraphDirection` `w:bidi` entry becomes `<w:bidi/>` for right-to-left, and null
 *   when the paragraph already reads that way. For left-to-right it removes the paragraph's
 *   own `w:bidi` when that alone made it right-to-left, and writes `<w:bidi w:val="0"/>` only
 *   where a style would otherwise win.
 * - Every other entry is returned unchanged.
 *
 * The direction is `cascaded` with `direct` on top, where `direct` is the paragraph's own
 * properties AS FOLDED SO FAR in this batch, so a batch that also flips `w:bidi` aligns
 * against the new direction.
 */
export function directionalParagraphEntry(
  entry: ParagraphPropertyEdit,
  cascaded: readonly OoxmlProperty[],
  direct: readonly OoxmlProperty[],
  /** The paragraph's own properties BEFORE this batch, which is what `cascaded` holds. */
  original: readonly OoxmlProperty[] = direct
): ParagraphPropertyEdit | null {
  const rtl = (): boolean => paragraphIsRtl([...cascaded, ...direct]);
  if (entry.paragraphDirection !== undefined && entry.localName === 'bidi') {
    const wanted = entry.paragraphDirection === 'rtl';
    if (rtl() === wanted) return null;
    if (wanted) {
      return paragraphIsRtl(inheritedOnly(cascaded, original))
        ? { localName: 'bidi', remove: true }
        : { localName: 'bidi' };
    }
    // Left-to-right: drop a direct `w:bidi` when what the paragraph inherits is already
    // left-to-right, and state the explicit off value only where a style would win.
    return paragraphIsRtl(inheritedOnly(cascaded, original))
      ? { localName: 'bidi', attributes: { val: '0' } }
      : { localName: 'bidi', remove: true };
  }
  const value = entry.attributes?.val;
  if (!entry.physicalAlignment || entry.localName !== 'jc' || !isPhysicalAlignment(value)) {
    return entry;
  }
  return { localName: 'jc', attributes: { val: jcValueForAlignment(value, rtl()) } };
}

// A queued w:jc (CT_Jc, §17.3.1.13) can follow the removal of w:bidi
// (CT_OnOff, §17.3.1.6) before the edited paragraph reaches layout.
// Read the same style, cell and list cascade from the command's input.
export function createDirectionReader(
  session: TreeDocxSessionView,
  mode: FormattingDisplayMode,
  filter: FormattingRevisionAuthorFilter | undefined
) {
  const table = buildStyleCascadeTable(session.stylesRoot(), undefined, session.settingsRoot());
  const cellStyleOf = createFormattingCellStyles(table);
  const numbering = withNumberingStyleLinks(buildNumberingIndex(session.numberingRoot()), table);
  return (part: OoxmlPart, id: string) => {
    const paragraph = findNode(part, id);
    if (paragraph?.kind !== 'paragraph') return [];
    const direct = propertyContainer(paragraph, 'paragraphProperties', 'pPr');
    const cell = cellStyleOf(part, paragraph, mode, filter);
    const inherited = cascadeParagraphWithNumbering(table, direct, cell);
    const ref = readNumPr(inherited.paragraphPropertyNodes);
    const level =
      ref && ref.numId !== '0' ? resolveNumberingLevel(numbering, ref.numId, ref.ilvl) : null;
    const properties = level && numberingParagraphProperties(level.level);
    return properties
      ? cascadeParagraphWithNumbering(table, direct, cell, properties).paragraphProperties
      : inherited.paragraphProperties;
  };
}
