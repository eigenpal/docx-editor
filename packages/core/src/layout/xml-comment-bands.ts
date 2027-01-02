// A comment can cover a visible tag without covering another character.
// Keep this detail out of the public range and the geometry of text selections.
import { commentXmlDepth } from '../store/store/comment-reads.ts';
import { mergeLineRangeBands, type LineRangeBand } from './line-geometry.ts';
import { paragraphMarkOf } from './paragraph-markup-metadata.ts';
import type { KeyedRange } from './selection-rects.ts';
import type { StyleSpanRecord } from './semantic-records.ts';
import type { SemanticPosition } from './semantic-interaction.ts';

const edges = Symbol('XML comment edges');
interface CommentEdges {
  readonly commentId: string;
  readonly start: number;
  readonly end: number;
}

export function xmlCommentRange(
  key: string,
  commentId: string,
  from: SemanticPosition,
  to: SemanticPosition
): KeyedRange {
  const start = commentXmlDepth(from) ?? Infinity;
  const end = commentXmlDepth(to) ?? Infinity;
  if (
    start === Infinity &&
    end === Infinity &&
    from.paragraphId === to.paragraphId &&
    from.offset === to.offset
  )
    return { key, from, to };
  const range = { key, from, to, [edges]: { commentId, start, end } };
  return range;
}

export function xmlCommentEdges(range: KeyedRange & { readonly [edges]?: CommentEdges }) {
  return range[edges];
}

export function isCommentXmlLabel(span: StyleSpanRecord): boolean {
  const label = paragraphMarkOf(span);
  return (
    typeof label === 'object' &&
    (label.xmlDepth !== undefined || label.inlineComments !== undefined)
  );
}

// w:commentRangeStart and w:commentRangeEnd (CT_MarkupRange, ECMA-376
// Part 1 §§17.13.4.4, 17.13.4.3) normally lie inside all block labels.
// w:displacedByCustomXml (ST_DisplacedByCustomXml, §17.18.13) moves one
// edge outside the adjacent block. An outer label can stay excluded.
// Only tags at the named boundary can move. Interior tags stay in the range.
export function xmlCommentBands(
  range: KeyedRange,
  depth: CommentEdges,
  spans: readonly StyleSpanRecord[],
  overlap: { start: number; end: number },
  text: LineRangeBand[]
): LineRangeBand[] {
  const included: LineRangeBand[] = [];
  const excluded: LineRangeBand[] = [];
  for (const span of spans) {
    const { paragraphId, start } = span.range;
    if (start < overlap.start || start > overlap.end || start !== span.range.end) continue;
    const label = paragraphMarkOf(span);
    if (typeof label !== 'object') continue;
    const atStart = paragraphId === range.from.paragraphId && start === range.from.offset;
    const atEnd = paragraphId === range.to.paragraphId && start === range.to.offset;
    let cover: boolean;
    if (label.xmlDepth !== undefined) {
      // A block prompt appears just inside its opening tag.
      cover =
        label.kind === 'end'
          ? !atEnd || label.xmlDepth >= depth.end
          : !atStart || label.xmlDepth >= depth.start;
    } else {
      // Inline XML keeps its actual order. Even an empty element can
      // have both tags and a prompt at one comment boundary.
      const pair = label.inlineComments?.get(depth.commentId);
      cover =
        (!atStart || pair?.start === undefined || label.ordinal >= pair.start) &&
        (!atEnd || pair?.end === undefined || label.ordinal < pair.end);
    }
    (cover ? included : excluded).push({ x: span.box.x, width: span.box.width });
  }

  // Keep the measured text, including tabs and justification gaps. A plain
  // line can already cover the opening tag. Subtract only excluded boxes.
  const cuts = mergeLineRangeBands(excluded);
  let i = 0;
  for (const band of text) {
    const right = band.x + band.width;
    let left = band.x;
    while (i < cuts.length && cuts[i]!.x < right) {
      const cut = cuts[i]!;
      if (cut.x > left) included.push({ x: left, width: cut.x - left });
      left = Math.max(left, cut.x + cut.width);
      if (left >= right) break;
      i++;
    }
    if (left < right) included.push({ x: left, width: right - left });
  }
  return mergeLineRangeBands(included);
}
