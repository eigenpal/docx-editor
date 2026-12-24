/**
 * Which paragraph marks a deleting gesture (Backspace, Delete, Cut) removes across paragraphs.
 *
 * A paragraph (`p`, ECMA-376 Part 1 §17.3.1.22, `CT_P`) ends with its mark, which holds its
 * properties (`pPr`, §17.3.1.26, `CT_PPr`). A deletion removes a mark together with its whole
 * paragraph, and keeps the mark of a paragraph that keeps text:
 *
 * - From inside the first paragraph: the first and last paragraphs keep their own marks and
 *   properties, and stay apart. Only the paragraphs between them go.
 * - From the start of the first paragraph: every paragraph before the last goes, and the last
 *   paragraph keeps its own properties.
 * - From the end of the first paragraph into the next one: the range takes only the first
 *   paragraph's mark, so the two paragraphs join, as Delete at a paragraph end joins them.
 *
 * A replacement (typing or pasting over the range) and a tracked deletion still join the
 * first and last paragraphs.
 */
import { fldCharType, isFldSimple, isInstrText } from '../package/field-nodes.ts';
import { locatePlainFields, type LocatedField } from './tree-op-field-locate.ts';
import type { OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';

/** How a deleting gesture treats the edge paragraphs of a range across paragraphs. */
export type EdgeParagraphRule =
  /** Join every paragraph into the first one: a replacement, a tracked deletion. */
  | 'join'
  /** Keep the first and last paragraphs apart; the paragraphs between them go. */
  | 'keep-edges'
  /** Remove every paragraph before the last; the last keeps its own properties. */
  | 'drop-covered';

/**
 * The rule for a deleting gesture over `[from, to)` across paragraphs.
 *
 * `startOffset` is the range start in the first paragraph, `startLength` that paragraph's
 * shown length, and `between` the number of paragraphs in the range between the first and the
 * last. `guardedStart` says a block content control that holds the whole range starts at the
 * first paragraph: its start keeps that paragraph's mark.
 */
export function edgeParagraphRule(
  startOffset: number,
  startLength: number,
  between: number,
  guardedStart: boolean
): EdgeParagraphRule {
  if (guardedStart) return 'keep-edges';
  if (startOffset === 0) return 'drop-covered';
  // Only the first paragraph's mark, and text of the next paragraph: the marks join.
  if (startOffset === startLength && between === 0) return 'join';
  return 'keep-edges';
}

/** Run content that goes with its run and leaves nothing behind in other parts. */
const PLAIN_RUN_CONTENT = new Set([
  'rPr',
  't',
  'delText',
  'tab',
  'ptab',
  'br',
  'cr',
  'noBreakHyphen',
  'softHyphen',
  'sym',
  'lastRenderedPageBreak',
  'drawing',
]);

/** Paragraph content that holds runs and leaves nothing behind when removed. */
const PLAIN_RUN_HOSTS = new Set(['hyperlink', 'ins', 'del', 'smartTag']);

const BOOKMARK_MARKERS = new Set(['bookmarkStart', 'bookmarkEnd']);

/**
 * Whether the paragraphs can go as whole blocks, with nothing outside them left broken.
 *
 * A paragraph qualifies when it holds only properties, runs of text, tabs (`tab`, §17.3.3.32,
 * `ptab`, §17.3.3.23), breaks, symbols, and pictures, and bookmarks (`bookmarkStart`, §17.13.6.2, `bookmarkEnd`, §17.13.6.1, `CT_Bookmark`)
 * that start and end inside the paragraphs. A section mark (`sectPr`, §17.6.18, `CT_SectPr`), a
 * comment range, a note reference, an incomplete field, or a content control does not qualify: removing its
 * paragraph would break a section, a comment, a note, or a field. The planner then joins the
 * paragraphs instead, which keeps those marks.
 */
export function paragraphsRemovableWhole(paragraphs: readonly OoxmlElement[]): boolean {
  const bookmarks = new Map<string, number>();
  // Delete a complete plain field with its paragraph (w:p, CT_P, ECMA-376 Part 1, 17.3.1.22).
  // Joining the next paragraph into this one would let a concurrent field update
  // insert result text into the surviving paragraph after its markers disappeared.
  // The locator checks the result and closing marker. Also reject stray delimiters
  // and instructions (fldChar CT_FldChar and ST_FldCharType, Part 1, 17.16.18 and 17.18.29,
  // instrText CT_Text and fldSimple CT_SimpleField, Part 1, 17.16.23 and 17.16.19).
  let fields: Set<string> | undefined;
  // A nested instruction (ECMA-376 Part 1 §17.16.2) belongs to its outer
  // field. The locator bounds depth and excludes locked or rich operands.
  const phases: ('code' | 'result')[] = [];
  function completeFields(paragraph: OoxmlElement) {
    const ids = new Set<string>();
    const include = (field: LocatedField) => {
      if (!field.rewritable) return;
      ids.add(field.fieldNodeId);
      field.operands?.forEach(include);
    };
    locatePlainFields(paragraph, false, false, true).forEach(include);
    return ids;
  }
  function fieldPart(paragraph: OoxmlElement, child: OoxmlNode): boolean {
    if (child.kind === 'textValue') return false;
    const type = fldCharType(child);
    if (type && child.children.length > 0) return false;
    if (type === 'begin' || isFldSimple(child)) {
      if (phases.at(-1) === 'result') return false;
      fields ??= completeFields(paragraph);
      if (!fields.has(child.id)) return false;
      if (type === 'begin') phases.push('code');
      return true;
    }
    const phase = phases.at(-1);
    if (isInstrText(child)) return phase === 'code';
    if (type === 'separate' && phase === 'code') {
      phases[phases.length - 1] = 'result';
      return true;
    }
    if (type === 'end' && (phase === 'result' || phases.length > 1)) {
      phases.pop();
      return true;
    }
    return false;
  }
  const plainRun = (run: OoxmlElement, paragraph?: OoxmlElement): boolean =>
    run.children.every(
      (child) =>
        child.kind === 'textValue' ||
        PLAIN_RUN_CONTENT.has(child.localName) ||
        (!!paragraph && fieldPart(paragraph, child))
    );
  const plainContent = (node: OoxmlNode): boolean => {
    if (node.kind === 'textValue') return true;
    if (node.kind === 'run') return plainRun(node);
    if (node.localName === 'proofErr') return true;
    if (BOOKMARK_MARKERS.has(node.localName)) {
      const id = node.attributes.find((attribute) => attribute.localName === 'id')?.value ?? '';
      bookmarks.set(id, (bookmarks.get(id) ?? 0) + 1);
      return true;
    }
    if (PLAIN_RUN_HOSTS.has(node.localName)) return node.children.every(plainContent);
    return false;
  };
  for (const paragraph of paragraphs) {
    fields = undefined;
    for (const child of paragraph.children) {
      if (child.kind === 'run') {
        if (!plainRun(child, paragraph)) return false;
        continue;
      }
      if (isFldSimple(child) && fieldPart(paragraph, child)) continue;
      if (child.kind !== 'textValue' && child.localName === 'pPr') {
        const sectionMark = child.children.some(
          (property) => property.kind !== 'textValue' && property.localName === 'sectPr'
        );
        if (sectionMark) return false;
        continue;
      }
      if (!plainContent(child)) return false;
    }
    if (phases.length) return false;
  }
  // Each bookmark needs its start and its end inside the removed paragraphs.
  return [...bookmarks.values()].every((count) => count === 2);
}
