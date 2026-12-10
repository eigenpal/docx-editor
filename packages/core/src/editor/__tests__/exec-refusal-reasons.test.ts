import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

// `exec()` reports a write the document refused as a refusal, with the document's own reason.
// A refusal is not caller misuse: `invalidArgs` stays for a call that is wrong, so the editor's
// refusal notice tells the reader why a toolbar command did nothing, once.
//
// The locks under test are content control locks (`w:lock`, CT_Lock, ECMA-376 Part 1
// §17.5.2.23; values `ST_Lock`, §17.18.49) on an inline structured document tag (`w:sdt`,
// CT_SdtRun, §17.5.2.31). A section break writes a section mark (`w:sectPr`, CT_SectPr,
// §17.6.18).

import { afterEach, describe, expect, test } from 'bun:test';
import type { EditorCommand, EditorRefusalEvent } from '../../contracts/editor.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { EDITOR_ANNOUNCER_CLASS } from '../editor-announcer.ts';
import { LOCKED_CONTENT_BREAK_REFUSAL } from '../surface-section-breaks.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { formFieldDocx } from './form-field-docx.fixture.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (lock: string, text: string) =>
  `<w:sdt><w:sdtPr><w:lock w:val="${lock}"/><w:id w:val="7"/></w:sdtPr>` +
  `<w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;
const BEFORE = 'Before ';
const INSIDE = 'inside';
/** Paragraph 0 holds an `sdtLocked` control: its content is free, the control is not. */
const BODY =
  `<w:p>${run(BEFORE)}${control('sdtLocked', INSIDE)}${run(' after')}</w:p>` +
  `<w:p>${run('Plain text')}</w:p>` +
  `<w:p>${run(BEFORE)}${control('contentLocked', INSIDE)}${run(' after')}</w:p>`;
/** One character on each side of the control in paragraph 0 or 2: the write removes it. */
const OVER_CONTROL = [BEFORE.length - 1, BEFORE.length + INSIDE.length + 1] as const;
const LOCKED = 'this content is locked';

const opened: (() => void)[] = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function mount(bytes: Uint8Array = docx(BODY), author: string | undefined = 'Ada') {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, ...(author ? { author } : {}) });
  editor.load(bytes);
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
  const announced = () =>
    container.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`)?.textContent ?? null;
  const revision = () => editor.getDocumentHandle().revision;
  return { editor, refusals, select, announced, revision };
}

describe('a refused break', () => {
  test('a section break over a locked control refuses as locked and is announced once', async () => {
    const m = mount();
    m.select(0, ...OVER_CONTROL);
    const before = m.revision();
    const result = m.editor.exec({ type: 'insertBreak', kind: 'section' });
    expect(result).toEqual({ ok: false, code: 'locked', reason: LOCKED_CONTENT_BREAK_REFUSAL });
    expect(m.revision()).toBe(before);
    expect(m.refusals).toEqual([{ reason: LOCKED_CONTENT_BREAK_REFUSAL, source: 'command' }]);
    await wait(80);
    expect(m.announced()).toBe(
      "A content control locks this text, so you can't break a section here."
    );
  });

  test('can and exec give one code for a section break in locked content', () => {
    const m = mount();
    m.select(2, ...OVER_CONTROL);
    const command: EditorCommand = { type: 'insertBreak', kind: 'sectionContinuous' };
    const expected = { ok: false, code: 'locked', reason: LOCKED_CONTENT_BREAK_REFUSAL };
    expect(m.editor.can(command)).toEqual(expected as never);
    expect(m.editor.exec(command)).toEqual(expected as never);
  });

  test('a page break over a locked control refuses as locked and is announced once', () => {
    const m = mount();
    m.select(0, ...OVER_CONTROL);
    expect(m.editor.exec({ type: 'insertBreak', kind: 'page' })).toEqual({
      ok: false,
      code: 'locked',
      reason: LOCKED,
    });
    expect(m.refusals).toEqual([{ reason: LOCKED, source: 'command' }]);
  });
});

describe('a refused text edit', () => {
  const edits: readonly EditorCommand[] = [
    { type: 'insertText', text: 'x' },
    { type: 'deleteText' },
    { type: 'replaceText', text: 'y' },
    { type: 'splitParagraph' },
    { type: 'pasteWithoutFormatting', text: 'p' },
    { type: 'paste', text: 'p', html: '<p>p</p>' },
    { type: 'cut' },
  ];
  for (const command of edits) {
    test(`${command.type} over a locked control refuses as locked, once`, () => {
      const m = mount();
      m.select(0, ...OVER_CONTROL);
      const before = m.revision();
      expect(m.editor.exec(command)).toEqual({ ok: false, code: 'locked', reason: LOCKED });
      expect(m.revision()).toBe(before);
      expect(m.refusals).toEqual([{ reason: LOCKED, source: 'command' }]);
    });
  }

  test('an edit the document takes still reports success', () => {
    const m = mount();
    m.select(1, 0, 5);
    expect(m.editor.exec({ type: 'insertText', text: 'Some' })).toEqual({
      ok: true,
      changed: true,
    });
    expect(m.refusals).toEqual([]);
  });

  test('typing in suggesting mode with no author is the caller to fix, and stays quiet', () => {
    const m = mount();
    // Only the surface reaches this state: the editor refuses suggesting without an author.
    m.editor.setAuthor('');
    m.editor.surface!.setEditingMode('suggest');
    for (const command of [
      { type: 'insertText', text: 'x' },
      { type: 'insertBreak', kind: 'page' },
    ] as const) {
      m.select(1, 2);
      expect(m.editor.exec(command)).toEqual({
        ok: false,
        code: 'invalidArgs',
        reason: 'suggesting needs an author before it can propose a change',
      });
    }
    expect(m.refusals).toEqual([]);
  });
});

/** A block-level control (§17.5.2.29) whose lock keeps its content: a paragraph with a tab stop. */
const BLOCK =
  '<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/><w:id w:val="8"/></w:sdtPr><w:sdtContent>' +
  '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="2880"/></w:tabs></w:pPr>' +
  `${run('Locked block')}</w:p></w:sdtContent></w:sdt>` +
  `<w:p>${run('Plain text')}</w:p>`;

describe('a refusal in a locked block', () => {
  test('a section break gives one code from can and exec', () => {
    const m = mount(docx(BLOCK));
    m.select(0, 3);
    const command: EditorCommand = { type: 'insertBreak', kind: 'section' };
    const refused = m.editor.can(command);
    expect(refused).toMatchObject({ ok: false, code: 'locked' });
    expect(m.editor.exec(command)).toEqual(refused as never);
  });

  test('removing a tab stop refuses as locked; the write-lock notice says why', () => {
    const m = mount(docx(BLOCK));
    m.select(0, 3);
    const result = m.editor.exec({ type: 'removeTabMark', positionTwips: 2880 });
    expect(result).toEqual({ ok: false, code: 'locked', reason: LOCKED });
    expect(m.editor.snapshot().writeLock?.code).toBe('contentLocked');
    expect(m.refusals).toEqual([]);
  });
});

describe('a call that the document did not refuse', () => {
  test('a replace with the same text keeps invalidArgs and stays quiet', () => {
    const m = mount();
    m.select(1, 0, 5);
    expect(m.editor.exec({ type: 'replaceText', text: 'Plain' })).toMatchObject({
      ok: false,
      code: 'invalidArgs',
    });
    expect(m.refusals).toEqual([]);
  });
});

describe('a refusal the reader fixes in the view', () => {
  // A text form field (`w:ffData`, CT_FFData, §17.16.17) while its field code shows.
  const FIELD_VIEW = 'switch to field results before editing a form value';
  function fieldCodeView() {
    const m = mount(formFieldDocx());
    const pages = document.querySelector<HTMLElement>('.docx-pages')!;
    pages.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F9', altKey: true, bubbles: true, cancelable: true })
    );
    m.select(0, 1, 4);
    return m;
  }

  for (const command of [
    { type: 'cut' },
    { type: 'deleteText' },
    { type: 'pasteWithoutFormatting', text: 'p' },
  ] as const) {
    test(`${command.type} in field-code view is announced once`, () => {
      const m = fieldCodeView();
      expect(m.editor.exec(command)).toEqual({
        ok: false,
        code: 'unsupported',
        reason: FIELD_VIEW,
      });
      expect(m.refusals).toEqual([{ reason: FIELD_VIEW, source: 'command' }]);
    });
  }

  test('typing in field-code view stays the caller to fix', () => {
    const m = fieldCodeView();
    expect(m.editor.exec({ type: 'insertText', text: 'x' })).toEqual({
      ok: false,
      code: 'invalidArgs',
      reason: FIELD_VIEW,
    });
  });
});

describe('a command that skips content it cannot write', () => {
  test('a mark toggled at a caret beside a control still reports success', () => {
    const m = mount();
    m.select(0, BEFORE.length);
    expect(m.editor.exec({ type: 'toggleMark', mark: 'bold' })).toEqual({
      ok: true,
      changed: false,
    });
    expect(m.refusals).toEqual([]);
  });
});
