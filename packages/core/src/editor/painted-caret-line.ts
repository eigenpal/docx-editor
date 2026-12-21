import type { CaretGeometry, SemanticPosition } from '@docx-editor.dev/core/layout';
import { retainedPaints } from '../output/semantic-paint-retained.ts';

// A w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) can span several sheets.
// Use only the body fragment that owns this line in the current paint.
// A repeated w:tblHeader (CT_OnOff, §17.4.49) can have several copies.
export function paintedCaretLine(root: Element, position: SemanticPosition, caret: CaretGeometry) {
  const { paragraphId, offset } = position;
  if (caret.position.paragraphId !== paragraphId || caret.position.offset !== offset) return;
  const paint = retainedPaints.get(root);
  if (!paint?.visible || paint.activeHeaderFooterRId) return;
  const page = paint.pages[caret.pageIndex];
  if (
    !page?.materialized ||
    page.record.index !== caret.pageIndex ||
    page.element.parentElement !== root ||
    page.content?.parentElement !== page.element
  )
    return;

  for (const fragment of page.record.fragments) {
    if (fragment.kind !== 'paragraph' || fragment.paragraphId !== paragraphId) continue;
    const line = fragment.lines.find((candidate) => candidate.id === caret.lineId);
    if (!line) continue;
    const { start, end } = line.range;
    // At a wrap or w:br (CT_Br, §17.3.3.1), the previous sheet can own
    // the same offset. Keep the existing choice between the two lines.
    if (
      line.range.paragraphId !== paragraphId ||
      start === end ||
      offset < start ||
      offset > end ||
      (offset === start &&
        (start !== 0 || fragment.fragmentIndex !== 0 || fragment.lines[0] !== line)) ||
      (offset === end && (!fragment.paragraphEnd || fragment.lines.at(-1) !== line)) ||
      line.drawings?.length ||
      line.spans.some(
        (span) =>
          span.range.paragraphId !== paragraphId ||
          span.projected ||
          span.fieldAtom ||
          span.text.length !== span.range.end - span.range.start
      )
    )
      return;

    // Compare IDs directly. Neither a selector built from file data nor
    // a search through all the words in the paragraph is necessary.
    const block = page.blocks?.get(fragment);
    if (!block || block.parentElement !== page.content) return;
    for (const child of block.children) {
      if (
        child.getAttribute('data-line-id') === caret.lineId &&
        child.getAttribute('data-paragraph-id') === paragraphId
      )
        return child;
    }
    return;
  }
}
