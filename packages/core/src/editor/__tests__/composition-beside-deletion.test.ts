// Text composed with the caret inside struck text lands past the deletion, and the caret goes
// to the end of that text.
//
// The caret can rest inside a tracked deletion (`w:del`, `CT_RunTrackChange`, ECMA-376 Part 1,
// 17.13.5.14), whose characters are `w:delText` (17.3.3.7). New text cannot go inside it, so
// the store puts it after the deletion, as typed text goes. The composition readback committed
// the text at the caret's offset and left the caret at that offset plus the text's length. The
// caret then sat inside the struck text, so the next key landed in front of the composed text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const run = (text: string, rtl = false) =>
  `<w:r>${rtl ? '<w:rPr><w:rtl/></w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const struck = (text: string, rtl = false) =>
  `<w:del w:id="1" w:author="Carol" w:date="2026-01-01T00:00:00Z"><w:r>${rtl ? '<w:rPr><w:rtl/></w:rPr>' : ''}` +
  `<w:delText>${text}</w:delText></w:r></w:del>`;
/** "Head " + struck "ClaXYZuse" + " tail": offsets 5 to 14 are struck. */
const PARAGRAPH = `<w:p>${run('Head ')}${struck('ClaXYZuse')}${run(' tail')}</w:p>`;
const cell = (inner: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>' +
  `<w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>${inner}</w:tc></w:tr></w:tbl><w:p/>`;

const FOOTNOTES =
  '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
  '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>';

function docx(body: string, header?: string, footnote?: string): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        (header
          ? `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/>`
          : '') +
        (footnote
          ? `<Override PartName="/word/footnotes.xml" ContentType="${TYPE}.footnotes+xml"/>`
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        (header ? `<Relationship Id="rId10" Type="${R}/header" Target="header1.xml"/>` : '') +
        (footnote
          ? `<Relationship Id="rId20" Type="${R}/footnotes" Target="footnotes.xml"/>`
          : '') +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}` +
        (header ? '<w:sectPr><w:headerReference w:type="default" r:id="rId10"/></w:sectPr>' : '') +
        '</w:body></w:document>'
    ),
  };
  if (header) files['word/header1.xml'] = strToU8(`<w:hdr xmlns:w="${W}">${header}</w:hdr>`);
  if (footnote) {
    files['word/footnotes.xml'] = strToU8(
      `<w:footnotes xmlns:w="${W}">${FOOTNOTES}<w:footnote w:id="1">${footnote}</w:footnote></w:footnotes>`
    );
  }
  return zipSync(files);
}

const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  document.getSelection()?.removeAllRanges();
});

type Mode = 'edit' | 'suggesting';

function mount(bytes: Uint8Array, mode: Mode) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: bytes,
    author: 'Bob',
    mode,
    fonts: [],
    modules: [stubReviewModule()],
  });
  editors.push(editor);
  return {
    editor,
    surface: editor.surface!,
    pages: container.querySelector<HTMLElement>('.docx-pages')!,
  };
}

function caretAt(surface: DocxEditorInstance['surface'], paragraphId: string, offset: number) {
  surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

function compositionEvent(type: string, data = ''): CompositionEvent {
  const event = new CompositionEvent(type, { bubbles: true });
  Object.defineProperty(event, 'data', { value: data, configurable: true });
  return event;
}

/**
 * One composition, driven as a browser drives it: each `compositionupdate` step replaces the
 * composing string in the text node the caret is in, then `input` fires. The input method
 * writes where the DOM caret is, which is inside the struck run.
 */
function compose(pages: HTMLElement, steps: readonly string[], committed = steps.at(-1)!) {
  pages.dispatchEvent(compositionEvent('compositionstart'));
  const node = document.getSelection()!.focusNode as Text;
  const start = document.getSelection()!.focusOffset;
  const head = node.data.slice(0, start);
  const tail = node.data.slice(start);
  for (const step of steps) {
    pages.dispatchEvent(compositionEvent('compositionupdate', step));
    node.data = head + step + tail;
    document.getSelection()!.setBaseAndExtent(node, start + step.length, node, start + step.length);
    pages.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: step })
    );
  }
  node.data = head + committed + tail;
  document
    .getSelection()!
    .setBaseAndExtent(node, start + committed.length, node, start + committed.length);
  pages.dispatchEvent(compositionEvent('compositionend', committed));
}

function documentXml(surface: DocxEditorInstance['surface']): string {
  return strFromU8(unzipSync(surface!.session.save())['word/document.xml']!);
}

describe.each(['edit', 'suggesting'] as const)('composing inside struck text (%s)', (mode) => {
  test.each([6, 8, 13])(
    'from offset %i the text lands after the deletion, and so does the caret',
    (at) => {
      const { surface, pages } = mount(docx(PARAGRAPH), mode);
      const id = surface.session.paragraphIds()[0]!;
      caretAt(surface, id, at);
      compose(pages, ['ㅎ', '하', '한']);
      surface.flushPendingInput();
      expect(surface.session.bodyText()).toBe('Head ClaXYZuse한 tail');
      expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 15 });
      // The next key goes after the composed text, not in front of it.
      surface.type('W');
      expect(surface.session.bodyText()).toBe('Head ClaXYZuse한W tail');
      const xml = documentXml(surface);
      // The deletion keeps only its own characters.
      expect(xml).toContain('<w:delText>ClaXYZuse</w:delText>');
      if (mode === 'suggesting') expect(xml).toMatch(/<\/w:del><w:ins [^>]*w:author="Bob"/);
    }
  );

  test('syllable after syllable, the composed text stays in order after the deletion', () => {
    const { surface, pages } = mount(docx(PARAGRAPH), mode);
    const id = surface.session.paragraphIds()[0]!;
    caretAt(surface, id, 8);
    // A Hangul input method ends one syllable and starts the next in the same task.
    compose(pages, ['ㅎ', '하', '한'], '하');
    compose(pages, ['ㄴ', '나', '날'], '날');
    surface.flushPendingInput();
    expect(surface.session.bodyText()).toBe('Head ClaXYZuse하날 tail');
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 16 });
  });

  test('undo removes the composition in one step, and redo restores it with the caret', () => {
    const { editor, surface, pages } = mount(docx(PARAGRAPH), mode);
    const id = surface.session.paragraphIds()[0]!;
    caretAt(surface, id, 8);
    compose(pages, ['ㅎ', '하', '한']);
    surface.flushPendingInput();
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('Head ClaXYZuse tail');
    expect(documentXml(surface)).toContain('<w:delText>ClaXYZuse</w:delText>');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('Head ClaXYZuse한 tail');
    surface.type('W');
    expect(surface.session.bodyText()).toBe('Head ClaXYZuse한W tail');
  });

  test('in a table cell', () => {
    const { surface, pages } = mount(docx(cell(PARAGRAPH)), mode);
    const id = surface.session.paragraphIds()[0]!;
    caretAt(surface, id, 8);
    compose(pages, ['ㅎ', '하', '한']);
    surface.flushPendingInput();
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 15 });
    surface.type('W');
    expect(surface.session.bodyText().startsWith('Head ClaXYZuse한W tail')).toBe(true);
  });

  test('in a header', () => {
    const { surface, pages } = mount(docx('<w:p/>', PARAGRAPH), mode);
    expect(surface.enterHeaderFooter({ rId: 'rId10' })).toBe(true);
    const scope = { kind: 'headerFooter', rId: 'rId10' } as const;
    const id = surface.session.paragraphIdsIn(scope)[0]!;
    caretAt(surface, id, 8);
    compose(pages, ['ㅎ', '하', '한']);
    surface.flushPendingInput();
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 15 });
    surface.type('W');
    expect(surface.session.storyText(scope)).toBe('Head ClaXYZuse한W tail');
  });

  test('in a footnote', () => {
    const reference = '<w:p><w:r><w:footnoteReference w:id="1"/></w:r></w:p>';
    const { surface, pages } = mount(docx(reference, undefined, PARAGRAPH), mode);
    const scope = { kind: 'notesPart', noteKind: 'footnote' } as const;
    expect(surface.enterNote('footnote:1')).toBe(true);
    const id = surface.session.paragraphIdsIn(scope)[0]!;
    caretAt(surface, id, 8);
    compose(pages, ['ㅎ', '하', '한']);
    surface.flushPendingInput();
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 15 });
    surface.type('W');
    expect(surface.session.storyText(scope)).toContain('Head ClaXYZuse한W tail');
  });

  test('text that repeats the live text after the deletion still goes right after it', () => {
    // "Head " + struck "Cla" [5,8) + "a tail". The readback diff alone puts "a" at 9.
    const paragraph = `<w:p>${run('Head ')}${struck('Cla')}${run('a tail')}</w:p>`;
    const { surface, pages } = mount(docx(paragraph), mode);
    const id = surface.session.paragraphIds()[0]!;
    caretAt(surface, id, 7);
    compose(pages, ['a']);
    surface.flushPendingInput();
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 9 });
    surface.type('W');
    expect(surface.session.bodyText()).toBe('Head ClaaWa tail');
    if (mode === 'suggesting') expect(documentXml(surface)).toMatch(/<\/w:del><w:ins /);
  });

  test('composed text keeps its order when the readback diff ends at the deletion end', () => {
    // "Head " + struck "Cla" [5,8) + " tail". The diff alone reads "aZ" at 7 as "Za" at 8.
    const paragraph = `<w:p>${run('Head ')}${struck('Cla')}${run(' tail')}</w:p>`;
    const { surface, pages } = mount(docx(paragraph), mode);
    const id = surface.session.paragraphIds()[0]!;
    caretAt(surface, id, 7);
    compose(pages, ['a', 'aZ']);
    surface.flushPendingInput();
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 10 });
    surface.type('W');
    expect(surface.session.bodyText()).toBe('Head ClaaZW tail');
  });

  test('the armed caret format applies to the composed text', () => {
    const { surface, pages } = mount(docx(PARAGRAPH), mode);
    const id = surface.session.paragraphIds()[0]!;
    caretAt(surface, id, 8);
    surface.toggleRunProperty('b');
    compose(pages, ['ㅎ', '하', '한']);
    surface.flushPendingInput();
    expect(documentXml(surface)).toMatch(/<w:b\/>(?:(?!<w:t).)*<w:t[^>]*>한</);
  });

  test('in right-to-left text', () => {
    const paragraph = `<w:p><w:pPr><w:bidi/></w:pPr>${run('אבג ', true)}${struck('דהוזח', true)}${run(' טי', true)}</w:p>`;
    const { surface, pages } = mount(docx(paragraph), mode);
    const id = surface.session.paragraphIds()[0]!;
    caretAt(surface, id, 6);
    compose(pages, ['ש']);
    surface.flushPendingInput();
    expect(surface.session.bodyText()).toBe('אבג דהוזחש טי');
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 10 });
    surface.type('ת');
    expect(surface.session.bodyText()).toBe('אבג דהוזחשת טי');
  });
});

describe('a composition the deletion does not move keeps its place', () => {
  test.each([5, 14])('at the deletion edge %i', (at) => {
    const { surface, pages } = mount(docx(PARAGRAPH), 'edit');
    const id = surface.session.paragraphIds()[0]!;
    caretAt(surface, id, at);
    compose(pages, ['ㅎ', '하', '한']);
    surface.flushPendingInput();
    const expected = at === 5 ? 'Head 한ClaXYZuse tail' : 'Head ClaXYZuse한 tail';
    expect(surface.session.bodyText()).toBe(expected);
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: at + 1 });
  });
});
