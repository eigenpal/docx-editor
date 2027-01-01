import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx, paragraph, trackedDocx } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const required = '<w:writeProtection/>';
const recommended = '<w:writeProtection w:recommended="1"/>';
const edit = { type: 'insertText', text: 'X' } as const;
const mounted: Array<() => void> = [];

function open(settings: string, mode?: 'view' | 'suggesting' | 'edit') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = createDocxEditor({
    container,
    document: trackedDocx(settings),
    fonts: [],
    author: 'Editor',
    modules: [stubReviewModule()],
    ...(mode ? { mode } : {}),
  });
  mounted.push(() => {
    editor.destroy();
    container.remove();
  });
  return { editor, container };
}

afterEach(() => {
  for (const close of mounted.splice(0)) close();
});

const settingsOf = async (editor: DocxEditorInstance) =>
  strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/settings.xml']!);

describe('the file opening request', () => {
  test.each(['1', 'true', 'on'])(
    'asks about %s, then accepts editing without changing the saved recommendation',
    async (value) => {
      const settings = `<w:writeProtection w:recommended="${value}"/>`;
      const { editor } = open(settings);
      const offer = editor.snapshot().writeProtection;
      expect(offer).toEqual({ kind: 'recommended', editMode: 'editing' });
      expect(editor.snapshot().editingMode).toBe('viewing');
      expect(editor.snapshot().editable).toBe(false);
      expect(editor.snapshot().writeLock?.code).toBe('readOnly');
      expect(editor.can(edit).ok).toBe(false);
      expect(editor.exec(edit).ok).toBe(false);
      expect(editor.snapshot().writeProtection).toBe(offer);
      expect(editor.can({ type: 'toggleDocumentProtection' }).ok).toBe(false);
      expect(editor.setEditingMode('editing')).toMatchObject({ ok: true, changed: false });
      expect(editor.snapshot().writeProtection).toBeNull();
      expect(editor.snapshot().editable).toBe(true);
      expect(editor.snapshot().canUndo).toBe(false);
      expect(editor.exec(edit).ok).toBe(true);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(editor.surface!.session.bodyText()).toBe('tracked');
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(await settingsOf(editor)).toContain(`w:recommended="${value}"`);
      editor.load(new Uint8Array(await editor.save()));
      expect(editor.snapshot().writeProtection).toEqual(offer);
      expect(editor.snapshot().writeProtection).not.toBe(offer);
      expect(editor.can(edit).ok).toBe(false);
      expect(editor.surface!.session.bodyText()).toBe('Xtracked');
    }
  );

  test.each(['0', 'false', 'off'])(
    'does not prompt for %s or grant edits under another restriction',
    (value) => {
      const setting = `<w:writeProtection w:recommended="${value}"/>`;
      const { editor } = open(setting);
      expect(editor.snapshot().writeProtection).toBeNull();
      expect(editor.exec(edit).ok).toBe(true);
      editor.load(
        trackedDocx(setting + '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>')
      );
      expect(editor.snapshot().writeProtection).toBeNull();
      expect(editor.exec(edit).ok).toBe(false);
    }
  );

  test('read-only is a decision for this load, even when the editor already shows viewing mode', () => {
    const { editor, container } = open(recommended);
    const original = editor.snapshot();
    expect(editor.setEditingMode('viewing').ok).toBe(true);
    expect(editor.snapshot()).not.toBe(original);
    expect(editor.snapshot().writeProtection).toEqual({ kind: 'readOnly' });
    expect(editor.setEditingMode('editing')).toMatchObject({ ok: false, code: 'locked' });
    editor.detach();
    editor.attach(container);
    expect(editor.snapshot().writeProtection?.kind).toBe('readOnly');
    expect(editor.exec(edit).ok).toBe(false);
    editor.load(docx(paragraph('Ordinary')));
    expect(editor.snapshot().writeProtection).toBeNull();
    expect(editor.snapshot().editingMode).toBe('editing');
    expect(editor.exec(edit).ok).toBe(true);
    editor.load(trackedDocx(recommended));
    expect(editor.snapshot().writeProtection?.kind).toBe('recommended');
  });

  test.each([
    required,
    '<w:writeProtection w:recommended="1" w:hashValue="AA=="/>',
    '<w:writeProtection w:recommended="0" w:hashValue="AA=="/>',
  ])('opens %s read-only even under an explicit host mode', async (setting) => {
    const { editor } = open(setting, 'edit');
    expect(editor.snapshot().writeProtection).toEqual({ kind: 'readOnly' });
    expect(editor.getEditingMode()).toBe('viewing');
    expect(editor.snapshot().documentProtection?.enforced).toBe(false);
    expect(editor.setEditingMode('editing')).toMatchObject({ ok: false, code: 'locked' });
    expect(editor.setEditingMode('suggesting')).toMatchObject({ ok: false, code: 'locked' });
    expect(editor.exec({ type: 'toggleDocumentProtection' })).toMatchObject({
      ok: false,
      code: 'locked',
    });
    editor.setMode('suggesting');
    editor.setAuthor('Another editor');
    editor.setMode('edit');
    expect(editor.getEditingMode()).toBe('viewing');
    expect(editor.exec(edit).ok).toBe(false);
    expect(await settingsOf(editor)).toContain('<w:writeProtection');
    expect(editor.surface!.session.bodyText()).toBe('tracked');
  });

  test('respects host viewing and foreign namespaces', () => {
    const { editor } = open(recommended, 'view');
    expect(editor.snapshot().writeProtection?.kind).toBe('readOnly');
    expect(editor.setEditingMode('editing').ok).toBe(false);
    editor.setMode('edit');
    expect(editor.snapshot().writeProtection?.kind).toBe('recommended');
    editor.load(trackedDocx('<x:writeProtection xmlns:x="urn:other" w:recommended="true"/>'));
    expect(editor.snapshot().writeProtection).toBeNull();
    expect(editor.exec(edit).ok).toBe(true);
    editor.load(trackedDocx('<w:writeProtection xmlns:x="urn:other" x:recommended="1"/>'));
    expect(editor.snapshot().writeProtection?.kind).toBe('readOnly');
  });

  test('recommends suggesting for a document that requests tracking', () => {
    const { editor } = open(recommended + '<w:trackRevisions/>');
    const offer = editor.snapshot().writeProtection;
    expect(offer).toEqual({ kind: 'recommended', editMode: 'suggesting' });
    if (offer?.kind !== 'recommended') throw Error('missing recommendation');
    expect(editor.setEditingMode(offer.editMode).ok).toBe(true);
    expect(editor.getEditingMode()).toBe('suggesting');
    expect(editor.snapshot().writeProtection).toBeNull();
  });

  test('accepting editing cannot override enforced tracked changes', () => {
    const { editor } = open(
      recommended + '<w:documentProtection w:edit="trackedChanges" w:enforcement="1"/>'
    );
    expect(editor.setEditingMode('editing')).toMatchObject({ ok: false, code: 'locked' });
    expect(editor.snapshot().writeProtection).toEqual({
      kind: 'recommended',
      editMode: 'suggesting',
    });
    expect(editor.setEditingMode('suggesting').ok).toBe(true);
    expect(editor.setEditingMode('editing').ok).toBe(false);
    expect(editor.snapshot().documentProtection?.enforced).toBe(true);
  });

  test.each([required, recommended])('a replacement cannot block Undo with %s', (request) => {
    const { editor } = open('');
    expect(editor.exec(edit).ok).toBe(true);
    const result = editor.exec({ type: 'replaceDocument', docx: trackedDocx(request) });
    expect(result).toMatchObject({
      ok: false,
      replaceDocument: { code: 'editNotPermitted', reason: 'protected' },
    });
    expect(editor.surface!.session.bodyText()).toBe('Xtracked');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.surface!.session.bodyText()).toBe('tracked');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(editor.surface!.session.bodyText()).toBe('Xtracked');
  });

  test('a replacement can retain an answered recommendation without asking again', () => {
    const { editor } = open(recommended);
    expect(editor.setEditingMode('editing').ok).toBe(true);
    expect(editor.exec(edit).ok).toBe(true);
    expect(editor.exec({ type: 'replaceDocument', docx: trackedDocx('') })).toMatchObject({
      ok: false,
      replaceDocument: { code: 'editNotPermitted', reason: 'protected' },
    });
    expect(editor.exec({ type: 'replaceDocument', docx: trackedDocx(recommended) }).ok).toBe(true);
    expect(editor.snapshot().writeProtection).toBeNull();
    expect(editor.surface!.session.bodyText()).toBe('tracked');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.surface!.session.bodyText()).toBe('Xtracked');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(editor.snapshot().editable).toBe(true);
  });

  test('retains the reader’s session choice across a protected file', () => {
    const { editor } = open('');
    expect(editor.setEditingMode('viewing').ok).toBe(true);
    editor.load(trackedDocx(required));
    expect(editor.snapshot().writeProtection?.kind).toBe('readOnly');
    editor.load(trackedDocx(''));
    expect(editor.snapshot().writeProtection).toBeNull();
    expect(editor.getEditingMode()).toBe('viewing');
    editor.load(trackedDocx(recommended));
    expect(editor.setEditingMode('editing').ok).toBe(true);
    editor.load(trackedDocx(''));
    expect(editor.getEditingMode()).toBe('viewing');
    editor.load(trackedDocx(''));
    expect(editor.getEditingMode()).toBe('viewing');
  });

  test('an answer applies only to this file, through remounts', () => {
    const { editor, container } = open(recommended + '<w:trackRevisions/>');
    expect(editor.setEditingMode('suggesting').ok).toBe(true);
    editor.detach();
    editor.attach(container);
    expect(editor.getEditingMode()).toBe('suggesting');
    expect(editor.snapshot().writeProtection).toBeNull();
    editor.load(trackedDocx(''));
    expect(editor.getEditingMode()).toBe('editing');

    expect(editor.setEditingMode('suggesting').ok).toBe(true);
    editor.load(trackedDocx(recommended));
    expect(editor.setEditingMode('editing').ok).toBe(true);
    editor.load(trackedDocx(''));
    expect(editor.getEditingMode()).toBe('suggesting');
  });

  test('restores host intent and then applies the next document’s restrictions', () => {
    const { editor } = open(recommended, 'suggesting');
    expect(editor.setEditingMode('editing').ok).toBe(true);
    editor.load(trackedDocx(''));
    expect(editor.getEditingMode()).toBe('suggesting');
    editor.load(trackedDocx(required));
    editor.load(trackedDocx('<w:documentProtection w:edit="forms" w:enforcement="1"/>'));
    expect(editor.getEditingMode()).toBe('editing');
    editor.load(trackedDocx(required));
    editor.load(trackedDocx('<w:documentProtection w:edit="readOnly" w:enforcement="1"/>'));
    expect(editor.getEditingMode()).toBe('viewing');
    expect(editor.exec(edit).ok).toBe(false);
  });

  test('author changes cannot turn an explicit suggestion into an untracked edit', () => {
    const { editor } = open(recommended, 'edit');
    expect(editor.setEditingMode('suggesting').ok).toBe(true);
    editor.setAuthor('Other');
    expect(editor.getEditingMode()).toBe('suggesting');
    editor.setAuthor('');
    expect(editor.getEditingMode()).toBe('suggesting');
    expect(editor.exec(edit)).toMatchObject({ ok: false, code: 'invalidArgs' });
    expect(editor.surface!.session.bodyText()).toBe('tracked');
    editor.setAuthor('Editor');
    expect(editor.getEditingMode()).toBe('suggesting');
    editor.load(trackedDocx(''));
    expect(editor.getEditingMode()).toBe('editing');
  });

  test('author changes keep an explicit editing answer until the host changes mode', () => {
    const { editor } = open(recommended, 'suggesting');
    expect(editor.setEditingMode('editing').ok).toBe(true);
    editor.setAuthor('Other');
    expect(editor.getEditingMode()).toBe('editing');
    editor.setAuthor('');
    expect(editor.snapshot().lastRejection).toBeNull();
    editor.setMode('view');
    editor.setMode('suggesting');
    editor.setAuthor('Editor');
    expect(editor.getEditingMode()).toBe('suggesting');
  });

  test('suggestions remain required when the previous reader returns without an author', () => {
    const { editor } = open('');
    expect(editor.setEditingMode('suggesting').ok).toBe(true);
    editor.load(trackedDocx(required));
    editor.setAuthor('');
    editor.load(trackedDocx(''));
    expect(editor.getEditingMode()).toBe('suggesting');
    expect(editor.snapshot().lastRejection).toContain('author');
    expect(editor.exec(edit)).toMatchObject({ ok: false, code: 'invalidArgs' });
    expect(editor.surface!.session.bodyText()).toBe('tracked');
    editor.setAuthor('Other');
    expect(editor.getEditingMode()).toBe('suggesting');
    expect(editor.snapshot().lastRejection).toBeNull();
    expect(editor.exec(edit).ok).toBe(true);
  });

  test('an arriving author clears a refusal without accepting the file recommendation', () => {
    const { editor } = open(recommended);
    editor.setAuthor('');
    expect(editor.setEditingMode('suggesting').ok).toBe(false);
    expect(editor.snapshot().lastRejection).toContain('author');
    editor.setAuthor('Other');
    expect(editor.snapshot().lastRejection).toBeNull();
    expect(editor.getEditingMode()).toBe('viewing');
    expect(editor.snapshot().writeProtection?.kind).toBe('recommended');
    expect(editor.exec(edit).ok).toBe(false);
    editor.load(trackedDocx(''));
    expect(editor.getEditingMode()).toBe('editing');
    expect(editor.snapshot().lastRejection).toBeNull();
  });

  test('does not offer an edit that the document forbids', () => {
    const { editor } = open(
      recommended + '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>'
    );
    expect(editor.snapshot().writeProtection?.kind).toBe('readOnly');
    expect(editor.setEditingMode('editing').ok).toBe(false);
    expect(editor.exec({ type: 'toggleDocumentProtection' }).ok).toBe(false);
    expect(editor.exec(edit).ok).toBe(false);
  });
});
