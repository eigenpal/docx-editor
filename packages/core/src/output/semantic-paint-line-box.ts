import type { LineRecord } from '../layout/semantic-records.ts';

const lineBoxes = new WeakMap<Document, Map<string, HTMLElement>>();

/**
 * A table can have thousands of identical first lines. Reuse their box styling
 * including w:spacing (CT_Spacing, ECMA-376 Part 1, 17.3.1.33). Each clone gets
 * its own text, selection attributes, and composition anchor.
 */
export function lineBox(
  document: Document,
  line: LineRecord,
  origin: { readonly x: number; readonly y: number },
  scale: number,
  trailing: number
): HTMLElement {
  // The line is inside a paragraph. Use that origin on both axes before
  // lookup, so two equal cells in different rows share the same template.
  const x = line.contentX - origin.x;
  const y = line.box.y - origin.y;
  const key = `${scale}:${y}:${x}:${line.box.height}:${trailing}`;
  let boxes = lineBoxes.get(document);
  if (!boxes) lineBoxes.set(document, (boxes = new Map()));
  const cached = boxes.get(key);
  if (cached) return cached.cloneNode(false) as HTMLElement;
  const element = document.createElement('div');
  element.className = 'docx-line layout-line';
  element.style.position = 'absolute';
  element.style.top = `${y * scale}px`;
  // Alignment is baked into the geometry, not re-derived here: `contentX` IS the line's left
  // edge, so centred and right-aligned lines start where layout put them — including an empty
  // one, whose <br> caret anchor would otherwise sit at the margin.
  element.style.left = `${x * scale}px`;
  element.style.height = `${line.box.height * scale}px`;
  // Each run keeps its OWN box, which is how a mixed-size line should highlight: an 8pt
  // run gets an 8pt band and a 36pt run a 36pt one, stepped.
  // Forcing the line's height onto every run instead paints one uniform slab.
  //
  // Kill the anonymous line strut that inherits the host page's 16px font-size. That strut
  // shoved baseline-aligned inline-block runs a couple of pixels down, so character shading
  // / highlight backgrounds sat below the paragraph shading band (which uses line-box
  // geometry). `font-size: 0` removes the strut; the published line height is applied as an
  // explicit pixel line-height. Child runs keep their own font sizes and `vertical-align:
  // baseline`, so mixed-size and superscript/subscript (relative offset) still work.
  element.style.fontSize = '0';
  element.style.whiteSpace = 'pre';
  // ONE UNBROKEN RULE ACROSS THE LINE. Every run is its own inline-block, so each run's
  // trailing space ends a line box of its own, and the browser default skips decoration at
  // line edges and around descenders. A document underline crosses both. Both properties
  // inherit, so the line sets them once for every run and decoration layer inside it.
  element.style.setProperty('text-decoration-skip-ink', 'none');
  element.style.setProperty('text-decoration-skip-spaces', 'none');
  // A raised superscript or a tall glyph draws outside the line box rather than being
  // clipped at it; the box governs spacing and the selection band, not what is visible.
  element.style.overflow = 'visible';

  element.style.boxSizing = 'border-box';
  element.style.paddingBottom = `${trailing * scale}px`;
  element.style.lineHeight = `${(line.box.height - trailing) * scale}px`;
  // Distinct positions are unbounded, so keep only a short window of templates.
  if (boxes.size >= 64) boxes.clear();
  boxes.set(key, element);
  return element.cloneNode(false) as HTMLElement;
}
