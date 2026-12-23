// Shared editor adapter for the two synthetic experiments.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import * as Y from 'yjs';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint, type OoxmlPackage } from '@docx-editor.dev/core/store';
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
  WML,
} from '@docx-editor.dev/pro/collaboration/__tests__/document-support.ts';
import { playUntilDelivery, type Scenario, type Edit } from './cases.ts';
import { replayHistory, type HistoryCase, type HistoryObservation } from './history.ts';
import type { ObserveRead, ReplayText } from './readings.ts';

export function mount(peer: Peer, author: string) {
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
    author,
    room: peer.ydoc,
    close() {
      editor.destroy();
      container.remove();
    },
  };
}

const lines = (editor: DocxEditorInstance) => editor.surface!.session.bodyText().split('\n');

// Compute the local result before the editor can clamp an invalid position.
// The pilot only erases single ASCII characters.
function afterEdit(before: string[], action: Edit) {
  const [kind, row] = action;
  const text = before[row];
  assert(text !== undefined, 'Missing paragraph for ' + JSON.stringify(action));
  if (kind === 'join') {
    assert(row > 0, 'No preceding paragraph');
    before.splice(row - 1, 2, before[row - 1]! + text);
  } else {
    const offset = action[2];
    assert(offset >= 0 && offset <= text.length, 'Invalid offset for ' + JSON.stringify(action));
    const left = text.slice(0, offset);
    const right = text.slice(offset);
    if (kind === 'type') before[row] = left + action[3] + right;
    else if (kind === 'split') before.splice(row, 1, left, right);
    else {
      assert(offset > 0, 'Erasing a character cannot join paragraphs');
      before[row] = left.slice(0, -1) + right;
    }
  }
  return before;
}

export function apply(editor: DocxEditorInstance, action: Edit) {
  const expected = afterEdit(lines(editor), action);
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[action[1]]!;
  assert(paragraphId);
  const position = {
    paragraphId,
    offset: action[0] === 'join' ? 0 : action[2],
  };
  surface.setSelection({ anchor: position, head: position });
  if (action[0] === 'type') assert(editor.exec({ type: 'insertText', text: action[3] }).ok);
  else if (action[0] === 'split') assert(editor.exec({ type: 'splitParagraph' }).ok);
  else surface.deleteBackward();
  assert.deepEqual(lines(editor), expected, 'Wrong local result for ' + JSON.stringify(action));
}

// The fixtures set direct w:b (CT_OnOff, ECMA-376 Part 1, 17.3.2.1) only.
function boldText(pkg: OoxmlPackage) {
  return collectKind(pkg, 'run')
    .filter((run) =>
      run.children.some(
        (p) =>
          p.kind !== 'textValue' &&
          p.localName === 'rPr' &&
          p.children.some(
            (b) =>
              b.kind !== 'textValue' &&
              b.namespaceUri === WML &&
              b.localName === 'b' &&
              !b.attributes.some(
                (attr) => attr.localName === 'val' && ['false', 'off', '0'].includes(attr.value)
              )
          )
      )
    )
    .map(nodeText)
    .join('');
}

// A comparison checks agreement. Only the independent schedule supplies expectations.
type Value = string | string[];
function compare(field: string, a: string, left: Value, b: string, right: Value) {
  if (isDeepStrictEqual(left, right)) return;
  const values = JSON.stringify({ [a]: left, [b]: right });
  throw new Error(field + ' differs between ' + a + ' and ' + b + '. ' + values);
}

const saved = async (
  editor: DocxEditorInstance,
  label: string,
  reference: string,
  paragraphs: string[],
  bold?: string,
  sample?: (view: ReplayText) => void
) => {
  let pkg: OoxmlPackage;
  try {
    pkg = loadPackage(new Uint8Array(await editor.save()));
  } catch (error) {
    throw new Error('Cannot save or reopen at ' + label + '. ' + String(error), { cause: error });
  }
  // Read the reopened w:p elements (CT_P, ECMA-376 Part 1 §17.3.1.22)
  // and w:t content (CT_Text, §17.3.3.31) once. Keep the actual export
  // visible in the trace even if it differs from the live editor.
  const actual = collectKind(pkg, 'paragraph').map(nodeText);
  const marked = bold === undefined ? undefined : boldText(pkg);
  sample?.({ paragraphs: actual, ...(marked !== undefined && { bold: marked }) });
  compare('text', reference, paragraphs, label, actual);
  if (bold !== undefined) compare('bold text', reference, bold, label, marked!);
  const fingerprint = canonicalOoxmlFingerprint(pkg.parts.get(pkg.mainDocumentPart)!);
  return { fingerprint, pkg, editor };
};

type Mounted = ReturnType<typeof mount>;

export async function compareReaders(
  checkpoint: string,
  live: Mounted[],
  fresh: Mounted,
  observe?: ObserveRead,
  checkBold = false
) {
  const reference = checkpoint + '/' + live[0]!.author;
  const first = live[0]!.editor;
  const paragraphs = lines(first);
  const bold = checkBold ? boldText(first.surface!.session.currentPackage()) : '';
  let fingerprint: string | undefined;
  for (const mounted of [...live, fresh]) {
    const { editor, room } = mounted;
    const reader = mounted === fresh ? 'fresh' : mounted.author;
    const label = checkpoint + '/' + reader;
    const actual = editor === first ? paragraphs : lines(editor);
    // A w:b (CT_OnOff, §17.3.2.1) in w:rPr (CT_RPr, §17.3.2.28) can
    // disappear from a w:r (CT_R, §17.3.2.25) without changing its text.
    const marked =
      editor === first || !checkBold ? bold : boldText(editor.surface!.session.currentPackage());
    const sample = observe?.sample;
    sample?.(
      { checkpoint, reader, view: 'live' },
      { paragraphs: actual, ...(checkBold && { bold: marked }) }
    );
    if (editor !== first) {
      compare('live text', reference, paragraphs, label, actual);
      if (checkBold) compare('live bold text', reference, bold, label, marked);
    }
    observe?.({ checkpoint, reader, editor, room, view: 'live' });
    const reopened = await saved(
      editor,
      label + '/DOCX',
      reference + '/live',
      paragraphs,
      checkBold ? bold : undefined,
      sample && ((value) => sample({ checkpoint, reader, view: 'DOCX' }, value))
    );
    fingerprint ??= reopened.fingerprint;
    assert(
      reopened.fingerprint === fingerprint,
      'DOCX differs between ' + reference + ' and ' + label
    );
    // Identify the editor that actually saved the bytes, including on a repeated view.
    observe?.({
      checkpoint,
      reader,
      editor: reopened.editor,
      room,
      view: 'DOCX',
      reopened: reopened.pkg,
    });
  }
  return { paragraphs, bold };
}

export function documentBody(paragraphs: readonly string[]) {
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
    const left = await saved(alice.editor, 'join/Alice/DOCX', 'join/plan', expected);
    const right = await saved(bob.editor, 'join/Bob/DOCX', 'join/plan', expected);
    assert.equal(left.fingerprint, right.fingerprint);
    return update.byteLength;
  } finally {
    alice.close();
    bob.close();
    harness.cleanup();
  }
}

// A restoring split follows the store's paragraph properties. ECMA-376 Part 1
// w:pPr (CT_PPr, §17.3.1.26), w:jc (CT_Jc, §17.3.1.13), w:val (ST_Jc, §17.18.44).
export async function checkSplitAlignment(ids: { alice: number; bob: number }) {
  const xml =
    '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>A</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:jc w:val="end"/></w:pPr><w:r><w:t>B</w:t></w:r></w:p>';
  const harness = createPeerHarness('split-alignment', { offlineEditing: true }, ids);
  const pair = await harness.pair(zipDocument(xml));
  const a = mount(pair.alice, 'Alice');
  const b = mount(pair.bob, 'Bob');
  const state = (pkg: OoxmlPackage) =>
    collectKind(pkg, 'paragraph').map((p) => {
      const props = p.children.find((c) => c.kind === 'paragraphProperties');
      assert(props && props.kind !== 'textValue');
      const jc = props.children.find((c) => c.kind !== 'textValue' && c.localName === 'jc');
      assert(jc && jc.kind !== 'textValue');
      return [nodeText(p), jc.attributes.find((a) => a.localName === 'val')?.value];
    });
  try {
    assert.deepEqual(state(b.editor.surface!.session.currentPackage()), [
      ['A', 'center'],
      ['B', 'end'],
    ]);
    apply(b.editor, ['join', 1]);
    pair.bob.room.session.flushPendingJournals();
    assert.deepEqual(state(a.editor.surface!.session.currentPackage()), [['AB', 'center']]);
    apply(a.editor, ['split', 0, 1]);
    pair.alice.room.session.flushPendingJournals();
    const fresh = mount(await harness.joinDetached(pair.bob, 'fresh'), 'Fresh');
    try {
      for (const { editor } of [a, b, fresh]) {
        const expected = [
          ['A', 'center'],
          ['B', 'center'],
        ];
        assert.deepEqual(state(editor.surface!.session.currentPackage()), expected);
        assert.deepEqual(state(loadPackage(new Uint8Array(await editor.save()))), expected);
      }
    } finally {
      fresh.close();
    }
  } finally {
    a.close();
    b.close();
    harness.cleanup();
  }
}

export async function editorReplay(
  scenario: Scenario,
  ids: { alice: number; bob: number },
  observe?: ObserveRead
) {
  const xml = documentBody(scenario.seed);
  const harness = createPeerHarness('paragraph-breaks', { offlineEditing: true }, ids);
  const pair = await harness.pair(zipDocument(xml));
  const a = mount(pair.alice, 'Alice');
  const b = mount(pair.bob, 'Bob');
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const checkpoint = async (label: string, recipient?: 'alice' | 'bob') => {
    flush();
    const live = recipient ? [recipient === 'alice' ? a : b] : [a, b];
    const fresh = mount(await harness.joinDetached(pair[recipient ?? 'alice'], label), label);
    try {
      return (await compareReaders(label, live, fresh, observe)).paragraphs;
    } finally {
      fresh.close();
    }
  };
  try {
    pair.pause();
    const { to, resume } = playUntilDelivery(
      scenario,
      (edit) => {
        apply(a.editor, edit);
        flush();
      },
      (edit) => {
        apply(b.editor, edit);
        flush();
      }
    );
    if (to) {
      const from = to === 'alice' ? 'bob' : 'alice';
      Y.applyUpdate(pair[to].ydoc, Y.encodeStateAsUpdate(pair[from].ydoc), 'relay');
    }
    const { ready, result } = resume(to && (await checkpoint('received', to)));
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

export async function checkEditorHistory(
  scenario: HistoryCase,
  observation?: HistoryObservation,
  observe?: ObserveRead
) {
  const { alice, bob, carol } = scenario;
  const harness = createPeerHarness(
    'paragraph-history',
    { offlineEditing: true },
    { alice, bob, carol }
  );
  const pair = await harness.pair(
    zipDocument(documentBody(['A', scenario.source === 'original' ? 'XY' : '']))
  );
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
      erase(row: number, offset: number) {
        apply(editor, ['erase', row, offset]);
        flush();
      },
      bold(row: number, offset: number) {
        const surface = editor.surface!;
        const paragraphId = surface.session.paragraphIds()[row]!;
        assert(paragraphId && lines(editor)[row]?.[offset] === 'X');
        surface.setSelection({
          anchor: { paragraphId, offset },
          head: { paragraphId, offset: offset + 1 },
        });
        assert(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok);
        flush();
        assert.equal(boldText(surface.session.currentPackage()), 'X');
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
      async (readers, checkpoint) => {
        const first = readers[0]!;
        const fresh = mount(await harness.joinDetached(first.peer, 'fresh'), 'Fresh');
        try {
          return await compareReaders(checkpoint, readers, fresh, observe, true);
        } finally {
          fresh.close();
        }
      },
      'client',
      observation
    );
  } finally {
    a.close();
    b.close();
    c.close();
    harness.cleanup();
  }
}
