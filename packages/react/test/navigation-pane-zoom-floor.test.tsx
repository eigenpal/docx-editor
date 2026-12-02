// Opening the navigation pane under the default `'auto'` zoom must settle on one zoom.
//
// This mounts the real editor, the real navigation pane, and the real zoom controller. The
// fit and the pane feed each other through the scroll container's start padding: the zoom
// decides the pane's shift, and the shift decides the next fit. On an A4 page with a scroll
// container 753 to 780px wide, the docked fit lands on the 50% floor. An undocked pane at
// that floor left room for a larger fit, so the zoom alternated on every frame (#2289).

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
import { LocaleProvider } from '../src/i18n/LocaleContext.tsx';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** An A4 page (`w:pgSz` 11906 x 16838 twips) with 1440-twip margins and two headings. */
const A4 = zipSync({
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
    `<w:document xmlns:w="${W}"><w:body>` +
      '<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Chapter 1</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>Section 1.1</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>More body text.</w:t></w:r></w:p>' +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
      '</w:body></w:document>'
  ),
});

/** A4 width at 100%, in CSS px. */
const A4_PX = (11906 / 1440) * 96;

/** happy-dom lays nothing out, so the scroll container reports a chosen width. */
let scrollerWidth = 775;
/** The editor's zoom mode; the default `'auto'` unless a test says otherwise. */
let zoomMode: ZoomMode | 'auto' = 'auto';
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
  zoomMode = 'auto';
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = WidthObserver;
  // The stylesheet turns the published shift into the scroll container's start padding,
  // which the zoom controller subtracts from its room. These files load no CSS, so this is
  // that one rule, in the physical spelling the controller reads.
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

function Editor({ open, onReady }: { open: boolean; onReady: (e: DocxEditorInstance) => void }) {
  return (
    <LocaleProvider>
      <DocxEditorRoot
        document={A4}
        zoomMode={zoomMode}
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

/**
 * Mount closed at `width`, open the pane, and run `frames` frames. Each frame delivers the
 * resize observations a padding change produces and lets the controller's frame callback run.
 * Returns the zoom and the published shift after every frame.
 */
async function openPane(width: number, frames = 12) {
  scrollerWidth = width;
  let editor: DocxEditorInstance | null = null;
  const onReady = (ready: DocxEditorInstance) => {
    editor = ready;
  };
  const view = render(<Editor open={false} onReady={onReady} />);
  const scroller = view.container.querySelector('.docx-editor__scroll-container') as HTMLElement;
  Object.defineProperty(scroller, 'clientWidth', { get: () => scrollerWidth, configurable: true });

  async function frame() {
    await act(async () => {
      for (const observer of [...observers]) observer.fire();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  for (let i = 0; i < 4; i += 1) await frame();
  const closedZoom = editor!.getZoom();

  view.rerender(<Editor open onReady={onReady} />);
  const zooms: number[] = [];
  const shifts: number[] = [];
  for (let i = 0; i < frames; i += 1) {
    await frame();
    zooms.push(editor!.getZoom());
    shifts.push(Number.parseFloat(scroller.style.getPropertyValue('--docx-nav-shift')) || 0);
  }
  return { editor: editor!, scroller, closedZoom, zooms, shifts };
}

function expectSettled(values: number[]) {
  const tail = values.slice(-6);
  expect(new Set(tail).size).toBe(1);
}

describe('opening the navigation pane under the automatic zoom', () => {
  test('the measured page is A4, so the arithmetic below is the reported one', async () => {
    const { editor } = await openPane(1170, 2);
    expect(editor.getPageGeometry()[0]?.box.width).toBeCloseTo(A4_PX, 1);
  });

  // The reported case: a 775px scroll container, 91% before the click.
  test('a 775px viewport settles at the 50% floor with the pane docked', async () => {
    const { closedZoom, zooms, shifts } = await openPane(775);
    expect(closedZoom).toBe(0.91);
    expectSettled(zooms);
    expectSettled(shifts);
    expect(zooms.at(-1)).toBe(0.5);
    // Docked: the whole reservation (32 + 280 + 16).
    expect(shifts.at(-1)).toBe(328);
  });

  // Every width in the band where the docked fit lands on the floor and the undocked fit at
  // the floor comes out above it.
  for (const width of [753, 760, 770, 780]) {
    test(`a ${width}px viewport settles on one zoom and one shift`, async () => {
      const { zooms, shifts } = await openPane(width);
      expectSettled(zooms);
      expectSettled(shifts);
      expect(zooms.at(-1)).toBe(0.5);
    });
  }

  // The happy cases on either side of the band keep their behavior.
  test('a 790px viewport fits above the floor, docked', async () => {
    const { zooms, shifts } = await openPane(790);
    expectSettled(zooms);
    expect(zooms.at(-1)).toBe(0.52);
    expect(shifts.at(-1)).toBe(328);
  });

  test('a 1170px viewport stays at 100% and the page moves only as far as the pane needs', async () => {
    const { closedZoom, zooms, shifts } = await openPane(1170);
    expect(closedZoom).toBe(1);
    expectSettled(zooms);
    expect(zooms.at(-1)).toBe(1);
    // Gutter (1170 - 793.7) / 2 = 188.1 against a 328 reservation: twice the deficit.
    expect(shifts.at(-1)).toBe(Math.ceil(2 * (328 - (1170 - A4_PX) / 2)));
  });

  // A cap that is not a number is no cap, for the fit and for the pane alike. Reading it raw
  // left an uncapped fit undocked, and the zoom alternated at every width.
  test('a fit with a non-finite cap settles beside the pane', async () => {
    zoomMode = { type: 'fit', fit: 'pageWidth', minZoom: 0.5, maxZoom: Number.NaN };
    const { closedZoom, zooms, shifts } = await openPane(1600);
    expect(closedZoom).toBeGreaterThan(1);
    expectSettled(zooms);
    expectSettled(shifts);
    expect(shifts.at(-1)).toBe(328);
  });

  test('closing the pane returns to the zoom the viewport had before', async () => {
    let editor: DocxEditorInstance | null = null;
    const onReady = (ready: DocxEditorInstance) => {
      editor = ready;
    };
    scrollerWidth = 775;
    const view = render(<Editor open onReady={onReady} />);
    const scroll = view.container.querySelector('.docx-editor__scroll-container') as HTMLElement;
    Object.defineProperty(scroll, 'clientWidth', { get: () => scrollerWidth, configurable: true });
    const frame = async () =>
      act(async () => {
        for (const observer of [...observers]) observer.fire();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    for (let i = 0; i < 8; i += 1) await frame();
    expect(editor!.getZoom()).toBe(0.5);
    view.rerender(<Editor open={false} onReady={onReady} />);
    for (let i = 0; i < 8; i += 1) await frame();
    expect(editor!.getZoom()).toBe(0.91);
    expect(Number.parseFloat(scroll.style.getPropertyValue('--docx-nav-shift')) || 0).toBe(0);
  });
});
