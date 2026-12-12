/**
 * Set the text of painted furniture beside an editable line: a list marker (`w:lvlText`,
 * CT_LevelText, ECMA-376 Part 1, 17.9.11), the paragraph mark and line-break glyphs, and
 * break labels.
 *
 * On the editing surface (`asAttribute`) the text goes in the `data-docx-marker-text`
 * attribute, and the engine's painted-text sheet draws it as generated content
 * (`painted-text-sheet.ts`). A text node in a non-editable span near an empty editable line
 * makes the browser lose an input-method composition that starts in that line, so composed
 * characters are dropped (#2227). Generated content is not a DOM node, so the composition
 * stays in the line. `attr()` shows the value as plain text: it is never parsed as markup or
 * as CSS.
 *
 * Standalone paint keeps a text node, so its pages show the text with no stylesheet, and
 * `textContent` reads it.
 */
export function setFurnitureText(
  element: HTMLElement,
  text: string,
  asAttribute: boolean | undefined
): void {
  if (asAttribute) {
    element.textContent = '';
    element.dataset.docxMarkerText = text;
    return;
  }
  delete element.dataset.docxMarkerText;
  element.textContent = text; // SAFE: textContent, never innerHTML
}
