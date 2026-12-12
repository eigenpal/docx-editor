// An open navigation pane under the default `'auto'` zoom must settle on one zoom (#2289).
// Mirrors packages/react/test/navigation-pane-zoom-floor.test.tsx with the real Vue editor,
// pane, and zoom controller. On an A4 page with a scroll container 753 to 780px wide, the
// docked fit lands on the 50% floor, and an undocked pane at that floor left room for a
// larger fit, so the zoom alternated on every frame.

import './dom-setup.ts';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { h } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import { DocxEditorNavigation } from '../src/editor/navigation';
import { mountEditorTree } from './helpers/mount';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** An A4 page (`w:pgSz` 11906 x 16838 twips) with 1440-twip margins. */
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
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
      '</w:body></w:document>'
  ),
});

let scrollerWidth = 775;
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
let unmount: (() => void) | null = null;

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
    unmount?.();
  } finally {
    unmount = null;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = RealResizeObserver;
    removeStyle?.();
    removeStyle = null;
    document.body.innerHTML = '';
  }
});

async function frame() {
  for (const observer of [...observers]) observer.fire();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function openPane(width: number, frames = 16) {
  scrollerWidth = width;
  const view = mountEditorTree(
    () => h(DocxEditorNavigation, { t: (key: string) => key, defaultOpen: true }),
    A4
  );
  unmount = view.unmount;
  const scroller = view.container.querySelector('.docx-editor__scroll-container') as HTMLElement;
  Object.defineProperty(scroller, 'clientWidth', { get: () => scrollerWidth, configurable: true });
  const zooms: number[] = [];
  const shifts: number[] = [];
  for (let i = 0; i < frames; i += 1) {
    await frame();
    zooms.push(view.editor().getZoom());
    shifts.push(Number.parseFloat(scroller.style.getPropertyValue('--docx-nav-shift')) || 0);
  }
  return { zooms, shifts };
}

const settled = (values: number[]) => new Set(values.slice(-6)).size === 1;

describe('an open navigation pane under the automatic zoom (Vue)', () => {
  for (const width of [753, 760, 775, 780]) {
    test(`a ${width}px viewport settles at the 50% floor with the pane docked`, async () => {
      const { zooms, shifts } = await openPane(width);
      expect(settled(zooms)).toBe(true);
      expect(settled(shifts)).toBe(true);
      expect(zooms.at(-1)).toBe(0.5);
      expect(shifts.at(-1)).toBe(328);
    });
  }

  test('a 790px viewport fits above the floor, docked', async () => {
    const { zooms, shifts } = await openPane(790);
    expect(settled(zooms)).toBe(true);
    expect(zooms.at(-1)).toBe(0.52);
    expect(shifts.at(-1)).toBe(328);
  });

  test('a 1170px viewport stays at 100%', async () => {
    const { zooms } = await openPane(1170);
    expect(settled(zooms)).toBe(true);
    expect(zooms.at(-1)).toBe(1);
  });
});
