// Secondary presses over the painted pages: a right-click, and a Control-click on Apple
// platforms. Inside the selection the press keeps it, so Cut and Copy act on it; outside,
// the caret moves to the press, so the context menu acts on the text under the pointer.
// Generated TOC rows (TOC field; ECMA-376 Part 1, 17.16.5.68) take no caret, so a press on
// one moves the caret to the nearest editable position beside the TOC.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { mount, offsets, paragraph, press, release } from './surface-pointer-harness.ts';
import { tocEditableNear } from '../surface-toc-navigation.ts';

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

    test('on Apple platforms moves the caret beside a TOC it lands on', () => {
      withPlatform('MacIntel', () => {
        const mounted = mount(paragraph('Before') + TOC + paragraph('After text'));
        const ids = mounted.surface.session.paragraphIds();
        const caret = { paragraphId: ids[4]!, offset: 3 };
        mounted.surface.setSelection({ anchor: caret, head: caret });
        press(mounted, 20, 20, { ctrlKey: true });
        expect(mounted.surface.state().selection.head).toEqual({ paragraphId: ids[0]!, offset: 6 });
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

    test('moves a caret out of view to the end of the text before the TOC', () => {
      const mounted = mount(paragraph('Before') + TOC + paragraph('After text'));
      caretAt(mounted, 4, 3);
      for (const y of [20, 34]) {
        caretAt(mounted, 4, 3);
        const event = press(mounted, 20, y, { button: 2 });
        expect(event.defaultPrevented).toBe(false);
        expect(head(mounted)).toEqual([0, 6, 0, 6]);
      }
      mounted.surface.destroy();
    });

    test('keeps the clicked TOC as the menu target after the caret moves beside it', () => {
      const mounted = mount(paragraph('Before') + TOC + paragraph('After text'));
      caretAt(mounted, 4, 3);
      press(mounted, 20, 20, { button: 2 });
      const row = [...mounted.container.querySelectorAll<HTMLElement>('[data-paragraph-id]')].find(
        (element) => element.textContent?.includes('Entry one')
      )!;
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      expect(mounted.surface.state().contextTocId).not.toBeNull();
      expect(head(mounted)).toEqual([0, 6, 0, 6]);
      mounted.surface.destroy();
    });

    test('moves the caret to the closing line when the TOC starts the document', () => {
      const mounted = mount(TOC + paragraph('After text'));
      caretAt(mounted, 3, 4);
      press(mounted, 20, 6, { button: 2 });
      expect(head(mounted)).toEqual([2, 0, 2, 0]);
      mounted.surface.destroy();
    });

    test('moves the caret after the TOC when the text before it is on another page', () => {
      // The page break puts the TOC at the top of page 2; the text before it is on page 1.
      const broken = `<w:p>${run('Before')}<w:r><w:br w:type="page"/></w:r></w:p>`;
      const mounted = mount(broken + TOC + paragraph('After text'));
      const pages = mounted.surface.publishedLayout().pages;
      expect(pages.length).toBeGreaterThan(1);
      caretAt(mounted, 4, 3);
      press(mounted, 20, pages[1]!.contentBox.y - pages[0]!.contentBox.y + 6, { button: 2 });
      expect(head(mounted)).toEqual([3, 0, 3, 0]);
      mounted.surface.destroy();
    });

    test('moves the caret to the nearer side when the TOC runs over several pages', () => {
      // The TOC starts page 2 after a break and ends on page 4. A row on page 3 is two pages
      // from the text before the TOC and one page from its closing line.
      const broken = `<w:p>${run('Before')}<w:r><w:br w:type="page"/></w:r></w:p>`;
      const rows = Array.from({ length: 120 }, (_, i) =>
        i === 0 ? `<w:p>${BEGIN}${run('Entry 0')}</w:p>` : `<w:p>${run(`Entry ${i}`)}</w:p>`
      ).join('');
      const mounted = mount(broken + rows + `<w:p>${END}</w:p>` + paragraph('After text'));
      const pages = mounted.surface.publishedLayout().pages;
      expect(pages.length).toBeGreaterThanOrEqual(4);
      caretAt(mounted, 122, 3);
      press(mounted, 20, pages[2]!.contentBox.y - pages[0]!.contentBox.y + 20, { button: 2 });
      expect(head(mounted)).toEqual([121, 0, 121, 0]);
      mounted.surface.destroy();
    });

    test('breaks a tie between two pages toward the side nearer the pointer', () => {
      // The TOC fills page 2 and ends on page 3. A row on page 2 is one page from each side.
      const broken = `<w:p>${run('Before')}<w:r><w:br w:type="page"/></w:r></w:p>`;
      const rows = Array.from({ length: 60 }, (_, i) =>
        i === 0 ? `<w:p>${BEGIN}${run('Entry 0')}</w:p>` : `<w:p>${run(`Entry ${i}`)}</w:p>`
      ).join('');
      const mounted = mount(broken + rows + `<w:p>${END}</w:p>` + paragraph('After text'));
      const pages = mounted.surface.publishedLayout().pages;
      expect(pages).toHaveLength(3);
      const pageTop = pages[1]!.contentBox.y - pages[0]!.contentBox.y;
      // Near the top of page 2: the end of the paragraph before the TOC (after its page break,
      // offset 7) is nearer.
      caretAt(mounted, 62, 3);
      press(mounted, 20, pageTop + 6, { button: 2 });
      expect(head(mounted)).toEqual([0, 7, 0, 7]);
      // Near the bottom of page 2: the closing line is nearer.
      caretAt(mounted, 62, 3);
      press(mounted, 20, pageTop + pages[1]!.contentBox.height - 8, { button: 2 });
      expect(head(mounted)).toEqual([61, 0, 61, 0]);
      mounted.surface.destroy();
    });

    test('takes the placed side, and the side before when neither is placed', () => {
      // Text before the begin mark and after the end mark: both sides need no caret step.
      const mounted = mount(
        `<w:p>${run('Intro')}${BEGIN}${run('Entry one')}</w:p>` +
          `<w:p>${run('Entry two')}${END}${run('Tail')}</w:p>`
      );
      const part = mounted.surface.session.part();
      const [first, second] = mounted.surface.session.paragraphIds();
      const before = { paragraphId: first!, offset: 5 };
      const after = { paragraphId: second!, offset: 9 };
      const near = (distance: (side: { paragraphId: string }) => number) =>
        tocEditableNear(part, { paragraphId: second!, offset: 3 }, () => null, distance);
      expect(near(() => Infinity)).toEqual(before);
      expect(near((side) => (side.paragraphId === first ? Infinity : 0))).toEqual(after);
      expect(near((side) => (side.paragraphId === first ? 0 : Infinity))).toEqual(before);
      mounted.surface.destroy();
    });

    test('moves the caret to the text before the field begin in the same paragraph', () => {
      const first = `<w:p>${run('Intro')}${BEGIN}${run('Entry one')}</w:p>`;
      const mounted = mount(first + `<w:p>${END}</w:p>` + paragraph('After text'));
      caretAt(mounted, 2, 3);
      press(mounted, 120, 6, { button: 2 });
      expect(head(mounted)).toEqual([0, 5, 0, 5]);
      mounted.surface.destroy();
    });

    test('crosses an adjacent TOC to the closing line of the one before it', () => {
      const mounted = mount(paragraph('Before') + TOC + TOC + paragraph('After text'));
      caretAt(mounted, 7, 3);
      // The middle of the second TOC's first row (56pt to 70pt): Before, the first TOC's two
      // rows and its editable closing line take the four 14pt lines above it.
      press(mounted, 20, 63, { button: 2 });
      expect(head(mounted)).toEqual([3, 0, 3, 0]);
      mounted.surface.destroy();
    });

    test('moves the caret to the end of the last cell of a table before the TOC', () => {
      const table =
        '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
        `<w:tr><w:tc>${paragraph('Cell')}</w:tc></w:tr></w:tbl>`;
      const mounted = mount(table + TOC + paragraph('After text'));
      caretAt(mounted, 4, 3);
      const row = [...mounted.container.querySelectorAll<HTMLElement>('[data-paragraph-id]')].find(
        (element) => element.textContent?.includes('Entry one')
      )!;
      const ids = mounted.surface.session.paragraphIds();
      const rowIndex = ids.indexOf(row.dataset.paragraphId!);
      expect(rowIndex).toBe(1);
      press(mounted, 20, 26, { button: 2 });
      expect(head(mounted)).toEqual([0, 4, 0, 4]);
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
});
