import { translateParagraphFragment } from '../layout/paragraph-frame.ts';
import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { pageNamedParagraphs } from '../layout/story-fragments.ts';
import { resolveLayoutRunStyle, type ThemeFonts } from '../layout/run-style.ts';
import type { BlockFragmentRecord, SemanticLayout } from '../layout/semantic-records.ts';
import { mergedProperties } from '../store/store/direct-properties.ts';
import type { SurfaceProperty } from './surface-formatting.ts';

/** Leave room for an additional page, so the last preview page can be discarded. */
export function leadingParagraphCount(layout: SemanticLayout) {
  const page = layout.pages[0];
  return page ? Math.min(128, Math.max(32, 2 * pageNamedParagraphs(page).size + 1)) : 32;
}

// The first pages have real line breaks. Elsewhere a full-document run edit
// can show its w:rPr (CT_RPr, ECMA-376 Part 1 §17.3.2.28) on the visible
// w:r (CT_R, §17.3.2.25) while the line breaker catches up. Keep all source
// offsets and boxes. Each new layout replaces these short-lived records.
export function previewRunPages(
  layout: SemanticLayout,
  leading: SemanticLayout['pages'],
  visible: ReadonlySet<number> | undefined,
  properties: readonly SurfaceProperty[],
  themeFonts: ThemeFonts
): SemanticLayout {
  const pages = [...leading, ...layout.pages.slice(leading.length)];
  if (properties.length && visible) {
    for (const index of visible) {
      const page = pages[index];
      if (!page || index < leading.length) continue;
      pages[index] = {
        ...page,
        fragments: restyle(page.fragments, properties, themeFonts),
      };
    }
  }
  return { ...layout, pages };
}

function restyle(
  blocks: readonly BlockFragmentRecord[],
  properties: readonly SurfaceProperty[],
  themeFonts: ThemeFonts
): BlockFragmentRecord[] {
  return blocks.map((block) => {
    if (block.kind === 'table')
      return {
        ...block,
        rows: block.rows.map((row) => ({
          ...row,
          cells: row.cells.map((cell) => ({
            ...cell,
            blocks: restyle(cell.blocks, properties, themeFonts),
          })),
        })),
      };
    return {
      ...block,
      lines: block.lines.map((line) => ({
        ...line,
        spans: line.spans.map((span) => {
          const props = mergedProperties(span.props, properties);
          return { ...span, props, style: resolveLayoutRunStyle(props, themeFonts) };
        }),
      })),
    };
  });
}

/** Extract a short suffix starting at the original final w:p (CT_P, §17.3.1.22).
 * New splits may follow it. Keep the final w:sectPr (CT_SectPr, §17.6.17).
 */
export function trailingPart(part: OoxmlPart, id: string) {
  const body = part.root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') return null;
  let start = body.children.length - 1;
  while (start >= 0 && body.children[start]?.id !== id) start--;
  if (start < 0 || body.children.length - start > 128) return null;
  const children = body.children.slice(start);
  if (children.some((child) => child.kind !== 'paragraph' && child.localName !== 'sectPr'))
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
