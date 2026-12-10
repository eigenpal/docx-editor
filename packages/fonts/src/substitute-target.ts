// The `substitute` value types, in a module of their own so that each entry can name them
// without importing another entry's code.

import type { FontSubstituteMatch } from './font-substitution-table.generated.ts';

export type { FontSubstituteMatch };

/**
 * A face that stands in for a document font: a family name, or the family with how closely it
 * keeps the document font's widths. A family name alone means `metric`, the same widths.
 *
 * Mark a substitute `similar` unless its advance widths equal the original's. The font notice
 * and PDF export then report the family, because its lines can break at other places.
 */
export type FontSubstituteTarget =
  string | { readonly family: string; readonly match?: FontSubstituteMatch };
