/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A participant composes with an input method while the caret is inside struck text (`w:del`,
// ECMA-376 Part 1, 17.13.5.14). The composed text lands after the deletion, and the caret goes
// to its end, so the next key follows it. Both replicas converge through a peer typing during
// the composition, decisions on the deletion, undo and redo, a reconnect, and save and reopen.
import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';
import { packageFingerprint } from './document-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

/** "Head " + struck "ClaXYZuse" [5,14) + " tail". */
const BODY =
  '<w:p><w:r><w:t xml:space="preserve">Head </w:t></w:r>' +
  '<w:del w:id="7" w:author="Carol" w:date="2026-03-26T11:00:00Z">' +
  '<w:r><w:delText>ClaXYZuse</w:delText></w:r></w:del>' +
  '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>';

type Editor = ReturnType<typeof createDocxEditor>;

async function room() {
  const harness = createPeerHarness('composition-beside-deletion', { offlineEditing: true });
  const pair = await harness.pair(zipDocument(BODY));
  const containers: HTMLElement[] = [];
  const mount = (peer: Peer, author: string): Editor => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    containers.push(container);
    return createDocxEditor({
      author,
      container,
      fonts: [],
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
  };
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  const sync = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  return {
    pair,
    alice,
    bob,
    bobPages: containers[1]!.querySelector<HTMLElement>('.docx-pages')!,
    sync,
    close() {
      alice.destroy();
      bob.destroy();
      for (const container of containers) container.remove();
      harness.cleanup();
    },
  };
}

function caret(editor: Editor, offset: number): void {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

function compositionEvent(type: string, data = ''): CompositionEvent {
  const event = new CompositionEvent(type, { bubbles: true });
  Object.defineProperty(event, 'data', { value: data, configurable: true });
  return event;
}

/**
 * Start a composition and write its steps where the DOM caret is, as a browser does.
 * The returned function ends it.
 */
function beginComposition(pages: HTMLElement, steps: readonly string[]): () => void {
  pages.dispatchEvent(compositionEvent('compositionstart'));
  const node = document.getSelection()!.focusNode as Text;
  const start = document.getSelection()!.focusOffset;
  const head = node.data.slice(0, start);
  const tail = node.data.slice(start);
  for (const step of steps) {
    pages.dispatchEvent(compositionEvent('compositionupdate', step));
    node.data = head + step + tail;
    document.getSelection()!.setBaseAndExtent(node, start + step.length, node, start + step.length);
    pages.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: step })
    );
  }
  return () => pages.dispatchEvent(compositionEvent('compositionend', steps.at(-1)!));
}

function compose(editor: Editor, pages: HTMLElement, steps: readonly string[]): void {
  beginComposition(pages, steps)();
  editor.surface!.flushPendingInput();
}

const text = (editor: Editor) => editor.surface!.session.bodyText();
const caretOffset = (editor: Editor) => editor.surface!.state().selection.head.offset;

async function markup(editor: Editor): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** The deletion holds only its own struck text: nothing composed went inside it. */
function expectDeletionIntact(xml: string): void {
  const deletion = /<w:del\b[^>]*>(.*?)<\/w:del>/.exec(xml)?.[1] ?? '';
  expect(deletion).toBe('<w:r><w:delText>ClaXYZuse</w:delText></w:r>');
}

function expectConverged(r: Awaited<ReturnType<typeof room>>): void {
  r.sync();
  expect(text(r.alice)).toBe(text(r.bob));
  expect(packageFingerprint(r.alice.surface!.session.currentPackage())).toBe(
    packageFingerprint(r.bob.surface!.session.currentPackage())
  );
}

for (const mode of ['editing', 'suggesting'] as const) {
  test(`${mode}: composed text lands after the deletion on both peers, with the caret after it`, async () => {
    const r = await room();
    try {
      if (mode === 'suggesting') {
        expect(r.bob.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      }
      caret(r.bob, 8);
      compose(r.bob, r.bobPages, ['ㅎ', '하', '한']);
      expect(caretOffset(r.bob)).toBe(15);
      r.bob.surface!.type('W');
      expectConverged(r);
      expect(text(r.alice)).toBe('Head ClaXYZuse한W tail');
      for (const editor of [r.alice, r.bob]) expectDeletionIntact(await markup(editor));
      if (mode === 'suggesting') {
        expect(await markup(r.alice)).toMatch(/<\/w:del><w:ins [^>]*w:author="Bob"/);
      }

      // Undo takes the typed key, then the whole composition, each as one step.
      r.bob.surface!.undo();
      expectConverged(r);
      expect(text(r.alice)).toBe('Head ClaXYZuse한 tail');
      r.bob.surface!.undo();
      expectConverged(r);
      expect(text(r.alice)).toBe('Head ClaXYZuse tail');
      r.bob.surface!.redo();
      expectConverged(r);
      expect(text(r.alice)).toBe('Head ClaXYZuse한 tail');

      // Save and reopen keeps the composed text outside the deletion.
      const reopened = createDocxEditor({
        author: 'Dana',
        container: document.body.appendChild(document.createElement('div')),
        fonts: [],
        document: new Uint8Array(await r.alice.save()),
      });
      try {
        expect(text(reopened)).toBe('Head ClaXYZuse한 tail');
        expectDeletionIntact(await markup(reopened));
      } finally {
        reopened.destroy();
      }
    } finally {
      r.close();
    }
  });
}

test('a peer types in the paragraph while the composition is open', async () => {
  const r = await room();
  try {
    caret(r.bob, 8);
    const end = beginComposition(r.bobPages, ['ㅎ', '하', '한']);
    caret(r.alice, 2);
    r.alice.surface!.type('A');
    r.sync();
    end();
    r.bob.surface!.flushPendingInput();
    expectConverged(r);
    expect(text(r.alice)).toBe('HeAad ClaXYZuse한 tail');
    expect(caretOffset(r.bob)).toBe(16);
    r.bob.surface!.type('W');
    expectConverged(r);
    expect(text(r.alice)).toBe('HeAad ClaXYZuse한W tail');
    expectDeletionIntact(await markup(r.bob));
  } finally {
    r.close();
  }
});

for (const decision of ['accept', 'reject'] as const) {
  test(`composing while the other peer ${decision}s the deletion converges`, async () => {
    const r = await room();
    try {
      r.pair.pause();
      caret(r.bob, 8);
      compose(r.bob, r.bobPages, ['ㅎ', '하', '한']);
      expect(caretOffset(r.bob)).toBe(15);
      const decided = r.alice.exec({
        type: decision === 'accept' ? 'acceptAllRevisions' : 'rejectAllRevisions',
      });
      expect(decided.ok).toBe(true);
      r.sync();
      r.pair.resume();
      expectConverged(r);
      // The composed text never joined the deletion, so the decision leaves it alone.
      expect(text(r.alice)).toBe(decision === 'accept' ? 'Head 한 tail' : 'Head ClaXYZuse한 tail');
    } finally {
      r.close();
    }
  });
}

test('composing while offline converges after reconnect', async () => {
  const r = await room();
  try {
    r.pair.pause();
    caret(r.bob, 8);
    compose(r.bob, r.bobPages, ['ㅎ', '하', '한']);
    expect(caretOffset(r.bob)).toBe(15);
    caret(r.alice, 2);
    r.alice.surface!.type('A');
    r.sync();
    r.pair.resume();
    expectConverged(r);
    expect(text(r.alice)).toBe('HeAad ClaXYZuse한 tail');
    expectDeletionIntact(await markup(r.bob));
  } finally {
    r.close();
  }
});
