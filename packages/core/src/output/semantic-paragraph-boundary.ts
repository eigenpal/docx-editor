// The paragraph end, as the browser's text services read the page.
//
// Paragraphs and lines are absolutely positioned, and Chromium's text iterator emits no line
// break around an out-of-flow block. So the text an input method reads around the caret ran
// one paragraph straight into the next ("textВторой"), and a keyboard that keeps its own copy
// of that text composed across paragraphs, aimed Backspace at a paragraph start at the
// previous paragraph's last character, and lost one character of its bookkeeping at every
// join. A `<br>` is a line break to the iterator wherever it is placed, so each paragraph end
// carries one.
//
// It is furniture, and inert to everything else: zero size, no pointer events, hidden from
// assistive technology, outside `contenteditable`, and marked `data-docx-marker`, which the
// composition readback skips and the selection reader resolves to the line's end (see
// `positionFromDomPoint`). It sits where the paragraph mark would, at the line's end, so a
// browser that hit-tests a touch onto it puts the caret where it resolves. It changes no
// measurement: layout never reads the DOM.

import { paragraphIsRtl } from '../layout/rtl-paragraph.ts';
import type { ParagraphFragmentRecord } from '../layout/semantic-records.ts';
import { lineTerminatorEdge } from './semantic-paragraph-marks.ts';

/** The class the selection reader resolves to the end of the line holding it. */
export const PARAGRAPH_BOUNDARY_CLASS = 'docx-paragraph-boundary';

/**
 * Append the paragraph-end line break to the last painted line of `fragment`, when the
 * fragment holds the paragraph end and that line paints text. An empty line paints its own
 * `<br>` composition anchor instead, which the iterator reads the same way.
 */
export function appendParagraphBoundary(
  document: Document,
  fragment: ParagraphFragmentRecord,
  lineElements: readonly HTMLElement[],
  scale: number
): void {
  if (!fragment.paragraphEnd) return;
  const last = fragment.lines[fragment.lines.length - 1];
  const lastElement = lineElements[lineElements.length - 1];
  if (!last || !lastElement || last.spans.length === 0) return;
  // Only a projected span can produce the atom that needs a caret anchor.
  if (last.spans.some((span) => span.projected) && appendAtomCaretAnchor(document, lastElement))
    return;
  let template = boundaries.get(document);
  if (!template) {
    template = makeBoundary(document);
    boundaries.set(document, template);
  }
  const boundary = template.cloneNode(true) as HTMLElement;
  boundary.style.left = `${(lineTerminatorEdge(last, paragraphIsRtl(fragment.props)).x - last.contentX) * scale}px`;
  lastElement.append(boundary);
}

// Each w:p (CT_P, ECMA-376 Part 1, 17.3.1.22) ends with the same inert break.
// Only its horizontal position varies. Never expose the template to an editor.
const boundaries = new WeakMap<Document, HTMLElement>();

function makeBoundary(document: Document): HTMLElement {
  const boundary = document.createElement('span');
  boundary.className = PARAGRAPH_BOUNDARY_CLASS;
  boundary.dataset.docxMarker = '';
  boundary.setAttribute('aria-hidden', 'true');
  boundary.setAttribute('contenteditable', 'false');
  const style = boundary.style;
  style.position = 'absolute';
  style.top = '0';
  style.width = '0';
  style.height = '0';
  style.overflow = 'hidden';
  style.fontSize = '0';
  style.lineHeight = '0';
  style.pointerEvents = 'none';
  boundary.append(document.createElement('br'));
  return boundary;
}

/** The class of the editable caret anchor after an atom that ends a paragraph. */
export const ATOM_CARET_ANCHOR_CLASS = 'docx-atom-caret-anchor';

/**
 * Give the paragraph end an editable caret position when the last run on its line is an atom.
 *
 * A field result (CT_FldChar, CT_SimpleField; ECMA-376 Part 1, 17.16.18 and 17.16.19) or a note
 * reference (CT_FtnEdnRef, 17.11.14) paints as a `contenteditable=false` span. When one ends
 * the paragraph, the position after it has no editable text on either side, so the browser
 * moves an input-method composition that starts there into the text before the atom. The
 * composed characters then land earlier in the paragraph (#2227).
 *
 * The anchor is an empty run at the atom's end offset that holds the paragraph-end `<br>`, so
 * it also stands in for the boundary furniture. The browser composes into it, the composition
 * readback reads it as a run at that offset, and the selection reader maps it there. It takes
 * the font of the last editable run, so the composing text shows at that size.
 */
function appendAtomCaretAnchor(document: Document, line: HTMLElement): boolean {
  // The line's flow, in order: runs and the spacers of inline pictures and float wraps. Not
  // the runs of a text box drawn in the line, which belong to their own story.
  const flow = [
    ...line.querySelectorAll<HTMLElement>(
      '[data-paragraph-id][data-start], .docx-inline-drawing-advance, .docx-wrap-advance'
    ),
  ].filter((element) => element.closest('.docx-line') === line);
  const runs = flow.filter((element) => element.dataset.start !== undefined);
  // Only when the atom is the last flow item: anything painted after the anchor's `<br>`
  // would start a new line box.
  const atom = flow.at(-1);
  if (!atom || atom.dataset.docxField === undefined || atom.dataset.start === undefined) {
    return false;
  }
  // A mixed-direction line isolates each run and places it by a relative offset, so an anchor
  // in the flow would sit at the sum of the run widths, away from the atom. Keep the boundary.
  if (atom.style.unicodeBidi !== '') return false;
  const end = atom.dataset.end;
  const paragraphId = atom.dataset.paragraphId;
  if (end === undefined || paragraphId === undefined) return false;
  const face = [...runs].reverse().find((run) => run.dataset.docxField === undefined) ?? atom;
  const anchor = document.createElement('span');
  anchor.className = ATOM_CARET_ANCHOR_CLASS;
  anchor.dataset.paragraphId = paragraphId;
  anchor.dataset.start = end;
  anchor.dataset.end = end;
  for (const name of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'color'] as const) {
    anchor.style[name] = face.style[name];
  }
  anchor.append(document.createElement('br'));
  // After the atom, inside the same link or wrapper, so the anchor is the next flow position.
  atom.after(anchor);
  return true;
}
