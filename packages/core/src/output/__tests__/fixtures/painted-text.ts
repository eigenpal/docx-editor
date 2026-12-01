/**
 * The text a reader sees in painted pages, in document order.
 *
 * Same as `textContent`, but it also reads list marker text. Paint keeps that text in the
 * `data-docx-marker-text` attribute, and the painted-text sheet draws it as generated content,
 * so `textContent` does not include it.
 */
export function paintedText(root: Node): string {
  let text = '';
  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      text += (node as Text).data;
      return;
    }
    if (node.nodeType === 1) {
      const marker = (node as Element).getAttribute('data-docx-marker-text');
      if (marker !== null) text += marker;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
  };
  visit(root);
  return text;
}
