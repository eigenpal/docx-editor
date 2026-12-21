import { hardBreakKind } from '../package/hard-break.ts';
import type { OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import { segmentsOf } from './tree-op-segments.ts';

// ECMA-376 Part 1: a leading w:br (CT_Br, §17.3.3.1) of type page or
// column (ST_BrType, §17.18.4) restarts text after the break. A normal
// line break and an empty w:p (CT_P, §17.3.1.22) are valid destinations.
/** Model offset of the first content, or null for a paragraph made only of breaks. */
export function leadingBreaksEnd(
  paragraph: OoxmlParagraphNode,
  hiddenRuns?: ReadonlySet<string>
): number | null {
  let offset = 0;
  let end = 0;
  for (const segment of segmentsOf(paragraph)) {
    if (segment.start !== end) return offset;
    end = segment.end;
    if (hiddenRuns?.has(segment.runId)) continue;
    if (segment.node.kind !== 'hardBreak') return offset;
    const kind = hardBreakKind(segment.node);
    if (kind !== 'page' && kind !== 'column') return offset;
    offset = segment.end;
  }
  return offset ? null : 0;
}
