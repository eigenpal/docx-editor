// A collaboration session can supply the document that an editor opens. The editor then needs
// no bytes from its host, and reads none.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { EditorCollaborationSession } from '@docx-editor.dev/core/collaboration';
import { readOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import type { EditorDiagnostic } from '../../contracts/diagnostics.ts';
import { createDocxEditor, type DocxEditorConfig } from '../docx-editor.ts';
import { roomDocument, roomDocumentSize } from '../room-document.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

const editors: ReturnType<typeof createDocxEditor>[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function packageOf(bytes: Uint8Array): OoxmlPackage {
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

/** A session that offers `openingPackage`, and wrote the file `wrote`. */
function session(
  openingPackage?: () => OoxmlPackage,
  wrote?: Uint8Array
): EditorCollaborationSession {
  return {
    documentId: 'room',
    sessionId: 'room-session',
    identity: { actorId: 'local', name: 'Local' },
    status: () => 'ready',
    statusSnapshot: () =>
      Object.freeze({ status: 'ready' as const, reason: undefined, lastFailure: undefined }),
    subscribeStatus: () => () => {},
    attach: () => () => {},
    ...(openingPackage ? { openingPackage, wroteDocument: (file) => file === wrote } : {}),
    gateOperations: () => null,
    canUndo: () => false,
    canRedo: () => false,
    undo: () => false,
    redo: () => false,
    setLocalSelection: () => {},
    participants: () => [],
    subscribeParticipants: () => () => {},
    remoteSelections: () => [],
    subscribeRemoteSelections: () => () => {},
    flushPendingJournals: () => {},
    destroy: () => {},
  };
}

function open(shared: EditorCollaborationSession, config: Partial<DocxEditorConfig> = {}) {
  const opens: EditorDiagnostic[] = [];
  const editor = createDocxEditor({
    fonts: [],
    modules: [
      { id: 'collaboration', collaboration: { session: shared } },
      {
        id: 'events',
        onDiagnostic: (event) => void (event.kind === 'document.open' && opens.push(event)),
      },
    ],
    ...config,
  });
  editors.push(editor);
  const errors: string[] = [];
  editor.on('error', (error) => errors.push(error.code));
  editor.attach(document.createElement('div'));
  return { editor, errors, opens };
}

const text = (editor: ReturnType<typeof createDocxEditor>) =>
  editor.surface?.session.storyText({ kind: 'body' }) ?? null;

const room = packageOf(docx(paragraph('Room')));

describe('the document of a collaboration session', () => {
  test('opens without a document from the host, with the IDs of the room', () => {
    const { editor, errors, opens } = open(session(() => room));
    expect(text(editor)).toBe('Room');
    expect(errors).toEqual([]);
    expect(opens).toHaveLength(1);
    expect(opens[0]).toMatchObject({ outcome: 'opened', sizeBucket: '0-64KiB' });
    expect(editor.surface!.session.currentPackage().parts.get('/word/document.xml')!.root.id).toBe(
      room.parts.get('/word/document.xml')!.root.id
    );
  });

  test('opens in place of the file that the room wrote', () => {
    const wrote = docx(paragraph('Written'));
    const { editor } = open(
      session(() => room, wrote),
      { document: wrote }
    );
    expect(text(editor)).toBe('Room');
    editor.load(docx(paragraph('Loaded')));
    expect(text(editor)).toBe('Loaded');
    editor.load(wrote);
    expect(text(editor)).toBe('Room');
  });

  test('does not hide a damaged file of the host', () => {
    const { editor, errors } = open(session(() => room));
    editor.load(new TextEncoder().encode('not a zip'));
    expect(editor.snapshot().openFailure).toEqual({ code: 'open.zip-corrupt', reason: 'damaged' });
    expect(errors).toHaveLength(1);
  });

  test('is read at each mount', () => {
    let shown = room;
    const wrote = docx(paragraph('Written'));
    const { editor } = open(session(() => shown, wrote));
    expect(text(editor)).toBe('Room');
    shown = packageOf(docx(paragraph('Later')));
    editor.load(wrote);
    expect(text(editor)).toBe('Later');
  });

  test('leaves a session that offers none to the bytes of the host', () => {
    expect(text(open(session(), { document: docx(paragraph('Host')) }).editor)).toBe('Host');
    const empty = open(session());
    expect(empty.editor.surface).toBeNull();
    expect(empty.errors).toEqual([]);
    expect(empty.opens).toEqual([]);
  });

  test('falls back to the file that the room wrote, else reports a refusal', () => {
    const parts = new Map(room.parts);
    parts.delete('/word/document.xml');
    const wrote = docx(paragraph('Written'));
    const broken = session(() => ({ ...room, parts, partBytes: new Map() }), wrote);
    expect(text(open(broken, { document: wrote }).editor)).toBe('Written');
    const refused = open(broken);
    expect(refused.editor.surface).toBeNull();
    expect(refused.errors).toHaveLength(1);
    expect(refused.opens).toMatchObject([{ outcome: 'rejected' }]);
  });

  test('a large one opens in steps after a painted frame', async () => {
    const line = paragraph('A line of ordinary text in a long document. '.repeat(8));
    const long = packageOf(docx(line.repeat(6000)));
    const { editor, errors } = open(session(() => long));
    expect(editor.snapshot().isOpening).toBe(true);
    expect(editor.surface).toBeNull();
    for (let i = 0; i < 400 && !editor.surface; i += 1) await Bun.sleep(5);
    expect(editor.surface!.session.paragraphIds()).toHaveLength(6000);
    expect(errors).toEqual([]);
  });

  test('has a size without a DOCX file', () => {
    const standIn = roomDocument(session(() => room))!;
    const size = roomDocumentSize(standIn)!;
    expect(size.mainPart).toBeGreaterThan(50);
    expect(size.total).toBeGreaterThan(size.mainPart);
    expect(roomDocumentSize(docx(paragraph('File')))).toBeNull();
    expect(roomDocument(session())).toBeUndefined();
    expect(roomDocument(undefined)).toBeUndefined();
  });
});
