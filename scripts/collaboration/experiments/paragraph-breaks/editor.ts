// Shared editor adapter for the two synthetic experiments.
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint } from '@docx-editor.dev/core/store';
import { escapeXml } from '@docx-editor.dev/core/store/package/sinks.ts';
import { collaborationModule, reviewModule } from '@docx-editor.dev/pro';
import {
  createPeerHarness,
  zipDocument,
  type Peer,
} from '@docx-editor.dev/pro/collaboration/__tests__/document-peer-support.ts';
import {
  collectKind,
  loadPackage,
  nodeText,
} from '@docx-editor.dev/pro/collaboration/__tests__/document-support.ts';
import { play, type Scenario, type Edit } from './cases.ts';
import { replayHistory, type HistoryCase } from './history.ts';

function mount(peer: Peer, author: string) {
  peer.detach();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = createDocxEditor({
    container,
    author,
    document: peer.room.document,
    fonts: [],
    modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
  });
  return {
    editor,
    close() {
      editor.destroy();
      container.remove();
    },
  };
}

function apply(editor: DocxEditorInstance, action: Edit) {
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[action[1]]!;
  assert(paragraphId);
  const position = { paragraphId, offset: action[0] === 'join' ? 0 : action[2] };
  surface.setSelection({ anchor: position, head: position });
  if (action[0] === 'type') assert(editor.exec({ type: 'insertText', text: action[3] }).ok);
  else if (action[0] === 'split') assert(editor.exec({ type: 'splitParagraph' }).ok);
  else {
    const before = surface.session.bodyText();
    surface.deleteBackward();
    assert.notEqual(surface.session.bodyText(), before);
  }
}

const lines = (editor: DocxEditorInstance) => editor.surface!.session.bodyText().split('\n');
const saved = async (editor: DocxEditorInstance, expected: string[]) => {
  const pkg = loadPackage(new Uint8Array(await editor.save()));
  assert.deepEqual(collectKind(pkg, 'paragraph').map(nodeText), expected, 'Reopen differs');
  return canonicalOoxmlFingerprint(pkg.parts.get(pkg.mainDocumentPart)!);
};

function documentBody(paragraphs: readonly string[]) {
  // w:p (CT_P, ECMA-376 Part 1 §17.3.1.22), w:r (CT_R, §17.3.2.25),
  // and w:t (CT_Text, §17.3.3.31). Only the rich editor produces a DOCX.
  return paragraphs
    .map((s) =>
      s ? '<w:p><w:r><w:t xml:space="preserve">' + escapeXml(s) + '</w:t></w:r></w:p>' : '<w:p/>'
    )
    .join('');
}

/** Bytes from Bob's pre-join state vector. The measurement excludes network traffic. */
export async function editorJoinBytes(paragraphs: [string, string]) {
  const harness = createPeerHarness('single-join', { offlineEditing: true }, { alice: 1, bob: 2 });
  const pair = await harness.pair(zipDocument(documentBody(paragraphs)));
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  try {
    pair.pause();
    const before = Y.encodeStateVector(pair.bob.ydoc);
    apply(bob.editor, ['join', 1]);
    pair.bob.room.session.flushPendingJournals();
    const update = Y.encodeStateAsUpdate(pair.bob.ydoc, before);
    pair.resume();
    const expected = [paragraphs.join('')];
    for (const { editor } of [alice, bob]) assert.deepEqual(lines(editor), expected);
    assert.equal(await saved(alice.editor, expected), await saved(bob.editor, expected));
    return update.byteLength;
  } finally {
    alice.close();
    bob.close();
    harness.cleanup();
  }
}

export async function editorReplay(scenario: Scenario, ids: { alice: number; bob: number }) {
  const xml = documentBody(scenario.seed);
  const harness = createPeerHarness('paragraph-breaks', { offlineEditing: true }, ids);
  const pair = await harness.pair(zipDocument(xml));
  const a = mount(pair.alice, 'Alice');
  const b = mount(pair.bob, 'Bob');
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const checkpoint = async (label: string) => {
    flush();
    const expected = lines(a.editor);
    const fresh = mount(await harness.joinDetached(pair.alice, label), label);
    try {
      assert.deepEqual(lines(b.editor), expected, 'Live readers differ');
      assert.deepEqual(lines(fresh.editor), expected, 'Fresh reader differs');
      assert.equal(
        await saved(a.editor, expected),
        await saved(b.editor, expected),
        'DOCX content differs'
      );
      return expected;
    } finally {
      fresh.close();
    }
  };
  try {
    pair.pause();
    const { ready, result } = play(
      scenario,
      (edit) => {
        apply(a.editor, edit);
        flush();
      },
      (edit) => {
        apply(b.editor, edit);
        flush();
      },
      () => {
        Y.applyUpdate(pair.bob.ydoc, Y.encodeStateAsUpdate(pair.alice.ydoc), 'relay');
        flush();
        return lines(b.editor);
      }
    );
    if (!ready) return result;
    pair.resume();
    const joined = await checkpoint('joined');
    assert(b.editor.exec({ type: 'undo' }).ok);
    const undone = await checkpoint('undone');
    assert(b.editor.exec({ type: 'redo' }).ok);
    const redone = await checkpoint('redone');
    return { ...result, joined, undone, redone };
  } finally {
    a.close();
    b.close();
    harness.cleanup();
  }
}

export async function checkEditorHistory(scenario: HistoryCase) {
  const { alice, bob, carol } = scenario;
  const harness = createPeerHarness(
    'paragraph-history',
    { offlineEditing: true },
    { alice, bob, carol }
  );
  const pair = await harness.pair(zipDocument('<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p/>'));
  pair.pause();
  const author = (peer: Peer, name: string) => {
    const mounted = mount(peer, name);
    const editor = mounted.editor;
    const flush = () => peer.room.session.flushPendingJournals();
    return {
      ...mounted,
      peer,
      join() {
        apply(editor, ['join', 1]);
        flush();
      },
      type(row: number, offset: number, value: string) {
        apply(editor, ['type', row, offset, value]);
        flush();
      },
      undo() {
        assert(editor.exec({ type: 'undo' }).ok);
        flush();
      },
      redo() {
        assert(editor.exec({ type: 'redo' }).ok);
        flush();
      },
    };
  };
  const a = author(pair.alice, 'Alice');
  const b = author(pair.bob, 'Bob');
  const c = author(await harness.joinDetached(pair.alice, 'carol'), 'Carol');
  try {
    return await replayHistory(
      scenario,
      a,
      b,
      c,
      (from, to) => {
        Y.applyUpdate(to.peer.ydoc, Y.encodeStateAsUpdate(from.peer.ydoc), 'relay');
        to.peer.room.session.flushPendingJournals();
      },
      async (readers) => {
        const first = readers[0]!;
        const fresh = mount(await harness.joinDetached(first.peer, 'fresh'), 'Fresh');
        try {
          const paragraphs = lines(first.editor);
          const fingerprint = await saved(first.editor, paragraphs);
          for (const reader of [...readers.slice(1), fresh]) {
            assert.deepEqual(lines(reader.editor), paragraphs, 'Readers differ');
            assert.equal(
              await saved(reader.editor, paragraphs),
              fingerprint,
              'Saved content differs'
            );
          }
          return paragraphs;
        } finally {
          fresh.close();
        }
      }
    );
  } finally {
    a.close();
    b.close();
    c.close();
    harness.cleanup();
  }
}
