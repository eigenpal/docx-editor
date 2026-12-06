// A continuous section break on the first sheet does not make a long document lay out in one
// task. An edit near the top publishes the first pages and finishes the pass in the background,
// as it does in a document with one section, and ends on the cold layout. A zoom does not lay
// out at all: layout does not depend on the zoom level, so the zoom only repaints.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import type { BlockFragmentRecord } from '../../layout/semantic-records.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { setDeferredLayoutForTest } from '../surface-deferred-layout.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** A short first section, then a continuous section (ECMA-376 §17.6.22) with the rest. */
function docx(breakType: 'continuous' | 'nextPage'): Uint8Array {
  const paragraphs = ['<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>'];
  for (let index = 0; index < 900; index += 1) {
    paragraphs.push(`<w:p><w:r><w:t>Paragraph ${index}</w:t></w:r></w:p>`);
  }
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${paragraphs.join('')}` +
        `<w:sectPr><w:type w:val="${breakType}"/></w:sectPr></w:body></w:document>`
    ),
  });
}

/** Each page's lines as `page|text|y`, in reading order. */
function linesOf(surface: PaginatedSurface): string[] {
  const out: string[] = [];
  const visit = (blocks: readonly BlockFragmentRecord[], page: number): void => {
    for (const block of blocks) {
      if (block.kind === 'table') continue;
      for (const line of block.lines) {
        out.push(`${page}|${line.spans.map((span) => span.text).join('')}|${line.box.y}`);
      }
    }
  };
  surface.layout().pages.forEach((page, index) => visit(page.fragments, index));
  return out;
}

function mount(bytes: Uint8Array): {
  surface: PaginatedSurface;
  container: HTMLElement;
  dispose(): void;
} {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, bytes);
  if (!opened.ok) throw new Error(opened.reason);
  return {
    surface: opened.surface,
    container,
    dispose() {
      opened.surface.destroy();
      container.remove();
    },
  };
}

function coldLines(surface: PaginatedSurface): string[] {
  const cold = mount(surface.session.save());
  try {
    return linesOf(cold.surface);
  } finally {
    cold.dispose();
  }
}

async function settled(surface: PaginatedSurface, expected: string[]): Promise<string[]> {
  const until = Date.now() + 10_000;
  while (Date.now() < until) {
    const lines = linesOf(surface);
    if (lines.join('\n') === expected.join('\n')) return lines;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return linesOf(surface);
}

async function idle(container: HTMLElement): Promise<void> {
  const until = Date.now() + 10_000;
  while (container.hasAttribute('data-docx-layout-pending') && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(container.hasAttribute('data-docx-layout-pending')).toBe(false);
}

describe('a continuous section on the first sheet', () => {
  let restore: () => void = () => undefined;
  beforeEach(() => {
    restore = setDeferredLayoutForTest(1, 0);
  });
  afterEach(() => restore());

  for (const breakType of ['continuous', 'nextPage'] as const) {
    test(`an edit near the top finishes later pages in the background (${breakType})`, async () => {
      const { surface, container, dispose } = mount(docx(breakType));
      try {
        expect(surface.layout().pages.length).toBeGreaterThan(12);
        const second = surface.session.paragraphIds()[1]!;
        surface.setSelection({
          anchor: { paragraphId: second, offset: 4 },
          head: { paragraphId: second, offset: 4 },
        });
        surface.splitParagraph();
        expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);
        const cold = coldLines(surface);
        expect(await settled(surface, cold)).toEqual(cold);
        expect(container.hasAttribute('data-docx-layout-pending')).toBe(false);
      } finally {
        dispose();
      }
    });

    test(`a zoom repaints without a layout pass (${breakType})`, async () => {
      const { surface, container, dispose } = mount(docx(breakType));
      try {
        const before = surface.layout();
        expect(surface.setScale(1.5)).toBe(true);
        // No pass to finish in the background, and the same layout as before the zoom.
        expect(container.hasAttribute('data-docx-layout-pending')).toBe(false);
        expect(surface.layout()).toBe(before);
        const cold = mount(surface.session.save());
        try {
          cold.surface.setScale(1.5);
          await idle(cold.container);
          expect(linesOf(surface)).toEqual(linesOf(cold.surface));
        } finally {
          cold.dispose();
        }
      } finally {
        dispose();
      }
    });
  }
});
