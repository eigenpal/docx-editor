// What `w:contextualSpacing` (CT_OnOff, ECMA-376 Part 1 §17.3.1.9) compares with across a
// section boundary.
//
// The property compares the `w:pStyle` (CT_String, §17.3.1.27) of a paragraph with the paragraph
// before and after it. A `w:sectPr` (CT_SectPr, §17.6.17 and §17.6.18) does not stop that walk,
// whatever its `w:type` (CT_SectType, §17.6.22): the paragraph that holds the section mark is
// the neighbour of the first paragraph of the next section, in the body or in a table's first
// cell. Each section is laid out from its own blocks, so the driver names the block on each
// side, and this module reads the values the section compares with.

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import {
  flowNeighbourStyle,
  neighbourBlockStyle,
  neighbourParagraphStyle,
  type SectionEdge,
  type SectionEdges,
  type TableEdgeFlow,
} from './contextual-paragraph-spacing.ts';
import type { ResolvedListItem } from './list-resolve.ts';
import { sectionLineGridPt, type DocumentSection } from './section-properties.ts';
import { resolveParagraphLayoutInputs } from './style-cascade.ts';
import { styleSeparatorMembersOf } from './style-separator-group.ts';

/** The blocks beside one section's blocks in the story. */
export interface SectionNeighbours {
  readonly before: OoxmlElement | undefined;
  readonly after: OoxmlElement | undefined;
  /** The line unit of the section that holds `before`, for its automatic spacing. */
  readonly beforeLineUnitPt: number | undefined;
}

/**
 * The neighbours of the `length` blocks that section `index` lays out. They end at the
 * section's own end, or after the `trailing` floats it hosts for the next section. `story` holds
 * every body block, also when the pass lays out only a prefix of them. A cut inside a section
 * has a neighbour after it too, and the only section of an uncut story has none.
 */
export function sectionNeighboursOf(
  story: readonly OoxmlElement[],
  sections: readonly DocumentSection[],
  index: number,
  length: number,
  trailing: number
): SectionNeighbours {
  const end = sections[index]!.blockEndExclusive + trailing;
  const previous = sections[index - 1];
  return {
    before: story[end - length - 1],
    after: story[end],
    beforeLineUnitPt: previous && sectionLineGridPt(previous.properties),
  };
}

/** The layout options that decide what an edge compares with. */
interface EdgeContext extends TableEdgeFlow {
  readonly sectionNeighbours?: SectionNeighbours;
  readonly listItems?: ReadonlyMap<string, ResolvedListItem>;
}

/** Everything {@link resolveSectionEdges} read, by the edges it gave. */
const edgeInputs = new WeakMap<SectionEdges, readonly unknown[]>();

/**
 * What the section that opens with `first` compares with on each side, or `undefined` for a
 * section with no neighbour. Equal answers come back as `previous`, so typing in one section
 * never rebuilds the next, and unchanged inputs read nothing.
 */
export function resolveSectionEdges(
  first: OoxmlElement | undefined,
  context: EdgeContext,
  previous: SectionEdges | undefined
): SectionEdges | undefined {
  const beside = context.sectionNeighbours;
  if (!beside?.before && !beside?.after) return undefined;
  const { before, after } = beside;
  const inputs = [
    first,
    before,
    after,
    beside.beforeLineUnitPt,
    before && context.listItems?.get(before.id),
    context.styleCascade,
    context.displayMode,
    context.revisionAuthorFilter,
  ];
  const known = previous && edgeInputs.get(previous);
  if (known?.every((value, index) => value === inputs[index])) return previous;
  const next: SectionEdges = {
    ...(before && {
      before: edgeOf(before, -1, context, contextualAfterOf(before, first, context)),
    }),
    ...(after && { after: edgeOf(after, 1, context, 0) }),
  };
  const same =
    previous && sameEdge(previous.before, next.before) && sameEdge(previous.after, next.after);
  const edges = same ? previous : next;
  edgeInputs.set(edges, inputs);
  return edges;
}

function sameEdge(a: SectionEdge | undefined, b: SectionEdge | undefined): boolean {
  if (!a || !b) return a === b;
  return a.style === b.style && a.contextualAfter === b.contextualAfter;
}

/** `block` as the neighbour on `side`. A style-separator group answers with its nearest member. */
function edgeOf(
  block: OoxmlElement,
  side: -1 | 1,
  context: EdgeContext,
  contextualAfter: number
): SectionEdge {
  const members = styleSeparatorMembersOf(block);
  const member = side < 0 ? members?.at(-1) : members?.[0];
  return {
    kind: 'edge',
    style: neighbourBlockStyle(member?.paragraph ?? block, side, context),
    contextualAfter,
  };
}

/**
 * The `w:spacing` after (CT_Spacing, §17.3.1.33) that `before` drops because `first` has its
 * style, or 0. The space it drops leaves the gap, so the space before of `first` shrinks by it,
 * as between two paragraphs of one section (`contextualAfterAbove`). A table takes no share.
 */
function contextualAfterOf(
  before: OoxmlElement,
  first: OoxmlElement | undefined,
  context: EdgeContext
): number {
  if (before.kind !== 'paragraph' || first?.kind !== 'paragraph') return 0;
  const styles = context.styleCascade;
  const next = flowNeighbourStyle(before, 1, edgeOf(first, 1, context, 0), styles);
  // Most sections open with another style, and then nothing else is read.
  if (next === undefined || next !== neighbourParagraphStyle(before, styles)) return 0;
  const { contextualSpacing, spacing } = resolveParagraphLayoutInputs(
    before,
    // The width moves no vertical spacing.
    1000,
    styles,
    context.listItems?.get(before.id),
    undefined,
    false,
    context.sectionNeighbours?.beforeLineUnitPt
  );
  return contextualSpacing ? spacing.after : 0;
}
