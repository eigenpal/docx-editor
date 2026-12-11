// Which stored PAGEREF results an undo or redo put back.
//
// A `PAGEREF` field (ECMA-376 Part 1, §17.16.5.45) keeps its stored result as `w:t` text
// (`CT_Text`, §17.3.3.31) between the `separate` and `end` `w:fldChar` (`CT_FldChar`,
// §17.16.18), or inside a `w:fldSimple` (`CT_SimpleField`, §17.16.19). The field reference scan
// (`field-ref.ts`) records the text elements of each result here, per projection. The calibration
// verdict (`field-pageref-calibration.ts`) asks which of them an undo or redo put back
// (`store/package/restored-text.ts`): a result that a history step put back shows its stored
// text again, as the field does on open.

import { isRestoredText, restoredTextSerial } from '../store/package/restored-text.ts';
import type { OoxmlElement, OoxmlNode } from '../store/package/ooxml-tree.ts';

/** Text elements kept per field result: the first ones decide, and the walk stays bounded. */
const MAX_RESULT_TEXTS = 16;

/** The result text elements of each PAGEREF projection, as the scan collected them. */
const resultTexts = new WeakMap<object, readonly OoxmlElement[]>();

/** Append a result text element to `texts`, up to the bound. Returns the list. */
export function withResultText(
  texts: OoxmlElement[] | undefined,
  text: OoxmlElement
): OoxmlElement[] {
  const list = texts ?? [];
  if (list.length < MAX_RESULT_TEXTS) list.push(text);
  return list;
}

/** The text elements of a simple field's result, up to the bound. */
export function simpleFieldResultTexts(simple: OoxmlElement): OoxmlElement[] | undefined {
  let texts: OoxmlElement[] | undefined;
  const visit = (node: OoxmlNode, depth: number): void => {
    if (node.kind === 'textValue' || depth > 8 || (texts?.length ?? 0) >= MAX_RESULT_TEXTS) return;
    if (node.kind === 'text') texts = withResultText(texts, node);
    else for (const child of node.children) visit(child, depth + 1);
  };
  for (const child of simple.children) visit(child, 1);
  return texts;
}

/** Record the result text elements of one projection. Returns the projection. */
export function withPageRefResultTexts<T extends object>(
  projection: T,
  texts: readonly OoxmlElement[] | undefined
): T {
  if (texts && texts.length > 0) resultTexts.set(projection, texts);
  return projection;
}

/**
 * The first result text element of `projection` that an undo or redo put back, or undefined.
 * Its identity names the history step: the next undo or redo puts back other objects.
 */
export function restoredPageRefResult(projection: object): object | undefined {
  for (const text of resultTexts.get(projection) ?? []) {
    if (isRestoredText(text)) return text;
  }
  return undefined;
}

/**
 * The part of a paragraph's layout token that names the history step that put the result back:
 * empty when no step did. A layout cached for one step's result is not reused for another's.
 */
export function restoredResultToken(texts: readonly OoxmlElement[] | undefined): string {
  for (const text of texts ?? []) {
    const serial = restoredTextSerial(text);
    if (serial !== undefined) return `\u0002r${serial}`;
  }
  return '';
}
