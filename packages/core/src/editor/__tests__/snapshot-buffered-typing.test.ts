// A snapshot read while typed text waits in the input buffer. Reading layout during the
// derive lands the buffered keystrokes; the snapshot must describe the state they moved to,
// not cache a mix of values read before and after the flush.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx } from './paginated-surface-fixtures.ts';

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

test('a snapshot read that lands buffered typing reports the typed state', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    document: docx(p('Hello world')),
    container,
  }) as DocxEditorInstance;
  try {
    const [first] = editor.surface!.session.paragraphIds();
    editor.exec({
      type: 'setSelection',
      range: { anchor: { blockId: first!, offset: 5 }, head: { blockId: first!, offset: 5 } },
    });
    expect(editor.snapshot().canUndo).toBe(false);
    editor.surface!.enqueueType('XYZ');
    // Something else ticks the snapshot before the input buffer's timer fires.
    editor.setZoom(1.5);
    const snapshot = editor.snapshot();
    const live = editor.surface!.state();
    expect(snapshot.canUndo).toBe(live.canUndo);
    expect(snapshot.canUndo).toBe(true);
    expect(snapshot.selectionRange?.head.offset).toBe(live.selection.head.offset);
    expect(editor.snapshot()).toBe(snapshot);
  } finally {
    editor.destroy();
    container.remove();
  }
});

/** Starts with keys in the input buffer and a snapshot version that no read derived yet. */
function editorWithBufferedKeys(body = p('Hello world')) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    document: docx(body),
    container,
  }) as DocxEditorInstance;
  const [first] = editor.surface!.session.paragraphIds();
  editor.exec({
    type: 'setSelection',
    range: { anchor: { blockId: first!, offset: 5 }, head: { blockId: first!, offset: 5 } },
  });
  editor.snapshot();
  const heard: string[] = [];
  let reading = false;
  // `change` only: a `selectionChange` listener makes the zoom tick derive the snapshot.
  editor.on('change', () => heard.push(reading ? 'change during read' : 'change'));
  editor.surface!.enqueueType('XYZ');
  // A state tick that derives nothing, as a publish that moves nothing does.
  editor.setZoom(1.5);
  const read = <T>(run: () => T): T => {
    reading = true;
    try {
      return run();
    } finally {
      reading = false;
    }
  };
  const dispose = () => {
    editor.destroy();
    container.remove();
  };
  return { editor, heard, read, dispose };
}

test('a snapshot read that lands buffered typing notifies listeners after the read', async () => {
  const { editor, heard, read, dispose } = editorWithBufferedKeys();
  try {
    expect(heard).toEqual([]);
    const snapshot = read(() => editor.snapshot());
    // The read returns the state after the keys it landed.
    expect(snapshot.canUndo).toBe(true);
    expect(snapshot.selectionRange?.head.offset).toBe(8);
    expect(heard).toEqual([]);
    await Promise.resolve();
    expect(heard).toEqual(['change']);
  } finally {
    dispose();
  }
});

const LANDING_READS: ReadonlyArray<readonly [string, (editor: DocxEditorInstance) => unknown]> = [
  ['isActive', (editor) => editor.isActive({ type: 'toggleBold' })],
  ['getSelectionFormatting', (editor) => editor.getSelectionFormatting()],
  ['getSelectedImage', (editor) => editor.getSelectedImage()],
  ['getCurrentPage', (editor) => editor.getCurrentPage()],
  ['getPageGeometry', (editor) => editor.getPageGeometry()],
  ['getSelectionRange', (editor) => editor.getSelectionRange()],
  ['isActive for a list', (editor) => editor.isActive({ type: 'toggleList', kind: 'bullet' })],
];

for (const [name, landingRead] of LANDING_READS) {
  test(`${name} lands buffered typing and notifies listeners after the read`, async () => {
    const { editor, heard, read, dispose } = editorWithBufferedKeys();
    try {
      read(() => landingRead(editor));
      expect(editor.surface!.state().selection.head.offset).toBe(8);
      expect(heard).toEqual([]);
      await Promise.resolve();
      expect(heard).toEqual(['change']);
    } finally {
      dispose();
    }
  });
}

test('getSelectedTable lands buffered typing in a cell and notifies listeners after the read', async () => {
  const cell = `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${p('Hello world')}</w:tc>`;
  const table = `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${cell}</w:tr></w:tbl>`;
  const { editor, heard, read, dispose } = editorWithBufferedKeys(table + p(''));
  try {
    expect(read(() => editor.getSelectedTable())).not.toBeNull();
    expect(editor.surface!.state().selection.head.offset).toBe(8);
    expect(heard).toEqual([]);
    await Promise.resolve();
    expect(heard).toEqual(['change']);
  } finally {
    dispose();
  }
});

test('a selection report that lands buffered typing delivers the change first', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    document: docx(p('Hello world')),
    container,
  }) as DocxEditorInstance;
  try {
    const [first] = editor.surface!.session.paragraphIds();
    editor.exec({
      type: 'setSelection',
      range: { anchor: { blockId: first!, offset: 5 }, head: { blockId: first!, offset: 5 } },
    });
    const heard: string[] = [];
    editor.on('change', () => heard.push('change'));
    editor.on('selectionChange', (snapshot) =>
      heard.push(`selection:${snapshot.selectionRange?.head.offset}`)
    );
    editor.surface!.enqueueType('XYZ');
    // Not a render read: the zoom report derives the snapshot, which lands the keys.
    editor.setZoom(1.5);
    expect(heard[0]).toBe('change');
    expect(heard).toContain('selection:8');
    expect(heard.indexOf('change')).toBeLessThan(heard.indexOf('selection:8'));
  } finally {
    editor.destroy();
    container.remove();
  }
});
