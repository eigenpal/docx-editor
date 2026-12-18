// A format change over the whole document lays out the pages after the screen in the background.
//
// After Select All the selection ends on the last page. Those pages counted as seen, so Bold over
// a long document laid out every page inside the keystroke. Run and paragraph properties move no
// offset, so the selection's ends can stay on the previous layout's pages until the pass ends.
// Undo and redo of such a change keep that. Any other commit keeps the selection's pages in the
// foreground.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import type { OoxmlPackage } from '../../store/package/ooxml-package.ts';
import type { OoxmlPart } from '../../store/package/ooxml-tree.ts';
import type { TreeDocOp } from '../../store/store/tree-op-types.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { setDeferredLayoutForTest } from '../surface-deferred-layout.ts';
import { documentOrder } from '../../layout/document-order.ts';
import { createStablePositions } from '../surface-stable-positions.ts';
import { revisionItemsOf } from '../../store/store/review-reads.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(): Uint8Array {
  const paragraphs: string[] = [];
  for (let index = 0; index < 900; index += 1) {
    paragraphs.push(`<w:p><w:r><w:t>Paragraph ${index} with some words</w:t></w:r></w:p>`);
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
      `<w:document xmlns:w="${W}"><w:body>${paragraphs.join('')}<w:sectPr/></w:body></w:document>`
    ),
  });
}

/** A surface inside a scroller that reports a one-page viewport at the top of the document. */
function mount(): { surface: PaginatedSurface; container: HTMLElement; dispose(): void } {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 900 });
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  const opened = mountPaginatedSurface(container, docx());
  if (!opened.ok) throw new Error(opened.reason);
  return {
    surface: opened.surface,
    container,
    dispose() {
      opened.surface.destroy();
      scroller.remove();
    },
  };
}

function pageTexts(surface: PaginatedSurface): string {
  return JSON.stringify(
    surface
      .layout()
      .pages.map((page) =>
        page.fragments.map((block) =>
          block.kind === 'table' ? '' : block.lines.map((line) => line.box.width).join(',')
        )
      )
  );
}

async function settled(container: HTMLElement): Promise<void> {
  const until = Date.now() + 10_000;
  while (Date.now() < until && container.hasAttribute('data-docx-layout-pending')) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('a whole-document format change', () => {
  let restore: () => void = () => undefined;
  beforeEach(() => {
    // The surface's own viewport decides which pages are seen; only the budget is zeroed.
    restore = setDeferredLayoutForTest(null, 0);
  });
  afterEach(() => restore());

  test('finishes the pages after the screen in the background and ends on the full layout', async () => {
    const { surface, container, dispose } = mount();
    try {
      expect(surface.layout().pages.length).toBeGreaterThan(12);
      surface.selectAll();
      surface.toggleRunProperty('b');
      // The selection ends on the last page, and that page did not hold the pass.
      expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);
      await settled(container);
      expect(container.hasAttribute('data-docx-layout-pending')).toBe(false);
      const finished = pageTexts(surface);
      const cold = mountPaginatedSurface(document.createElement('div'), surface.session.save());
      if (!cold.ok) throw new Error(cold.reason);
      try {
        expect(finished).toBe(pageTexts(cold.surface));
      } finally {
        cold.surface.destroy();
      }

      // Undo and redo restore packages that the format change connects: positions still hold.
      surface.undo();
      expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);
      await settled(container);
      surface.redo();
      expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);
      await settled(container);
      expect(pageTexts(surface)).toBe(finished);
    } finally {
      dispose();
    }
  });

  test('undo of a text edit lays out the selection pages in the commit', async () => {
    const { surface, container, dispose } = mount();
    try {
      const last = surface.session.paragraphIds().at(-1)!;
      surface.setSelection({
        anchor: { paragraphId: last, offset: 0 },
        head: { paragraphId: last, offset: 0 },
      });
      surface.insertPlainText('x');
      await settled(container);
      surface.selectAll();
      surface.undo();
      expect(container.hasAttribute('data-docx-layout-pending')).toBe(false);
    } finally {
      dispose();
    }
  });

  test('a font size change preserves each paragraph across the first unfinished page break', () => {
    const { surface, container, dispose } = mount();
    try {
      const expected = surface.session.paragraphIds();
      surface.selectAll();
      surface.setRunProperty('sz', { val: '96' });
      expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);
      expect(documentOrder(surface.layout())).toEqual(expected);
      surface.toggleRunProperty('i');
      expect(documentOrder(surface.layout())).toEqual(expected);
      expect(surface.copyFlavours().text).toBe(surface.session.bodyText());
    } finally {
      dispose();
    }
  });

  test('a second format change during the pass still ends on the full layout', async () => {
    const { surface, container, dispose } = mount();
    try {
      const opened = pageTexts(surface);
      surface.selectAll();
      surface.toggleRunProperty('b');
      surface.toggleRunProperty('b');
      await settled(container);
      expect(pageTexts(surface)).toBe(opened);
    } finally {
      dispose();
    }
  });
});

describe('a whole-document format change in suggesting mode', () => {
  test('is one decision with one range per paragraph, derived without a quadratic scan', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(container, docx(), {
      editingMode: 'suggest',
      author: 'Reviewer',
      revisionDisplayMode: 'all-markup',
    });
    if (!opened.ok) throw new Error(opened.reason);
    const surface = opened.surface;
    try {
      surface.selectAll();
      surface.toggleRunProperty('b');
      const formats = revisionItemsOf(surface.session.part()).filter(
        (item) => item.revisionKind === 'format'
      );
      expect(formats.length).toBe(1);
      const ranges = formats[0]!.ranges;
      const paragraphs = new Set(ranges.map((range) => range.start.paragraphId));
      expect(paragraphs.size).toBe(900);
      // No range repeats: the set that replaced the scan keeps one copy of each.
      const keys = ranges.map(
        (range) =>
          `${range.start.paragraphId}:${range.start.offset}:${range.end.paragraphId}:${range.end.offset}`
      );
      expect(new Set(keys).size).toBe(keys.length);
      surface.undo();
      expect(revisionItemsOf(surface.session.part())).toEqual([]);
    } finally {
      surface.destroy();
      container.remove();
    }
  });
});

describe('createStablePositions', () => {
  const format: TreeDocOp = {
    op: 'setRunProperties',
    paragraphId: 'p',
    start: 0,
    end: 1,
    properties: [],
  } as unknown as TreeDocOp;
  const split: TreeDocOp = { op: 'splitParagraph', paragraphId: 'p', offset: 0 } as TreeDocOp;
  /** A package of one main part; `n` names the part object, so equal `n` means equal content. */
  const parts = new Map<number, OoxmlPart>();
  const pkg = (n: number): OoxmlPackage => {
    if (!parts.has(n)) parts.set(n, { name: '/word/document.xml' } as OoxmlPart);
    return {
      mainDocumentPart: '/word/document.xml',
      parts: new Map([['/word/document.xml', parts.get(n)!]]),
    } as unknown as OoxmlPackage;
  };
  /** A tracker over a document that stands at package `now`, revision `now`. */
  const tracked = () => {
    let now = 0;
    const stable = createStablePositions({
      currentPackage: () => pkg(now),
      packageRevision: () => now,
    });
    return {
      at(n: number) {
        now = n;
        return stable;
      },
      laidOut(n: number) {
        now = n;
        stable.noteLayout({ revision: n }, true);
      },
      commit(ops: readonly TreeDocOp[], from: number, to: number) {
        stable.noteCommit(ops, pkg(from), pkg(to));
        now = to;
      },
      stableAt: (n: number) => ((now = n), stable.stableAt()),
    };
  };

  test('format commits after a full layout keep positions stable', () => {
    const t = tracked();
    t.laidOut(3);
    expect(t.stableAt(3)).toBe(true);
    t.commit([format], 3, 4);
    t.commit([format], 4, 5);
    expect(t.stableAt(5)).toBe(true);
  });

  test('a commit with any other op breaks the chain until the next full layout', () => {
    const t = tracked();
    t.laidOut(3);
    t.commit([format, split], 3, 4);
    expect(t.stableAt(4)).toBe(false);
    t.commit([format], 4, 5);
    expect(t.stableAt(5)).toBe(false);
    t.laidOut(5);
    t.commit([format], 5, 6);
    expect(t.stableAt(6)).toBe(true);
  });

  test('a package this tracker did not see is not stable', () => {
    const t = tracked();
    t.laidOut(3);
    t.commit([format], 3, 4);
    // Package 5 came from a peer.
    expect(t.stableAt(5)).toBe(false);
    t.commit([format], 5, 6);
    expect(t.stableAt(6)).toBe(false);
  });

  test('undo and redo across format commits stay stable, across other commits they do not', () => {
    const t = tracked();
    t.laidOut(1);
    t.commit([format], 1, 2);
    t.laidOut(2);
    // Undo back to package 1, then redo to package 2: the same part objects return.
    expect(t.stableAt(1)).toBe(true);
    t.laidOut(1);
    expect(t.stableAt(2)).toBe(true);
    t.commit([split], 2, 3);
    t.laidOut(3);
    // Undo of the split restores package 2: its offsets differ from package 3.
    expect(t.stableAt(2)).toBe(false);
  });

  test('a layout of an older revision is not a full layout of the current package', () => {
    const t = tracked();
    t.laidOut(1);
    t.commit([split], 1, 2);
    t.at(2).noteLayout({ revision: 1 }, true);
    expect(t.stableAt(2)).toBe(false);
  });

  test('a partial layout of a structural edit keeps positions moved after an undo', () => {
    const t = tracked();
    t.laidOut(1);
    t.commit([split], 1, 2);
    // The split's pass defers: its pages show before the background pass ends.
    t.at(2).noteLayout({ revision: 2 }, false);
    // Undo restores package 1 before that pass ends. The pages after the screen hold package 2.
    expect(t.stableAt(1)).toBe(false);
    t.laidOut(1);
    expect(t.stableAt(1)).toBe(true);
  });

  test('a partial layout of a format commit keeps positions stable', () => {
    const t = tracked();
    t.laidOut(1);
    t.commit([format], 1, 2);
    t.at(2).noteLayout({ revision: 2 }, false);
    expect(t.stableAt(1)).toBe(true);
    expect(t.stableAt(2)).toBe(true);
  });

  test('a long chain of format commits stays stable after the window drops its start', () => {
    const t = tracked();
    t.laidOut(1);
    for (let n = 1; n < 40; n += 1) t.commit([format], n, n + 1);
    expect(t.stableAt(40)).toBe(true);
  });

  test('an empty transaction is not a format commit', () => {
    const t = tracked();
    t.laidOut(1);
    t.commit([], 1, 2);
    expect(t.stableAt(2)).toBe(false);
  });
});
