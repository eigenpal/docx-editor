// The displayed mark of the open note follows a relayout that no edit causes.
//
// With numbering that restarts on each page (numRestart, CT_NumRestart; ECMA-376 Part 1,
// 17.11.19), the mark of a footnote reference (footnoteReference, CT_FtnEdnRef, 17.11.14) is its
// place among the references on its page. New font metrics can move the reference to another
// page, with no document revision and no caret move. The editor must still tell a host, so the
// label that names the open note does not keep the old mark.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import {
  eachPageNoteSource,
  measureWith,
  MOVING_NOTE,
} from './note-display-mark-relayout.fixture.ts';

const open: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of open.splice(0)) editor.destroy();
});

test('new font metrics that renumber the open note notify the host', async () => {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: eachPageNoteSource(),
  });
  open.push(editor);
  if (!editor.surface) throw new Error('surface failed to mount');
  measureWith(editor, 3);
  const scopeId = MOVING_NOTE;
  editor.setActiveScope({ kind: 'note', id: scopeId });
  expect(editor.getActiveScope()).toEqual({ kind: 'note', id: scopeId });
  expect(editor.getNoteDisplayMark(scopeId)).toBe('2');
  const pages = editor.surface.state().pageCount;
  const revision = editor.surface.session.packageRevision();

  const heard: (string | null)[] = [];
  editor.on('selectionChange', () => heard.push(editor.getNoteDisplayMark(scopeId)));
  editor.on('change', () => heard.push('change'));
  measureWith(editor, 6);
  await Promise.resolve();

  // Only the layout moved: the same revision, the same page count, the same open note.
  expect(editor.surface.session.packageRevision()).toBe(revision);
  expect(editor.surface.state().pageCount).toBe(pages);
  expect(editor.getActiveScope()).toEqual({ kind: 'note', id: scopeId });
  expect(heard).toEqual(['1']);

  // And back: the narrow metrics put the note on page 1 again.
  measureWith(editor, 3);
  await Promise.resolve();
  expect(heard).toEqual(['1', '2']);
});

test('opening and closing a note notifies the host once each', async () => {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: eachPageNoteSource(),
  });
  open.push(editor);
  if (!editor.surface) throw new Error('surface failed to mount');
  measureWith(editor, 3);
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));

  const heard: (string | null)[] = [];
  editor.on('selectionChange', () => heard.push(editor.getNoteDisplayMark(MOVING_NOTE)));
  // The mark goes from null (no note open) to the open note's mark in the same move.
  editor.setActiveScope({ kind: 'note', id: MOVING_NOTE });
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(heard).toEqual(['2']);

  editor.setActiveScope({ kind: 'body' });
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(heard).toEqual(['2', '2']);
});

test('the snapshot carries the open note and its mark, and reads them without a flush', async () => {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: eachPageNoteSource(),
  });
  open.push(editor);
  const surface = editor.surface;
  if (!surface) throw new Error('surface failed to mount');
  // `getNoteDisplayMark` reaches this read, and it lays out pending input first. A host derives
  // the snapshot in a render, so the snapshot must never take that path.
  const flushingRead = surface.noteDisplayMark.bind(surface);
  let flushingReads = 0;
  surface.noteDisplayMark = (scopeId) => (flushingReads++, flushingRead(scopeId));
  measureWith(editor, 3);
  expect(editor.snapshot().activeNote).toBeNull();

  editor.setActiveScope({ kind: 'note', id: MOVING_NOTE });
  const first = editor.snapshot().activeNote;
  expect(first).toEqual({ kind: 'note', id: MOVING_NOTE, displayMark: '2' });
  editor.setZoom(1.1);
  expect(editor.snapshot().activeNote).toBe(first!);

  measureWith(editor, 6);
  await Promise.resolve();
  expect(editor.snapshot().activeNote).toEqual({ kind: 'note', id: MOVING_NOTE, displayMark: '1' });
  editor.setActiveScope({ kind: 'body' });
  expect(editor.snapshot().activeNote).toBeNull();
  expect(flushingReads).toBe(0);
});

test('a font change moves the caret page without changing the total or opening a note', async () => {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: eachPageNoteSource(),
  });
  open.push(editor);
  measureWith(editor, 3);
  const surface = editor.surface!;
  const at = { paragraphId: surface.session.paragraphIds()[5]!, offset: 1 };
  surface.setSelection({ anchor: at, head: at });
  await Promise.resolve();
  expect(editor.snapshot().page).toEqual({ current: 1, total: 2 });
  const pages: number[] = [];
  editor.on('selectionChange', () => pages.push(editor.snapshot().page.current));
  measureWith(editor, 6);
  await Promise.resolve();
  expect(editor.snapshot().page).toEqual({ current: 2, total: 2 });
  expect(pages).toEqual([2]);
});
