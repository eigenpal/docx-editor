/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A deletion over an unlocked inline control (#2210). A range that covers the whole control and
// more removes it; a range of exactly its content leaves it showing its prompt. Over a
// collaboration session both converge with a peer's concurrent edits, undo and redo, and survive
// save and reopen.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import {
  contentControlPropertiesOf,
  contentControlTextOf,
  contentControlsIn,
} from '@docx-editor.dev/core/store';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('covered-control-delete', { offlineEditing: true });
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
  return editor;
}

function select(editor: Editor, from: number, to: number, paragraph = 0) {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

const caret = (editor: Editor, offset: number, paragraph = 0) =>
  select(editor, offset, offset, paragraph);

/** The chip's own text, or null once it is gone. */
function chipText(editor: Editor): string | null {
  const control = contentControlsIn(mainPart(editor.surface!.session.currentPackage()).root)[0];
  return control ? contentControlTextOf(control.node) : null;
}

/** "head " [5,10) "IGLOO" " tail", then a second paragraph the other peer types into. */
const chip = () =>
  '<w:p><w:r><w:t xml:space="preserve">head </w:t></w:r>' +
  '<w:sdt><w:sdtPr><w:tag w:val="demo"/><w:id w:val="7"/></w:sdtPr>' +
  '<w:sdtContent><w:r><w:t>IGLOO</w:t></w:r></w:sdtContent></w:sdt>' +
  '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p><w:p><w:r><w:t>other</w:t></w:r></w:p>';

async function peers(body = chip()) {
  const pair = await harness.pair(zipDocument(body));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Editor, Editor];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
  };
  return { pair, alice, bob, flush, converge };
}

/** The prompt of an untyped control without prompt text of its own. */
const PROMPT = '     ';
const showsPrompt = (editor: Editor) => {
  const control = contentControlsIn(mainPart(editor.surface!.session.currentPackage()).root)[0];
  return control ? contentControlPropertiesOf(control.node).showingPlaceholder : null;
};

async function reopenMatches(editor: Editor) {
  const reopened = mount({ document: new Uint8Array(await editor.save()) });
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(editor.surface!.session.currentPackage())
  );
  expect(reopened.surface!.session.bodyText()).toBe(editor.surface!.session.bodyText());
}

test('a covering range removes the control while the other peer types elsewhere', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  select(alice, 3, 12);
  alice.surface!.deleteBackward();
  expect(chipText(alice)).toBeNull();
  caret(bob, 5, 1);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(chipText(bob)).toBeNull();
  expect(bob.surface!.session.bodyText()).toBe('heaail\nother!');

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(chipText(bob)).toBe('IGLOO');
  expect(bob.surface!.session.bodyText()).toBe('head IGLOO tail\nother!');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(chipText(bob)).toBeNull();
  await reopenMatches(bob);
});

test('a covering range converges while the other peer edits inside the control', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  select(alice, 3, 12);
  alice.surface!.deleteBackward();
  // Bob deletes a character inside the control the other peer removes.
  caret(bob, 8);
  bob.surface!.deleteBackward();
  flush();
  pair.resume();
  converge();
  expect(alice.surface!.session.bodyText()).toBe(bob.surface!.session.bodyText());
  expect(chipText(alice)).toBeNull();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(alice.surface!.session.bodyText()).toBe(bob.surface!.session.bodyText());
  await reopenMatches(alice);
});

test('a range of exactly the content shows the prompt on both peers', async () => {
  const { alice, bob, converge } = await peers();
  select(alice, 5, 10);
  alice.surface!.deleteBackward();
  converge();
  expect(showsPrompt(bob)).toBe(true);
  expect(chipText(bob)).toBe(PROMPT);
  expect(bob.surface!.session.bodyText()).toBe(`head ${PROMPT} tail\nother`);
  // The other peer types into the prompt: the first character replaces it whole.
  caret(bob, 5);
  bob.surface!.type('Z');
  converge();
  expect(chipText(alice)).toBe('Z');
  expect(showsPrompt(alice)).toBe(false);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(chipText(alice)).toBe(PROMPT);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(chipText(bob)).toBe('IGLOO');
  expect(showsPrompt(bob)).toBe(false);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(showsPrompt(bob)).toBe(true);
  await reopenMatches(bob);
});

test('a covering range survives a reconnect', async () => {
  const { pair, alice, bob, converge } = await peers();
  pair.pause();
  select(bob, 3, 12);
  bob.surface!.deleteForward();
  pair.resume();
  converge();
  expect(chipText(alice)).toBeNull();
  expect(alice.surface!.session.bodyText()).toBe('heaail\nother');
});

test('a range inside one boundary empties the control on both peers, and undo restores it', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  select(alice, 3, 10);
  alice.surface!.deleteBackward();
  caret(bob, 5, 1);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(showsPrompt(bob)).toBe(true);
  expect(bob.surface!.session.bodyText()).toBe(`hea${PROMPT} tail\nother!`);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(chipText(bob)).toBe('IGLOO');
  expect(bob.surface!.session.bodyText()).toBe('head IGLOO tail\nother!');
  await reopenMatches(bob);
});

/** "head " [5,7) outer control [checkbox, "x"] " tail", then a second paragraph. */
const checkboxFirst = () =>
  '<w:p><w:r><w:t xml:space="preserve">head </w:t></w:r>' +
  '<w:sdt><w:sdtPr><w:tag w:val="outer"/></w:sdtPr><w:sdtContent>' +
  '<w:sdt><w:sdtPr><w14:checkbox xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">' +
  '<w14:checked w14:val="0"/><w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/>' +
  '</w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:t>\u2610</w:t></w:r></w:sdtContent></w:sdt>' +
  '<w:r><w:t>x</w:t></w:r></w:sdtContent></w:sdt>' +
  '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p><w:p><w:r><w:t>other</w:t></w:r></w:p>';

const controlCount = (editor: Editor) =>
  contentControlsIn(mainPart(editor.surface!.session.currentPackage()).root).length;

test('exactly the content of a control with a checkbox first shows its prompt on both peers', async () => {
  const { pair, alice, bob, flush, converge } = await peers(checkboxFirst());
  pair.pause();
  select(alice, 5, 7);
  alice.surface!.deleteBackward();
  caret(bob, 5, 1);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(controlCount(bob)).toBe(1);
  expect(showsPrompt(bob)).toBe(true);
  expect(bob.surface!.session.bodyText()).toBe(`head ${PROMPT} tail\nother!`);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(controlCount(bob)).toBe(2);
  expect(bob.surface!.session.bodyText()).toBe('head \u2610x tail\nother!');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(controlCount(bob)).toBe(1);
  await reopenMatches(bob);
});

test('the checkbox-first deletion converges while the other peer deletes inside the control', async () => {
  const { pair, alice, bob, flush, converge } = await peers(checkboxFirst());
  pair.pause();
  select(alice, 5, 7);
  alice.surface!.deleteBackward();
  select(bob, 6, 7);
  bob.surface!.deleteBackward();
  flush();
  pair.resume();
  converge();
  expect(alice.surface!.session.bodyText()).toBe(bob.surface!.session.bodyText());
  await reopenMatches(alice);
});

/** "zz", a block control around "abc" and "ghi", "def", then the paragraph Bob types into. */
const blockChip = () => {
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  return (
    `${paragraph('zz')}<w:sdt><w:sdtPr><w:id w:val="7"/><w:richText/></w:sdtPr>` +
    `<w:sdtContent>${paragraph('abc')}${paragraph('ghi')}</w:sdtContent></w:sdt>` +
    `${paragraph('def')}${paragraph('other')}`
  );
};

function selectAcross(editor: Editor) {
  const ids = editor.surface!.session.paragraphIds();
  editor.surface!.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 1 },
    head: { paragraphId: ids[3]!, offset: 1 },
  });
}

test('typing over a whole block control leaves no prompt text on either peer', async () => {
  const { pair, alice, bob, flush, converge } = await peers(blockChip());
  const before = bob.surface!.session.bodyText();
  pair.pause();
  selectAcross(alice);
  alice.surface!.type('X');
  // Bob edits inside the control that Alice removes.
  caret(bob, 3, 2);
  bob.surface!.deleteBackward();
  caret(bob, 5, 4);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(chipText(bob)).toBeNull();
  expect(bob.surface!.session.bodyText()).toBe('zXef\nother!');
  await reopenMatches(bob);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(alice.exec({ type: 'undo' }).ok).toBe(false);
  converge();
  expect(chipText(bob)).not.toBeNull();
  expect(bob.surface!.session.bodyText().split('\n')).toHaveLength(before.split('\n').length);
});

test('a suggested deletion over a whole block control keeps it until a decision', async () => {
  const { pair, alice, bob, flush, converge } = await peers(blockChip());
  const before = bob.surface!.session.bodyText();
  const value = chipText(bob);
  pair.pause();
  alice.surface!.setAuthor('Alice');
  alice.surface!.setEditingMode('suggest');
  selectAcross(alice);
  alice.surface!.type('X');
  flush();
  pair.resume();
  converge();
  expect(chipText(bob)).not.toBeNull();
  await reopenMatches(bob);
  expect(bob.surface!.session.applyTreeOps([{ op: 'rejectAllRevisions' }]).committed).toBe(true);
  converge();
  expect(alice.surface!.session.bodyText()).toBe(before);
  expect(chipText(alice)).toBe(value);
});
