// An armed format painter applies once, to the final selection of a pointer gesture: a drag
// paints the range, a triple-click the paragraph, and a click or a double-click the word, once
// the multi-click interval ends (#2607).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { MULTI_CLICK_MS } from '../surface-multi-click.ts';
import { strToU8, zipSync } from 'fflate';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

// `Fancy` authors the whole face — bold, 24pt, red, Georgia — so a run inside a paragraph
// written in it authors NOTHING and the capture has to resolve the cascade to see any of it.
const STYLES =
  `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
  '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/>' +
  '</w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Fancy"><w:name w:val="Fancy"/><w:rPr>' +
  '<w:b/><w:sz w:val="48"/><w:color w:val="FF0000"/>' +
  '<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/></w:rPr></w:style>' +
  '</w:styles>';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${STYLE_REL}" Target="styles.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(STYLES),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const MARGIN = 72;
const p = (runs: string) => `<w:p>${runs}</w:p>`;
const textRun = (text: string, rPr = '') =>
  `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;

function paragraphNodes(part: { root: OoxmlNode }): OoxmlNode[] {
  const found: OoxmlNode[] = [];
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'paragraph') found.push(node);
    if (node.kind === 'textValue') return;
    for (const child of node.children) walk(child);
  };
  walk(part.root);
  return found;
}

function describeProperties(container: OoxmlNode): string[] {
  if (container.kind === 'textValue') return [];
  return container.children.flatMap((child) => {
    if (child.kind === 'textValue') return [];
    const val = child.attributes.find((entry) => entry.localName === 'val')?.value;
    return [val === undefined ? child.localName : `${child.localName}=${val}`];
  });
}

function mount(body: string): { surface: PaginatedSurface; pages: HTMLElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const result = mountPaginatedSurface(container, docx(body), { scale: 1 });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  // happy-dom reports no layout, so the one measurement the pointer controller makes is given.
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: 100,
      top: 50,
      right: 1100,
      bottom: 1050,
      width: 1000,
      height: 1000,
      x: 100,
      y: 50,
    }),
  });
  return { surface: result.surface, pages };
}

const pointer = (type: string, x: number, y: number): PointerEvent =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: 100 + MARGIN + x,
    clientY: 50 + MARGIN + y,
  });

describe('the format painter and a multi-click', () => {
  /** The run faces of a paragraph, one list per run. */
  function facesOf(surface: PaginatedSurface, index: number): string[][] {
    const paragraph = paragraphNodes(surface.session.part())[index]!;
    if (paragraph.kind !== 'paragraph') return [];
    return paragraph.children
      .filter((child) => child.kind === 'run')
      .map((run) => {
        if (run.kind === 'textValue') return [];
        const rPr = run.children.find((child) => child.kind === 'runProperties');
        return rPr ? describeProperties(rPr) : [];
      });
  }

  /** A run-level capture of the first paragraph's plain text. */
  function armFromPlain(surface: PaginatedSurface): void {
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 0 },
      head: { paragraphId: ids[0]!, offset: 3 },
    });
    surface.formatPainter.press();
  }

  function clicks(pages: HTMLElement, count: number): void {
    for (let click = 0; click < count; click += 1) {
      pages.dispatchEvent(pointer('pointerdown', 40, 25));
      document.dispatchEvent(pointer('pointerup', 40, 25));
    }
  }

  const waitOutMultiClick = () =>
    new Promise((resolve) => setTimeout(resolve, MULTI_CLICK_MS + 50));

  test('a triple-click paints the whole paragraph once (#2607)', async () => {
    const bold = '<w:rPr><w:b/></w:rPr>';
    const { surface, pages } = mount(p(textRun('plain')) + p(textRun('second line here', bold)));
    try {
      armFromPlain(surface);
      clicks(pages, 3);
      // The paragraph click is final: it paints at once, and the painter stands down.
      expect(surface.formatPainter.state().mode).toBe('off');
      const faces = facesOf(surface, 1);
      expect(faces.length).toBeGreaterThan(0);
      expect(faces.every((face) => face.includes('b=0'))).toBe(true);
      await waitOutMultiClick();
      // One undo step takes the paint back whole.
      surface.undo();
      expect(facesOf(surface, 1).every((face) => !face.includes('b=0'))).toBe(true);
    } finally {
      surface.destroy();
    }
  });

  test('a double-click paints the word once, after the multi-click interval', async () => {
    const bold = '<w:rPr><w:b/></w:rPr>';
    const { surface, pages } = mount(p(textRun('plain')) + p(textRun('second line here', bold)));
    try {
      armFromPlain(surface);
      clicks(pages, 2);
      expect(surface.formatPainter.state().mode).toBe('once');
      await waitOutMultiClick();
      expect(surface.formatPainter.state().mode).toBe('off');
      const faces = facesOf(surface, 1);
      // The word is painted, and the rest of the paragraph keeps its bold face.
      expect(faces.some((face) => face.includes('b=0'))).toBe(true);
      expect(faces.some((face) => face.includes('b') && !face.includes('b=0'))).toBe(true);
    } finally {
      surface.destroy();
    }
  });

  test('a waiting paint is dropped when the selection moves by keyboard', async () => {
    const bold = '<w:rPr><w:b/></w:rPr>';
    const { surface, pages } = mount(p(textRun('plain')) + p(textRun('second line here', bold)));
    try {
      armFromPlain(surface);
      clicks(pages, 1);
      surface.navigate('right');
      await waitOutMultiClick();
      expect(surface.formatPainter.state().mode).toBe('once');
      expect(facesOf(surface, 1).some((face) => face.includes('b=0'))).toBe(false);
    } finally {
      surface.destroy();
    }
  });

  function clickAt(pages: HTMLElement, x: number): void {
    pages.dispatchEvent(pointer('pointerdown', x, 25));
    document.dispatchEvent(pointer('pointerup', x, 25));
  }

  test('a locked painter paints each of two quick clicks on separate words', async () => {
    const bold = '<w:rPr><w:b/></w:rPr>';
    const { surface, pages } = mount(p(textRun('plain')) + p(textRun('second line here', bold)));
    try {
      armFromPlain(surface);
      surface.formatPainter.press();
      expect(surface.formatPainter.state().mode).toBe('locked');
      clickAt(pages, 40);
      clickAt(pages, 120);
      await waitOutMultiClick();
      const unbold = facesOf(surface, 1).filter((face) => face.includes('b=0'));
      expect(unbold.length).toBeGreaterThanOrEqual(2);
      expect(surface.formatPainter.state().mode).toBe('locked');
    } finally {
      surface.destroy();
    }
  });

  test('an explicit paint during the pause paints once', async () => {
    const bold = '<w:rPr><w:b/></w:rPr>';
    const { surface, pages } = mount(p(textRun('plain')) + p(textRun('second line here', bold)));
    try {
      armFromPlain(surface);
      surface.formatPainter.press();
      clicks(pages, 1);
      const before = surface.state().revision;
      surface.formatPainter.apply();
      const after = surface.state().revision;
      await waitOutMultiClick();
      expect(after).toBe(before + 1);
      expect(surface.state().revision).toBe(after);
    } finally {
      surface.destroy();
    }
  });

  test('destroying the surface during the pause paints nothing', async () => {
    const { surface, pages } = mount(p(textRun('plain')) + p(textRun('second line here')));
    armFromPlain(surface);
    clicks(pages, 1);
    surface.destroy();
    await waitOutMultiClick();
    expect(surface.formatPainter.state().mode).toBe('once');
  });

  test('a quick click on another word paints the first word, once', async () => {
    const bold = '<w:rPr><w:b/></w:rPr>';
    const { surface, pages } = mount(p(textRun('plain')) + p(textRun('second line here', bold)));
    try {
      armFromPlain(surface);
      const before = surface.state().revision;
      clickAt(pages, 40);
      clickAt(pages, 120);
      expect(surface.formatPainter.state().mode).toBe('off');
      await waitOutMultiClick();
      expect(surface.state().revision).toBe(before + 1);
    } finally {
      surface.destroy();
    }
  });

  test('an undo during the pause is not painted over', async () => {
    const bold = '<w:rPr><w:b/></w:rPr>';
    const { surface, pages } = mount(p(textRun('plain')) + p(textRun('second line here', bold)));
    try {
      armFromPlain(surface);
      surface.formatPainter.press();
      clickAt(pages, 40);
      await waitOutMultiClick();
      expect(facesOf(surface, 1).some((face) => face.includes('b=0'))).toBe(true);
      clickAt(pages, 40);
      surface.undo();
      await waitOutMultiClick();
      expect(facesOf(surface, 1).some((face) => face.includes('b=0'))).toBe(false);
      expect(surface.state().canRedo).toBe(true);
    } finally {
      surface.destroy();
    }
  });
});
