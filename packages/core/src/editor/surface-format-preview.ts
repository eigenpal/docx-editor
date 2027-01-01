import { carryPageParagraphNames, pageNamedParagraphs } from '../layout/story-fragments.ts';
import { hasCompactPages } from '../layout/compact-pages.ts';
import { reindexAndRestackPages } from '../layout/page-restacking.ts';
import { translateParagraphFragment } from '../layout/paragraph-frame.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { resolveLayoutRunStyle, type ThemeFonts } from '../layout/run-style.ts';
import { indexPositions } from '../layout/document-order.ts';
import { isSplittableSpan, splitSpanParts } from '../layout/span-parts.ts';
import type { RangeFormat } from './surface-format-batch.ts';
import type {
  BlockFragmentRecord,
  SemanticLayout,
  TextMeasurer,
  StyleSpanRecord,
} from '../layout/semantic-records.ts';
import { mergedProperties } from '../store/store/direct-properties.ts';
import type { SurfaceProperty } from './surface-formatting.ts';

/** Leave room for an additional page, so the last preview page can be discarded. */
export function leadingParagraphCount(layout: SemanticLayout) {
  const page = layout.pages[0];
  return page ? Math.min(128, Math.max(32, 2 * pageNamedParagraphs(page).size + 1)) : 32;
}

// A long w:body (CT_Body, §17.2.2) with a single ending w:sectPr
// (CT_SectPr, §17.6.17) can lay out its leading paragraphs independently.
// Keep the real margins, styles, and page size. Do not cut into a table.
export function leadingPart(part: OoxmlPart, ids: readonly string[], count: number) {
  const body = part.root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') return null;
  let end = 0;
  let past = 0;
  const blocks: readonly OoxmlNode[] = body.children;
  // A body-level bookmark boundary does not interrupt the paragraph order.
  // w:bookmarkStart / w:bookmarkEnd (CT_Bookmark / CT_MarkupRange,
  // ECMA-376 Part 1 §§17.13.6.2 and 17.13.6.1).
  for (const child of blocks) {
    if (end === count) break;
    if (child.kind === 'paragraph' && child.id === ids[end]) end++;
    else if (child.kind !== 'bookmarkStart' && child.kind !== 'bookmarkEnd') break;
    past++;
  }
  if (!end) return null;
  const children = body.children.slice(0, past);
  const section = body.children.at(-1);
  const last = body.children.at(section?.localName === 'sectPr' ? -2 : -1);
  if (last?.kind !== 'paragraph') return null;
  if (end < ids.length) children.push(last);
  if (section?.localName === 'sectPr') children.push(section);
  const leading = { ...body, children };
  const root = {
    ...part.root,
    children: part.root.children.map((n) => (n === body ? leading : n)),
  } as OoxmlElement;
  return { part: { ...part, root }, end, touchesLast: last.id === ids.at(-1) };
}

// A page number is not a text position. Font or indent changes can
// move hundreds of paragraphs across a page boundary. Join the new and
// old layouts only after the same complete body w:p (CT_P, §17.3.1.22).
// Never split a paragraph between different revisions.
export function joinPreviewPages(
  layout: SemanticLayout,
  leading: SemanticLayout['pages'],
  start = 0
) {
  for (let pageIndex = leading.length - 1; pageIndex >= 0; pageIndex--) {
    const page = leading[pageIndex]!;
    for (let i = page.fragments.length - 1; i >= 0; i--) {
      const end = page.fragments[i]!;
      if (end.kind !== 'paragraph' || !end.paragraphEnd) continue;
      for (let j = start; j < layout.pages.length; j++) {
        const old = layout.pages[j]!;
        const at = old.fragments.findIndex(
          (f) => f.kind === 'paragraph' && f.paragraphEnd && f.paragraphId === end.paragraphId
        );
        if (at < 0) continue;
        const pages = start
          ? [...layout.pages.slice(0, start), ...leading.slice(0, pageIndex)]
          : leading.slice(0, pageIndex);
        pages.push(
          i === page.fragments.length - 1
            ? page
            : { ...page, fragments: page.fragments.slice(0, i + 1) }
        );
        const completed = pages.length;
        if (at + 1 < old.fragments.length)
          pages.push({ ...old, fragments: old.fragments.slice(at + 1) });
        for (let k = j + 1; k < layout.pages.length; k++) pages.push(layout.pages[k]!);
        const stacked = reindexAndRestackPages(pages, hasCompactPages(layout) ? 0 : undefined);
        // A moved sheet keeps its paragraph membership. The page that
        // lost some of its paragraphs above is a new object with no memo.
        for (let k = completed; k < stacked.length; k++) {
          const source = pages[k]!,
            shifted = stacked[k]!;
          if (source !== shifted) carryPageParagraphNames(source, shifted);
        }
        return { pages: stacked, completed };
      }
      // A prefix may advance ahead of the opening body, or split the
      // paragraph at the join. Keep the last common complete paragraph.
    }
  }
  return { pages: layout.pages.slice(), completed: 0 };
}

type PreviewRange = NonNullable<RangeFormat['bounds']> & {
  readonly ids: readonly string[];
  readonly measurer: TextMeasurer;
};

// The first pages have real line breaks. Elsewhere a long run edit
// can show its w:rPr (CT_RPr, ECMA-376 Part 1 §17.3.2.28) on the visible
// w:r (CT_R, §17.3.2.25) while the line breaker catches up. Keep all source
// offsets and boxes. Each new layout replaces these short-lived records.
export function previewRunPages(
  layout: SemanticLayout,
  leading: SemanticLayout['pages'],
  visible: ReadonlySet<number> | undefined,
  properties: readonly SurfaceProperty[],
  themeFonts: ThemeFonts,
  range?: PreviewRange
): SemanticLayout {
  const { pages, completed } = joinPreviewPages(layout, leading);
  if (properties.length && visible) {
    for (const index of visible) {
      const page = pages[index];
      if (!page || index < completed) continue;
      pages[index] = {
        ...page,
        fragments: restyle(page.fragments, properties, themeFonts, range),
      };
    }
  }
  return { ...layout, pages };
}

function restyle(
  blocks: readonly BlockFragmentRecord[],
  properties: readonly SurfaceProperty[],
  themeFonts: ThemeFonts,
  range?: PreviewRange
): BlockFragmentRecord[] {
  return blocks.map((block) => {
    if (block.kind === 'table')
      return {
        ...block,
        rows: block.rows.map((row) => ({
          ...row,
          cells: row.cells.map((cell) => ({
            ...cell,
            blocks: restyle(cell.blocks, properties, themeFonts, range),
          })),
        })),
      };
    const apply = (span: StyleSpanRecord) => {
      const props = mergedProperties(span.props, properties);
      return { ...span, props, style: resolveLayoutRunStyle(props, themeFonts) };
    };
    const position = range && indexPositions(range.ids).get(block.paragraphId);
    if (
      range &&
      (position === undefined || position < range.firstIndex || position > range.lastIndex)
    )
      return block;
    const start = range && position === range.firstIndex ? range.from.offset : 0;
    const end = range && position === range.lastIndex ? range.to.offset : Infinity;
    return {
      ...block,
      lines: block.lines.map((line) => ({
        ...line,
        spans:
          !range || (start === 0 && end === Infinity)
            ? line.spans.map(apply)
            : line.spans.flatMap((span) => {
                const a = span.range.start;
                const b = span.range.end;
                if (start >= b || end <= a) return [span];
                if (start <= a && end >= b) return [apply(span)];
                // A partial w:t (CT_Text, §17.3.3.31) keeps the original
                // advances on both sides. Never guess inside a projection.
                if (!isSplittableSpan(span)) return [span];
                const cuts = [a, Math.max(a, start), Math.min(b, end), b];
                const parts = cuts
                  .slice(1)
                  .flatMap((hi, i) => (hi > cuts[i]! ? [{ from: cuts[i]! - a, to: hi - a }] : []));
                return splitSpanParts(span, parts, range.measurer).map((part) =>
                  part.range.start >= start && part.range.end <= end ? apply(part) : part
                );
              }),
      })),
    };
  });
}

/** Extract a short suffix starting at a final-page w:p (CT_P, §17.3.1.22).
 * New splits may follow it. Keep the final w:sectPr (CT_SectPr, §17.6.17).
 */
export function trailingPart(part: OoxmlPart, id: string) {
  const body = part.root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') return null;
  let start = body.children.length - 1;
  while (start >= Math.max(0, body.children.length - 128) && body.children[start]?.id !== id)
    start--;
  if (start < 0 || body.children.length - start > 128) return null;
  const children: readonly OoxmlElement[] = body.children.slice(start);
  // A body bookmark boundary (CT_Bookmark / CT_MarkupRange,
  // §§17.13.6.2 and 17.13.6.1) adds no visible height or text.
  if (
    children.some(
      (child) =>
        child.kind !== 'paragraph' &&
        child.kind !== 'bookmarkStart' &&
        child.kind !== 'bookmarkEnd' &&
        child.localName !== 'sectPr'
    )
  )
    return null;
  const suffix = { ...body, children };
  const root = {
    ...part.root,
    children: part.root.children.map((n) => (n === body ? suffix : n)),
  } as OoxmlElement;
  return { ...part, root };
}

// Use the existing last paragraph as the origin. If a split needs a new page
// or starts on a previous one, only a real pagination pass can place it.
export function withTrailingParagraphs(
  layout: SemanticLayout,
  suffix: SemanticLayout,
  firstId: string
): SemanticLayout | null {
  const page = layout.pages.at(-1);
  const added = suffix.pages[0]?.fragments;
  const origin = added?.[0];
  if (
    !page ||
    suffix.pages.length !== 1 ||
    !added ||
    origin?.kind !== 'paragraph' ||
    origin.paragraphId !== firstId
  )
    return null;
  const start = page.fragments.findIndex(
    (f) => f.kind === 'paragraph' && f.paragraphId === firstId && !f.fragmentIndex
  );
  const first = page.fragments[start];
  if (first?.kind !== 'paragraph' || first.box.width !== origin.box.width) return null;
  const fragments = page.fragments.slice(0, start);
  for (const block of added) {
    if (block.kind !== 'paragraph') return null;
    const moved = translateParagraphFragment(
      block,
      first.box.x - origin.box.x,
      first.box.y - origin.box.y
    );
    if (moved.box.y + moved.box.height > page.contentBox.height) return null;
    fragments.push(moved);
  }
  return { ...layout, pages: [...layout.pages.slice(0, -1), { ...page, fragments }] };
}
