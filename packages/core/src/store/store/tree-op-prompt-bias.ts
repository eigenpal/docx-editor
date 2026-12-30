import type { OoxmlNode, OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import { insertionDestination, paragraphOffsetIndex, segmentsOf } from './tree-op-segments.ts';
import type { TextInsertionBias } from './text-edit-op-types.ts';

/**
 * Whether an explicit bias puts the text beside a control, not in it: `'left'` at the control's
 * start, or `'right'` at its end, where the text joins the run after the control.
 */
export function insertsBesideControl(
  paragraph: OoxmlParagraphNode,
  offset: number,
  control: OoxmlNode,
  bias?: TextInsertionBias
): boolean {
  if (bias !== 'left' && bias !== 'right') return false;
  const span = paragraphOffsetIndex(paragraph).spanOf(control);
  const atEdge =
    bias === 'left'
      ? span?.start === offset
      : span?.end === offset &&
        span.start < offset &&
        segmentsOf(paragraph).some((segment) => segment.start === offset);
  return atEdge && !insertionDestination(paragraph, offset, null, bias).path.has(control.id);
}
