// The reader's line stays in place when a peer's change moves it or shortens the document.
import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  layoutSemanticDocument,
  type PageGeometry,
  type SemanticLayout,
} from '../../layout/index.ts';
import { captureReadingAnchor, createReadingAnchorKeeper } from '../surface-reading-anchor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// Content height 80pt at 14pt per line: about five lines per page.
const SMALL: PageGeometry = {
  width: 200,
  height: 100,
  margin: { top: 10, right: 10, bottom: 10, left: 10 },
};

const ALL = [
  ...Array.from({ length: 14 }, (_, index) => `Lead${index}`),
  'Target',
  'Tail0',
  'Tail1',
];
const BASE = (() => {
  const body = ALL.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('');
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
})();

/** The base document with only `texts` kept: node ids stay, as across real revisions. */
function layoutOf(texts: readonly string[]): SemanticLayout {
  const keep = new Set(texts);
  const textOf = (node: OoxmlNode): string =>
    node.kind === 'textValue' ? node.value : node.children.map(textOf).join('');
  const root = BASE.root as OoxmlElement;
  const body = root.children.find((node) => node.kind === 'body') as OoxmlElement;
  const kept = { ...body, children: body.children.filter((node) => keep.has(textOf(node))) };
  const part = {
    ...BASE,
    root: { ...root, children: root.children.map((node) => (node === body ? kept : node)) },
  } as OoxmlPart;
  return layoutSemanticDocument(part, 1, { measurer: createFixedMeasurer(6, 14), geometry: SMALL });
}

/** A scroller and container without boxes: the viewport top is `scrollTop / scale`. */
function viewport(scrollTop: number, scrollHeight: number, clientHeight = 60) {
  const scroller = {
    scrollTop,
    scrollHeight,
    clientHeight,
    clientTop: 0,
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
  };
  const container = {
    offsetTop: 0,
    closest: () => scroller,
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
  };
  return { scroller, container: container as unknown as HTMLElement };
}

function topOf(layout: SemanticLayout, text: string): number {
  for (const page of layout.pages) {
    for (const fragment of page.fragments) {
      if (fragment.kind !== 'paragraph') continue;
      for (const line of fragment.lines) {
        if (line.spans.some((span) => span.text === text)) return page.box.y + line.box.y;
      }
    }
  }
  throw new Error(`no line ${text}`);
}

const many = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);

describe('reading anchor across a peer change', () => {
  const before = layoutOf([...many('Lead', 8), 'Target', ...many('Tail', 2)]);
  const scale = 1.5;

  test('a deletion above keeps the line in view at the same distance', () => {
    const after = layoutOf([...many('Lead', 2), 'Target', ...many('Tail', 2)]);
    const start = topOf(before, 'Target') - 10;
    const { scroller, container } = viewport(start * scale, 1000);
    const keeper = createReadingAnchorKeeper(
      container,
      () => before,
      () => scale
    );
    keeper.note(true);
    // The shorter surface: the browser clamps the offset to the new end.
    scroller.scrollHeight = 400;
    scroller.scrollTop = Math.min(scroller.scrollTop, 400 - 60);
    keeper.restore(after, scale);
    expect(scroller.scrollTop / scale).toBeCloseTo(topOf(after, 'Target') - 10, 5);
  });

  test('an insertion above moves the view down with the line', () => {
    // The peer adds Lead0 to Lead5 above every line in view.
    const shorter = layoutOf(ALL.filter((text) => !/^Lead[0-5]$/.test(text)));
    const after = layoutOf(ALL);
    const start = topOf(shorter, 'Target') - 4;
    const { scroller, container } = viewport(start * scale, 2000);
    const keeper = createReadingAnchorKeeper(
      container,
      () => shorter,
      () => scale
    );
    keeper.note(true);
    keeper.restore(after, scale);
    expect(scroller.scrollTop / scale).toBeCloseTo(topOf(after, 'Target') - 4, 5);
  });

  test('the offset stays within the scroll range', () => {
    const after = layoutOf(['Target']);
    const { scroller, container } = viewport((topOf(before, 'Target') - 50) * scale, 1000);
    const keeper = createReadingAnchorKeeper(
      container,
      () => before,
      () => scale
    );
    keeper.note(true);
    scroller.scrollHeight = 100;
    scroller.scrollTop = 40;
    keeper.restore(after, scale);
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(0);
    expect(scroller.scrollTop).toBeLessThanOrEqual(40);
  });

  test('a reader who scrolled meanwhile keeps the new offset', () => {
    const after = layoutOf([...many('Lead', 2), 'Target']);
    const { scroller, container } = viewport(topOf(before, 'Target') * scale, 1000);
    const keeper = createReadingAnchorKeeper(
      container,
      () => before,
      () => scale
    );
    keeper.note(true);
    scroller.scrollTop = 7;
    keeper.restore(after, scale);
    expect(scroller.scrollTop).toBe(7);
  });

  test('an own edit drops the anchor, and the next paint spends it', () => {
    const after = layoutOf([...many('Lead', 2), 'Target']);
    const start = topOf(before, 'Target') * scale;
    const { scroller, container } = viewport(start, 1000);
    const keeper = createReadingAnchorKeeper(
      container,
      () => before,
      () => scale
    );
    keeper.note(true);
    keeper.note(false);
    keeper.restore(after, scale);
    expect(scroller.scrollTop).toBe(start);
    keeper.note(true);
    keeper.restore(before, scale);
    keeper.restore(after, scale);
    expect(scroller.scrollTop).toBe(start);
  });

  test("a paint says whether it shows only a peer's changes, so it does not follow the caret", () => {
    const { container } = viewport(0, 1000);
    const keeper = createReadingAnchorKeeper(
      container,
      () => before,
      () => scale
    );
    // Also at the document start, where the reader has no anchor.
    keeper.note(true);
    keeper.note(true);
    expect(keeper.restore(before, scale)).toBe(true);
    // The next paint has no change.
    expect(keeper.restore(before, scale)).toBe(false);
    // An own edit in the same paint is followed as before.
    keeper.note(true);
    keeper.note(false);
    expect(keeper.restore(before, scale)).toBe(false);
    keeper.note(false);
    expect(keeper.restore(before, scale)).toBe(false);
  });

  test('a reader at the document start has no anchor, and a removed line keeps the clamp', () => {
    expect(captureReadingAnchor(viewport(0, 1000).container, before, scale)).toBeNull();
    const { scroller, container } = viewport(topOf(before, 'Target') * scale, 1000);
    const anchor = captureReadingAnchor(container, before, scale)!;
    expect(anchor.lines.length).toBeGreaterThan(1);
    const keeper = createReadingAnchorKeeper(
      container,
      () => before,
      () => scale
    );
    keeper.note(true);
    scroller.scrollHeight = 200;
    scroller.scrollTop = 140;
    keeper.restore(layoutOf(['Other']), scale);
    expect(scroller.scrollTop).toBe(140);
  });

  test('an anchor from before a scroll is replaced at the next peer change', () => {
    const after = layoutOf([...many('Lead', 2), 'Target', ...many('Tail', 2)]);
    const { scroller, container } = viewport(30, 1000);
    const keeper = createReadingAnchorKeeper(
      container,
      () => before,
      () => scale
    );
    // A peer change that no paint spent, then the reader scrolls to Target.
    keeper.note(true);
    const start = (topOf(before, 'Target') - 10) * scale;
    scroller.scrollTop = start;
    keeper.note(true);
    scroller.scrollHeight = 400;
    scroller.scrollTop = Math.min(start, 400 - 60);
    keeper.restore(after, scale);
    expect(scroller.scrollTop / scale).toBeCloseTo(topOf(after, 'Target') - 10, 5);
  });
});
