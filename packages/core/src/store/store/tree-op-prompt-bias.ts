import { withFreshIds } from '../package/hf-lifecycle-shell.ts';
import { findNode, type EditOptions } from '../package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlParagraphNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { valueFaceOf } from './content-control-value-content.ts';
import { isAfterControlBias, isBeforeControlBias } from './tree-op-before-control.ts';
import { inlineContainersOf, isShowingInlinePlaceholder } from './tree-op-nodes.ts';
import { leadingControlSite } from './tree-op-leading-prompt-site.ts';
import { insertionDestination, paragraphOffsetIndex, segmentsOf } from './tree-op-segments.ts';
import { effectiveTextBias } from './tree-op-trailing-edge-site.ts';
import type { TextInsertionBias } from './text-edit-op-types.ts';

/**
 * Whether an explicit bias puts the text beside a control, not in it: `'left'` at the control's
 * start, or `'right'` at its end, where the text joins the run after the control. `'left'` at its
 * end is beside it when another control starts there: the text goes between the two.
 * `'preceding'` at its start is beside it when a run that ends there takes the text. A bias that
 * names a control (`before`, `after`) is beside each control at that edge that does not hold the named one.
 */
export function insertsBesideControl(
  paragraph: OoxmlParagraphNode,
  offset: number,
  control: OoxmlNode,
  bias?: TextInsertionBias
): boolean {
  if (effectiveTextBias(paragraph, offset, bias) === undefined) return false;
  const offsets = paragraphOffsetIndex(paragraph);
  const span = offsets.spanOf(control);
  const atEdge =
    bias !== 'right'
      ? span?.start === offset ||
        (span?.end === offset &&
          (isBeforeControlBias(bias) ||
            isAfterControlBias(bias) ||
            (bias === 'left' && leadingControlSite(paragraph, offset, offsets) !== null)))
      : span?.end === offset &&
        span.start < offset &&
        segmentsOf(paragraph).some((segment) => segment.start === offset);
  return atEdge && !insertionDestination(paragraph, offset, null, bias).path.has(control.id);
}

/** Whether `run` is text of a placeholder (`w:showingPlcHdr`, ECMA-376 Part 1, 17.5.2.39). */
function isPlaceholderRun(paragraph: OoxmlParagraphNode, run: OoxmlNode): boolean {
  return inlineContainersOf(paragraph, run.id).some(
    (node) => node.kind === 'contentControl' && isShowingInlinePlaceholder(node)
  );
}

/**
 * A copy of the run properties (`w:rPr`, ECMA-376 Part 1, 17.3.2.28) that new text beside `run`
 * takes from it. A placeholder's run gives all but the placeholder's style, because the new text
 * is not a placeholder.
 */
export function typingPropertiesAfter(
  paragraph: OoxmlParagraphNode,
  run: OoxmlNode,
  nextId: () => string,
  options?: EditOptions
): readonly OoxmlNode[] {
  if (run.kind === 'textValue') return [];
  const properties = run.children.filter((child) => child.kind === 'runProperties');
  return valueProperties(paragraph, run, properties, options).map((child) =>
    withFreshIds(child, nextId)
  );
}

/** `properties` of `run` for text that is a value: without the style of a placeholder's run. */
export function valueProperties(
  paragraph: OoxmlParagraphNode,
  run: OoxmlNode,
  properties: readonly OoxmlNode[],
  options?: EditOptions
): readonly OoxmlNode[] {
  return isPlaceholderRun(paragraph, run)
    ? properties.flatMap((child) => valueFaceOf(child, options))
    : properties;
}

/** {@link typingPropertiesAfter} when the text at `offset` follows a placeholder, else none. */
export function propertiesAfterPlaceholder(
  part: OoxmlPart,
  paragraph: OoxmlParagraphNode,
  offset: number,
  nextId: () => string,
  options?: EditOptions
): readonly OoxmlNode[] {
  const left = segmentsOf(paragraph).filter((segment) => segment.end === offset);
  const run = left.length > 0 ? findNode(part, left.at(-1)!.runId) : null;
  return run && isPlaceholderRun(paragraph, run)
    ? typingPropertiesAfter(paragraph, run, nextId, options)
    : [];
}
