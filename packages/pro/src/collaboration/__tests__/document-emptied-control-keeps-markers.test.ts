/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A deletion that empties or removes a content control, decided over a collaboration session,
// keeps each bookmark half whose partner stays outside the removed content (`w:bookmarkStart`
// and `w:bookmarkEnd`, ECMA-376 Part 1, 17.13.6.2 and 17.13.6.1). Both peers converge, and undo,
// redo, concurrent typing and save and reopen keep the pair whole.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('emptied-control-keeps-markers', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const sdt = (inner: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const START = '<w:bookmarkStart w:id="1" w:name="mark"/>';
const END = '<w:bookmarkEnd w:id="1"/>';
// "ab" [2,13) "Outer Inner" "cd": the bookmark starts inside the nested control.
const NESTED = `<w:p>${run('ab')}${sdt(run('Outer ') + sdt(START + run('Inner')))}${run('cd')}${END}</w:p><w:p>${run('other')}</w:p>`;
// "He" [2,9) "Control" " Ta" "il": the bookmark starts inside the control.
const WHOLE = `<w:p>${run('He')}${sdt(START + run('Control'))}${run(' Ta')}${END}${run('il')}</w:p><w:p>${run('other')}</w:p>`;

async function peers(body: string) {
  const pair = await harness.pair(zipDocument(body));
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
  alice.surface!.setEditingMode('suggest');
  bob.surface!.setAuthor('Bob');
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(pair.alice.room.session.statusSnapshot().failureCount).toBe(0);
    expect(pair.bob.room.session.statusSnapshot().failureCount).toBe(0);
  };
  return { pair, alice, bob, flush, converge };
}

async function xml(editor: Editor): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

function select(editor: Editor, start: number, end: number) {
  const id = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: start },
    head: { paragraphId: id, offset: end },
  });
}

function expectOnePair(saved: string) {
  expect(saved.match(/<w:bookmarkStart /g)).toHaveLength(1);
  expect(saved.match(/<w:bookmarkEnd /g)).toHaveLength(1);
}

test('a peer accepting the deletion keeps the bookmark start on both peers', async () => {
  const { alice, bob, converge } = await peers(NESTED);
  const before = await xml(bob);
  select(alice, 2, 13);
  alice.surface!.deleteBackward();
  converge();
  expect(await xml(bob)).toContain('<w:delText>Inner</w:delText>');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).toBe(before);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expectOnePair(saved);
    expect(saved).toContain(`<w:showingPlcHdr/></w:sdtPr><w:sdtContent>${START}<w:r>`);
    expect(saved).not.toContain('<w:del ');
  }
});

// Suggesting strikes this control's content from inside, so accept keeps the control.
test('a peer accepting a strike past both ends keeps the control and its bookmark start', async () => {
  const { alice, bob, converge } = await peers(WHOLE);
  select(alice, 1, 11);
  alice.surface!.deleteBackward();
  converge();
  expect(bob.surface!.session.applyTreeOps([{ op: 'acceptAllRevisions' }]).committed).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expectOnePair(saved);
    expect(saved).toContain('<w:showingPlcHdr/>');
  }
});

test('typing beside the control during the deletion converges and keeps the bookmark', async () => {
  const { pair, alice, bob, flush, converge } = await peers(NESTED);
  pair.pause();
  select(alice, 2, 13);
  alice.surface!.deleteBackward();
  select(bob, 14, 14);
  bob.surface!.type('X');
  flush();
  pair.resume();
  converge();
  expect(alice.surface!.session.applyTreeOps([{ op: 'acceptAllRevisions' }]).committed).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expectOnePair(saved);
    expect(saved).toContain('X');
  }
});

test('a direct deletion of the whole control keeps the bookmark start on both peers', async () => {
  const { alice, bob, converge } = await peers(WHOLE);
  const before = await xml(bob);
  alice.surface!.setEditingMode('edit');
  select(alice, 1, 11);
  alice.surface!.deleteBackward();
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expectOnePair(saved);
    expect(saved).not.toContain('<w:sdt>');
  }
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).toBe(before);
});

// "He" [2,5) "[4]" "il": a reviewer struck the whole locked control, so the control is all of a
// `w:del` (CT_RunTrackChange, ECMA-376 Part 1, 17.13.5.14). Removing the control empties the
// `w:del`, which then marks no content and goes with the control.
const STRUCK =
  `<w:p>${run('He')}<w:del w:id="6" w:author="Bo" w:date="2026-01-01T00:00:00Z">` +
  `<w:sdt><w:sdtPr><w:tag w:val="cite"/><w:lock w:val="contentLocked"/></w:sdtPr>` +
  `<w:sdtContent><w:r><w:delText>[4]</w:delText></w:r></w:sdtContent></w:sdt></w:del>` +
  `${run('il')}</w:p><w:p>${run('other')}</w:p>`;

test('a direct deletion of a struck control removes the emptied deletion on both peers', async () => {
  const { alice, bob, converge } = await peers(STRUCK);
  const before = await xml(bob);
  alice.surface!.setEditingMode('edit');
  select(alice, 2, 5);
  alice.surface!.deleteForward();
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expect(saved).not.toContain('<w:sdt>');
    expect(saved).not.toContain('<w:del');
    expect(saved).toContain('<w:t>He</w:t>');
  }
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).toBe(before);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).not.toContain('<w:del');
});

test('typing beside a struck control during its removal converges without an empty deletion', async () => {
  const { pair, alice, bob, flush, converge } = await peers(STRUCK);
  alice.surface!.setEditingMode('edit');
  bob.surface!.setEditingMode('edit');
  pair.pause();
  select(alice, 2, 5);
  alice.surface!.deleteForward();
  select(bob, 6, 6);
  bob.surface!.type('X');
  flush();
  pair.resume();
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expect(saved).not.toContain('<w:del');
    expect(saved).toContain('X');
  }
});

// A struck insertion: a `w:del` inside a `w:ins` (CT_RunTrackChange, ECMA-376 Part 1, 17.13.5.14
// and 17.13.5.18) holds the whole control. Removing the control empties both wrappers.
const STRUCK_INSERTION = STRUCK.replace(
  '<w:del w:id="6"',
  '<w:ins w:id="7" w:author="Al" w:date="2026-01-01T00:00:00Z"><w:del w:id="6"'
).replace('</w:del>', '</w:del></w:ins>');

test('a direct deletion of a struck inserted control removes both emptied wrappers', async () => {
  const { alice, bob, converge } = await peers(STRUCK_INSERTION);
  const before = await xml(bob);
  expect(before).toContain('<w:ins ');
  alice.surface!.setEditingMode('edit');
  select(alice, 2, 5);
  alice.surface!.deleteForward();
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expect(saved).not.toMatch(/<w:(?:sdt|ins|del)[ >]/);
    expect(saved).toContain('<w:t>He</w:t>');
  }
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).toBe(before);
});

// A block control between two paragraphs: a bookmark starts in it, a comment range ends in it.
const BLOCK =
  `<w:p><w:commentRangeStart w:id="3"/>${run('before')}</w:p>` +
  sdt(
    `<w:p>${START}${run('X')}<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r></w:p>`
  ) +
  `<w:p>${run('after')}${END}</w:p>`;

test('removing a block control moves its markers beside it on both peers', async () => {
  const { alice, bob, converge } = await peers(BLOCK);
  const before = await xml(bob);
  const controlId = (() => {
    const walk = (node: {
      kind: string;
      id: string;
      children?: readonly unknown[];
    }): string | undefined => {
      if (node.kind === 'contentControl') return node.id;
      for (const child of (node.children ?? []) as (typeof node)[]) {
        const found = walk(child);
        if (found) return found;
      }
      return undefined;
    };
    return walk(alice.surface!.session.part().root as never)!;
  })();
  expect(
    alice.surface!.session.applyTreeOps([
      { op: 'removeContentControl', controlId, keepContent: false },
    ]).committed
  ).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expect(saved).not.toContain('<w:sdt>');
    expect(saved).toContain(
      '<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r></w:p>'
    );
    expect(saved).toMatch(/<w:bookmarkStart w:id="1" w:name="mark"\/><w:r><w:t>after<\/w:t>/);
    expectOnePair(saved);
  }
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).toBe(before);
});
