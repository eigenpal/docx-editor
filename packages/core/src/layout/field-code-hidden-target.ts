// Whether layout leaves a paragraph out because it lies wholly inside field codes (DOM-free).
//
// ECMA-376 Part 1: a complex field runs from a w:fldChar (CT_FldChar, §17.16.18) of type
// begin to its end (ST_FldCharType, §17.18.29). Its field codes, the w:instrText runs (CT_Text,
// §17.16.23), continue up to separate. A paragraph whose start and end are both inside the field
// codes of one closed field is field code, mark included. Layout removes it from the flow
// (`withoutHiddenMarkParagraphs`), so it gets no fragment and has no caret position.
//
// This reader proves that removal from the block list that layout itself paginates, without
// laying out any page: `storyBlocks` for the body, `containerFlow` for a w:tc (CT_Tc, §17.4.65).
// It answers true only for the shapes it can prove. Every other shape answers false, and the
// caller reads the laid-out pages:
//
//   - a paragraph that layout draws, alone or as a member of a merged paragraph;
//   - a paragraph that the list leaves out for another reason (a hidden mark, a revision view,
//     a style separator merge);
//   - a paragraph of a table of contents (§17.16.5.68), which lays out its own field chrome;
//   - a cell in a vertical merge (w:vMerge, CT_VMerge, §17.4.84), a text box, a header, a
//     footer, a note, or any container other than the body and a table cell.

import type { OoxmlElement, OoxmlPart } from '@docx-editor.dev/core/store';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import { blockStoryContainerChildren } from '../store/package/story-blocks.ts';
import { WML_NAMESPACE_URI } from '../store/package/ooxml-tree.ts';
import { containerFlow } from './container-flow.ts';
import type { FieldCodeView } from './field-code-reach.ts';
import { paragraphsInsideFieldInstructions } from './field-instruction-paragraphs.ts';
import { tocCodeRanges } from './field-code-toc.ts';
import { numberingFlowBlocks } from './hidden-paragraph-mark.ts';
import { paragraphMergeGroupOf, storyBlocks } from './story-roots.ts';
import { tocFieldChromeParagraphIds } from './toc-layout.ts';

/** Ids of the paragraphs that a flow list removes because they lie inside field codes. */
const removedByFlow = new WeakMap<readonly OoxmlElement[], ReadonlySet<string>>();

/**
 * The paragraphs of `flow` that its own field-code scan removes. The list with removed
 * paragraphs put back (`numberingFlowBlocks`) holds the blocks that the scan read, in order,
 * so its indexes are the scan's indexes. Each flow list is immutable and read once.
 */
function fieldCodeRemovedIds(flow: readonly OoxmlElement[]): ReadonlySet<string> {
  const cached = removedByFlow.get(flow);
  if (cached) return cached;
  const all = numberingFlowBlocks(flow);
  const removed = new Set<string>();
  if (all !== flow) {
    const drawn = new Set<string>();
    for (const block of flow) {
      drawn.add(block.id);
      for (const member of paragraphMergeGroupOf(block)?.members ?? []) drawn.add(member.id);
    }
    for (const index of paragraphsInsideFieldInstructions(all)) {
      const block = all[index]!;
      if (block.kind === 'paragraph' && !drawn.has(block.id)) removed.add(block.id);
    }
  }
  removedByFlow.set(flow, removed);
  return removed;
}

/** The nearest ancestor that is not a transparent block wrapper (`w:sdt`, block `w:customXml`). */
function containerOf(part: OoxmlPart, id: string): OoxmlElement | null {
  let parent = parentNodeOf(part, id);
  while (
    parent &&
    (blockStoryContainerChildren(parent) !== null ||
      (parent.namespaceUri === WML_NAMESPACE_URI && parent.localName === 'sdtContent'))
  ) {
    parent = parentNodeOf(part, parent.id);
  }
  return parent;
}

function verticallyMerged(cell: OoxmlElement): boolean {
  const properties = cell.children.find(
    (child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === 'tcPr'
  );
  return (
    properties !== undefined &&
    properties.kind !== 'textValue' &&
    properties.children.some(
      (child) =>
        child.kind !== 'textValue' &&
        child.namespaceUri === WML_NAMESPACE_URI &&
        child.localName === 'vMerge'
    )
  );
}

/**
 * True when layout in `view` leaves the paragraph `paragraphId` out of its flow because the
 * paragraph lies wholly inside the field codes of a closed field. False when only the laid-out
 * pages can tell.
 */
export function insideFieldCodesProven(paragraphId: string, view: FieldCodeView): boolean {
  const { part } = view;
  const container = containerOf(part, paragraphId);
  if (!container) return false;
  const { displayMode, authorFilter, styles, numberingIndex } = view.view;
  return view.inLayoutScope(() => {
    if (tocCodeRanges(part).has(paragraphId) || tocFieldChromeParagraphIds(part).has(paragraphId))
      return false;
    let flow: readonly OoxmlElement[];
    if (container.kind === 'body') {
      flow = storyBlocks(part, displayMode, authorFilter, styles, numberingIndex);
    } else if (container.kind === 'tableCell' && !verticallyMerged(container)) {
      flow = containerFlow(container.children, displayMode, authorFilter);
    } else {
      return false;
    }
    return fieldCodeRemovedIds(flow).has(paragraphId);
  });
}
