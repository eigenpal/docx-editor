// Opens a small document, edits it, and shows the saved paragraphs as a short shape.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { PNG_B, decodePort } from './embedded-object-fixtures.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

export const run = (text: string, properties = '') =>
  `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
export const control = (content: string, properties = '<w:text/>') =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
export const inserted = (text: string, author: string) =>
  `<w:ins w:id="9" w:author="${author}" w:date="2026-12-01T10:00:00Z">${run(text)}</w:ins>`;
export const field = (text: string) => `<w:fldSimple w:instr="DATE">${run(text)}</w:fldSimple>`;
export const hint = (properties = '') =>
  control(
    run('Hint', '<w:rStyle w:val="PlaceholderText"/>'),
    `${properties}<w:showingPlcHdr/><w:text/>`
  );

const SIGNS: [RegExp, string][] = [
  [/^<w:customXml /, '{'],
  [/^<\/w:customXml>$/, '}'],
  [/^<w:commentRangeStart /, '{'],
  [/^<w:commentRangeEnd /, '}'],
  [/^<w:p[ >]/, '|'],
  [/^<w:hyperlink /, '('],
  [/^<\/w:hyperlink>$/, ')'],
  [/^<w:sdt>$/, '['],
  [/^<\/w:sdt>$/, ']'],
  [/^<w:rStyle w:val="PlaceholderText"\/>$/, '~'],
  [/^<w:del /, '<-'],
  [/^<w:ins [^>]*[^/]>$/, '<+'],
  [/^<\/w:(del|ins)>/, '>'],
  [/^<w:tab\/>$/, '→'],
  [/^<w:br\/>$/, '/'],
  [/^<w:br w:type="page"\/>$/, '='],
  [/^<w:drawing[ >]/, 'D'],
  [/^<w:vanish\/>$/, '°'],
  [/^<w:vanish w:val="0"\/>$/, '*'],
];

const cleanups: (() => void)[] = [];
/** Closes each editor that {@link open} made. Call it after each test. */
export const closeAll = () => cleanups.splice(0).forEach((cleanup) => cleanup());

export type Mode = 'editing' | 'suggesting';

export function open(
  content: string,
  from: number,
  to: number,
  mode: Mode = 'editing',
  pack: (body: string) => Uint8Array = docx
) {
  const container = document.createElement('div');
  document.body.append(container);
  const load = (file: Uint8Array) =>
    createDocxEditor({
      container,
      document: file,
      fonts: [],
      imageDecodePort: decodePort,
      author: 'Ada',
      modules: [stubReviewModule()],
    });
  const editor = load(pack(`${content}${paragraph('end')}`));
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  editor.setEditingMode(mode);
  const surface = editor.surface!;
  const ids = surface.session.paragraphIds();
  const select = (anchor: number, head = anchor, last = 0) =>
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: anchor },
      head: { paragraphId: ids[last]!, offset: head },
    });
  select(from, to);
  const type = (text: string) => [...text].forEach((letter) => surface.type(letter));
  /** Puts a small inline picture over the selection. */
  const insertPicture = () =>
    editor.executeImageCommand({
      type: 'insertImage',
      data: PNG_B,
      mime: 'image/png',
      widthPoints: 10,
      heightPoints: 5,
    });
  /** The paragraphs before `end`, with each control in `[]` and each revision in `<>`. */
  const saved = async () => {
    const files = unzipSync(new Uint8Array(await editor.save()));
    const xml = strFromU8(files['word/document.xml']!);
    const shape = (xml.slice(xml.indexOf('<w:body>') + 8).match(/<[^>]*>|[^<]+/g) ?? [])
      .map((part) =>
        part.startsWith('<') ? (SIGNS.find(([tag]) => tag.test(part))?.[1] ?? '') : part
      )
      .join('');
    return shape.slice(1, shape.lastIndexOf('|end'));
  };
  return { container, editor, surface, select, type, insertPicture, saved };
}

/**
 * An input method that writes `text` over the native selection and then commits it. A
 * `cancelled` one writes the text, takes it away again, and commits nothing.
 */
export function compose(container: HTMLElement, text: string, cancelled = false) {
  const pages = container.querySelector('.docx-pages')!;
  const fire = (type: string, data = '') => {
    const event = new CompositionEvent(type, { bubbles: true });
    Object.defineProperty(event, 'data', { value: data });
    pages.dispatchEvent(event);
  };
  fire('compositionstart');
  fire('compositionupdate', text);
  const selection = document.getSelection()!;
  const range = selection.getRangeAt(0);
  if (range.startContainer !== range.endContainer) {
    const { startContainer: node, startOffset: start } = range;
    range.deleteContents();
    selection.collapse(node, start);
  }
  const { startContainer, startOffset, endOffset } = selection.getRangeAt(0);
  if (startContainer instanceof Text) {
    const { data } = startContainer;
    startContainer.data = data.slice(0, startOffset) + text + data.slice(endOffset);
    const end = startOffset + text.length;
    selection.setBaseAndExtent(startContainer, end, startContainer, end);
    if (cancelled) {
      pages.dispatchEvent(new InputEvent('input', { bubbles: true }));
      fire('compositionupdate');
      const written = startContainer.data;
      startContainer.data = written.slice(0, startOffset) + written.slice(end);
      selection.setBaseAndExtent(startContainer, startOffset, startContainer, startOffset);
      pages.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
  }
  fire('compositionend', cancelled ? '' : text);
}

export const inline = (content: string) => `<w:p>${content}</w:p>`;
