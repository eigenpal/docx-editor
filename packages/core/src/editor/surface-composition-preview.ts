// The composing text must be visible where the input method writes it.
//
// `insertCompositionText` cannot be prevented, so an input method writes its text straight
// into the painted run the browser's caret is in, and the model only hears of it at
// `compositionend` (surface-composition-readback.ts). Until then, what the reader sees of
// the syllable being composed is whatever that run's paint lets through.
//
// Some runs are painted to a fixed advance and clip whatever is past it:
//
//   - The whitespace that ends a line (`lineEndWhitespace`) is clipped to the width layout
//     gave it, so trailing spaces never paint past the margin.
//   - A tab is clipped to the advance it reserves, so the native tab glyph cannot spill.
//
// A caret at the end of a line that ends in a space sits at the end of that space's run,
// because no later run exists for the position to belong to. So the first word typed after
// a space — every word but the first on a line being written — was composed into a box one
// space wide: the input method's text was in the DOM and clipped out of sight, and each
// syllable appeared only when the next one committed it.
//
// The release is a paint-only change, made on the run the composition is in and put back
// at `compositionend` before anything repaints, so a retained run never keeps it. Layout
// and the readback are untouched: the readback reads text, not style.
//
// Beside an inline picture the input method writes bare text into the painted LINE, past the
// last run, and the picture's paint does not move with it:
//
//   - A line that holds runs paints with `font-size: 0` (its strut is the runs' business), so
//     bare text after a picture at the end of a line has no size at all. The line takes the
//     face of the run nearest the caret while the composition lasts.
//   - A picture is painted absolutely over the inline spacer that reserves its advance. Text
//     composed before the picture pushes the spacer along, and the picture used to stay where
//     it was and cover the composed text. Each picture moves by as much as its own spacer.
//
// On a line that paint places run by run (a line with right-to-left text), each run keeps a
// fixed box, and `surface-composition-bidi.ts` moves the paint beside it instead.
//
// It is a preview, not a layout: composed text grows the run past its painted advance, into
// the margin at the end of a line, and a table cell still clips at its own edge. The commit
// at `compositionend` lays the text out where it belongs.

import {
  createBidiCompositionPreview,
  isPlacedLine,
  isPlacedRun,
} from './surface-composition-bidi.ts';

/** The inline style properties a release changes, as they were before it. */
interface SavedClip {
  readonly clipPath: string;
  readonly overflow: string;
  readonly width: string;
  readonly minWidth: string;
  readonly tabSize: string;
}

export interface CompositionPreview {
  /**
   * Release the clip on the run the browser's selection is in, if it has one. Give bare
   * composed text in a line a face, and carry the line's pictures along with their spacers.
   *
   * Called when a composition starts and after each composed change, because a repaint in
   * the middle of a composition (a collaborator's edit) replaces the run.
   */
  track(): void;
  /** Put every changed style back. Idempotent. */
  restore(): void;
}

/** Whether the element's own paint clips its text horizontally. */
function clipsText(element: HTMLElement): boolean {
  const { style } = element;
  return (style.clipPath !== '' && style.clipPath !== 'none') || style.overflow === 'hidden';
}

function release(element: HTMLElement, keepWidth: boolean): SavedClip {
  const { style } = element;
  const saved: SavedClip = {
    clipPath: style.clipPath,
    overflow: style.overflow,
    width: style.width,
    minWidth: style.minWidth,
    tabSize: style.tabSize,
  };
  style.clipPath = 'none';
  style.overflow = 'visible';
  if (saved.width !== '') {
    // The run grows with what is composed into it, and never shrinks below its own advance.
    // A placed run keeps its box: the bidi preview moves its neighbors instead.
    if (!keepWidth) {
      style.minWidth = saved.width;
      style.width = 'auto';
    }
    // A tab keeps exactly its reserved advance, so the composed text starts where the next
    // character will be painted. In a box of its own a tab advances to the first stop, which
    // `tab-size` places.
    style.tabSize = saved.width;
  }
  return saved;
}

function put(element: HTMLElement, saved: SavedClip): void {
  const { style } = element;
  style.clipPath = saved.clipPath;
  style.overflow = saved.overflow;
  style.width = saved.width;
  style.minWidth = saved.minWidth;
  style.tabSize = saved.tabSize;
}

/** The element a DOM point sits in. */
function elementOf(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

/** The inline face properties a bare-text line borrows from a run, as they were before. */
interface SavedFace {
  readonly fontSize: string;
  readonly fontFamily: string;
  readonly fontWeight: string;
  readonly fontStyle: string;
  readonly color: string;
}

const FACE_PROPERTIES = ['fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'color'] as const;

const ADVANCE_SELECTOR = '.docx-inline-drawing-advance[data-drawing-paragraph-id]';

/** Whether a line child is inline flow, rather than paint placed over the line. */
function isFlow(element: HTMLElement): boolean {
  return (
    element.getAttribute('contenteditable') !== 'false' &&
    element.dataset.drawingNodeId === undefined &&
    element.dataset.docxAdvanceParagraphId === undefined
  );
}

/** The run nearest a bare text node in a line: the one before it, else the one after it. */
function nearestRun(text: Node): HTMLElement | null {
  for (const step of ['previousSibling', 'nextSibling'] as const) {
    for (let node = text[step]; node; node = node[step]) {
      if (node.nodeType !== Node.ELEMENT_NODE || !isFlow(node as HTMLElement)) continue;
      const element = node as HTMLElement;
      // A link anchor holds runs: the one nearest the text is its last before, first after.
      const runs = element.matches('[data-start]')
        ? [element]
        : [...element.querySelectorAll<HTMLElement>('[data-start]')];
      const run = step === 'previousSibling' ? runs[runs.length - 1] : runs[0];
      if (run?.style.fontSize) return run;
    }
  }
  return null;
}

/** The painted line a composing text node sits in directly, with no run around it. */
function bareTextLine(node: Node | null): HTMLElement | null {
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const parent = node.parentElement;
  return parent?.dataset.lineId !== undefined ? parent : null;
}

/** The absolutely placed paint of the inline drawing a spacer reserves the advance of. */
function paintsOfAdvance(line: HTMLElement, spacer: HTMLElement): HTMLElement[] {
  const paragraphId = spacer.dataset.drawingParagraphId;
  const start = spacer.dataset.drawingStart;
  return [...line.children].filter(
    (child): child is HTMLElement =>
      (child as HTMLElement).dataset?.docxAdvanceParagraphId === paragraphId &&
      (child as HTMLElement).dataset?.docxAdvanceStart === start
  );
}

export function createCompositionPreview(pagesLayer: HTMLElement): CompositionPreview {
  const released = new Map<HTMLElement, SavedClip>();
  const bidi = createBidiCompositionPreview();
  const faces = new Map<HTMLElement, SavedFace>();
  // How far each picture paint sits from its spacer as painted, read when the composition
  // starts. Keyed by the line, the picture's model position, and the paint's index, so a
  // repaint before the first write keeps the origin. A repaint moves the spacer and the
  // picture together, so the distance between them stays a valid origin.
  const advanceOrigins = new Map<string, number>();
  // Each moved picture paint, with the `translate` it had before.
  const carried = new Map<HTMLElement, string>();

  /** Give a zero-size line the face of its nearest run, so bare composed text shows. */
  const showBareText = (line: HTMLElement, text: Node): void => {
    if (faces.has(line) || parseFloat(line.style.fontSize || '1') !== 0) return;
    const run = nearestRun(text);
    if (!run) return;
    const saved = {} as Record<(typeof FACE_PROPERTIES)[number], string>;
    for (const property of FACE_PROPERTIES) {
      saved[property] = line.style[property];
      if (run.style[property]) line.style[property] = run.style[property];
    }
    faces.set(line, saved);
  };

  /** Move each picture on the line by as much as composed text moved its spacer. */
  const carryPictures = (line: HTMLElement): void => {
    for (const spacer of line.querySelectorAll<HTMLElement>(ADVANCE_SELECTOR)) {
      if (spacer.parentElement !== line) continue;
      const key = `${line.dataset.lineId}\n${spacer.dataset.drawingParagraphId}\n${spacer.dataset.drawingStart}`;
      for (const [index, paint] of paintsOfAdvance(line, spacer).entries()) {
        // `offsetLeft` is the painted place: it does not include the `translate` set here.
        const distance = spacer.offsetLeft - paint.offsetLeft;
        const origin = advanceOrigins.get(`${key}\n${index}`);
        if (origin === undefined) {
          advanceOrigins.set(`${key}\n${index}`, distance);
          continue;
        }
        const shift = distance - origin;
        if (!carried.has(paint)) carried.set(paint, paint.style.translate);
        paint.style.translate = shift === 0 ? carried.get(paint)! : `${shift}px 0`;
      }
    }
  };

  return {
    track(): void {
      const selection = pagesLayer.ownerDocument.getSelection();
      const focus = selection?.focusNode ?? null;
      const anchor = elementOf(focus);
      if (!anchor || !pagesLayer.contains(anchor)) return;
      const bareLine = bareTextLine(focus);
      if (bareLine && focus) showBareText(bareLine, focus);
      const placedBare = bareLine !== null && isPlacedLine(bareLine);
      const run = anchor.closest<HTMLElement>('[data-start]');
      const placed = run !== null && pagesLayer.contains(run) && isPlacedRun(run);
      const line = anchor.closest<HTMLElement>('[data-line-id]');
      // A placed run keeps its box, so no spacer moves: the bidi preview moves the pictures.
      if (line && !placed && !placedBare) carryPictures(line);
      // From the text up to its run, and no further: the line, the paragraph and the page
      // clip on purpose (a table cell keeps its content inside its borders).
      for (
        let element: Element | null = anchor;
        element && element !== pagesLayer;
        element = element.parentElement
      ) {
        const html = element as HTMLElement;
        if (html.style && !released.has(html) && clipsText(html)) {
          // A placed run keeps its width: a wider box would move the runs after it in flow.
          released.set(html, release(html, placed));
        }
        if (html.dataset?.start !== undefined || html.dataset?.lineId !== undefined) break;
      }
      if (placed) bidi.track(run);
      else if (placedBare) bidi.trackBareText(focus as Text, bareLine);
    },
    restore(): void {
      for (const [element, saved] of released) put(element, saved);
      released.clear();
      bidi.restore();
      for (const [line, saved] of faces) {
        for (const property of FACE_PROPERTIES) line.style[property] = saved[property];
      }
      faces.clear();
      for (const [paint, translate] of carried) paint.style.translate = translate;
      carried.clear();
      advanceOrigins.clear();
    },
  };
}
