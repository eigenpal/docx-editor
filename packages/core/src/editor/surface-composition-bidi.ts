// The composition preview on a line that paint places run by run.
//
// A line with right-to-left text (a `w:bidi` paragraph, CT_OnOff, ECMA-376 Part 1 17.3.1.6, or
// a `w:rtl` run, CT_OnOff, 17.3.2.30) or a right-to-left picture paints each run as an
// isolated box with a fixed width, moved to its visual place by a relative offset. The line
// itself flows left to right in model order. So inline flow says nothing about where composed
// text belongs, and two things went wrong while an input method composed:
//
//   - Text composed into a run does not fit in the run's box. It overflows on the run's end
//     side, to the left in a right-to-left run, over the text or the picture beside it.
//   - Text composed beside a picture, outside any run, is bare text in the line's flow. It
//     showed at the far end of the flow (past the right margin), or pushed the picture
//     there, instead of beside the picture.
//
// The preview keeps every box and moves paint instead. Lines start at the paragraph's start
// edge, so composed text pushes what follows it toward the end edge:
//
//   - The composing run keeps its start edge (its right edge in a right-to-left paragraph,
//     its left edge otherwise). A run whose own direction overflows the other way moves by
//     the composed width.
//   - Bare text takes the place beside its model neighbor: after the run or picture before
//     it, else before the one after it. The line's `text-indent` carries it there.
//   - Everything on the line past that place, toward the end edge, moves by the composed
//     width: runs, spacers, character fills, and the paint of inline pictures.
//
// Each pass reads every box before it writes any style, so an input event costs one layout.
// It is a preview, not a layout: the commit at `compositionend` orders the line by the
// bidirectional algorithm, which can put text of the other direction elsewhere.

/** Whether paint placed this run by a relative offset, as on a line with bidi text. */
export function isPlacedRun(element: HTMLElement): boolean {
  return element.dataset.start !== undefined && element.style.unicodeBidi.startsWith('isolate');
}

/** Whether paint placed this line's content in layout's bidi order (see `paintLine`). */
export function isPlacedLine(line: HTMLElement): boolean {
  return line.dataset.docxBidi !== undefined;
}

/** Whether a placed line belongs to a right-to-left paragraph. */
function lineIsRtl(line: HTMLElement): boolean {
  return line.dataset.docxBidi === 'rtl';
}

/** Layout pixels per client pixel: client boxes include any zoom transform on the pages. */
function layoutScale(element: HTMLElement): number {
  const box = element.getBoundingClientRect();
  return box.width > 0 && element.offsetWidth > 0 ? element.offsetWidth / box.width : 1;
}

/** The width of a node's text as painted, in layout pixels of `scaleFrom`. */
function textWidth(node: Node, scaleFrom: HTMLElement): number {
  const range = scaleFrom.ownerDocument.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect().width * layoutScale(scaleFrom);
}

/** Whether an element is placed over the line, out of inline flow. */
function isOutOfFlow(element: HTMLElement): boolean {
  return element.ownerDocument.defaultView?.getComputedStyle(element).position === 'absolute';
}

/**
 * Whether a line child only groups boxes that paint elsewhere: a link anchor holds placed runs,
 * and the character fill layer holds one backing per run. Its own box says nothing. A drawing
 * also holds runs (a text box story), but it paints as one box.
 */
function isGroup(element: HTMLElement): boolean {
  return element.tagName === 'A' || element.classList.contains('docx-character-fill-band');
}

/** The boxes that paint on a line, with groups opened, in DOM order. */
function boxesOf(parent: HTMLElement): HTMLElement[] {
  const boxes: HTMLElement[] = [];
  for (const child of parent.children) {
    const html = child as HTMLElement;
    if (!html.style) continue;
    if (isGroup(html)) boxes.push(...boxesOf(html));
    else boxes.push(html);
  }
  return boxes;
}

/** A painted horizontal extent, in layout pixels from the line. */
interface Extent {
  readonly left: number;
  readonly right: number;
}

/** One box on the line, read before any write. */
interface Box {
  readonly element: HTMLElement;
  /** Where paint put it, without any preview move. */
  readonly extent: Extent;
  /** Whether inline flow places it (a run or a spacer), not an absolute position. */
  readonly inFlow: boolean;
  /** Whether it follows the composed bare text in the DOM. */
  readonly follows: boolean;
}

/** The run or picture spacer a line child stands for on the side that faces `toward`. */
function flowItem(element: Element, toward: 'before' | 'after'): HTMLElement | null {
  const html = element as HTMLElement;
  if (!html.dataset || isOutOfFlow(html)) return null;
  if (html.matches('.docx-inline-drawing-advance[data-drawing-paragraph-id]')) return html;
  if (html.dataset.start !== undefined) return html;
  // A link anchor holds runs: the nearest is its last one before the text, first after it.
  const runs = html.querySelectorAll<HTMLElement>('[data-start]');
  return (toward === 'before' ? runs[runs.length - 1] : runs[0]) ?? null;
}

export interface BidiCompositionPreview {
  /** Move paint on the line of `run` by the width composed into it. */
  track(run: HTMLElement): void;
  /** Place bare text composed directly in `line` beside its model neighbor. */
  trackBareText(text: Text, line: HTMLElement): void;
  /** Put every moved element back. Idempotent. */
  restore(): void;
}

export function createBidiCompositionPreview(): BidiCompositionPreview {
  // Each run's text width when the composition started, keyed by its line and its model
  // position, so a repaint during the composition keeps the origin. Every placed run on the
  // line gets one: the browser can write into the run on the other side of the caret.
  const origins = new Map<string, number>();
  // Each moved element, with the `translate` it had before.
  const moved = new Map<HTMLElement, string>();
  // Each line given an indent, and each of its children kept from inheriting it, with the
  // `text-indent` it had before. A run is an inline block, so it would indent its own text.
  const indented = new Map<HTMLElement, string>();

  const move = (element: HTMLElement, shift: number): void => {
    if (!moved.has(element)) moved.set(element, element.style.translate);
    element.style.translate = Math.abs(shift) < 0.01 ? moved.get(element)! : `${shift}px 0`;
  };

  const keyOf = (line: HTMLElement, run: HTMLElement): string =>
    `${line.dataset.lineId}\n${run.dataset.paragraphId}\n${run.dataset.start}`;

  /** The indent the preview gave a line, in layout pixels. */
  const indentOf = (line: HTMLElement): number =>
    indented.has(line) ? parseFloat(line.style.textIndent) || 0 : 0;

  return {
    track(run: HTMLElement): void {
      const line = run.closest<HTMLElement>('[data-line-id]');
      if (!line) return;
      const origin = origins.get(keyOf(line, run));
      if (origin === undefined) {
        // Text narrower than its box fills the box before it moves anything.
        for (const other of line.querySelectorAll<HTMLElement>('[data-start]')) {
          if (!isPlacedRun(other) || origins.has(keyOf(line, other))) continue;
          origins.set(keyOf(line, other), Math.max(textWidth(other, other), other.offsetWidth));
        }
        return;
      }
      const composed = Math.max(0, textWidth(run, run) - origin);
      const rtl = lineIsRtl(line);
      const toEnd = rtl ? -composed : composed;
      const runRtl = run.ownerDocument.defaultView?.getComputedStyle(run).direction === 'rtl';
      // A box keeps its layout offset under `translate`, so these reads ignore earlier moves.
      const middle = run.offsetLeft + run.offsetWidth / 2;
      const others = boxesOf(line)
        .filter((box) => box !== run)
        .map((box) => ({ box, middle: box.offsetLeft + box.offsetWidth / 2 }));
      // Every read is done: write. The run overflows on its own end side, and keeps the
      // paragraph's start edge.
      move(run, runRtl === rtl ? 0 : toEnd);
      for (const other of others) {
        const past = rtl ? other.middle < middle : other.middle > middle;
        move(other.box, past ? toEnd : 0);
      }
    },

    trackBareText(text: Text, line: HTMLElement): void {
      if (text.parentElement !== line) return;
      const rtl = lineIsRtl(line);
      const scale = layoutScale(line);
      const width = textWidth(text, line);
      const indent = indentOf(line);
      // Inline flow moved each later flow box by the text's width, and every flow box by the
      // indent. Subtracting both gives the place paint gave it.
      const boxes = new Map<HTMLElement, Box>();
      for (const element of boxesOf(line)) {
        const inFlow = !isOutOfFlow(element);
        const follows =
          (text.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        const shift = inFlow ? indent + (follows ? width : 0) : 0;
        const left = element.offsetLeft - shift;
        boxes.set(element, {
          element,
          extent: { left, right: left + element.offsetWidth },
          inFlow,
          follows,
        });
      }

      // The model neighbor: the run or picture before the text, else the one after it.
      let before: HTMLElement | null = null;
      for (let node = text.previousSibling; node && !before; node = node.previousSibling) {
        if (node.nodeType === Node.ELEMENT_NODE) before = flowItem(node as Element, 'before');
      }
      let after: HTMLElement | null = null;
      for (let node = text.nextSibling; node && !before && !after; node = node.nextSibling) {
        if (node.nodeType === Node.ELEMENT_NODE) after = flowItem(node as Element, 'after');
      }
      const neighbor = before ?? after;
      if (!neighbor) return;
      // A picture spacer reserves flow; the picture paints where layout put it.
      const extents = (
        neighbor.matches('.docx-inline-drawing-advance')
          ? [...boxes.values()].filter(
              (box) =>
                box.element.dataset.docxAdvanceParagraphId ===
                  neighbor.dataset.drawingParagraphId &&
                box.element.dataset.docxAdvanceStart === neighbor.dataset.drawingStart
            )
          : [boxes.get(neighbor)].filter((box): box is Box => box !== undefined)
      ).map((box) => box.extent);
      if (extents.length === 0) return;
      const left = Math.min(...extents.map((extent) => extent.left));
      const right = Math.max(...extents.map((extent) => extent.right));
      // The edge the text grows from, toward the paragraph's end edge.
      const edge = rtl ? (before ? left : right) : before ? right : left;
      const toEnd = rtl ? -width : width;
      const range = line.ownerDocument.createRange();
      range.selectNodeContents(text);
      const flowLeft =
        (range.getBoundingClientRect().left - line.getBoundingClientRect().left) * scale -
        line.clientLeft -
        indent;
      const nextIndent = (rtl ? edge - width : edge) - flowLeft;

      // Every read is done: write.
      if (!indented.has(line)) indented.set(line, line.style.textIndent);
      line.style.textIndent = `${nextIndent}px`;
      for (const child of line.children) {
        const html = child as HTMLElement;
        if (!html.style) continue;
        if (!indented.has(html)) indented.set(html, html.style.textIndent);
        html.style.textIndent = '0px';
      }
      for (const box of boxes.values()) {
        const middle = (box.extent.left + box.extent.right) / 2;
        const past = rtl ? middle < edge : middle > edge;
        // The indent and the text move every later flow box; take that back first.
        const flow = box.inFlow ? nextIndent + (box.follows ? width : 0) : 0;
        move(box.element, (past ? toEnd : 0) - flow);
      }
    },

    restore(): void {
      for (const [element, translate] of moved) element.style.translate = translate;
      moved.clear();
      for (const [element, indent] of indented) element.style.textIndent = indent;
      indented.clear();
      origins.clear();
    },
  };
}
