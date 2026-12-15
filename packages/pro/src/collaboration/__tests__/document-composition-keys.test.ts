/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// KEYS THAT AN INPUT METHOD OWNS, WHILE A COLLABORATOR EDITS THE SAME PARAGRAPH (#2226).
//
// Backspace that empties a composition and Enter that commits one belong to the input method.
// The keymap must not also delete the committed character before the caret or split the
// paragraph, and the remote edit that arrives during the composition must be kept. Both peers
// converge, undo, and reopen to the same document.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('composition-keys', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function mount(options: Parameters<typeof createDocxEditor>[0]) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return { editor, container };
}

type Mounted = ReturnType<typeof mount>;

function caret(editor: Editor, offset: number) {
  const position = { paragraphId: editor.surface!.session.paragraphIds()[0]!, offset };
  editor.surface!.setSelection({ anchor: position, head: position });
}

function compositionEvent(type: string, data = ''): CompositionEvent {
  const event = new CompositionEvent(type, { bubbles: true });
  Object.defineProperty(event, 'data', { value: data, configurable: true });
  return event;
}

/** A keydown as Chromium sends it for a key the input method handles. */
function inputMethodKey(pages: HTMLElement, key: string, isComposing: boolean): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key });
  Object.defineProperty(event, 'keyCode', { value: 229, configurable: true });
  Object.defineProperty(event, 'isComposing', { value: isComposing, configurable: true });
  pages.dispatchEvent(event);
  return event;
}

/** One composing step: the composing string replaces the previous one in the caret's node. */
function composeStep(pages: HTMLElement, head: string, step: string): void {
  const node = document.getSelection()!.focusNode as Text;
  pages.dispatchEvent(compositionEvent('compositionupdate', step));
  node.data = head + step;
  document.getSelection()!.setBaseAndExtent(node, node.data.length, node, node.data.length);
  pages.dispatchEvent(new InputEvent('input', { bubbles: true, data: step }));
}

/** Bob's edit in his own window; Alice's browser selection stays where her input method is. */
function remoteEdit(edit: () => void): void {
  const selection = document.getSelection()!;
  const node = selection.focusNode!;
  const at = selection.focusOffset;
  edit();
  selection.setBaseAndExtent(node, at, node, at);
}

async function pair(text: string) {
  const bytes = zipDocument(`<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`);
  const peers = await harness.pair(bytes);
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Mounted, Mounted];
  const converge = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    expect(packageFingerprint(alice.editor.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.editor.surface!.session.currentPackage())
    );
  };
  return { alice, bob, converge };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

test('Backspace that empties a composition keeps the committed and the remote text', async () => {
  const { alice, bob, converge } = await pair('안녕하세');
  const pages = alice.container.querySelector<HTMLElement>('.docx-pages')!;
  pages.focus();
  caret(alice.editor, 4);
  pages.dispatchEvent(compositionEvent('compositionstart'));
  composeStep(pages, '안녕하세', 'ㅇ');
  composeStep(pages, '안녕하세', '요');

  // Bob types at the start of the paragraph and deletes the first syllable after it.
  remoteEdit(() => {
    caret(bob.editor, 0);
    expect(bob.editor.exec({ type: 'insertText', text: 'A' }).ok).toBe(true);
    bob.editor.surface!.deleteForward();
  });
  converge();

  // Two Backspaces empty Alice's composition. Neither deletes a committed character.
  expect(inputMethodKey(pages, 'Backspace', true).defaultPrevented).toBe(false);
  composeStep(pages, '안녕하세', 'ㅇ');
  expect(inputMethodKey(pages, 'Backspace', true).defaultPrevented).toBe(false);
  composeStep(pages, '안녕하세', '');
  pages.dispatchEvent(compositionEvent('compositionend', ''));
  await settle();
  converge();
  for (const peer of [alice, bob]) {
    expect(peer.editor.surface!.session.bodyText()).toBe('A녕하세');
  }
  // Bob's edit undoes and redoes on its own: Alice's empty composition made no edit.
  expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(alice.editor.surface!.session.bodyText()).toBe('A안녕하세');
  expect(bob.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(alice.editor.surface!.session.bodyText()).toBe('A녕하세');
  const reopened = mount({ document: new Uint8Array(await alice.editor.save()) });
  expect(reopened.editor.surface!.session.bodyText()).toBe('A녕하세');
});

test('Enter that commits a conversion does not split the paragraph on either peer', async () => {
  const { alice, bob, converge } = await pair('変');
  const pages = alice.container.querySelector<HTMLElement>('.docx-pages')!;
  pages.focus();
  caret(alice.editor, 1);
  pages.dispatchEvent(compositionEvent('compositionstart'));
  composeStep(pages, '変', 'か');
  composeStep(pages, '変', '化');
  expect(inputMethodKey(pages, 'Enter', true).defaultPrevented).toBe(false);
  remoteEdit(() => {
    caret(bob.editor, 0);
    expect(bob.editor.exec({ type: 'insertText', text: 'A' }).ok).toBe(true);
  });
  converge();
  pages.dispatchEvent(compositionEvent('compositionend', '化'));
  // The commit key again, after `compositionend`, as Safari sends it.
  expect(inputMethodKey(pages, 'Enter', false).defaultPrevented).toBe(false);
  await settle();
  converge();
  for (const peer of [alice, bob]) {
    expect(peer.editor.surface!.session.paragraphIds()).toHaveLength(1);
    expect(peer.editor.surface!.session.bodyText()).toBe('A変化');
  }

  // The composition is one undo step, and only Alice's own.
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.editor.surface!.session.bodyText()).toBe('A変');
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  const reopened = mount({ document: new Uint8Array(await bob.editor.save()) });
  expect(reopened.editor.surface!.session.bodyText()).toBe('A変化');
  expect(saveReopenDigest(reopened.editor.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.editor.surface!.session.currentPackage())
  );
});

test('Backspace after compositionend removes only the committed jamo on both peers', async () => {
  const { alice, bob, converge } = await pair('가나다');
  const pages = alice.container.querySelector<HTMLElement>('.docx-pages')!;
  pages.focus();
  caret(alice.editor, 2);
  pages.dispatchEvent(compositionEvent('compositionstart'));
  const node = document.getSelection()!.focusNode as Text;
  node.data = '가나ㄹ다';
  document.getSelection()!.setBaseAndExtent(node, 3, node, 3);
  pages.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: 'ㄹ' })
  );
  inputMethodKey(pages, 'Backspace', true);
  pages.dispatchEvent(compositionEvent('compositionend', 'ㄹ'));
  pages.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Backspace' })
  );
  converge();
  expect(bob.editor.surface!.session.bodyText()).toBe('가나다');
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.editor.surface!.session.bodyText()).toBe('가나ㄹ다');
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  const reopened = mount({ document: new Uint8Array(await bob.editor.save()) });
  expect(reopened.editor.surface!.session.bodyText()).toBe('가나다');
});

test('WebKit commits once when a peer deletes text during composition', async () => {
  const { alice, bob, converge } = await pair('ab');
  const pages = alice.container.querySelector<HTMLElement>('.docx-pages')!;
  pages.focus();
  caret(alice.editor, 2);
  pages.dispatchEvent(compositionEvent('compositionstart'));
  composeStep(pages, 'ab', 'ni');
  remoteEdit(() => {
    caret(bob.editor, 0);
    bob.editor.surface!.deleteForward();
  });
  converge();
  composeStep(pages, 'ab', '');
  const commit = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: 'insertFromComposition',
    data: '你',
  });
  pages.dispatchEvent(commit);
  expect(commit.defaultPrevented).toBe(false);
  composeStep(pages, 'ab', '你');
  pages.dispatchEvent(compositionEvent('compositionend', '你'));
  alice.editor.surface!.flushPendingInput();
  converge();
  expect(bob.editor.surface!.session.bodyText()).toBe('b你');
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.editor.surface!.session.bodyText()).toBe('b');
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  const reopened = mount({ document: new Uint8Array(await bob.editor.save()) });
  expect(reopened.editor.surface!.session.bodyText()).toBe('b你');
});
