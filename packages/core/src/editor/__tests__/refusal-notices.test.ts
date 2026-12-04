import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

// The `refusal` event and its announcement: a reader's refused key, paste, or command says
// why, once, and never repeats what the write-lock notice already says.

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { EditorRefusalEvent } from '../../contracts/editor.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { EDITOR_ANNOUNCER_CLASS } from '../editor-announcer.ts';
import { startEditorNotices } from '../editor-refusal-notices.ts';
import type { PaginatedSurface } from '../paginated-surface-contract.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
/** An inline control (`w:sdt`, §17.5.2) with a lock (`w:lock`, CT_Lock, §17.5.2.23). */
const lockedControl = (lock: string, text: string) =>
  `<w:sdt><w:sdtPr><w:lock w:val="${lock}"/><w:id w:val="7"/></w:sdtPr>` +
  `<w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;
const BEFORE = 'Before ';
const INSIDE = 'inside';
const BODY =
  `<w:p>${run('Plain text')}</w:p>` +
  `<w:p>${run(BEFORE)}${lockedControl('sdtLocked', INSIDE)}${run(' after')}</w:p>` +
  `<w:p>${lockedControl('contentLocked', 'Locked text')}</w:p>`;

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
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

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function mount(translate?: (key: string) => string) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, ...(translate ? { translate } : {}) });
  editor.load(docx(BODY));
  const refusals: EditorRefusalEvent[] = [];
  const stop = editor.on('refusal', (event) => refusals.push(event));
  opened.push(() => {
    stop();
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const ids = surface.session.paragraphIds();
  const select = (paragraph: number, from: number, to = from) =>
    surface.setSelection({
      anchor: { paragraphId: ids[paragraph]!, offset: from },
      head: { paragraphId: ids[paragraph]!, offset: to },
    });
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  const press = (key: string) =>
    pages.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const announced = () =>
    container.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`)?.textContent ?? null;
  return { editor, container, refusals, select, press, announced };
}

/** Selects the sdtLocked control with one character on each side. */
const OVER_CONTROL = [BEFORE.length - 1, BEFORE.length + INSIDE.length + 1] as const;

describe('the refusal event', () => {
  test('a refused key fires it once and announces the translated reason', async () => {
    const m = mount((key) => (key === 'disabledReason.contentLocked' ? 'Gesperrt' : key));
    m.select(1, ...OVER_CONTROL);
    m.press('Backspace');
    expect(m.refusals).toEqual([{ reason: 'this content is locked', source: 'input' }]);
    await wait(80);
    expect(m.announced()).toBe('Gesperrt');
  });

  test('typing that a lock refuses fires it once, after the typing lands', async () => {
    const m = mount();
    m.select(1, ...OVER_CONTROL);
    const pages = m.container.querySelector<HTMLElement>('.docx-pages')!;
    for (const data of ['a', 'b']) {
      pages.dispatchEvent(
        new InputEvent('beforeinput', {
          inputType: 'insertText',
          data,
          bubbles: true,
          cancelable: true,
        })
      );
    }
    await wait(20);
    expect(m.refusals).toEqual([{ reason: 'this content is locked', source: 'input' }]);
  });

  test('a key that the editor takes fires nothing', async () => {
    const m = mount();
    m.select(0, 2, 4);
    m.press('Backspace');
    await wait(80);
    expect(m.refusals).toEqual([]);
    expect(m.announced()).toBeNull();
  });

  test('a repeated refusal fires each time and is announced once', async () => {
    const m = mount();
    m.select(1, ...OVER_CONTROL);
    m.press('Backspace');
    await wait(80);
    expect(m.announced()).toBe('This content is locked');
    const region = m.container.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`)!;
    m.press('Delete');
    await wait(80);
    expect(m.refusals).toHaveLength(2);
    // The region keeps its text: a screen reader does not hear the same sentence again.
    expect(region.textContent).toBe('This content is locked');
    expect(m.container.querySelectorAll(`.${EDITOR_ANNOUNCER_CLASS}`)).toHaveLength(1);
  });

  test('a refusal under a write lock fires nothing: the write-lock notice says why', async () => {
    const m = mount();
    m.select(2, 3);
    expect(m.editor.snapshot().writeLock?.code).toBe('contentLocked');
    m.press('Backspace');
    // A command in locked content refuses with the lock code; the write-lock notice says why.
    expect(m.editor.exec({ type: 'insertText', text: 'x' })).toMatchObject({
      ok: false,
      code: 'locked',
    });
    expect(m.editor.snapshot().lastRejection).toBe('this content is locked');
    expect(m.refusals).toEqual([]);
  });

  test('a refused command fires it with the command source', () => {
    const m = mount();
    const result = m.editor.exec({ type: 'setEditingMode', mode: 'suggesting' });
    expect(result.ok).toBe(false);
    expect(m.refusals).toEqual([{ reason: result.ok ? '' : result.reason, source: 'command' }]);
  });

  test('a command that changed nothing and published a refusal fires it', () => {
    const m = mount();
    m.select(1, ...OVER_CONTROL);
    const result = m.editor.exec({ type: 'insertText', text: 'x' });
    if (result.ok) expect(result.changed).toBe(false);
    expect(m.refusals.map((refusal) => refusal.reason)).toEqual(['this content is locked']);
  });

  test('nothing to undo fires nothing', () => {
    const m = mount();
    m.editor.exec({ type: 'undo' });
    m.select(0, 1);
    m.press('z');
    expect(m.refusals).toEqual([]);
  });
});

describe('startEditorNotices', () => {
  test('a surface refusal that reaches both paths is reported once', () => {
    const events: EditorRefusalEvent[] = [];
    let count = 0;
    const surface = {
      refusalCount: () => count,
      refusalSince: (since: number) => (since !== count ? 'this content is locked' : null),
      hostElement: () => null,
    } as unknown as PaginatedSurface;
    const notices = startEditorNotices(
      { translate: () => undefined },
      { onStateTick: () => () => {}, emitRefusal: (event) => events.push(event) },
      () => ({ container: null, surface: null, hostMode: undefined, editingMode: 'editing' }),
      { automating: () => false }
    );
    const editor = {
      // Buffered typing lands inside the command and the surface refuses it.
      exec: () => {
        count += 1;
        notices.report('this content is locked');
        return { ok: true as const, changed: false };
      },
      getDocumentHandle: () => ({ revision: 1 }),
    };
    notices.watch(editor as never, () => surface);
    editor.exec();
    notices.stop();
    expect(events).toHaveLength(1);
  });
});
