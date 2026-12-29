// How far a self-sized text frame can grow when a later page shows a longer page number.
//
// A `w:framePr` without `w:w` is as wide as its line (CT_FramePr, ECMA-376 Part 1 §17.3.1.11),
// and the line changes from page to page when it holds a PAGE, NUMPAGES or SECTIONPAGES field
// (§17.16.5.44, §17.16.5.42, §17.16.5.55). A frame lane decides once, without a page context,
// whether the frame stays clear of the story text. That decision must hold on every page, so
// it tests the frame with this room added.

import {
  fldSimpleInstr,
  isFldChar,
  isFldSimple,
  isInstrText,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import {
  allowlistedPageField,
  MAX_FIELD_INSTRUCTION_CHARS,
  MAX_STORY_FIELD_SCAN_NODES,
} from './field-instruction.ts';
import type { ParagraphFragmentRecord } from './semantic-records.ts';

/** Room for a page number of this many digits, so a longer one on a later page still fits. */
const PAGE_NUMBER_DIGITS = 5;

/** The fields of one frame paragraph: page fields, whose results grow, and all others. */
export interface FrameFieldCount {
  readonly page: number;
  readonly other: number;
  /** How many of `page` show a page count (NUMPAGES, SECTIONPAGES); absent when none does. */
  readonly totals?: number;
}

/**
 * Count the fields in a paragraph, complex (`w:fldChar`, §17.16.18) and simple
 * (`w:fldSimple`, §17.16.19), each occurrence. The instructions are only classified against
 * the page-field allowlist, never executed. The walk is bounded; a paragraph past the bound
 * counts one more field of each kind, which makes the caller keep the full room for it.
 */
export function countFrameFields(paragraph: OoxmlNode): FrameFieldCount {
  let page = 0;
  let other = 0;
  let totals = 0;
  let visited = 0;
  // Complex fields that have begun; an instruction is classified at its separator or end.
  const open: { instruction: string; counted: boolean }[] = [];
  const classify = (instruction: string): void => {
    const name = allowlistedPageField(instruction);
    if (name === null) other += 1;
    else page += 1;
    if (name !== null && name !== 'PAGE') totals += 1;
  };
  const pending: OoxmlNode[] = [paragraph];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind === 'textValue') continue;
    if (
      ++visited > MAX_STORY_FIELD_SCAN_NODES ||
      visited + pending.length > 4 * MAX_STORY_FIELD_SCAN_NODES
    )
      return { page: page + 1, other: other + open.length + 1 };
    const field = open.at(-1);
    if (isFldChar(node, 'begin')) open.push({ instruction: '', counted: false });
    else if (field && (isFldChar(node, 'separate') || isFldChar(node, 'end'))) {
      if (!field.counted) classify(field.instruction);
      field.counted = true;
      if (isFldChar(node, 'end')) open.pop();
    } else if (field && !field.counted && isInstrText(node)) {
      for (const child of node.children) {
        if (child.kind !== 'textValue') continue;
        // Past the cap the instruction is no page field, whatever follows.
        if (field.instruction.length <= MAX_FIELD_INSTRUCTION_CHARS)
          field.instruction += child.value.slice(0, MAX_FIELD_INSTRUCTION_CHARS + 1);
      }
      continue;
    } else if (isFldSimple(node)) classify(fldSimpleInstr(node) ?? '');
    // Document order: the first child is read next.
    for (let index = node.children.length - 1; index >= 0; index -= 1)
      pending.push(node.children[index]!);
  }
  // A field that never reached its separator or end shows no result that could grow.
  return {
    page,
    other: other + open.filter((field) => !field.counted).length,
    ...(totals ? { totals } : {}),
  };
}

function digitCount(text: string): number {
  let count = 0;
  for (const character of text) if (character >= '0' && character <= '9') count += 1;
  return count;
}

/**
 * The width a frame's line may gain on a later page: each page field grows until it shows
 * {@link PAGE_NUMBER_DIGITS} digits. Zero for a paragraph without a page field, which shows
 * the same line on every page.
 *
 * The digits a line already shows count against that room when every field of the paragraph
 * is a page field. Letters never count: `viii` is one digit in decimal, and a number in
 * letters gains several characters within a few pages.
 */
export function pageFieldGrowth(
  line: ParagraphFragmentRecord['lines'][number] | undefined,
  fields: FrameFieldCount
): number {
  if (fields.page === 0) return 0;
  let digits = 0;
  let digitWidth = 0;
  let digitCharacters = 0;
  for (const span of line?.spans ?? []) {
    // Only the results of fields grow. Text beside a number keeps its width.
    if (!span.projected || !span.fieldAtom || !span.text) continue;
    const count = digitCount(span.text);
    digits += count;
    // One digit's width comes from the results that hold only digits.
    if (count !== span.text.length) continue;
    digitWidth += span.box.width;
    digitCharacters += count;
  }
  // With a field of another kind in the line, its digits cannot be told from a page number's.
  const held = fields.other === 0 ? digits : 0;
  const perCharacter =
    digitCharacters > 0 ? digitWidth / digitCharacters : (line?.box.height ?? 0) / 2;
  return Math.max(0, fields.page * PAGE_NUMBER_DIGITS - held) * perCharacter;
}

/**
 * The room for a page number in letters, in a lane that places a decimal number without any.
 *
 * A decimal number gains a character at pages 10, 100 and 1000, and such a lane accepts that a
 * very long document can bring it up to the text beside it. A number in letters gains several
 * characters within a few pages (`ii`, `iii`, `viii`, `xviii`), so the lane keeps room for it
 * from the start. Zero when the line shows a digit, or no field result at all.
 */
export function letterNumberGrowth(
  line: ParagraphFragmentRecord['lines'][number] | undefined
): number {
  let letters = false;
  for (const span of line?.spans ?? []) {
    if (!span.projected || !span.fieldAtom || !span.text.trim()) continue;
    if (digitCount(span.text) > 0) return 0;
    letters = true;
  }
  return letters ? pageFieldGrowth(line, { page: 1, other: 0 }) : 0;
}
