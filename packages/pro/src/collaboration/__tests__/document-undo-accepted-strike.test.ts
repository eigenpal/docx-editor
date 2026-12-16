/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Undo of an accepted tracked deletion (`w:del`, CT_RunTrackChange, ECMA-376 Part 1
// §17.13.5.14) that a participant suggested in the session puts the deletion back on every
// peer, with its author and date, as deleted text (`w:delText`, CT_Text, §17.3.3.7). Accepting
// deletes the struck characters, and the undo puts them back as new items. Redo, a second
// undo, the author's own undo, a decision on either peer, typing, and a reconnect converge.
// A character deleted before a peer struck around its place stays out of that strike when an
// undo puts it back.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { readOoxmlPart, type OoxmlNode } from '@docx-editor.dev/core/store';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import {
  mainPart,
  nodeText,
  packageFingerprint,
  saveReopenDigest,
  WML,
} from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
/** Concurrent inserts at one position order by Yjs client ID; tests run both orders. */
const ORDERS = { 'Alice first': { alice: 1, bob: 2 }, 'Bob first': { alice: 2, bob: 1 } };
type Order = keyof typeof ORDERS;
const harnesses = {
  'Alice first': createPeerHarness(
    'undo-accepted-strike-a',
    { offlineEditing: true },
    ORDERS['Alice first']
  ),
  'Bob first': createPeerHarness(
    'undo-accepted-strike-b',
    { offlineEditing: true },
    ORDERS['Bob first']
  ),
};
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const harness of Object.values(harnesses)) harness.cleanup();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const PARAGRAPH = `<w:p>${run('ab Outer Inner cd')}</w:p><w:p>${run('other')}</w:p>`;
const CELL =
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>' +
  `${PARAGRAPH}</w:tc></w:tr></w:tbl><w:p/>`;

async function peers(fixture = PARAGRAPH, order: Order = 'Alice first') {
  const pair = await harnesses[order].pair(zipDocument(fixture));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  alice.surface!.setAuthor('Alice');
  bob.surface!.setAuthor('Bob');
  const converge = async (expectedText?: string): Promise<string> => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(pair.alice.room.session.statusSnapshot().failureCount).toBe(0);
    expect(pair.bob.room.session.statusSnapshot().failureCount).toBe(0);
    const xml = await savedXml(bob);
    const saved = body(xml);
    expect(body(await savedXml(alice))).toBe(saved);
    const parsed = readOoxmlPart(xml, mainPart(right));
    if (!parsed.ok) throw new Error(parsed.reason);
    expectTextKinds(parsed.part.root);
    if (expectedText !== undefined) expect(nodeText(parsed.part.root)).toBe(expectedText);
    return saved;
  };
  return { pair, alice, bob, converge };
}

async function savedXml(editor: Editor): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** The saved body, without paragraph identities. */
function body(xml: string): string {
  return xml.replace(/.*<w:body>/s, '').replace(/ w14:\w+="[^"]*"/g, '');
}

/** Only text inside w:del uses w:delText (§17.13.5.14, §17.3.3.7, §17.3.3.31). */
function expectTextKinds(node: OoxmlNode, deleted = false): void {
  if (node.kind === 'textValue') return;
  const word = node.namespaceUri === WML;
  if (word && (node.localName === 't' || node.localName === 'delText')) {
    expect(node.localName).toBe(deleted ? 'delText' : 't');
  }
  const inDeletion = deleted || (word && node.localName === 'del');
  for (const child of node.children) expectTextKinds(child, inDeletion);
}

function select(editor: Editor, start: number, end: number, paragraph = 0) {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

/** Alice suggests deleting " Outer " in the first paragraph. */
function suggestDeletion(alice: Editor) {
  alice.surface!.setEditingMode('suggest');
  select(alice, 2, 9);
  alice.surface!.deleteBackward();
}

/** The first paragraph's text after accepting or rejecting every change in saved bytes. */
async function decidedAfterReopen(editor: Editor, action: 'acceptAll' | 'rejectAll') {
  const reopened = await DocxEditor.createServer(new Uint8Array(await editor.save()));
  try {
    return await reopened.run(async (c) => {
      c.document.body.revisions[action]();
      await c.sync();
      const first = c.document.body.paragraphs.getFirst();
      first.load('text');
      await c.sync();
      return first.text;
    });
  } finally {
    reopened.dispose();
  }
}

const DELETED =
  /<w:del w:author="Alice" w:date="[^"]+" w:id="\d+"><w:r><w:delText xml:space="preserve"> Outer <\/w:delText><\/w:r><\/w:del>/;

// Both w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) and w:delText (CT_Text, §17.3.3.7)
// must preserve the same literal text when the reader decodes XML entities.
test('undo of an accepted deletion preserves literal angle brackets and an ampersand', async () => {
  const { alice, bob, converge } = await peers(`<w:p>${run('ab &lt;x&gt;&amp;y cd')}</w:p>`);
  suggestDeletion(alice);
  const suggested = await converge('ab <x>&y cd');
  expect(suggested).toContain('<w:delText');
  expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
  await converge('abcd');
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(await converge('ab <x>&y cd')).toBe(suggested);
});

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: undo of accept all puts a peer suggestion back, and redo and undo again converge`, async () => {
    const { alice, bob, converge } = await peers(PARAGRAPH, order);
    suggestDeletion(alice);
    const suggested = await converge();
    expect(suggested).toMatch(DELETED);

    expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    const accepted = await converge();
    expect(accepted).not.toContain('Outer');

    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    expect(await converge()).toBe(suggested);
    expect(bob.exec({ type: 'redo' }).ok).toBe(true);
    expect(await converge()).toBe(accepted);
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    expect(await converge()).toBe(suggested);
    for (const editor of [alice, bob]) {
      expect(await decidedAfterReopen(editor, 'acceptAll')).toBe('abInner cd');
      expect(await decidedAfterReopen(editor, 'rejectAll')).toBe('ab Outer Inner cd');
    }
  });

  for (const decider of ['Alice', 'Bob'] as const)
    for (const action of ['accept', 'reject'] as const)
      test(`${order}: ${decider} can ${action} the suggestion an undo put back`, async () => {
        const { alice, bob, converge } = await peers(PARAGRAPH, order);
        suggestDeletion(alice);
        await converge();
        expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
        await converge();
        expect(bob.exec({ type: 'undo' }).ok).toBe(true);
        const suggested = await converge();
        expect(suggested).toMatch(DELETED);

        const editor = decider === 'Alice' ? alice : bob;
        editor.surface!.setEditingMode('edit');
        const type = action === 'accept' ? 'acceptAllRevisions' : 'rejectAllRevisions';
        expect(editor.exec({ type }).ok).toBe(true);
        const decided = await converge(
          action === 'accept' ? 'abInner cdother' : 'ab Outer Inner cdother'
        );
        expect(decided).not.toContain('<w:del ');
        expect(editor.exec({ type: 'undo' }).ok).toBe(true);
        expect(await converge()).toBe(suggested);
        expect(editor.exec({ type: 'redo' }).ok).toBe(true);
        expect(await converge()).toBe(decided);
      });
}

test('undo of one accepted suggestion in a table cell puts it back', async () => {
  const { alice, bob, converge } = await peers(CELL);
  suggestDeletion(alice);
  const suggested = await converge();
  expect(suggested).toMatch(DELETED);

  const key = bob
    .getReviewItems({ pairReplacements: false, placement: false })
    .find((entry) => entry.item.kind === 'revision')!.key;
  expect(bob.acceptReviewItem(key).ok).toBe(true);
  expect(await converge()).not.toContain('Outer');
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(await converge()).toBe(suggested);
});

test('undo of accepting your own suggestion puts it back', async () => {
  const { alice, converge } = await peers();
  suggestDeletion(alice);
  const suggested = await converge();
  alice.surface!.setEditingMode('edit');
  expect(alice.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
  expect(await converge()).not.toContain('Outer');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(await converge()).toBe(suggested);
});

for (const order of Object.keys(ORDERS) as Order[])
  test(`${order}: the author's undo of a suggestion a peer's undo put back leaves plain text`, async () => {
    const { alice, bob, converge } = await peers(PARAGRAPH, order);
    const before = await converge();
    suggestDeletion(alice);
    await converge();
    expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    await converge();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    const suggested = await converge();
    expect(suggested).toMatch(DELETED);

    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect(await converge()).toBe(before);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expect(await converge()).toBe(suggested);
  });

test('undo of an accept keeps typing the author did after it', async () => {
  const { alice, bob, converge } = await peers();
  suggestDeletion(alice);
  await converge();
  expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
  await converge();
  // Alice types at the end of the first paragraph, still suggesting.
  select(alice, 10, 10);
  expect(alice.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
  await converge();

  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  const undone = await converge();
  expect(undone).toMatch(DELETED);
  expect(undone).toMatch(/<w:ins w:author="Alice" [^>]*><w:r><w:t>!<\/w:t><\/w:r><\/w:ins>/);
});

test('undo of a plain deletion a peer then struck around keeps the restored text plain', async () => {
  const { alice, bob, converge } = await peers();
  // Bob deletes "Outer" outright; Alice then suggests deleting the text around its place.
  select(bob, 3, 8);
  bob.surface!.deleteBackward();
  await converge();
  alice.surface!.setEditingMode('suggest');
  select(alice, 0, 6);
  alice.surface!.deleteBackward();
  const struck = await converge();
  expect(struck).toContain('<w:delText>ab  In</w:delText>');

  // Alice never saw "Outer", so her suggestion does not take it when Bob's undo puts it back.
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  const undone = await converge();
  expect(undone).toMatch(/<w:t>Outer<\/w:t>/);
  expect(undone).not.toMatch(/<w:delText[^>]*>[^<]*Outer/);
  // A redo and a second undo keep it plain.
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  expect(await converge()).toBe(struck);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(await converge()).toBe(undone);
  for (const editor of [alice, bob]) {
    expect(await decidedAfterReopen(editor, 'acceptAll')).toBe('Outerner cd');
    expect(await decidedAfterReopen(editor, 'rejectAll')).toBe('ab Outer Inner cd');
  }
});

test('undo of an accept while the author types offline converges after reconnect', async () => {
  const { pair, alice, bob, converge } = await peers();
  suggestDeletion(alice);
  await converge();
  expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
  await converge();

  pair.pause();
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  select(alice, 2, 2);
  expect(alice.exec({ type: 'insertText', text: '?' }).ok).toBe(true);
  pair.alice.room.session.flushPendingJournals();
  pair.bob.room.session.flushPendingJournals();
  pair.resume();
  const undone = await converge();
  expect(undone).toMatch(DELETED);
  expect(undone).toContain('<w:t>?</w:t>');
});

for (const order of Object.keys(ORDERS) as Order[])
  test(`${order}: a suggestion to delete text that a peer's undo put back keeps that text`, async () => {
    const { alice, bob, converge } = await peers(PARAGRAPH, order);
    // Bob deletes " Outer " outright and undoes it: the text stands in Bob's new items.
    select(bob, 2, 9);
    bob.surface!.deleteBackward();
    await converge();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    await converge('ab Outer Inner cdother');

    suggestDeletion(alice);
    const suggested = await converge();
    expect(suggested).toMatch(DELETED);
    expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    await converge('abInner cdother');
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    expect(await converge()).toBe(suggested);
  });

test('undo of an accept puts back a suggestion on text a peer moved with a split', async () => {
  const { alice, bob, converge } = await peers();
  // Bob splits after "ab": the rest of the text moves to a new paragraph.
  select(bob, 2, 2);
  bob.surface!.splitParagraph();
  await converge();
  alice.surface!.setEditingMode('suggest');
  select(alice, 0, 7, 1);
  alice.surface!.deleteBackward();
  const suggested = await converge();
  expect(suggested).toMatch(DELETED);

  expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
  expect(await converge()).not.toContain('Outer');
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(await converge()).toBe(suggested);
});

test('undo of an accept puts a tab back inside the suggestion', async () => {
  const fixture =
    '<w:p><w:r><w:t xml:space="preserve">ab Ou</w:t><w:tab/>' +
    '<w:t xml:space="preserve">ter Inner cd</w:t></w:r></w:p>';
  const { alice, bob, converge } = await peers(fixture);
  alice.surface!.setEditingMode('suggest');
  select(alice, 2, 10);
  alice.surface!.deleteBackward();
  const suggested = await converge();
  expect(suggested.match(/<w:del /g)).toHaveLength(1);
  expect(suggested).toMatch(/<w:del [^>]*>(?:(?!<\/w:del>).)*<w:tab\/>/);

  expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
  expect(await converge()).not.toContain('<w:tab/>');
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(await converge()).toBe(suggested);
});
