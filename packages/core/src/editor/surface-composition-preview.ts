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
// A horizontally scaled run (`w:w`, ECMA-376 Part 1 17.3.2.43, `CT_TextScale`) paints its
// scaled advance as a fixed `width` and stretches its glyphs into it with a transform. Text
// composed into it overflows that box, so the spacer of a picture after it stays put and the
// picture covers the composed text. While the composition lasts, the run's box grows by the
// scaled advance of what is composed, so the spacer, and the picture with it, moves as far as
// the stretched glyphs reach.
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
    // A scaled tab draws its advance stretched, so its own box takes the unscaled width.
    style.tabSize = `${parseFloat(saved.width) / glyphScale(element)}px`;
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

/** A scaled run's box as painted, put back at `compositionend`. */
interface ScaledRun {
  readonly width: string;
  readonly minWidth: string;
  readonly marginRight: string;
  /**
   * The advance layout gave the run, in CSS pixels: its box width plus its right margin. A run
   * that draws its glyphs at an offset holds part of the advance in that margin.
   */
  readonly advance: number;
  /**
   * The run's content width when it held only the text layout painted, or null when it was
   * first seen with composed text in it (a repaint in the middle of a composition).
   */
  readonly baseContent: number | null;
}

const SCALE_X = /^scaleX\(([0-9]+(?:\.[0-9]+)?)\)$/;

/** The horizontal scale a run paints with (`w:w`), or 1 when it paints without one. */
function horizontalScale(element: HTMLElement): number {
  const match = SCALE_X.exec(element.style.transform.trim());
  const value = match ? Number(match[1]) : 1;
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/**
 * The horizontal scale a run draws its glyphs with. On a shaped (bidirectional) line, and on
 * scaled whitespace at a line end, the transform sits on an inner fill span, and the run box
 * itself paints at scale 1.
 */
function glyphScale(element: HTMLElement): number {
  const fill = element.querySelector<HTMLElement>(':scope > [data-docx-clipped-fill]');
  return horizontalScale(fill ?? element);
}

/**
 * A scaled run's content width before its transform, and how far its glyphs reach after it,
 * both in the run's own CSS pixels. The computed width is fractional, so the runs after it do
 * not move before anything is composed, and no ancestor transform (a rotated table cell or
 * text box, a zoomed host) enters it.
 */
function scaledReach(run: HTMLElement, scale: number): { reach: number; content: number } {
  run.style.width = 'auto';
  run.style.minWidth = '';
  const computed = parseFloat(run.ownerDocument.defaultView?.getComputedStyle(run).width ?? '');
  // Without layout the computed width is not a length: fall back to the rounded offset.
  const content = Number.isFinite(computed) && computed > 0 ? computed : run.offsetWidth;
  return { reach: content * scale, content };
}

/** Whether a run holds exactly the characters layout painted in it (`data-start`, `data-end`). */
function holdsPaintedTextOnly(run: HTMLElement): boolean {
  const start = Number(run.dataset.start);
  const end = Number(run.dataset.end);
  // Without the range the run cannot tell composed text from painted text.
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  return (run.textContent?.length ?? 0) === end - start;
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
  // The lines whose picture origins are recorded. Each line records once, as first painted.
  const originLines = new Set<string>();
  // Each moved picture paint, with the `translate` it had before.
  const carried = new Map<HTMLElement, string>();
  // Each scaled run whose box follows the composed text.
  const scaled = new Map<HTMLElement, ScaledRun>();

  /**
   * Grow a scaled run's box to where its stretched glyphs reach, and never below the advance it
   * was painted with, so the runs and spacers after it clear the composed text. The box reads
   * only the run as it is now, so a run repainted in the middle of a composition grows the same.
   */
  const fitScaledRun = (run: HTMLElement): void => {
    const scale = horizontalScale(run);
    if (scale === 1) return;
    let entry = scaled.get(run);
    if (!entry) {
      // A clip release may already have moved the box width into `min-width`.
      const width = parseFloat(run.style.width) || parseFloat(run.style.minWidth);
      if (!(width > 0)) return;
      const saved = {
        width: run.style.width,
        minWidth: run.style.minWidth,
        marginRight: run.style.marginRight,
      };
      entry = {
        ...saved,
        advance: width + (parseFloat(saved.marginRight) || 0),
        baseContent: holdsPaintedTextOnly(run) ? scaledReach(run, scale).content : null,
      };
      scaled.set(run, entry);
    }
    const { reach, content } = scaledReach(run, scale);
    if (entry.baseContent === null) {
      // Seen first with composed text: the stretched glyphs, less the stretch of the character
      // spacing, which layout adds after the scale (`w:spacing`, 17.3.2.35).
      const spacing = parseFloat(run.style.letterSpacing) || 0;
      const characters = run.textContent?.length ?? 0;
      const glyphReach = reach - characters * spacing * (scale - 1);
      run.style.marginRight = `${Math.max(entry.advance, glyphReach) - content}px`;
      return;
    }
    // The run keeps its painted advance and grows by the scaled width of what is composed.
    // Its natural width can differ from that advance (character spacing that layout does not
    // scale, a compressed punctuation mark), so it never enters the box on its own.
    const grown = entry.advance + Math.max(0, (content - entry.baseContent) * scale);
    run.style.marginRight = `${grown - content}px`;
  };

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

  /**
   * Move each picture on the line by as much as composed text moved its spacer. A picture seen
   * for the first time only records its distance from the spacer: that call, made before the
   * boxes change, is what the later calls measure the move against.
   */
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
      // Pictures record their origin from the line as painted, before a clip release or a fit
      // can move a spacer (a compressed tab's released box is wider than its advance), and
      // then follow the boxes as fitted below.
      const lineKey = line?.dataset.lineId;
      if (line && lineKey !== undefined && !placed && !placedBare && !originLines.has(lineKey)) {
        originLines.add(lineKey);
        carryPictures(line);
      }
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
      // After the clip release, which can move a scaled tab's box width into `min-width`.
      if (run && !placed && pagesLayer.contains(run)) fitScaledRun(run);
      // A placed run keeps its box, so no spacer moves: the bidi preview moves the pictures.
      if (line && !placed && !placedBare) carryPictures(line);
      if (placed) bidi.track(run);
      else if (placedBare) bidi.trackBareText(focus as Text, bareLine);
    },
    restore(): void {
      // A scaled run saved its box after any clip release, so it is put back first.
      for (const [run, saved] of scaled) {
        run.style.width = saved.width;
        run.style.minWidth = saved.minWidth;
        run.style.marginRight = saved.marginRight;
      }
      scaled.clear();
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
      originLines.clear();
    },
  };
}
