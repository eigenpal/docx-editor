import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { findNode, revisionItemsOf } from '@docx-editor.dev/core/store';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { headingTextOf } from '../../store/package/heading-text.ts';
import { createDocumentSearch } from '../document-search.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { guideParagraph, phoneticGuide } from '../../layout/__tests__/ruby-fixture.ts';
import { docx } from './paginated-surface-fixtures.ts';

const clean: Array<() => void> = [];
afterEach(() => {
  for (const dispose of clean.splice(0)) dispose();
});

function open(source: string | ArrayBuffer = guideParagraph()) {
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({
    container,
    fonts: [],
    document: typeof source === 'string' ? docx(source) : source,
  });
  clean.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  return {
    container,
    editor,
    surface,
    select(start: number, end = start) {
      surface.setSelection({
        anchor: { paragraphId, offset: start },
        head: { paragraphId, offset: end },
      });
    },
    press(key: string) {
      pages.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      return surface.state().selection.head.offset;
    },
    xml: async () =>
      strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!),
  };
}

test('show both levels and cross the entire guide with one arrow key', () => {
  const { container, surface, select, press } = open();
  const element = container.querySelector<HTMLElement>('ruby[data-docx-ruby]')!;
  expect(element.dataset.start).toBe('2');
  expect(element.dataset.end).toBe('3');
  expect(element.querySelector('[data-ruby-role="base"]')?.textContent).toBe('willow');
  expect(element.querySelector('rt')?.textContent).toBe('WIL-oh');
  expect(element.querySelector('rt span')?.getAttribute('lang')).toBe('en-US');
  expect(element.querySelector('[data-start]')).toBeNull();
  expect(surface.session.bodyText()).toBe('ab\ufffccd');
  select(2);
  expect(press('ArrowRight')).toBe(3);
  expect(press('ArrowLeft')).toBe(2);
  select(2, 3);
  expect(surface.selectedText()).toBe('willow');
  select(3, 5);
  expect(surface.selectedText()).toBe('cd');
});

test.each(['Backspace', 'Delete'])(
  '%s removes both levels and undo restores their XML',
  async (key) => {
    const { xml, select, press, surface } = open();
    const old = await xml();
    select(key === 'Backspace' ? 3 : 2);
    expect(press(key)).toBe(2);
    expect(surface.session.bodyText()).toBe('abcd');
    expect(await xml()).not.toContain('w:ruby');
    surface.undo();
    expect(await xml()).toBe(old);
    surface.redo();
    expect(surface.session.bodyText()).toBe('abcd');
    surface.undo();
    expect((await xml()).match(/<w:ruby>/g)).toHaveLength(1);
  }
);

test('edit on each side and format the guide without splitting its inner runs', async () => {
  const { select, editor, xml } = open();
  select(3);
  expect(editor.exec({ type: 'insertText', text: 'Y' }).ok).toBe(true);
  select(2);
  expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
  select(3, 4);
  expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  const bytes = await editor.save();
  const reopened = open(bytes);
  const content = await xml();
  expect(content.match(/<w:ruby>/g)).toHaveLength(1);
  expect(content).toContain('<w:t>WIL-oh</w:t>');
  expect(content).toContain('<w:t>willow</w:t>');
  reopened.surface.selectAll();
  expect(reopened.surface.selectedText()).toBe('abXwillowYcd');
  expect(reopened.container.querySelector('[data-ruby-role="base"]')?.textContent).toBe('willow');
});

test('copy plain base text safely and restore the guide on a rich paste', async () => {
  const guide = phoneticGuide({ base: '<w:r><w:t>&lt;img/&gt; &amp; oak</w:t></w:r>' });
  const { surface, container, select } = open(guideParagraph(guide));
  select(2, 3);
  const { text, html } = surface.copyFlavours();
  expect(text).toBe('<img/> & oak');
  expect(html).toContain('&lt;img');
  expect(html).not.toContain('<img');
  expect(html).not.toContain('WIL-oh');
  expect(container.querySelector('ruby img')).toBeNull();
  const other = open('<w:p><w:r><w:t>xy</w:t></w:r></w:p>');
  other.select(1);
  expect(other.surface.pasteRich(text, html)).toBe(true);
  const saved = await other.xml();
  expect(saved).toContain('<w:ruby>');
  expect(saved).toContain('<w:rt>');
  expect(other.surface.session.bodyText()).toBe('x\ufffcy');
  other.surface.selectAll();
  expect(other.surface.selectedText()).toBe('x<img/> & oaky');
});

test('rotate a Latin guide on the right without turning its base', () => {
  const { container } = open(guideParagraph(phoneticGuide({ alignment: 'rightVertical' })));
  expect(container.querySelector<HTMLElement>('rt span')?.style.transform).toContain(
    'rotate(90deg)'
  );
  expect(
    container.querySelector<HTMLElement>('[data-ruby-role="base"]')?.style.transform
  ).not.toContain('rotate');
});

test('omitted hidden text stays out of screen content and copied text', () => {
  const guide = phoneticGuide({
    base: '<w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r><w:r><w:t>oak</w:t></w:r>',
    guide: '<w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r>',
  });
  const { surface, container } = open(guideParagraph(guide));
  surface.selectAll();
  expect(container.querySelector('ruby')?.textContent).toBe('oak');
  expect(surface.selectedText()).toBe('aboakcd');
  expect(surface.copyFlavours().html).not.toContain('hidden');
});

test('find and replace select only the complete base and preserve adjacent words', async () => {
  const { editor, surface, xml } = open();
  const search = createDocumentSearch(editor);
  expect(search.find('wil')).toHaveLength(0);
  expect(search.find('lowc')).toHaveLength(0);
  expect(search.find('WIL-oh')).toHaveLength(0);
  expect(search.find('abcd')).toHaveLength(0);
  expect(search.find('willow', { selectFirst: true, highlight: 'all' })).toHaveLength(1);
  expect(surface.selectedText()).toBe('willow');
  expect(search.replace('oak').ok).toBe(true);
  expect(surface.session.bodyText()).toBe('aboakcd');
  expect(await xml()).not.toContain('w:ruby');
  surface.undo();
  expect(await xml()).toContain('w:ruby');
  search.clear();
});

test('a clipboard symbol font does not carry over to a following guide', () => {
  const symbol = '<w:sym w:font="Test Glyphs" w:char="F07F"/>';
  const { surface } = open(guideParagraph(symbol + phoneticGuide()));
  surface.selectAll();
  const html = surface.copyFlavours().html!;
  expect(html).toContain('willowcd');
  expect(html).not.toMatch(/Test Glyphs[^>]*>[^<]*willow/);
});

test('a guide with no visible base does not join a match across its model position', () => {
  const { editor, surface, container } = open(
    guideParagraph(
      phoneticGuide({ base: '<w:r><w:rPr><w:vanish/></w:rPr><w:t>private</w:t></w:r>' })
    )
  );
  const search = createDocumentSearch(editor);
  expect(container.querySelector('ruby')).toBeNull();
  expect(search.find('abcd')).toHaveLength(0);
  expect(search.find('private')).toHaveLength(0);
  expect(search.find('cd', { selectFirst: true })).toHaveLength(1);
  expect(surface.selectedText()).toBe('cd');
  search.clear();
});

test('a tracked deletion shows the base text once on its review card', () => {
  const { surface } = open(
    '<w:p><w:del w:author="A" w:id="1"><w:r>' + phoneticGuide() + '</w:r></w:del></w:p>'
  );
  const [item] = revisionItemsOf(surface.session.part());
  expect(item?.revisionKind).toBe('delete');
  expect(item?.text).toBe('willow');
});

test.each(['木', '🍂 tree'])(
  'the outline reads %s and the layout keeps a single offset',
  (base) => {
    const guide = phoneticGuide({ base: '<w:r><w:t>' + base + '</w:t></w:r>' });
    const { surface } = open(
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>a</w:t>' +
        guide +
        '<w:t>b</w:t></w:r></w:p>'
    );
    const id = surface.session.paragraphIds()[0]!;
    const paragraph = findNode(surface.session.part(), id);
    if (paragraph?.kind !== 'paragraph') throw Error('Missing paragraph');
    expect(headingTextOf(paragraph, 200)).toBe('a' + base + 'b');
    expect(paragraphTextFromLayout(surface.layout(), id)).toBe('a\ufffcb');
    surface.selectAll();
    expect(surface.selectedText()).toBe('a' + base + 'b');
    expect(surface.copyFlavours().text).toBe('a' + base + 'b');
  }
);

test('hyperlink labels show base text while the link spans one offset', () => {
  const { surface } = open(
    '<w:p><w:hyperlink w:anchor="Lake"><w:r>' + phoneticGuide() + '</w:r></w:hyperlink></w:p>'
  );
  expect(surface.hyperlinks.linksInCaretParagraph()[0]).toMatchObject({
    text: 'willow',
    start: 0,
    end: 1,
  });
});

test.each([
  ['ins', 'underline'],
  ['del', 'line-through'],
])('a tracked %s marks both levels once', (kind, line) => {
  const { container, surface } = open(
    '<w:p><w:' +
      kind +
      ' w:author="A" w:id="1"><w:r>' +
      phoneticGuide() +
      '</w:r></w:' +
      kind +
      '></w:p>'
  );
  surface.setRevisionDisplayMode('all-markup');
  const group = container.querySelector('ruby')!;
  expect(group.hasAttribute('data-revision-id')).toBe(true);
  const runs = Array.from(group.querySelectorAll<HTMLElement>('[data-ruby-role]'));
  expect(runs.map((r) => r.style.textDecorationLine)).toEqual([line, line]);
  expect(group.querySelector('[data-revision-id]')).toBeNull();
});

test('decorate the two levels separately and validate the pronunciation language', () => {
  const item = phoneticGuide({
    guide: '<w:r><w:rPr><w:strike/></w:rPr><w:t>Text</w:t></w:r>',
    base: '<w:r><w:rPr><w:u w:val="double"/></w:rPr><w:t>Base</w:t></w:r>',
  });
  const { container } = open(guideParagraph(item.replace('en-US', 'ja-JP')));
  const top = container.querySelector<HTMLElement>('ruby rt span')!;
  const bottom = container.querySelector<HTMLElement>('[data-ruby-role="base"]')!;
  expect(top.style.textDecorationLine).toBe('line-through');
  expect(top.lang).toBe('ja-JP');
  expect(bottom.style.textDecorationLine).toBe('underline');
  expect(bottom.style.textDecorationStyle).toBe('double');
  const invalid = open(guideParagraph(item.replace('en-US', 'not a tag')));
  expect(invalid.container.querySelector('ruby rt span')?.hasAttribute('lang')).toBe(false);
});

test('the base and guide paint their own shading and highlight', () => {
  const shd = '<w:shd w:val="clear" w:color="auto" w:fill="000000"/>';
  const item = phoneticGuide({
    guide: '<w:r><w:rPr><w:highlight w:val="yellow"/>' + shd + '</w:rPr><w:t>LEEF</w:t></w:r>',
    base: '<w:r><w:rPr>' + shd + '</w:rPr><w:t>leaf</w:t></w:r>',
  });
  const { container } = open(guideParagraph(item));
  const top = container.querySelector<HTMLElement>('ruby rt span')!;
  const base = container.querySelector<HTMLElement>('[data-ruby-role="base"]')!;
  expect(top.dataset.highlight).toBe('yellow');
  expect(base.style.backgroundColor).toBeTruthy();
  expect(base.style.backgroundColor).not.toBe(top.style.backgroundColor);
  expect(base.style.color).toBeTruthy();
});

test.each(['simple', 'complex'])('skip a partial match in a %s field result', (kind) => {
  const runs =
    '<w:r><w:t>abc</w:t>' + phoneticGuide() + '<w:t>xy</w:t>' + phoneticGuide() + '</w:r>';
  const simple = '<w:fldSimple w:instr=" REF Tree ">' + runs + '</w:fldSimple>';
  const complex =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText> REF Tree </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    runs +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const { editor } = open('<w:p>' + (kind === 'simple' ? simple : complex) + '</w:p>');
  const search = createDocumentSearch(editor);
  for (const q of ['wil', 'low', 'lowxy', 'xywil', 'cwil', 'lowxywillow'])
    expect(search.find(q)).toHaveLength(0);
  expect(search.find('abcwillowxywillow')).toHaveLength(1);
  search.clear();
});

test.each([
  [2, 3],
  [1, 4],
  [4, 1],
])('link an unchanged selection at %i–%i without replacing the guide', async (start, end) => {
  const { surface, select, xml, editor, container } = open();
  select(start, end);
  const text = surface.selectedText();
  expect(text).toContain('willow');
  expect(surface.hyperlinks.applyHyperlink({ anchor: 'Lake', text })).toBe(true);
  const linked = await xml();
  expect(linked).toMatch(/<w:hyperlink [^>]+>.*<w:ruby>.*<\/w:hyperlink>/s);
  expect(linked.match(/<w:ruby>/g)).toHaveLength(1);
  expect(container.querySelector('a ruby rt')?.textContent).toBe('WIL-oh');
  expect(surface.session.bodyText()).toBe('ab\ufffccd');
  surface.undo();
  expect(await xml()).not.toContain('w:hyperlink');
  expect(await xml()).toContain('w:ruby');
  surface.redo();
  const next = open(await editor.save());
  next.select(2, 3);
  const link = next.surface.hyperlinks.linkAtCaret()!;
  expect(link.text).toBe(text);
  expect(next.surface.hyperlinks.applyHyperlink({ anchor: 'River', text })).toBe(true);
  expect(await next.xml()).toContain('w:anchor="River"');
  expect(await next.xml()).toContain('WIL-oh');
  expect(next.surface.hyperlinks.removeHyperlink(link.id)).toBe(true);
  expect(await next.xml()).not.toContain('w:hyperlink');
  expect(await next.xml()).toContain('WIL-oh');
});

test('a different link label replaces the selected guide until undo', async () => {
  const { surface, editor, select, xml } = open();
  select(2, 3);
  expect(editor.exec({ type: 'insertHyperlink', href: '#River', text: 'oak' }).ok).toBe(true);
  expect(surface.session.bodyText()).toBe('aboakcd');
  expect(await xml()).not.toContain('w:ruby');
  surface.undo();
  expect(await xml()).toContain('WIL-oh');
});

test('refuse a tracked link over a guide before adding an external relationship', async () => {
  const { surface, editor, select, xml } = open();
  surface.setAuthor('Ada');
  surface.setEditingMode('suggest');
  select(1, 4);
  const old = await xml();
  const href = 'https://example.org/reeds';
  const text = surface.selectedText();
  const command = { type: 'insertHyperlink', href, text } as const;
  expect(editor.can(command)).toMatchObject({ ok: false, code: 'unsupported' });
  expect(editor.exec(command)).toMatchObject({ ok: false, code: 'unsupported' });
  expect(surface.hyperlinks.applyHyperlink({ url: href, text })).toBe(false);
  expect(surface.hyperlinks.applyHyperlink({ url: href })).toBe(false);
  const parts = unzipSync(new Uint8Array(await editor.save()));
  expect(strFromU8(parts['word/_rels/document.xml.rels'] ?? new Uint8Array())).not.toContain(href);
  expect(await xml()).toBe(old);
  select(0, 2);
  expect(editor.exec({ type: 'insertHyperlink', href }).ok).toBe(true);
  expect(await xml()).toContain('WIL-oh');
});
