// Secondary presses over the painted pages: a right-click, and a Control-click on Apple
// platforms. Inside the selection the press keeps it, so Cut and Copy act on it; outside,
// the caret moves to the press, so the context menu acts on the text under the pointer.
// A press on a generated TOC row (TOC field; ECMA-376 Part 1, 17.16.5.68) moves the caret into
// the row, as on other text, so the menu acts on that table of contents.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { mount, move, offsets, paragraph, press, release } from './surface-pointer-harness.ts';

const run = (text: string) => `<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>${text}</w:t></w:r>`;
const BEGIN =
  '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>TOC \\o "1-1" \\h</w:instrText><w:fldChar w:fldCharType="separate"/></w:r>';
const END = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
// Two cached rows and a closing line that holds only the end mark. Lines are 14pt apart.
const TOC = `<w:p>${BEGIN}${run('Entry one')}</w:p><w:p>${run('Entry two')}</w:p><w:p>${END}</w:p>`;

describe('a secondary press', () => {
  test('a right-click inside a range keeps the range and its native behaviour', () => {
    const mounted = mount(paragraph('hello world'));
    mounted.surface.setSelection({
      anchor: { ...mounted.surface.state().selection.anchor, offset: 0 },
      head: { ...mounted.surface.state().selection.anchor, offset: 11 },
    });
    const event = press(mounted, 30, 5, { button: 2 });
    expect(event.defaultPrevented).toBe(false);
    expect(offsets(mounted.surface)).toEqual([0, 11]);
    mounted.surface.destroy();
  });

  test('a right-click outside the selection moves the caret there without preventing the menu', () => {
    const mounted = mount(paragraph('hello world'));
    press(mounted, -40, 5);
    release(-40, 5);
    expect(offsets(mounted.surface)).toEqual([0, 0]);
    // Inside the content box, right of the last glyph: the end of the line.
    const event = press(mounted, 300, 5, { button: 2 });
    expect(event.defaultPrevented).toBe(false);
    expect(offsets(mounted.surface)).toEqual([11, 11]);
    mounted.surface.destroy();
  });

  describe('a Control-click', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis.navigator, 'platform');
    const withPlatform = (platform: string, run: () => void): void => {
      Object.defineProperty(globalThis.navigator, 'platform', {
        configurable: true,
        value: platform,
      });
      try {
        run();
      } finally {
        if (original) Object.defineProperty(globalThis.navigator, 'platform', original);
        else delete (globalThis.navigator as { platform?: string }).platform;
      }
    };

    test('on Apple platforms keeps a range it lands in, and prevents the native press', () => {
      withPlatform('MacIntel', () => {
        const mounted = mount(paragraph('hello world'));
        mounted.surface.setSelection({
          anchor: { ...mounted.surface.state().selection.anchor, offset: 0 },
          head: { ...mounted.surface.state().selection.anchor, offset: 11 },
        });
        const event = press(mounted, 30, 5, { ctrlKey: true });
        expect(event.defaultPrevented).toBe(true);
        expect(offsets(mounted.surface)).toEqual([0, 11]);
        mounted.surface.destroy();
      });
    });

    test('on Apple platforms moves the caret when it lands outside the selection', () => {
      withPlatform('MacIntel', () => {
        const mounted = mount(paragraph('hello world'));
        press(mounted, -40, 5);
        release(-40, 5);
        const event = press(mounted, 300, 5, { ctrlKey: true });
        expect(event.defaultPrevented).toBe(true);
        expect(offsets(mounted.surface)).toEqual([11, 11]);
        mounted.surface.destroy();
      });
    });

    test('on Apple platforms moves the caret into a TOC row it lands on', () => {
      withPlatform('MacIntel', () => {
        const mounted = mount(paragraph('Before') + TOC + paragraph('After text'));
        const ids = mounted.surface.session.paragraphIds();
        const caret = { paragraphId: ids[4]!, offset: 3 };
        mounted.surface.setSelection({ anchor: caret, head: caret });
        press(mounted, 300, 20, { ctrlKey: true });
        expect(mounted.surface.state().selection.head).toEqual({ paragraphId: ids[1]!, offset: 9 });
        mounted.surface.destroy();
      });
    });

    test('elsewhere is an ordinary press', () => {
      withPlatform('Win32', () => {
        const mounted = mount(paragraph('hello world'));
        mounted.surface.setSelection({
          anchor: { ...mounted.surface.state().selection.anchor, offset: 0 },
          head: { ...mounted.surface.state().selection.anchor, offset: 11 },
        });
        press(mounted, 300, 5, { ctrlKey: true });
        release(300, 5);
        expect(offsets(mounted.surface)).toEqual([11, 11]);
        mounted.surface.destroy();
      });
    });
  });

  test('a middle-button press keeps the current selection', () => {
    const mounted = mount(paragraph('hello world'));
    press(mounted, -40, 5);
    release(-40, 5);
    const event = press(mounted, 500, 5, { button: 1 });
    expect(event.defaultPrevented).toBe(false);
    expect(offsets(mounted.surface)).toEqual([0, 0]);
    mounted.surface.destroy();
  });

  describe('on a table of contents row', () => {
    const caretAt = (mounted: ReturnType<typeof mount>, index: number, offset: number) => {
      const position = { paragraphId: mounted.surface.session.paragraphIds()[index]!, offset };
      mounted.surface.setSelection({ anchor: position, head: position });
    };
    const head = (mounted: ReturnType<typeof mount>) => {
      const { anchor, head: at } = mounted.surface.state().selection;
      const ids = mounted.surface.session.paragraphIds();
      return [
        ids.indexOf(anchor.paragraphId),
        anchor.offset,
        ids.indexOf(at.paragraphId),
        at.offset,
      ];
    };

    test('moves a caret out of view into the clicked row, at the pointer', () => {
      const mounted = mount(paragraph('Before') + TOC + paragraph('After text'));
      // Right of the last glyph of each row: the end of that row. Lines are 14pt apart.
      for (const [y, row] of [
        [20, 1],
        [34, 2],
      ] as const) {
        caretAt(mounted, 4, 3);
        const event = press(mounted, 300, y, { button: 2 });
        expect(event.defaultPrevented).toBe(false);
        expect(head(mounted)).toEqual([row, 9, row, 9]);
      }
      mounted.surface.destroy();
    });

    test('keeps the clicked TOC as the menu target', () => {
      const mounted = mount(paragraph('Before') + TOC + paragraph('After text'));
      caretAt(mounted, 4, 3);
      press(mounted, 300, 20, { button: 2 });
      const row = [...mounted.container.querySelectorAll<HTMLElement>('[data-paragraph-id]')].find(
        (element) => element.textContent?.includes('Entry one')
      )!;
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      expect(mounted.surface.state().contextTocId).not.toBeNull();
      expect(head(mounted)).toEqual([1, 9, 1, 9]);
      mounted.surface.destroy();
    });

    test('moves the caret into the row on the clicked page of a TOC that spans pages', () => {
      const broken = `<w:p>${run('Before')}<w:r><w:br w:type="page"/></w:r></w:p>`;
      const rows = Array.from({ length: 120 }, (_, i) =>
        i === 0 ? `<w:p>${BEGIN}${run('Entry 0')}</w:p>` : `<w:p>${run(`Entry ${i}`)}</w:p>`
      ).join('');
      const mounted = mount(broken + rows + `<w:p>${END}</w:p>` + paragraph('After text'));
      const pages = mounted.surface.publishedLayout().pages;
      expect(pages.length).toBeGreaterThanOrEqual(4);
      caretAt(mounted, 122, 3);
      press(mounted, 300, pages[2]!.contentBox.y - pages[0]!.contentBox.y + 6, { button: 2 });
      const [, , index] = head(mounted);
      const ids = mounted.surface.session.paragraphIds();
      const onPage = mounted.surface
        .publishedLayout()
        .pages[2]!.fragments.some(
          (fragment) => fragment.kind === 'paragraph' && fragment.paragraphId === ids[index!]
        );
      expect(index).toBeGreaterThan(0);
      expect(index).toBeLessThan(121);
      expect(onPage).toBe(true);
      mounted.surface.destroy();
    });

    test('keeps a range that covers the TOC', () => {
      const mounted = mount(paragraph('Before') + TOC + paragraph('After text'));
      const ids = mounted.surface.session.paragraphIds();
      mounted.surface.setSelection({
        anchor: { paragraphId: ids[0]!, offset: 0 },
        head: { paragraphId: ids[4]!, offset: 10 },
      });
      press(mounted, 20, 20, { button: 2 });
      expect(head(mounted)).toEqual([0, 0, 4, 10]);
      mounted.surface.destroy();
    });
  });

  test('a primary press on a TOC row places the caret there, and a drag extends into the rows', () => {
    const mounted = mount(paragraph('Before') + TOC + paragraph('After text'));
    const ids = mounted.surface.session.paragraphIds();
    press(mounted, 300, 20);
    release(300, 20);
    expect(mounted.surface.state().selection.head).toEqual({ paragraphId: ids[1]!, offset: 9 });
    press(mounted, -40, 5);
    move(300, 34);
    release(300, 34);
    expect(mounted.surface.state().selection).toEqual({
      anchor: { paragraphId: ids[0]!, offset: 0 },
      head: { paragraphId: ids[2]!, offset: 9 },
    });
    mounted.surface.destroy();
  });
});
