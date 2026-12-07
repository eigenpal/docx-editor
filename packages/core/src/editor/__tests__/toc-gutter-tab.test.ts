// The label tab of a table of contents (TOC field, ECMA-376 Part 1, 17.16.5.68, in a
// `w:docPartObj` content control, 17.5.2.13) beside the page when the table starts below
// other content: outside the sheet, level with the first line, on the side the text starts
// from (`w:bidi`, 17.3.1.6). With no room beside the page, the tab stays above the region.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { paragraphTextOf } from '@docx-editor.dev/core/store';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { createTocGutterTabs } from '../surface-toc-gutter-tab.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="${CT}.styles+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${TYPE}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${TYPE}/styles" Target="styles.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Normal" w:default="1">` +
        '<w:name w:val="Normal"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
        '<w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const h1 = (text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const TOC =
  '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>' +
  '<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>' +
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" \\h </w:instrText>' +
  '<w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Old entry</w:t></w:r></w:p>' +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  '</w:sdtContent></w:sdt>';
const RTL_TOC = TOC.replace('<w:sdtContent><w:p>', '<w:sdtContent><w:p><w:pPr><w:bidi/></w:pPr>');
const BEFORE = p('Text before the table that runs over more than one line of the page. '.repeat(3));

// Happy DOM lays nothing out, so the window geometry is set here: a scroll area from x 0 to
// `viewWidth`, and the surface, with its pages, starting at x `PAGE_LEFT`.
const PAGE_LEFT = 400;
let viewWidth = 1600;
const realRect = HTMLElement.prototype.getBoundingClientRect;

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

/** Lay out the scroll area from `left` with `width`, and the surface and its pages at x 400. */
function geometry(left: number, width: number): void {
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList.contains('docx-editor__scroll-container')) return rect(left, 0, width, 900);
    // The tab beside the page, in the window area left of the page.
    if (this.classList.contains('docx-toc-tab') && this.closest('.docx-toc-gutter-tab'))
      return rect(PAGE_LEFT - 160, 0, 150, 16);
    const surface = this.hasAttribute('data-test-surface');
    if (surface || this.classList.contains('docx-page'))
      return rect(
        PAGE_LEFT + (surface ? 0 : Number.parseFloat(this.style.left) || 0),
        surface ? 0 : Number.parseFloat(this.style.top) || 0,
        Number.parseFloat(this.style.width) || 0,
        Number.parseFloat(this.style.height) || 0
      );
    return realRect.call(this);
  };
}

beforeEach(() => {
  viewWidth = 1600;
  geometry(0, viewWidth);
});

const mounted: DocxEditorInstance[] = [];
afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = realRect;
  for (const editor of mounted.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

function mount(body: string) {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientWidth', { get: () => viewWidth });
  const container = document.createElement('div');
  container.setAttribute('data-test-surface', '');
  scroller.append(container);
  document.body.append(scroller);
  const editor = createDocxEditor({ container, document: docx(body) });
  mounted.push(editor);
  const surface = editor.surface!;
  const paragraph = (text: string) =>
    surface.session
      .paragraphIds()
      .find((id) => paragraphTextOf(surface.session.part(), id) === text);
  const caretIn = (text: string) => {
    const id = paragraph(text)!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 1 },
      head: { paragraphId: id, offset: 1 },
    });
  };
  const painted = () => container.querySelector<HTMLElement>('.docx-toc-tab')!;
  const beside = () => container.querySelector<HTMLElement>('.docx-toc-gutter-tab');
  const besideAll = () => [...container.querySelectorAll<HTMLElement>('.docx-toc-gutter-tab')];
  const sheet = () => container.querySelector<HTMLElement>('.docx-page')!;
  /** The middle of the table's first line, in sheet pixels, from the layout. */
  const lineMiddle = () => {
    const page = surface.layout().pages[0]!;
    const scale = Number.parseFloat(sheet().style.width) / page.box.width;
    const fragment = page.fragments.find(
      (candidate) =>
        candidate.kind === 'paragraph' && candidate.paragraphId === paragraph('Old entry')
    )!;
    const line = fragment.kind === 'paragraph' ? fragment.lines[0]! : null;
    return (page.contentBox.y - page.box.y + line!.box.y + line!.box.height / 2) * scale;
  };
  return {
    editor,
    surface,
    container,
    paragraph,
    caretIn,
    painted,
    beside,
    besideAll,
    sheet,
    lineMiddle,
  };
}

const px = (value: string) => Number.parseFloat(value);
/** The zoom write the host's zoom control makes; internal to the surface. */
const zoom = (surface: unknown, scale: number) =>
  (surface as { setScale(next: number): boolean }).setScale(scale);

test('below other text, the tab shows outside the page, level with the first line', () => {
  const { caretIn, painted, beside, sheet, lineMiddle } = mount(BEFORE + TOC + p('After'));
  caretIn('Old entry');
  const tab = beside()!;
  expect(tab).not.toBeNull();
  expect(tab.dataset.side).toBe('left');
  // Its right edge is the page's left edge: all of it is in the window area beside the page.
  expect(px(tab.style.right)).toBeCloseTo(
    px(sheet().style.width) - px(sheet().style.left || '0'),
    3
  );
  expect(px(tab.style.top)).toBeCloseTo(px(sheet().style.top || '0') + lineMiddle() - 8, 3);
  expect(tab.querySelector('.docx-toc-tab__name')).not.toBeNull();
  expect(tab.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!.title).toBe(
    'Refresh table of contents'
  );
  // The tab in the page, above the region, does not show.
  expect(painted().style.display).toBe('none');
});

test('the tab beside the page shows only while the caret is in the table', () => {
  const { caretIn, beside, painted } = mount(BEFORE + TOC + p('After'));
  caretIn('After');
  expect(beside()).toBeNull();
  caretIn('Old entry');
  expect(beside()).not.toBeNull();
  caretIn('After');
  expect(beside()).toBeNull();
  expect(painted().style.display).toBe('');
});

test('at the top of the text column the tab stays above the region', () => {
  const { container, caretIn, painted, beside } = mount(TOC + p('After'));
  caretIn('Old entry');
  expect(beside()).toBeNull();
  const tab = painted();
  const region = container.querySelector<HTMLElement>('.docx-content-control-boundary')!;
  expect(tab.dataset.tocOutside).toBeUndefined();
  expect(tab.style.display).toBe('');
  expect(tab.style.left).toBe(region.style.left);
  expect(px(tab.style.top)).toBeCloseTo(px(region.style.top) - 16, 3);
});

test('in a right-to-left paragraph the tab shows beside the right edge of the page', () => {
  const { container, caretIn, beside, sheet } = mount(BEFORE + RTL_TOC + p('After'));
  caretIn('Old entry');
  const tab = beside()!;
  expect(tab.dataset.side).toBe('right');
  const surfaceLeft = container.getBoundingClientRect().left;
  expect(px(tab.style.left)).toBeCloseTo(
    PAGE_LEFT + px(sheet().style.left || '0') + px(sheet().style.width) - surfaceLeft,
    3
  );
});

test('the tab follows the zoom', () => {
  const { surface, caretIn, beside, sheet, lineMiddle } = mount(BEFORE + TOC + p('After'));
  caretIn('Old entry');
  const before = px(beside()!.style.top);
  zoom(surface, 2 / 3);
  const after = px(beside()!.style.top);
  expect(after).not.toBeCloseTo(before, 1);
  expect(after).toBeCloseTo(px(sheet().style.top || '0') + lineMiddle() - 8, 3);
});

test('with no room beside the page the tab stays above the region', () => {
  const { surface, caretIn, beside, painted } = mount(BEFORE + TOC + p('After'));
  caretIn('Old entry');
  expect(beside()).not.toBeNull();
  // A window as narrow as the page: its left edge 10 pixels before the page.
  geometry(PAGE_LEFT - 10, 900);
  zoom(surface, 1);
  expect(beside()).toBeNull();
  expect(painted().style.display).toBe('');
});

test('a press on Refresh beside the page refreshes the table and keeps the caret', () => {
  const { caretIn, beside, paragraph, surface } = mount(
    BEFORE + TOC + h1('New entry heading') + p('After')
  );
  caretIn('Old entry');
  const button = beside()!.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!;
  const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
  button.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  expect(paragraph('Old entry')).toBeUndefined();
  // The caret stays in the new rows, so the tab and its button stay beside the page.
  const head = surface.state().selection.head.paragraphId;
  expect(paragraph('New entry heading')).not.toBe(head);
  expect(paragraph('After')).not.toBe(head);
  expect(button.isConnected).toBe(true);
  const mouse = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  button.dispatchEvent(mouse);
  expect(mouse.defaultPrevented).toBe(true);
});

test('a refresh that leaves the table empty removes the tab, and the press keeps the caret', () => {
  const { caretIn, beside, container } = mount(BEFORE + TOC + p('After'));
  caretIn('Old entry');
  const button = beside()!.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!;
  const layer = container.querySelector<HTMLElement>('.docx-toc-gutter-layer')!;
  button.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
  );
  // An empty table takes no caret, so the caret goes beside it and the tab goes away. The
  // mouse press that follows reaches the layer, the nearest part still in the document.
  expect(beside()).toBeNull();
  const mouse = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  layer.dispatchEvent(mouse);
  expect(mouse.defaultPrevented).toBe(true);
});

/** The field with nothing between its separator and its end: a table with no entries yet. */
const EMPTY_TOC =
  '<w:p><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve">TOC \\o "1-1" \\h \\z \\u</w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';

const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 50));

test('a right, middle, or Control press on Refresh beside the page does not refresh', () => {
  const { caretIn, beside, paragraph } = mount(BEFORE + TOC + p('After'));
  caretIn('Old entry');
  const button = beside()!.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!;
  for (const init of [{ button: 2 }, { button: 1 }, { button: 0, ctrlKey: true }]) {
    const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, ...init });
    button.dispatchEvent(down);
    // The press keeps the caret, and the table keeps its entries.
    expect(down.defaultPrevented).toBe(true);
    expect(paragraph('Old entry')).toBeDefined();
  }
});

test('host chrome over the place beside the page brings back the tab above the region', async () => {
  const { caretIn, beside, painted } = mount(BEFORE + TOC + p('After'));
  const panel = document.createElement('aside');
  document.body.append(panel);
  const realHit = document.elementFromPoint;
  document.elementFromPoint = () => panel;
  try {
    caretIn('Old entry');
    expect(beside()).toBeNull();
    expect(painted().style.display).toBe('');
  } finally {
    document.elementFromPoint = realHit;
  }
  // The panel closes with no paint; the pointer that closed it moves, and the tab comes back.
  document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
  await nextFrame();
  expect(beside()).not.toBeNull();
  expect(painted().style.display).toBe('none');
});

test('a viewport that grows without a paint gets the tab beside the page', async () => {
  const { caretIn, beside, painted } = mount(BEFORE + TOC + p('After'));
  geometry(PAGE_LEFT - 10, 900);
  caretIn('Old entry');
  expect(beside()).toBeNull();
  geometry(0, 1600);
  window.dispatchEvent(new Event('resize'));
  await nextFrame();
  expect(beside()).not.toBeNull();
  expect(painted().style.display).toBe('none');
});

test('on an empty table the pointer goes from the page onto the tab beside it', () => {
  const { container, beside } = mount(BEFORE + EMPTY_TOC + p('After'));
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  const placeholder = pages.querySelector<HTMLElement>('[data-docx-toc-empty]')!;
  placeholder.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
  const tab = beside()!;
  expect(tab).not.toBeNull();
  // Leaving the pages for the tab keeps the hover, and the tab.
  pages.dispatchEvent(new PointerEvent('pointerleave', { relatedTarget: tab }));
  expect(beside()).toBe(tab);
  // Leaving the tab for somewhere else ends it.
  tab.dispatchEvent(
    new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body })
  );
  expect(beside()).toBeNull();
});

test('two tables on one page each get their own tab beside the page', () => {
  const { container, caretIn, besideAll } = mount(
    BEFORE + TOC + p('Between the tables') + EMPTY_TOC + p('After')
  );
  caretIn('Old entry');
  const placeholder = container.querySelector<HTMLElement>('[data-docx-toc-empty]')!;
  placeholder.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
  const tabs = besideAll();
  expect(tabs).toHaveLength(2);
  expect(tabs[0]!.dataset.docxContentControl).not.toBe(tabs[1]!.dataset.docxContentControl);
  expect(px(tabs[0]!.style.top)).not.toBeCloseTo(px(tabs[1]!.style.top), 0);
});

test('destroying the editor removes the sheet of tabs beside the page', () => {
  const { editor, container, caretIn, beside } = mount(BEFORE + TOC + p('After'));
  caretIn('Old entry');
  expect(beside()).not.toBeNull();
  mounted.splice(mounted.indexOf(editor), 1);
  editor.destroy();
  expect(container.querySelector('.docx-toc-gutter-layer')).toBeNull();
});

/** A page as paint leaves it: a sheet with the chrome of one table and its marked tab. */
function paintedPage(pagesLayer: HTMLElement): HTMLElement {
  const page = document.createElement('div');
  page.className = 'docx-page';
  page.dataset.pageIndex = '0';
  Object.assign(page.style, { width: '816px', height: '1056px' });
  const chrome = document.createElement('div');
  chrome.className = 'docx-content-control-chrome';
  chrome.setAttribute('data-docx-toc', '');
  chrome.setAttribute('data-docx-content-control', 'toc-1');
  chrome.setAttribute('data-active', '');
  const tab = document.createElement('div');
  tab.className = 'docx-toc-tab';
  tab.dataset.tocOutside = 'left';
  tab.dataset.tocLineMiddle = '200';
  const refresh = document.createElement('button');
  refresh.className = 'docx-toc-tab__refresh';
  tab.append(refresh);
  chrome.append(tab);
  page.append(chrome);
  pagesLayer.append(page);
  return page;
}

function bareTabs() {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const container = document.createElement('div');
  container.setAttribute('data-test-surface', '');
  Object.assign(container.style, { width: '816px', height: '1056px' });
  const pagesLayer = document.createElement('div');
  container.append(pagesLayer);
  scroller.append(container);
  document.body.append(scroller);
  let left = 0;
  const tabs = createTocGutterTabs({
    pagesLayer,
    container,
    listeners: { onDocument: () => () => {}, onWindow: () => () => {}, onFonts: () => () => {} },
    scroller: () => scroller,
    onLeave: () => {
      left++;
    },
  });
  container.append(tabs.layer);
  return { tabs, pagesLayer, container, left: () => left };
}

test('a page the viewport no longer holds takes its tab beside the page away', () => {
  const { tabs, pagesLayer } = bareTabs();
  const page = paintedPage(pagesLayer);
  tabs.update();
  expect(tabs.tabFor('toc-1')).not.toBeNull();
  // Virtualization removes the page, and its painted tab with it.
  page.remove();
  tabs.update();
  expect(tabs.tabFor('toc-1')).toBeNull();
  expect(tabs.layer.childElementCount).toBe(0);
});

test('destroy removes the sheet and stops its listeners', () => {
  const { tabs, pagesLayer, container, left } = bareTabs();
  paintedPage(pagesLayer);
  tabs.update();
  const copy = tabs.tabFor('toc-1')!;
  tabs.destroy();
  expect(container.contains(tabs.layer)).toBe(false);
  const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
  copy.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(false);
  copy.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
  expect(left()).toBe(0);
});

test('after a move out of a closed window, a press beside the page still refreshes', () => {
  // The surface starts in a second window, `attach()` moves it here, and that window closes.
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const away = frame.contentWindow!.document;
  const scroller = away.createElement('div');
  const container = away.createElement('div');
  const pagesLayer = away.createElement('div');
  container.append(pagesLayer);
  scroller.append(container);
  away.body.append(scroller);
  const tabs = createTocGutterTabs({
    pagesLayer,
    container,
    listeners: { onDocument: () => () => {}, onWindow: () => () => {}, onFonts: () => () => {} },
    scroller: () => scroller,
    onLeave: () => {},
  });
  container.append(tabs.layer);
  document.body.append(document.adoptNode(scroller));
  frame.remove();
  geometry(0, viewWidth);
  Object.defineProperty(scroller, 'clientWidth', { get: () => viewWidth });
  scroller.className = 'docx-editor__scroll-container';
  container.setAttribute('data-test-surface', '');
  Object.assign(container.style, { width: '816px', height: '1056px' });
  const page = paintedPage(pagesLayer);
  tabs.update();
  let presses = 0;
  page.querySelector('.docx-toc-tab__refresh')!.addEventListener('pointerdown', () => presses++);
  tabs
    .tabFor('toc-1')!
    .querySelector('.docx-toc-tab__refresh')!
    .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  expect(presses).toBe(1);
  tabs.destroy();
});

test('a Command press on Refresh beside the page refreshes, as on the painted button', () => {
  const { tabs, pagesLayer } = bareTabs();
  const page = paintedPage(pagesLayer);
  tabs.update();
  let presses = 0;
  page.querySelector('.docx-toc-tab__refresh')!.addEventListener('pointerdown', () => presses++);
  tabs
    .tabFor('toc-1')!
    .querySelector('.docx-toc-tab__refresh')!
    .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, metaKey: true }));
  expect(presses).toBe(1);
});
