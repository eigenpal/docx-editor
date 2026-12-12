// The navigation pane and every fitted zoom, across container widths.
//
// The pane's shift and the fit feed each other through the scroll container's start padding,
// so a rule that is right at one width can loop at another (#2289). This mounts the real
// editor, pane, and zoom controller for each page size and fit mode, and checks the whole
// width range for the behavior a reader sees:
//
// - opening the pane settles on one zoom and one shift, after at most one zoom change;
// - the page never sits under the pane, never scrolls sideways beside it, and a docked page
//   sits no further from it than the fit's own gutter;
// - closing the pane restores the zoom from before;
// - resizing with the pane open settles at every width, and the zoom only ever moves in the
//   direction of the resize.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import type { ZoomMode } from '@docx-editor.dev/core/contracts/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorNavigation } from '../src/editor/navigation/DocxEditorNavigation.tsx';
import {
  NAVIGATION_PANE_INSET,
  NAVIGATION_PANE_WIDTH,
  navigationPaneReservation,
} from '../src/editor/navigation/navigation-geometry.ts';
import { LocaleProvider } from '../src/i18n/LocaleContext.tsx';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** One section with the given `w:pgSz`, in twips, and 1440-twip margins. */
function pageDocument(widthTwips: number, heightTwips: number): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p>` +
        `<w:sectPr><w:pgSz w:w="${widthTwips}" w:h="${heightTwips}"/>` +
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
        '</w:body></w:document>'
    ),
  });
}

const PAGES = {
  A4: [11906, 16838],
  Letter: [12240, 15840],
  'A4 landscape': [16838, 11906],
  A5: [8391, 11906],
} as const;

const MODES: Record<string, ZoomMode | 'auto'> = {
  auto: 'auto',
  'fit width': { type: 'fit', fit: 'pageWidth' },
  'floor 25%': { type: 'fit', fit: 'pageWidth', minZoom: 0.25, maxZoom: 1 },
  'floor 75%': { type: 'fit', fit: 'pageWidth', minZoom: 0.75, maxZoom: 1 },
  'cap NaN': { type: 'fit', fit: 'pageWidth', minZoom: 0.5, maxZoom: Number.NaN },
};

const RESERVATION = navigationPaneReservation();
/** The fit's gutter per side (`FIT_GUTTER_PX`), which a docked page keeps from the pane. */
const FIT_GUTTER = 24;

/** happy-dom lays nothing out, so the scroll container reports a chosen width. */
let scrollerWidth = 1700;
let observers: WidthObserver[] = [];

class WidthObserver {
  constructor(private readonly callback: (entries: unknown[]) => void) {
    observers.push(this);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    observers = observers.filter((entry) => entry !== this);
  }
  fire(): void {
    this.callback([]);
  }
}

const RealResizeObserver = globalThis.ResizeObserver;
let removeStyle: (() => void) | null = null;

beforeEach(() => {
  observers = [];
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = WidthObserver;
  // The stylesheet's rule that turns the shift into the start padding the fit subtracts.
  const style = document.createElement('style');
  style.textContent =
    '.docx-editor__scroll-container { padding-left: var(--docx-nav-shift, 0px); }';
  document.head.append(style);
  removeStyle = () => style.remove();
});

afterEach(() => {
  try {
    cleanup();
  } finally {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = RealResizeObserver;
    removeStyle?.();
    removeStyle = null;
  }
});

interface EditorProps {
  readonly open: boolean;
  readonly source: Uint8Array;
  readonly mode: ZoomMode | 'auto';
  readonly onReady: (editor: DocxEditorInstance) => void;
}

function Editor({ open, source, mode, onReady }: EditorProps) {
  return (
    <LocaleProvider>
      <DocxEditorRoot
        document={source}
        zoomMode={mode}
        onReady={(ready) => onReady(ready as DocxEditorInstance)}
      >
        <DocxEditorNavigation open={open} />
        <DocxEditorViewport>
          <DocxEditorContent />
        </DocxEditorViewport>
      </DocxEditorRoot>
    </LocaleProvider>
  );
}

interface ViewState {
  readonly zoom: number;
  readonly shift: number;
  readonly overlay: boolean;
}

/** Every width the sweep visits, widest first. */
const WIDTHS: number[] = [];
for (let width = 1700; width >= 600; width -= 13) WIDTHS.push(width);

async function sweep(source: Uint8Array, mode: ZoomMode | 'auto'): Promise<string[]> {
  let editor: DocxEditorInstance | null = null;
  const onReady = (ready: DocxEditorInstance) => {
    editor = ready;
  };
  scrollerWidth = WIDTHS[0]!;
  const props = { source, mode, onReady };
  const view = render(<Editor open={false} {...props} />);
  const scroller = view.container.querySelector('.docx-editor__scroll-container') as HTMLElement;
  Object.defineProperty(scroller, 'clientWidth', { get: () => scrollerWidth, configurable: true });

  const state = (): ViewState => ({
    zoom: editor!.getZoom(),
    shift: Number.parseFloat(scroller.style.getPropertyValue('--docx-nav-shift')) || 0,
    overlay: view.container.querySelector('.docx-nav--overlay') !== null,
  });
  // One frame: the resize observations a padding change produces, then the controller's
  // frame callback. Runs until three frames agree, or gives up after ten.
  async function settle() {
    const seen: ViewState[] = [];
    const same = (a: ViewState, b: ViewState) =>
      a.zoom === b.zoom && a.shift === b.shift && a.overlay === b.overlay;
    for (let frame = 0; frame < 10; frame += 1) {
      await act(async () => {
        for (const observer of [...observers]) observer.fire();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      seen.push(state());
      if (seen.length >= 3 && same(seen.at(-1)!, seen.at(-2)!) && same(seen.at(-2)!, seen.at(-3)!))
        return { settled: true, zooms: new Set(seen.map((entry) => entry.zoom)).size, seen };
    }
    return { settled: false, zooms: new Set(seen.map((entry) => entry.zoom)).size, seen };
  }
  const trail = (seen: readonly ViewState[]) =>
    seen
      .slice(-4)
      .map((entry) => `${entry.zoom}/${entry.shift}`)
      .join(' ');

  await settle();
  const pageWidth = editor!.getPageGeometry()[0]!.box.width;
  const breaches: string[] = [];

  // Open from closed, as a reader clicks the button, then close again.
  for (const width of WIDTHS.filter((_, index) => index % 3 === 0)) {
    view.rerender(<Editor open={false} {...props} />);
    scrollerWidth = width;
    await settle();
    const closed = state().zoom;
    view.rerender(<Editor open {...props} />);
    const opened = await settle();
    const open = state();
    if (!opened.settled) breaches.push(`open at ${width}: never settles (${trail(opened.seen)})`);
    // The zoom before the click, then at most one new zoom.
    if (opened.zooms > 2) breaches.push(`open at ${width}: ${opened.zooms} zooms`);
    if (!open.overlay) {
      // The page centres in the box the start padding leaves; it is at the padding edge when
      // wider than that box.
      const box = width - open.shift;
      const left = open.shift + Math.max(0, (box - pageWidth * open.zoom) / 2);
      if (left < RESERVATION - 0.5) breaches.push(`open at ${width}: page under the pane`);
      // A page beside the pane fits there: no sideways scroll from opening the pane.
      if (pageWidth * open.zoom > box + 0.5)
        breaches.push(`open at ${width}: page scrolls sideways`);
      // A docked fit keeps its gutter, plus at most half a percent of page from quantizing.
      if (open.shift > 0 && left > RESERVATION + FIT_GUTTER + (pageWidth * 0.01) / 2 + 0.5)
        breaches.push(`open at ${width}: page ${(left - RESERVATION).toFixed(1)}px from the pane`);
    }
    view.rerender(<Editor open={false} {...props} />);
    await settle();
    if (state().zoom !== closed) breaches.push(`close at ${width}: ${state().zoom}, not ${closed}`);
  }

  // Resize with the pane open: narrower, then wider again.
  view.rerender(<Editor open {...props} />);
  for (const direction of ['narrower', 'wider'] as const) {
    let previous: ViewState | null = null;
    for (const width of direction === 'narrower' ? WIDTHS : [...WIDTHS].reverse()) {
      scrollerWidth = width;
      const resized = await settle();
      const now = state();
      if (!resized.settled) breaches.push(`${direction} ${width}: never settles`);
      // Crossing into or out of the overlay changes the room by the whole reservation.
      if (previous && previous.overlay === now.overlay) {
        const wrongWay =
          direction === 'narrower' ? now.zoom > previous.zoom : now.zoom < previous.zoom;
        if (wrongWay) breaches.push(`${direction} ${width}: zoom ${previous.zoom} to ${now.zoom}`);
      }
      previous = now;
    }
  }
  cleanup();
  return breaches;
}

describe('the navigation pane beside a fitted zoom, at every width', () => {
  test('the pane geometry this sweep assumes', () => {
    expect(RESERVATION).toBe(NAVIGATION_PANE_INSET + NAVIGATION_PANE_WIDTH + 16);
  });

  for (const [page, [width, height]] of Object.entries(PAGES)) {
    for (const [name, mode] of Object.entries(MODES)) {
      test(`${page}, ${name}`, async () => {
        expect(await sweep(pageDocument(width, height), mode)).toEqual([]);
      }, 60_000);
    }
  }
});
