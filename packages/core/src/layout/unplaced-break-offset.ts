import { paragraphMarkHidden } from './hidden-paragraph-mark.ts';
import { paragraphMarkFormatRevisionOf, paragraphMarkRevisionsOf } from './revision-projection.ts';
import { unplacedParagraphFace } from './paragraph-mark-face.ts';
import { resolveRunStyle } from './run-style.ts';
import { walkParagraphInline } from '../store/package/content-control-walk.ts';
import { hardBreakKind } from '../store/package/hard-break.ts';
import type { OoxmlElement, OoxmlNode, OoxmlParagraphNode } from '../store/package/ooxml-tree.ts';
import { segmentsOf } from '../store/store/tree-op-segments.ts';
import { leadingBreaksEnd } from '../store/store/leading-breaks.ts';
import { propertyContainer } from '../store/store/direct-properties.ts';
import {
  paragraphContentFlags,
  FIELD,
  DRAWING,
  NESTED_PARAGRAPH,
} from '../store/package/paragraph-content-flags.ts';

function hasProperty(container: OoxmlNode | undefined, name: string) {
  return (
    container &&
    container.kind !== 'textValue' &&
    container.children.some((child) => child.kind !== 'textValue' && child.localName === name)
  );
}

// A w:rStyle (CT_String, §17.3.2.29) on w:rPr (CT_ParaRPr, §17.3.1.29)
// may hide a mark. A selected revision can join this paragraph to its
// neighbour. Use layout for w:ins / w:del (CT_TrackChange, §§17.13.5.20,
// 17.13.5.15) and w:rPrChange (CT_ParaRPrChange, §17.13.5.30).
function dependsOnMark(paragraph: OoxmlParagraphNode) {
  const properties = propertyContainer(paragraph, 'paragraphProperties', 'pPr');
  return (
    paragraphMarkHidden(paragraph) ||
    paragraphMarkRevisionsOf(paragraph).length > 0 ||
    !!paragraphMarkFormatRevisionOf(paragraph) ||
    hasProperty(propertyContainer(properties, 'runProperties', 'rPr'), 'rStyle') ||
    hasProperty(properties, 'pPrChange')
  );
}

/**
 * Prove a text offset for an ordinary body paragraph outside the opening
 * prefix. A null result continues to the next paragraph. An undefined
 * result requires the real layout projection before accepting input.
 */
export function unplacedBreakOffset(
  paragraph: OoxmlParagraphNode,
  previous: OoxmlElement | undefined,
  styles: OoxmlElement | null,
  settings: OoxmlElement | null
): number | null | undefined {
  if (dependsOnMark(paragraph) || (previous?.kind === 'paragraph' && dependsOnMark(previous)))
    return;
  // The field's instruction and its result can lie in separate paragraphs.
  // Only layout knows which one owns the visible text, even if this paragraph
  // has no w:br. A w:fldSimple (CT_SimpleField, §17.16.19) can also be empty.
  const flags = paragraphContentFlags(paragraph);
  if (flags & FIELD) return;
  const segments = segmentsOf(paragraph);
  if (!segments.some((segment) => segment.node.kind === 'hardBreak')) return 0;
  if (flags & (DRAWING | NESTED_PARAGRAPH) || segments.some((segment) => segment.removeNodeIds))
    return;
  // A w:br (CT_Br, §17.3.3.1) can yield to a line break, including
  // w:cr (CT_Empty, §17.3.3.4). Only layout knows which pieces are adjacent.
  // A w:framePr (CT_FramePr, §17.3.1.11), including one inherited through
  // w:pStyle (CT_String, §17.3.1.27), can also suppress the page break.
  const face = unplacedParagraphFace(paragraph, styles, settings);
  if (segments.some(({ node }) => node.kind === 'hardBreak' && hardBreakKind(node) === 'page')) {
    if (
      // A legacy split paragraph mark has its own line after the break.
      // w:splitPgBreakAndParaMark (CT_OnOff, ECMA-376 Part 4 §14.8.3.38).
      face.pageBreakMarkOnNextPage ||
      face.paragraphProperties.some((property) => property.localName === 'framePr') ||
      segments.some(({ node }) => node.kind === 'hardBreak' && hardBreakKind(node) === 'line')
    )
      return;
  }
  let hidden: Set<string> | undefined;
  // The chosen review can change both breaks and visibility. Resolve
  // w:pPrChange (CT_PPrChange, §17.13.5.29), w:rPrChange (CT_RPrChange,
  // §17.13.5.31), and w:del / w:ins (CT_RunTrackChange, §§17.13.5.14,
  // 17.13.5.18) through the same projection as the displayed paragraph.
  // The text projection omits some visible run content, for example
  // w:ptab (CT_PTab, §17.3.3.23). Only advance across plain text,
  // breaks, and zero-length w:bookmarkStart / w:bookmarkEnd markers
  // (CT_Bookmark, §17.13.6.2 and CT_MarkupRange, §17.13.6.1).
  let needsLayout = false;
  let foundText = false;
  walkParagraphInline(
    paragraph.children,
    0,
    (run) => {
      if (foundText || needsLayout || run.kind === 'bookmarkStart' || run.kind === 'bookmarkEnd')
        return;
      if (
        run.kind !== 'run' ||
        hasProperty(propertyContainer(run, 'runProperties', 'rPr'), 'rPrChange')
      ) {
        needsLayout = true;
        return;
      }
      // A hidden w:r (CT_R, §17.3.2.25) contributes offsets but no line
      // break. Resolve w:vanish (CT_OnOff, §17.3.2.41) through the cascade.
      const invisible = resolveRunStyle(face.run(run)).hidden;
      if (invisible) (hidden ??= new Set()).add(run.id);
      for (const child of run.children) {
        if (child.kind === 'runProperties' || child.kind === 'hardBreak') continue;
        if (child.kind !== 'text') {
          needsLayout = true;
          return;
        }
        // Once visible w:t (CT_Text, §17.3.3.31) starts, a later w:tab
        // (CT_Empty, §17.3.3.32) or a revision cannot extend the leading breaks.
        if (
          !invisible &&
          child.children.some((node) => node.kind === 'textValue' && node.value.length)
        ) {
          foundText = true;
          return;
        }
      }
    },
    { descendRevisions: false }
  );
  return needsLayout ? undefined : leadingBreaksEnd(paragraph, hidden);
}
