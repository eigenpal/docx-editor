import type { OoxmlElement } from '../package/ooxml-tree.ts';
import { sameOrderedChildren } from '../package/same-ordered-children.ts';

type Evaluate<T> = (change: OoxmlElement, current: OoxmlElement, paragraph?: OoxmlElement) => T;

/**
 * Word often alternates a few tracked formatting changes across many runs.
 * Compare the current w:rPr (CT_RPr, ECMA-376 Part 1, 17.3.2.28) and the
 * old properties in w:rPrChange (CT_RPrChange, §17.13.5.31, or
 * CT_ParaRPrChange, §17.13.5.30). The revision id, author and date belong
 * to each individual decision. They do not affect the formatting.
 *
 * Limit the lookup to one review pass. Style and numbering roots stay fixed.
 * A resolved effect also requires the same paragraph properties.
 */
export function repeatedRunChange<T>(evaluate: Evaluate<T>): Evaluate<T> {
  const recent: {
    change: OoxmlElement;
    current: OoxmlElement;
    paragraph: OoxmlElement | undefined;
    result: T;
  }[] = [];
  let next = 0;
  return (change, current, paragraph) => {
    for (const entry of recent) {
      if (
        entry.paragraph === paragraph &&
        sameOrderedChildren(entry.current, current, entry.change, change)
      )
        return entry.result;
    }
    const result = evaluate(change, current, paragraph);
    recent[next] = { change, current, paragraph, result };
    next = (next + 1) % 8;
    return result;
  };
}
