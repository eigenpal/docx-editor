// The order of the children of a `w:sdtPr` that concurrent writes merged.

import {
  CONTENT_CONTROL_PROPERTY_ORDER,
  CONTENT_CONTROL_TYPE_NAMES,
} from './content-control-nodes.ts';
import { orderKnownChildren } from './ooxml-property-order.ts';

/**
 * The place of a WML child in `w:sdtPr` (`CT_SdtPr`, ECMA-376 Part 1 §17.5.2.38), or -1 for a
 * name the sequence does not hold. A control has one type, so all type elements share the last
 * place, and `w:sdtPr` holds at most one child for each place. @internal
 */
export function contentControlPropertyRank(localName: string): number {
  if (CONTENT_CONTROL_TYPE_NAMES.has(localName)) return CONTENT_CONTROL_PROPERTY_ORDER.length;
  return CONTENT_CONTROL_PROPERTY_ORDER.indexOf(localName);
}

/**
 * Order the merged children of a `w:sdtPr` (`CT_SdtPr`, ECMA-376 Part 1 §17.5.2.38). Children
 * the sequence does not hold keep their slots. @internal
 */
export function orderMergedContentControlProperties<T>(
  children: readonly T[],
  wmlNameOf: (child: T) => string | undefined
): readonly T[] {
  return orderKnownChildren(children, (child) => {
    const name = wmlNameOf(child);
    return name === undefined ? -1 : contentControlPropertyRank(name);
  });
}
