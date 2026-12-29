// The body paragraph that reserves the box of a lone picture bullet definition
// (`picture-definition-box.ts`; `w:numPicBullet`, `CT_NumPicBullet`, ECMA-376 Part 1 §17.9.20).
//
// Only a paragraph that opens the body reserves it. A table, a content control, or a paragraph
// that joins another one leaves the document without a box, and so do headers and notes.

import type { OoxmlElement, OoxmlPart } from '@docx-editor.dev/core/store';
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import { bodyStoryRoot } from '../store/package/story-blocks.ts';
import { reservesPictureDefinitionLineBox } from './compatibility/compatibility-rules.ts';
import { listItemToken } from './list-marker-reuse.ts';
import type { ResolvedListItem } from './list-resolve.ts';
import type { NumberingIndex } from './numbering-index.ts';
import { pictureDefinitionBoxOf, type PictureDefinitionBox } from './picture-definition-box.ts';
import { isBareSectionMark } from './section-mark-break.ts';

/** Range markup read before the first body block. */
const MAX_LEADING_MARKS = 64;

/** The box, with the one paragraph that reserves it. */
export interface OpeningLineBox extends PictureDefinitionBox {
  readonly paragraphId: string;
}

/** Markup that stands between body blocks without a line of its own. */
const RANGE_MARKUP: ReadonlySet<string> = new Set([
  'bookmarkStart',
  'bookmarkEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'permStart',
  'permEnd',
  'proofErr',
]);

/** Whether `block` is a paragraph that stands directly at the start of the body. */
function opensBody(part: OoxmlPart, block: OoxmlElement): boolean {
  const body = bodyStoryRoot(part);
  if (body?.kind !== 'body' || block.kind !== 'paragraph' || isBareSectionMark(block)) return false;
  let read = 0;
  for (const child of body.children) {
    if (child === block) return true;
    if (child.namespaceUri !== WML_NAMESPACE_URI || !RANGE_MARKUP.has(child.localName))
      return false;
    if (++read > MAX_LEADING_MARKS) return false;
  }
  return false;
}

/**
 * `options` with the line box that the first body paragraph reserves, if any. A paragraph with a
 * list marker, in a frame, or right to left keeps its own first line: see
 * `createListFirstLineMetrics`.
 */
export function withOpeningBox<
  T extends { readonly numberingIndex?: NumberingIndex; readonly compatibilityMode?: number },
>(options: T, part: OoxmlPart, blocks: readonly OoxmlElement[]): T {
  const box = pictureDefinitionBoxOf(options.numberingIndex);
  const first = blocks[0];
  if (!box || !first || !reservesPictureDefinitionLineBox(options.compatibilityMode))
    return options;
  if (!opensBody(part, first)) return options;
  const openingLineBox: OpeningLineBox = { ...box, paragraphId: first.id };
  return { ...options, openingLineBox };
}

/** The cache token of the box and its paragraph, or `''` without a box. */
export function openingLineBoxToken(box: OpeningLineBox | undefined): string {
  return box ? `openingLineBox:${box.width}x${box.height}:${box.paragraphId}` : '';
}

/** What moves the first line of paragraph `id`: its list marker, else its opening box. */
export function firstLineSlotToken(
  item: ResolvedListItem | undefined,
  box: OpeningLineBox | undefined,
  id: string
): string {
  return listItemToken(item) || (box?.paragraphId === id ? openingLineBoxToken(box) : '');
}
