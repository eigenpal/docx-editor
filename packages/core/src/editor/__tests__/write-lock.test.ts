import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

// `snapshot().writeLock`: one standing reason why edits are refused at the selection, with a
// stable code, announced once through the editor's polite live region.

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { beginEditorPreview } from '../editor-preview.ts';
import { EDITOR_ANNOUNCER_CLASS } from '../editor-announcer.ts';
import { diagnosticCodeOfRefusal } from '../diagnostic-codes.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const SETTINGS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (text: string) => `<w:p>${run(text)}</w:p>`;
const control = (properties: string, text: string) =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${para(text)}</w:sdtContent></w:sdt>`;
const TOC =
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\o "1-1" \\h </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  run('Generated row') +
  '</w:p><w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
const BODY =
  para('Plain text') +
  TOC +
  control('<w:lock w:val="contentLocked"/>', 'Locked text') +
  control(
    '<w:dataBinding w:xpath="/root/a" w:storeItemID="{11111111-1111-1111-1111-111111111111}"/><w:richText/>',
    'Bound text'
  ) +
  para('Last text');

function docx(body: string, protection?: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${SETTINGS_REL}" Target="settings.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(
      `<w:settings xmlns:w="${W}">${
        protection ? `<w:documentProtection w:edit="${protection}" w:enforcement="1"/>` : ''
      }</w:settings>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const opened: (() => void)[] = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
});

function mount(bytes: Uint8Array, options: { mode?: 'edit' | 'view' } = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, ...options });
  editor.load(bytes);
  opened.push(() => {
    editor.destroy();
    container.remove();
  });
  return { editor, container };
}

function caretIn(editor: ReturnType<typeof mount>['editor'], text: string, offset = 2) {
  const surface = editor.surface!;
  const index = surface.session.bodyText().split('\n').indexOf(text);
  expect(index).toBeGreaterThanOrEqual(0);
  const point = { paragraphId: surface.session.paragraphIds()[index]!, offset };
  surface.setSelection({ anchor: point, head: point });
}

const code = (editor: ReturnType<typeof mount>['editor']) =>
  editor.snapshot().writeLock?.code ?? null;

describe('snapshot().writeLock', () => {
  test('is null where an edit is allowed, and stays the same reference while it holds', () => {
    const { editor } = mount(docx(BODY));
    caretIn(editor, 'Plain text');
    expect(editor.snapshot().writeLock).toBeNull();
    expect(editor.snapshot().editable).toBe(true);
    caretIn(editor, 'Locked text');
    const first = editor.snapshot().writeLock;
    expect(first).toEqual({ code: 'contentLocked', reason: 'this content is locked' });
    caretIn(editor, 'Locked text', 4);
    expect(editor.snapshot().writeLock).toBe(first!);
  });

  test('names each selection-level lock, which follows the caret', () => {
    const { editor, container } = mount(docx(BODY));
    caretIn(editor, 'Plain text');
    expect(code(editor)).toBeNull();
    const row = [...container.querySelectorAll<HTMLElement>('[data-paragraph-id]')].find(
      (element) => element.textContent?.includes('Generated row')
    )!;
    const point = { paragraphId: row.dataset.paragraphId!, offset: 3 };
    editor.surface!.setSelection({ anchor: point, head: point });
    expect(code(editor)).toBe('tableOfContents');
    caretIn(editor, 'Bound text');
    expect(editor.snapshot().writeLock).toEqual({
      code: 'dataBound',
      reason: 'this content is bound to data',
    });
    caretIn(editor, 'Last text');
    expect(code(editor)).toBeNull();
  });

  test('names an inline data-bound control the caret is inside, and not its edges', () => {
    const binding =
      '<w:dataBinding w:xpath="/root/b" w:storeItemID="{11111111-1111-1111-1111-111111111111}"/>';
    const { editor } = mount(
      docx(
        `<w:p>${run('Lead ')}<w:sdt><w:sdtPr>${binding}<w:richText/></w:sdtPr>` +
          `<w:sdtContent>${run('Value')}</w:sdtContent></w:sdt>${run(' tail')}</w:p>`
      )
    );
    // "Lead |Value| tail": the control spans offsets 5 to 10.
    caretIn(editor, 'Lead Value tail', 7);
    expect(editor.snapshot().writeLock).toEqual({
      code: 'dataBound',
      reason: 'this content is bound to data',
    });
    caretIn(editor, 'Lead Value tail', 5);
    expect(code(editor)).toBeNull();
    caretIn(editor, 'Lead Value tail', 10);
    expect(code(editor)).toBeNull();
    caretIn(editor, 'Lead Value tail', 2);
    expect(code(editor)).toBeNull();
  });

  test('names the viewing mode, and clears when the reader leaves it', () => {
    const { editor } = mount(docx(BODY));
    expect(editor.exec({ type: 'setEditingMode', mode: 'viewing' }).ok).toBe(true);
    expect(editor.snapshot().writeLock).toEqual({
      code: 'viewing',
      reason: 'the document is open for viewing',
    });
    expect(editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
    expect(code(editor)).toBeNull();
  });

  test('names a read-only host and document protection', () => {
    expect(code(mount(docx(BODY), { mode: 'view' }).editor)).toBe('readOnly');
    for (const edit of ['readOnly', 'comments', 'forms']) {
      const { editor } = mount(docx(BODY, edit));
      caretIn(editor, 'Plain text');
      expect(code(editor)).toBe('protected');
    }
  });

  test('names an open preview, which outranks the caret position', () => {
    const { editor } = mount(docx(BODY));
    caretIn(editor, 'Locked text');
    const begun = beginEditorPreview(editor);
    if (!begun.ok) throw new Error(begun.reason);
    expect(begun.fork.show()).toBe(true);
    expect(editor.snapshot().writeLock).toEqual({
      code: 'preview',
      reason: 'A preview is open. Commit or discard it before editing.',
    });
    expect(editor.snapshot().editable).toBe(false);
    begun.fork.end();
    expect(code(editor)).toBe('contentLocked');
  });

  test('announces a new lock once, in the host language', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      translate: (key) => (key === 'writeLock.viewing' ? 'Nur Lesen' : key),
    });
    editor.load(docx(BODY));
    opened.push(() => {
      editor.destroy();
      container.remove();
    });
    const region = () => container.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`);
    expect(editor.exec({ type: 'setEditingMode', mode: 'viewing' }).ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(region()?.textContent).toBe('Nur Lesen');
    expect(region()?.getAttribute('aria-live')).toBe('polite');
  });

  test('announces a lock that a caret move alone starts, and reads no snapshot for it', async () => {
    const { editor, container } = mount(docx(BODY));
    caretIn(editor, 'Plain text');
    await new Promise((resolve) => setTimeout(resolve, 80));
    const region = () => container.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`);
    expect(region()).toBeNull();
    // A snapshot read lands buffered typing, so the announcer must not derive one per tick.
    const snapshot = editor.snapshot;
    let reads = 0;
    editor.snapshot = () => {
      reads += 1;
      return snapshot();
    };
    caretIn(editor, 'Bound text');
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(region()?.textContent).toBe('This content is bound to data and cannot be edited here.');
    expect(reads).toBe(0);
  });

  test('a refused write into bound content explains itself in a sentence', () => {
    const { editor } = mount(docx(BODY));
    caretIn(editor, 'Bound text');
    const result = editor.exec({ type: 'insertText', text: 'x' });
    expect(result.ok && result.changed).toBe(false);
    expect(editor.snapshot().lastRejection).toBe('this content is bound to data');
    // The sentence keeps the diagnostic code of the store token behind it.
    expect(diagnosticCodeOfRefusal('this content is bound to data')).toBe(
      diagnosticCodeOfRefusal('bound')
    );
  });
});
