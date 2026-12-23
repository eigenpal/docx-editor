import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { documentOrder } from '../../layout/document-order.ts';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { childElements, findElement, readXml } from '../../store/package/xml-reader.ts';
import { saveEditorDocument } from '../docx-editor-save.ts';
import { rememberEditorCopy } from '../clipboard-editor-copy.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { asFormatGesture } from '../surface-format-batch.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { body, bytes, open, openEditor } from './surface-format-batch-fixtures.ts';
import { collectDisposedSurfaces } from './large-surface-cleanup.ts';

afterEach(collectDisposedSurfaces);

test('a keyboard format shows its result and publishes the same single change as a synchronous format', () => {
  using fixture = open();
  const { surface, container, key, revision, xml } = fixture;
  const part = surface.session.part();
  key('b');
  expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);
  expect(surface.session.part()).toBe(part);
  expect(surface.state().canUndo).toBe(true);
  expect(
    container.querySelector<HTMLElement>('[data-paragraph-id][data-start]')?.style.fontWeight
  ).toMatch(/bold|700/);
  surface.flushPendingInput();
  expect(revision()).toBe(1);
  const result = xml();
  surface.undo();
  expect(surface.session.part()).toBe(part);
  surface.toggleRunProperty('b');
  expect(revision()).toBe(3);
  expect(xml() === result).toBe(true);
}, 20_000);

test('two quick presses keep independent history through publication', () => {
  using fixture = open();
  const { surface, key, revision, xml } = fixture;
  const original = surface.session.part();
  key('b');
  key('i');
  expect(revision()).toBe(0);
  surface.undo();
  expect(surface.state().canRedo).toBe(true);
  surface.redo();
  surface.flushPendingInput();
  expect(revision()).toBe(2);
  const result = xml();
  const last = result.split('</w:p>').at(-2)!;
  expect(last).toContain('<w:b');
  expect(last).toContain('<w:i');
  surface.undo();
  expect(xml().includes('<w:i')).toBe(false);
  surface.undo();
  expect(surface.session.part()).toBe(original);
  surface.redo();
  surface.redo();
  expect(xml() === result).toBe(true);
}, 20_000);

test('typing after a long format replaces the entire range and undoes separately', () => {
  using fixture = open();
  const { surface, container, key, xml } = fixture;
  const original = surface.session.part();
  key('i');
  surface.enqueueType('N');
  surface.enqueueType('ew');
  expect(surface.session.part()).toBe(original);
  expect(container.querySelector('.docx-pages')?.textContent?.trim()).toBe('New');
  surface.undo();
  expect(surface.state().canRedo).toBe(true);
  surface.redo();
  surface.flushPendingInput();
  expect(surface.session.bodyText()).toBe('New');
  expect(xml()).toContain('<w:i');
  surface.undo();
  expect(surface.session.paragraphIds()).toHaveLength(4100);
  expect(xml().includes('<w:i')).toBe(true);
  surface.undo();
  expect(surface.session.part()).toBe(original);
  surface.redo();
  surface.redo();
  expect(surface.session.bodyText()).toBe('New');
}, 20_000);

test('Backspace during a format removes every paragraph except the last', () => {
  using fixture = open();
  const { surface, key, revision, xml } = fixture;
  const ids = surface.session.paragraphIds();
  key('b');
  key('Backspace');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(surface.session.paragraphIds()).toEqual([ids.at(-1)!]);
  expect(surface.session.bodyText()).toBe('');
  surface.undo();
  expect(surface.session.paragraphIds()).toHaveLength(ids.length);
  expect(xml().includes('<w:b/>')).toBe(true);
}, 20_000);

test('after moving to the first line, typing keeps the other paragraphs', () => {
  using fixture = open();
  const { surface, key, revision, xml } = fixture;
  key('b');
  key('ArrowLeft');
  surface.enqueueType('A');
  surface.enqueueType('B');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(surface.session.bodyText().startsWith('ABParagraph 0')).toBe(true);
  expect(surface.session.paragraphIds()).toHaveLength(4100);
  expect(xml().includes('<w:b/>')).toBe(true);
  surface.undo();
  expect(surface.session.bodyText().startsWith('Paragraph 0')).toBe(true);
}, 20_000);

test('undo of a pending list cancels the gesture and redo applies it once', () => {
  using fixture = open();
  const { surface, container, xml } = fixture;
  const original = surface.session.part();
  expect(asFormatGesture(container, () => surface.toggleList('bullet'))).toBe(true);
  expect(surface.session.part()).toBe(original);
  surface.undo();
  expect(container.hasAttribute('data-docx-layout-pending')).toBe(false);
  expect(surface.state().canRedo).toBe(true);
  surface.redo();
  surface.flushPendingInput();
  expect(xml().match(/<w:numPr>/g)?.length).toBe(4100);
  surface.undo();
  expect(surface.session.part()).toBe(original);
}, 20_000);

test('a later edit cannot revive a canceled format', () => {
  using fixture = open();
  const { surface, key, xml } = fixture;
  key('b');
  surface.undo();
  surface.type('Replacement');
  expect(surface.state().canRedo).toBe(false);
  surface.redo();
  expect(surface.session.bodyText()).toBe('Replacement');
  expect(xml().includes('<w:b/>')).toBe(false);
}, 20_000);

test('Save and Copy capture the preceding gesture, even with another gesture pending', async () => {
  using fixture = open();
  const { surface, container, key, revision, xml, documentCopy } = fixture;
  key('b');
  const save = saveEditorDocument(surface, container, () => surface);
  const copy = documentCopy();
  expect(copy.text).toContain('Paragraph 4099');
  expect(copy.pendingHtml).toBeDefined();
  key('i');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(revision()).toBe(2);
  const saved = strFromU8(unzipSync(new Uint8Array(await save))['word/document.xml']!);
  expect(saved.includes('<w:b/>')).toBe(true);
  expect(saved.includes('<w:i/>')).toBe(false);
  expect(xml().includes('<w:i/>')).toBe(true);
  const html = await copy.pendingHtml;
  expect(html?.includes('Paragraph 4099')).toBe(true);
  expect(/font-weight:\s*(bold|700)|<b>|<strong>/.test(html!)).toBe(true);
  expect(/font-style:\s*italic|<i>|<em>/.test(html!)).toBe(false);
}, 20_000);

test('a save captures pending replacement text before the next keystroke', async () => {
  using fixture = open();
  const { surface, container, key, revision } = fixture;
  key('i');
  surface.enqueueType('N');
  const save = saveEditorDocument(surface, container, () => surface);
  expect(revision()).toBe(0);
  surface.enqueueType('ext');
  surface.flushPendingInput();
  const saved = strFromU8(unzipSync(new Uint8Array(await save))['word/document.xml']!);
  expect(saved.includes('>N<')).toBe(true);
  expect(surface.session.bodyText()).toBe('Next');
}, 20_000);

test('a break after a format sees the same text and history as two completed commands', () => {
  using fixture = open();
  const { surface, key, revision, xml } = fixture;
  key('b');
  key('Enter');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(revision()).toBe(2);
  const split = xml();
  expect(surface.session.paragraphIds()).toHaveLength(2);
  surface.undo();
  expect(surface.session.paragraphIds()).toHaveLength(4100);
  surface.splitParagraph();
  expect(xml() === split).toBe(true);
}, 20_000);

/** Each child that a saved element can hold. "^" means only as the first child. */
const CONTENT = (
  'w:document^w:body w:body>w:p w:body>w:sectPr w:p^w:pPr w:p>w:r w:pPr^w:rPr ' +
  'w:r^w:rPr w:r>w:t w:r>w:br w:rPr^w:b w:t>#text'
).split(' ');

/** The text in w:p or w:r (CT_R, ECMA-376 Part 1 §17.3.2.25). Only w:br gives "\n" (line) or "\f"
 * (page): CT_Br, §17.3.3.1; ST_BrType, §17.18.4. A child that CONTENT does not list fails. */
function textOf(parent: Parameters<typeof childElements>[0]): string {
  const parts = parent.children.map((child, index) => {
    const name = child.type === 'text' ? '#text' : child.name;
    const isFirst = index === 0 && CONTENT.includes(`${parent.name}^${name}`);
    const known = isFirst || CONTENT.includes(`${parent.name}>${name}`);
    if (!known || (child.type === 'element' && 'xmlns:w' in child.attributes))
      throw new Error(`Unexpected ${name} in ${parent.name}`);
    return child.type === 'text' ? child.value.replaceAll('\n', '\\n') : textOf(child);
  });
  if (parent.name !== 'w:br') return parts.join('');
  const type = JSON.stringify(parent.attributes);
  return type === '{}' ? '\n' : type === '{"w:type":"page"}' ? '\f' : `<w:br ${type}>`;
}

/** The text of each saved w:p (CT_P, §17.3.1.22), and whether they all have runs, all bold. */
function boldText(xml: string) {
  const read = readXml(xml);
  if (!read.ok) throw new Error(`The saved document does not parse: ${read.reason}`);
  const root = read.nodes.find((node) => node.type === 'element')!;
  expect([root.name, root.attributes['xmlns:w']]).toEqual(['w:document', WML_NAMESPACE_URI]);
  textOf(root); // Check the whole document, not only its paragraphs.
  const body = childElements(root, 'w:body')[0]!;
  const paragraphs = childElements(body, 'w:p');
  expect(body.children.slice(paragraphs.length)).toMatchObject([{ name: 'w:sectPr' }]);
  const on = ['{}', '{"w:val":"1"}', '{"w:val":"true"}']; // w:b (CT_OnOff, §§17.3.2.1, 17.17.4)
  const bold = paragraphs.every((paragraph) => {
    const marks = childElements(paragraph, 'w:r').map((run) => findElement(run.children, 'w:b'));
    return marks.length > 0 && marks.every((mark) => on.includes(JSON.stringify(mark?.attributes)));
  });
  return { text: paragraphs.map(textOf), bold };
}

// The test above covers Enter. Each key here must also keep its own w:br.
for (const [name, lines, caret] of [
  ['Shift+Enter', ['Para\ngraph 0 in a long document'], [0, 5]],
  ['Ctrl+Enter', ['Para', '\f', 'graph 0 in a long document'], [2, 0]],
] as const) {
  test(`${name} joins a pending format and makes its own break once`, async () => {
    using fixture = open();
    const { surface, container, key, revision, xml } = fixture;
    const rest = Array.from({ length: 4099 }, (_, i) => `Paragraph ${i + 1} in a long document`);
    const broken = { text: [...lines, ...rest], bold: true };
    key('b');
    surface.navigate('documentStart');
    for (let i = 0; i < 4; i++) surface.navigate('right');
    expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);
    const press = new KeyboardEvent('keydown', {
      key: 'Enter',
      shiftKey: name === 'Shift+Enter',
      ctrlKey: name === 'Ctrl+Enter',
      bubbles: true,
      cancelable: true,
    });
    container.querySelector('.docx-pages')!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    // A break outside the queue would publish the format and itself at once.
    expect(revision()).toBe(0);
    surface.flushPendingInput();
    expect(revision()).toBe(2);
    expect(boldText(xml())).toEqual(broken);
    const [paragraph, offset] = caret;
    const head = { paragraphId: surface.session.paragraphIds()[paragraph]!, offset };
    expect(surface.state().selection).toEqual({ anchor: head, head });
    surface.undo();
    expect(boldText(xml())).toEqual({
      text: ['Paragraph 0 in a long document', ...rest],
      bold: true,
    });
    surface.redo();
    const saved = new Uint8Array(await saveEditorDocument(surface, container, () => surface));
    expect(boldText(strFromU8(unzipSync(saved)['word/document.xml']!))).toEqual(broken);
  }, 20_000);
}

test('Undo after Save retains the format for the saved version only', async () => {
  using fixture = open();
  const { surface, container, key } = fixture;
  const original = surface.session.part();
  key('i');
  const save = saveEditorDocument(surface, container, () => surface);
  surface.undo();
  expect(surface.session.part()).toBe(original);
  const saved = strFromU8(unzipSync(new Uint8Array(await save))['word/document.xml']!);
  expect(saved.includes('<w:i/>')).toBe(true);
}, 20_000);

test('redo can restore a canceled replacement after the preceding format finishes', () => {
  using fixture = open();
  const { surface, key, xml } = fixture;
  key('b');
  surface.enqueueType('New text');
  surface.undo();
  surface.flushPendingInput();
  expect(surface.state().canRedo).toBe(true);
  surface.redo();
  expect(surface.session.bodyText()).toBe('New text');
  surface.undo();
  expect(surface.session.paragraphIds()).toHaveLength(4100);
  expect(xml()).toContain('<w:b');
}, 20_000);

test('a selection move between undo and redo does not discard the original format range', () => {
  using fixture = open();
  const { surface, key, xml } = fixture;
  key('i');
  surface.undo();
  key('ArrowLeft');
  expect(surface.state().canRedo).toBe(true);
  surface.redo();
  surface.flushPendingInput();
  const result = xml();
  surface.undo();
  surface.selectAll();
  surface.toggleRunProperty('i');
  expect(xml() === result).toBe(true);
}, 20_000);

test('pasting a copy made during formatting over its source keeps the same table and revision', async () => {
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  using fixture = open(docx(body.replace('<w:sectPr/>', table + '<w:p/><w:sectPr/>')));
  const { surface, key, revision, documentCopy } = fixture;
  key('b');
  const copy = documentCopy();
  surface.flushPendingInput();
  const part = surface.session.part();
  const html = await copy.pendingHtml;
  expect(html).toContain('<table');
  rememberEditorCopy(window, { text: copy.text, html: html! }, copy.pendingHtml!);
  expect(surface.pasteRich(copy.text, html!)).toBe(true);
  expect(surface.session.part() === part).toBe(true);
  expect(revision()).toBe(1);
}, 20_000);

test('a direct command after a key press reads the previously formatted document', () => {
  using fixture = openEditor();
  const { editor, surface, key, revision } = fixture;
  key('b');
  expect(revision()).toBe(0);
  expect(editor.exec({ type: 'toggleMark', mark: 'bold' })).toEqual({ ok: true, changed: true });
  expect(revision()).toBe(2);
  expect(editor.getSelectionFormatting()?.bold).toBe(false);
  surface.undo();
  expect(editor.getSelectionFormatting()?.bold).toBe(true);
}, 20_000);

test('repeated editing and history during a replacement preserve the same text and caret', () => {
  using fixture = open();
  const { surface, container, key, revision } = fixture;
  key('b');
  surface.enqueueType('A🚲');
  key('Backspace');
  const shown = () => container.querySelector('.docx-pages')!.textContent!.trim();
  expect(shown()).toBe('A');
  surface.undo();
  expect(shown()).toBe('A🚲');
  surface.redo();
  expect(shown()).toBe('A');
  surface.enqueueType('BC');
  expect(shown()).toBe('ABC');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(surface.session.bodyText()).toBe('ABC');
  expect(surface.state().selection.head.offset).toBe(3);
  surface.undo();
  expect(surface.session.bodyText()).toBe('A');
  surface.undo();
  expect(surface.session.bodyText()).toBe('A🚲');
  surface.undo();
  expect(surface.session.paragraphIds()).toHaveLength(4100);
}, 20_000);

test('typing after a break and undoing before publication replays against the real new paragraph', () => {
  using fixture = open();
  const { surface, key, revision } = fixture;
  key('b');
  surface.enqueueType('First');
  key('Enter');
  surface.enqueueType('Last');
  key('Backspace');
  surface.undo();
  surface.undo();
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(surface.session.paragraphIds()).toHaveLength(2);
  surface.redo();
  surface.redo();
  expect(surface.session.bodyText()).toContain('Las');
  expect(surface.state().selection.head).toMatchObject({
    paragraphId: surface.session.paragraphIds().at(-1),
    offset: 3,
  });
}, 20_000);

for (const [kind, html] of [
  ['plain', null],
  ['rich', '<p>A <b>blue</b> label.</p><p>Second</p>'],
] as const) {
  test(`${kind} paste and typing after a format agree with completed commands`, () => {
    using fixture = open();
    const { surface, container, key, revision, xml, paste } = fixture;
    const text = 'A blue label.\nSecond';
    key('i');
    paste(text, html);
    surface.enqueueType('!');
    expect(revision()).toBe(0);
    const shown = container.querySelector('.docx-pages')!.textContent!;
    expect(shown).toContain('Second!');
    surface.flushPendingInput();
    const after = xml();
    expect(surface.session.bodyText()).toContain('Second!');
    expect(surface.session.paragraphIds()).toHaveLength(2);
    surface.undo();
    surface.undo();
    expect(surface.session.paragraphIds()).toHaveLength(4100);
    surface.pasteRich(text, html);
    surface.type('!');
    expect(xml() === after).toBe(true);
  }, 20_000);
}

test('a viewport page read keeps the current edit pending and follows its visible pages', () => {
  using fixture = open();
  const { surface, scroller, key, revision } = fixture;
  key('b');
  const pages = surface.state().pageCount;
  expect(pages).toBeGreaterThan(1);
  scroller.scrollTop = 5000;
  expect(surface.currentPage('viewport')).toBeGreaterThan(1);
  expect(revision()).toBe(0);
  surface.enqueueType('New');
  expect(surface.currentPage('viewport')).toBe(1);
  expect(surface.state().pageCount).toBe(1);
  expect(revision()).toBe(0);
  surface.undo();
  expect(surface.state().pageCount).toBe(pages);
  surface.undo();
}, 20_000);

test('arrow movement between typing, splitting and joining uses the displayed text', () => {
  using fixture = open();
  const { surface, container, key, revision } = fixture;
  key('b');
  surface.enqueueType('First');
  key('Enter');
  surface.enqueueType('Z');
  key('ArrowLeft');
  key('Backspace');
  surface.enqueueType('!');
  expect(revision()).toBe(0);
  expect(container.querySelector('.docx-pages')?.textContent?.trim()).toBe('First!Z');
  surface.flushPendingInput();
  expect(surface.session.bodyText()).toBe('First!Z');
  expect(surface.state().selection.head.offset).toBe(6);
  surface.undo();
  expect(surface.session.bodyText()).toBe('FirstZ');
  surface.undo();
  expect(surface.session.paragraphIds()).toHaveLength(2);
}, 20_000);

test('a short selection edit uses the whole format that precedes it', () => {
  using fixture = open();
  const { surface, key, revision, xml } = fixture;
  key('b');
  surface.navigate('documentStart');
  surface.navigate('right');
  surface.navigate('right', true);
  key('i');
  expect(revision()).toBe(0);
  surface.enqueueType('x');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(surface.session.bodyText().startsWith('Pxragraph 0')).toBe(true);
  surface.undo();
  const after = xml();
  expect(after.split('</w:p>')[0]).toMatch(/<w:b[^>]*\/>.*<w:i[^>]*\/>/);
  surface.undo();
  surface.toggleRunProperty('i');
  expect(xml() === after).toBe(true);
}, 20_000);

test('typing after a split at the end of a formatted document follows the real new paragraph', () => {
  // Start the last two paragraphs on a fresh page so the split fits there.
  using fixture = open(
    docx(
      body.replace(
        '<w:p><w:r><w:t>Paragraph 4098',
        '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Paragraph 4098'
      )
    )
  );
  const { surface, key, revision, xml } = fixture;
  key('i');
  surface.navigate('documentEnd');
  expect(revision()).toBe(0);
  key('Enter');
  expect(revision()).toBe(0);
  surface.enqueueType('New');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(surface.session.paragraphIds()).toHaveLength(4101);
  expect(surface.session.bodyText().endsWith('long document\nNew')).toBe(true);
  expect(surface.state().selection.head).toMatchObject({
    paragraphId: surface.session.paragraphIds().at(-1),
    offset: 3,
  });
  const result = xml();
  surface.undo();
  surface.undo();
  expect(surface.session.paragraphIds()).toHaveLength(4100);
  surface.redo();
  surface.redo();
  expect(xml() === result).toBe(true);
}, 20_000);

test('Select All after a pending replacement selects only the replacement', () => {
  using fixture = open();
  const { surface, container, key, revision } = fixture;
  key('b');
  surface.enqueueType('Hello');
  key('a');
  surface.enqueueType('Next');
  expect(revision()).toBe(0);
  expect(container.querySelector('.docx-pages')?.textContent?.trim()).toBe('Next');
  surface.flushPendingInput();
  expect(surface.session.bodyText()).toBe('Next');
  surface.undo();
  expect(surface.session.bodyText()).toBe('Hello');
  surface.redo();
  expect(surface.session.bodyText()).toBe('Next');
}, 20_000);

test('Select All and Backspace clear a queued replacement before publication', () => {
  using fixture = open();
  const { surface, key, revision } = fixture;
  key('i');
  surface.enqueueType('Hello');
  key('a');
  key('Backspace');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(surface.session.bodyText()).toBe('');
  surface.undo();
  expect(surface.session.bodyText()).toBe('Hello');
}, 20_000);

test('a session write commits earlier keyboard input before changing another paragraph', () => {
  using fixture = open();
  const { surface, key, revision, xml } = fixture;
  const second = surface.session.paragraphIds()[1]!;
  const write = surface.session.applyTreeOps;
  key('b');
  key('ArrowLeft');
  surface.enqueueType('Local ');
  expect(revision()).toBe(0);
  const result = write([{ op: 'insertText', paragraphId: second, offset: 0, text: 'API ' }]);
  expect(result.committed).toBe(true);
  surface.flushPendingInput();
  expect(revision()).toBe(3);
  expect(surface.session.bodyText().split('\n').slice(0, 2)).toEqual([
    'Local Paragraph 0 in a long document',
    'API Paragraph 1 in a long document',
  ]);
  expect(xml().split('</w:p>').at(-2)).toContain('<w:b');
  surface.undo();
  expect(surface.session.bodyText().startsWith('Local Paragraph 0')).toBe(true);
  expect(surface.session.bodyText().includes('API ')).toBe(false);
  surface.undo();
  expect(surface.session.bodyText().startsWith('Paragraph 0')).toBe(true);
}, 20_000);

test('a throwing edit listener cannot discard later accepted input', () => {
  let first = true;
  using fixture = open(bytes, () => {
    if (!first) return;
    first = false;
    throw new Error('test edit listener');
  });
  const { surface, key, revision, xml } = fixture;
  key('b');
  key('ArrowLeft');
  surface.enqueueType('New ');
  expect(revision()).toBe(0);
  expect(() => surface.flushPendingInput()).toThrow('test edit listener');
  surface.flushPendingInput();
  expect(revision()).toBe(2);
  expect(surface.session.bodyText().startsWith('New Paragraph 0')).toBe(true);
  expect(xml().split('</w:p>').at(-2)).toContain('<w:b');
  surface.undo();
  expect(surface.session.bodyText().startsWith('Paragraph 0')).toBe(true);
}, 20_000);

test('expanding the text keeps every paragraph in the next edit, Copy and Cut', () => {
  using fixture = open();
  const { surface, container, key, revision, xml } = fixture;
  const original = surface.session.bodyText();
  const order = surface.session.paragraphIds();
  asFormatGesture(container, () => surface.setRunProperty('sz', { val: '96' }));
  key('i');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(revision()).toBe(2);
  // w:sz (CT_HpsMeasure, §17.3.2.38) changes the page breaks. Verify
  // both w:rPr (CT_RPr, §17.3.2.28) on runs and the paragraph marks.
  const xmlAfter = xml();
  const paragraphs = xmlAfter.split('</w:p>').slice(0, -1);
  expect(paragraphs.length).toBe(4100);
  expect(paragraphs.every((p) => p.split('<w:r>').at(-1)?.includes('<w:i/>'))).toBe(true);
  expect(documentOrder(surface.layout())).toEqual(order);
  expect(surface.copyFlavours().text === original).toBe(true);
  const event = new ClipboardEvent('cut', {
    bubbles: true,
    cancelable: true,
    clipboardData: new DataTransfer(),
  });
  container.querySelector('.docx-pages')!.dispatchEvent(event);
  expect(event.clipboardData?.getData('text/plain') === original).toBe(true);
  expect(surface.session.bodyText()).toBe('');
  surface.undo();
  expect(xml() === xmlAfter).toBe(true);
}, 20_000);

test('shrinking paragraphs and a second format keep the old page boundary only once', () => {
  using fixture = open();
  const { surface, container, key, xml } = fixture;
  const order = surface.session.paragraphIds();
  asFormatGesture(container, () => surface.setRunProperty('sz', { val: '10' }));
  surface.flushPendingInput();
  expect(documentOrder(surface.layout())).toEqual(order);
  key('u');
  surface.flushPendingInput();
  expect(documentOrder(surface.layout())).toEqual(order);
  expect(
    xml()
      .split('</w:p>')
      .slice(0, -1)
      .every((p) => p.split('<w:r>').at(-1)?.includes('<w:u'))
  ).toBe(true);
}, 20_000);

test('toggling the same list twice includes the offscreen paragraphs', () => {
  using fixture = open();
  const { surface, container, revision, xml } = fixture;
  const toggle = () => asFormatGesture(container, () => surface.toggleList('bullet'));
  expect(toggle()).toBe(true);
  expect(surface.isListActive('bullet')).toBe(true);
  expect(toggle()).toBe(true);
  expect(surface.isListActive('bullet')).toBe(false);
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(revision()).toBe(2);
  expect(xml().includes('<w:numPr>')).toBe(false);
  surface.undo();
  expect(xml().match(/<w:numPr>/g)?.length).toBe(4100);
  surface.redo();
  expect(xml().includes('<w:numPr>')).toBe(false);
}, 20_000);

test('Enter exits the first empty item of a pending list without adding a paragraph', () => {
  using fixture = open(docx('<w:p/>' + body));
  const { surface, container, key, xml } = fixture;
  expect(asFormatGesture(container, () => surface.toggleList('bullet'))).toBe(true);
  key('ArrowLeft');
  key('Enter');
  surface.flushPendingInput();
  const paragraphs = xml().split('</w:p>');
  expect(surface.session.paragraphIds()).toHaveLength(4101);
  expect(paragraphs[0]).not.toContain('<w:numPr>');
  expect(paragraphs[1]).toContain('<w:numPr>');
}, 20_000);

test('typing after two canceled gestures clears Redo before the next key', () => {
  using fixture = open();
  const { surface, key, xml } = fixture;
  key('b');
  key('i');
  surface.undo();
  surface.undo();
  surface.enqueueType('N');
  surface.redo();
  surface.flushPendingInput();
  expect(surface.session.bodyText()).toBe('N');
  expect(surface.state().canRedo).toBe(false);
  expect(xml()).not.toMatch(/<w:[bi]\b/);
}, 20_000);

test('repeated indents use the pending list level on every page', () => {
  using fixture = open();
  const { surface, container, revision, xml } = fixture;
  asFormatGesture(container, () => surface.toggleList('bullet'));
  asFormatGesture(container, () => surface.adjustIndent('increase'));
  asFormatGesture(container, () => surface.adjustIndent('increase'));
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(xml().match(/<w:ilvl w:val="2"\/>/g)?.length).toBe(4100);
  surface.undo();
  expect(xml().match(/<w:ilvl w:val="1"\/>/g)?.length).toBe(4100);
}, 20_000);

test('decreasing a pending indent uses the new indent on every page', () => {
  using fixture = open();
  const { surface, container, revision, xml } = fixture;
  asFormatGesture(container, () => surface.adjustIndent('increase'));
  asFormatGesture(container, () => surface.adjustIndent('decrease'));
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(xml().match(/<w:ind w:left="0"\/>/g)?.length).toBe(4100);
}, 20_000);

test('a change listener that throws during repaint cannot drop the next gesture', () => {
  let changes = 0;
  let armed = false;
  using fixture = open(bytes, undefined, () => {
    if (armed && revision() === 1 && ++changes === 2) throw new Error('test change listener');
  });
  const { surface, key, revision, xml } = fixture;
  key('b');
  key('i');
  key('ArrowLeft');
  surface.enqueueType('New ');
  armed = true;
  expect(() => surface.flushPendingInput()).toThrow('test change listener');
  surface.flushPendingInput();
  expect(revision()).toBe(3);
  expect(surface.session.bodyText().startsWith('New Paragraph 0')).toBe(true);
  expect(xml().split('</w:p>').at(-2)).toContain('<w:i');
}, 20_000);

test('Clear Formatting resets the toolbar and the next toggle before publication', () => {
  using fixture = open(
    docx(body.replaceAll('<w:r>', '<w:r><w:rPr><w:b/><w:sz w:val="48"/></w:rPr>'))
  );
  const { surface, container, key, revision, xml } = fixture;
  expect(surface.formatting().bold).toBe(true);
  expect(surface.formatting().fontSizeHalfPoints).toBe(48);
  asFormatGesture(container, () => surface.clearFormatting());
  expect(surface.formatting().bold).toBe(false);
  const clearedSize = surface.formatting().fontSizeHalfPoints;
  expect(clearedSize).not.toBe(48);
  key('b');
  expect(revision()).toBe(0);
  expect(surface.formatting().bold).toBe(true);
  surface.flushPendingInput();
  expect(xml().match(/<w:b\/>/g)?.length).toBe(8200);
  expect(surface.formatting().fontSizeHalfPoints).toBe(clearedSize);
  surface.undo();
  expect(surface.formatting().bold).toBe(false);
}, 20_000);

test('switching a pending list keeps its latest level on each page', () => {
  using fixture = open();
  const { surface, container, revision, xml } = fixture;
  asFormatGesture(container, () => surface.toggleList('bullet'));
  asFormatGesture(container, () => surface.adjustIndent('increase'));
  asFormatGesture(container, () => surface.toggleList('ordered'));
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(xml().match(/<w:ilvl w:val="1"\/>/g)?.length).toBe(4100);
}, 20_000);

test('a level-zero outdent keeps the list, including items that started with a direct indent', () => {
  const styled = body.replaceAll('<w:p>', '<w:p><w:pPr><w:ind w:left="720"/></w:pPr>');
  using fixture = open(docx(styled));
  const { surface, container, revision, xml } = fixture;
  asFormatGesture(container, () => surface.toggleList('bullet'));
  asFormatGesture(container, () => surface.adjustIndent('decrease'));
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(revision()).toBe(1);
  expect(xml().match(/<w:numPr>/g)?.length).toBe(4100);
  surface.undo();
  expect(xml().includes('<w:numPr>')).toBe(false);
}, 20_000);

test('a list restored before publication uses the indent left by the preceding list', () => {
  const styled = body.replaceAll('<w:p>', '<w:p><w:pPr><w:ind w:left="720"/></w:pPr>');
  using fixture = open(docx(styled));
  const { surface, container, revision, xml } = fixture;
  const toggle = () => asFormatGesture(container, () => surface.toggleList('bullet'));
  toggle();
  toggle();
  toggle();
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  expect(xml().match(/<w:ind w:left="1440"\/>/g)?.length).toBe(4100);
}, 20_000);

test('a moved surface never joins a save from a different session in the old container', async () => {
  using fixture = open();
  const { surface, container, scroller, revision } = fixture;
  const next = document.createElement('div');
  scroller.append(next);
  surface.moveTo(next);
  const second = mountPaginatedSurface(
    container,
    docx('<w:p><w:r><w:t>Small</w:t></w:r></w:p><w:sectPr/>')
  );
  if (!second.ok) throw new Error(second.reason);
  try {
    surface.selectAll();
    asFormatGesture(next, () => surface.toggleRunProperty('b'));
    expect(revision()).toBe(0);
    const original = saveEditorDocument(second.surface, container, () => second.surface);
    const moved = saveEditorDocument(surface, next, () => surface);
    second.surface.type('X');
    surface.flushPendingInput();
    const read = async (result: Promise<ArrayBuffer>) =>
      strFromU8(unzipSync(new Uint8Array(await result))['word/document.xml']!);
    expect(await read(original)).toContain('<w:t>Small</w:t>');
    expect(await read(moved)).toContain('<w:b/>');
    expect(second.surface.session.bodyText()).toBe('XSmall');
  } finally {
    second.surface.destroy();
  }
}, 20_000);

const longRange = docx(
  '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Start</w:t></w:r></w:p>' +
    body.replace('<w:sectPr/>', '') +
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '<w:p><w:r><w:t>Last</w:t></w:r></w:p><w:sectPr/>'
);
test('removing a large range keeps both partial paragraphs and restores the original selection', () => {
  using fixture = open(longRange);
  const { surface, xml, selectMiddle } = fixture;
  const original = surface.session.part();
  const range = selectMiddle();
  surface.deleteSelection();
  expect(surface.session.bodyText()).toBe('S\nst');
  expect(xml()).not.toContain('<w:tbl>');
  expect(surface.state().selection.head).toMatchObject(range.anchor);
  surface.undo();
  expect(surface.session.part() === original).toBe(true);
  expect(surface.state().selection).toMatchObject(range);
  surface.redo();
  expect(surface.session.bodyText()).toBe('S\nst');
}, 20_000);

test('typing over a large range takes the first selected run properties and preserves the suffix', () => {
  using fixture = open(longRange);
  const { surface, xml, selectMiddle } = fixture;
  const original = surface.session.part();
  selectMiddle(0);
  surface.type('Z');
  expect(surface.session.bodyText()).toBe('Zst');
  expect(xml()).toContain('<w:b/></w:rPr><w:t>Z</w:t></w:r><w:r><w:t>st</w:t>');
  surface.undo();
  expect(surface.session.part() === original).toBe(true);
}, 20_000);

test('a large cut pasted at its exact landing restores the table and both edges', async () => {
  using fixture = open(longRange);
  const { surface, documentCopy, selectMiddle } = fixture;
  const original = surface.session.part();
  const { head } = selectMiddle();
  const copy = documentCopy();
  expect(copy.text).toStartWith('tart\n');
  expect(copy.text).toEndWith('Cell\nLa');
  surface.deleteSelection({ cut: true });
  const html = await copy.pendingHtml;
  expect(html).toContain('<table');
  rememberEditorCopy(window, { text: copy.text, html: html! }, copy.pendingHtml!);
  expect(surface.pasteRich(copy.text, html!)).toBe(true);
  expect(surface.session.part() === original).toBe(true);
  expect(surface.state().selection.head).toMatchObject(head);
  surface.undo();
  expect(surface.session.bodyText()).toBe('S\nst');
}, 20_000);

test('a copy of a partial range cannot replace a different selection by restoring the original part', async () => {
  using fixture = open(longRange);
  const { surface, documentCopy, selectMiddle } = fixture;
  const original = surface.session.part();
  selectMiddle();
  const copy = documentCopy();
  rememberEditorCopy(window, copy);
  surface.selectAll();
  surface.deleteSelection();
  expect(surface.session.bodyText()).toBe('');
  expect(surface.pasteRich(copy.text, null)).toBe(true);
  expect(surface.session.bodyText() === copy.text).toBe(true);
  expect(surface.session.part() === original).toBe(false);
  await copy.pendingHtml;
}, 20_000);

test('a backward range clips both ends of a run edit before and after the edit publishes', () => {
  using fixture = open(longRange);
  const { surface, container, key, revision, xml, selectMiddle } = fixture;
  const { anchor, head } = selectMiddle();
  surface.setSelection({ anchor: head, head: anchor });
  key('i');
  expect(revision()).toBe(0);
  const spans = () =>
    [...container.querySelectorAll<HTMLElement>('[data-paragraph-id][data-start]')].filter(
      (s) => s.dataset.paragraphId === anchor.paragraphId
    );
  expect(
    spans()
      .filter((s) => s.style.fontStyle === 'italic')
      .map((s) => s.textContent)
      .join('')
  ).toBe('tart');
  key('u');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  const actual = xml();
  expect(actual).toContain('<w:t>S</w:t>');
  expect(actual).toContain('<w:t>st</w:t>');
  surface.undo();
  surface.undo();
  surface.toggleRunProperty('i');
  surface.toggleRunProperty('u', { val: 'single' });
  expect(xml() === actual).toBe(true);
}, 20_000);

test('typing after a large partial format keeps both unselected ends and separate history', () => {
  using fixture = open(longRange);
  const { surface, container, key, revision, xml, selectMiddle } = fixture;
  const original = surface.session.part();
  selectMiddle();
  key('i');
  surface.enqueueType('N');
  surface.enqueueType('ew');
  expect(revision()).toBe(0);
  expect(container.querySelector('.docx-pages')?.textContent?.trim()).toBe('SNewst');
  surface.flushPendingInput();
  expect(surface.session.bodyText()).toBe('SNewst');
  const actual = xml();
  surface.undo();
  expect(xml()).toContain('<w:tbl>');
  surface.undo();
  expect(surface.session.part() === original).toBe(true);
  surface.toggleRunProperty('i');
  surface.type('New');
  expect(xml() === actual).toBe(true);
}, 20_000);

test('a long selection inside the story leaves the first and last paragraphs unchanged', () => {
  using fixture = open(longRange);
  const { surface, key, revision, xml } = fixture;
  const ids = surface.session.paragraphIds();
  const range = {
    anchor: { paragraphId: ids[1]!, offset: 2 },
    head: { paragraphId: ids.at(-3)!, offset: 3 },
  };
  surface.setSelection(range);
  key('i');
  key('e');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  const actual = xml();
  surface.undo();
  surface.undo();
  surface.setSelection(range);
  surface.toggleRunProperty('i');
  surface.setParagraphProperty('jc', { val: 'center' }, { physicalAlignment: true });
  expect(xml() === actual).toBe(true);
}, 20_000);

test('Copy after a partial format retains the selection and only the formats present at Copy', async () => {
  using fixture = open(longRange);
  const { surface, key, revision, xml, documentCopy, selectMiddle } = fixture;
  selectMiddle();
  key('i');
  const copy = documentCopy();
  expect(copy.text).toStartWith('tart\n');
  expect(copy.text).toEndWith('Cell\nLa');
  expect(copy.sourceParagraphIds).toBeUndefined();
  key('u');
  expect(revision()).toBe(0);
  surface.flushPendingInput();
  const html = await copy.pendingHtml;
  expect(html?.includes('<table')).toBe(true);
  expect(/font-style:\s*italic|<i>|<em>/.test(html!)).toBe(true);
  expect(/text-decoration[^>]*underline|<u>/.test(html!)).toBe(false);
  expect(xml()).toContain('<w:u ');
}, 20_000);

test('a later edit invalidates the large partial Cut before its content is pasted', async () => {
  using fixture = open(longRange);
  const { surface, xml, documentCopy, selectMiddle } = fixture;
  selectMiddle();
  const copy = documentCopy();
  rememberEditorCopy(window, copy);
  surface.deleteSelection({ cut: true });
  surface.type('Z');
  expect(surface.session.bodyText()).toBe('SZ\nst');
  surface.pasteRich(copy.text, '');
  expect(surface.session.bodyText()).toContain('SZtart');
  expect(xml()).not.toContain('<w:tbl>');
  await copy.pendingHtml;
}, 20_000);
