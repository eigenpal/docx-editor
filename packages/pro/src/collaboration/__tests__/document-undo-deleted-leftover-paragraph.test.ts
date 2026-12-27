/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Undo of tracked paragraphs whose own break (`w:rPr/w:ins`, §17.13.5.20) must go with them
// (issue #3076). A history group splits a paragraph, pastes tracked paragraphs, and deletes the
// empty paragraph the split left. The undo gives back the first document on every peer: no
// pasted break moves to the paragraph above. An earlier break of another author stays.

import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule, reviewModule } from '../../index';
import { later, ORDERS } from './concurrent-split-room';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});
const cleanups: (() => void)[] = [];
beforeEach(later);
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  setSystemTime();
});

const p = (text: string, properties = '') =>
  `<w:p>${properties}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const LOCKED =
  '<w:sdt><w:sdtPr><w:id w:val="7"/><w:lock w:val="sdtContentLocked"/></w:sdtPr>' +
  `<w:sdtContent>${p('Next.')}</w:sdtContent></w:sdt>`;
const TABLE =
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr>' +
  `<w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${p('Next.')}</w:tc></w:tr></w:tbl>`;
const CENTERED = '<w:pPr><w:jc w:val="center"/></w:pPr>';
/** A list item covers its paragraph mark, so the paste adds a paragraph for the last one too. */
const PASTE = {
  type: 'paste',
  text: 'Intro.\nItem a\nItem b',
  html: '<p>Intro.</p><ul><li>Item a</li><li>Item b</li></ul>',
} as const;

function mount(peer: Peer, author: string) {
  peer.detach();
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    author,
    modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
  });
  const runtime = DocxEditor.createBrowser(editor, { author });
  cleanups.push(() => {
    runtime.dispose();
    editor.destroy();
    container.remove();
  });
  return { editor, runtime, session: peer.room.session };
}
type Mounted = ReturnType<typeof mount>;

async function room(body: string, clientIds?: Readonly<Record<string, number>>) {
  const harness = createPeerHarness('undo-leftover', { offlineEditing: true }, clientIds);
  cleanups.push(() => harness.cleanup());
  const pair = await harness.pair(zipDocument(`${body}<w:sectPr/>`));
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  const sync = () => {
    alice.session.flushPendingJournals();
    bob.session.flushPendingJournals();
  };
  return { harness, pair, alice, bob, sync };
}

const bodyXml = async (editor: DocxEditorInstance) =>
  strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
const reviewItems = (editor: DocxEditorInstance) => editor.getReviewItems({ placement: false });
const lines = (editor: DocxEditorInstance) => editor.surface!.session.bodyText().split('\n');

/** Both peers save the same body; returns it. */
async function converged(r: Awaited<ReturnType<typeof room>>): Promise<string> {
  r.sync();
  const xml = await bodyXml(r.alice.editor);
  expect(await bodyXml(r.bob.editor)).toBe(xml);
  return xml;
}

function caret(editor: DocxEditorInstance, paragraph: string, offset: number): void {
  const paragraphId = editor.surface!.session.paragraphIds()[lines(editor).indexOf(paragraph)]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

/** Delete the empty paragraph, and `also`, in one automation batch. */
async function deleteLeftover(
  peer: Mounted,
  historyGroup: ReturnType<DocxEditorInstance['beginHistoryGroup']>,
  also?: string
): Promise<void> {
  peer.editor.setEditingMode('editing');
  await peer.runtime.run({ historyGroup }, async (context) => {
    const { paragraphs } = context.document.body;
    paragraphs.load('items/text');
    await context.sync();
    const doomed = paragraphs.items.filter(({ text }) => text === '' || text === also);
    expect(doomed).toHaveLength(also === undefined ? 1 : 2);
    for (const paragraph of doomed) paragraph.delete();
    await context.sync();
  });
  peer.editor.setEditingMode('suggesting');
}

/** The steps of the issue: split, tracked paste, and deletion of the paragraph left over. */
async function insertBlocks(
  peer: Mounted,
  options: { readonly ownGroup?: boolean; readonly also?: string } = {}
): Promise<void> {
  const { editor } = peer;
  editor.setEditingMode('suggesting');
  caret(editor, 'Two.', 4);
  let group = editor.beginHistoryGroup();
  editor.setEditingMode('editing');
  expect(editor.exec({ type: 'paste', text: '\n' }, { historyGroup: group }).ok).toBe(true);
  editor.setEditingMode('suggesting');
  expect(editor.exec(PASTE, { historyGroup: group }).ok).toBe(true);
  if (options.ownGroup) {
    group.end();
    later();
    group = editor.beginHistoryGroup();
  }
  await deleteLeftover(peer, group, options.also);
  group.end();
}

const step = (peer: Mounted, type: 'undo' | 'redo') => {
  later();
  expect(peer.editor.exec({ type }).ok).toBe(true);
};

describe('undo of tracked paragraphs after the paragraph left over is deleted', () => {
  for (const [name, block] of [
    ['a content-locked block', LOCKED],
    ['a table', TABLE],
    ['a paragraph', p('Next.')],
  ] as const)
    for (const properties of ['', CENTERED])
      for (const ownGroup of [false, true])
        test(`before ${name}${properties && ', formatted'}${ownGroup ? ', deleted in its own group' : ''}`, async () => {
          const r = await room(p('One.') + p('Two.', properties) + block + p('Three.'));
          const original = await converged(r);
          await insertBlocks(r.alice, { ownGroup });
          const grouped = await converged(r);
          expect(lines(r.bob.editor)).toEqual([
            'One.',
            'Two.',
            'Intro.',
            'Item a',
            'Item b',
            'Next.',
            'Three.',
          ]);
          for (let cycle = 0; cycle < 3; cycle += 1) {
            step(r.alice, 'undo');
            if (ownGroup) step(r.alice, 'undo');
            expect(await converged(r)).toBe(original);
            for (const { editor } of [r.alice, r.bob]) expect(reviewItems(editor)).toEqual([]);
            expect(r.alice.editor.snapshot().canUndo).toBe(false);
            if (cycle === 2) break;
            step(r.alice, 'redo');
            if (ownGroup) step(r.alice, 'redo');
            expect(await converged(r)).toBe(grouped);
          }
          const reopened = createDocxEditor({
            container: document.createElement('div'),
            document: new Uint8Array(await r.bob.editor.save()),
            modules: [reviewModule()],
          });
          cleanups.push(() => reopened.destroy());
          expect(reviewItems(reopened)).toEqual([]);
          expect(lines(reopened)).toEqual(['One.', 'Two.', 'Next.', 'Three.']);
        });

  test('formatting added and removed before the group does not hide the rule', async () => {
    const r = await room(p('One.') + p('Two.') + TABLE + p('Three.'));
    for (const alignment of ['Centered', 'Left'] as const) {
      later();
      await r.bob.runtime.run(async (context) => {
        const { paragraphs } = context.document.body;
        paragraphs.load('items');
        await context.sync();
        paragraphs.items[1]!.alignment = alignment;
        await context.sync();
      });
    }
    // A break Bob proposes and rejects leaves an emptied mark behind.
    r.bob.editor.setEditingMode('suggesting');
    caret(r.bob.editor, 'Two.', 4);
    later();
    expect(r.bob.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
    later();
    expect(
      r.bob.editor.exec({ type: 'resolveAllReviewChanges', action: 'reject', scope: 'document' }).ok
    ).toBe(true);
    const original = await converged(r);
    expect(reviewItems(r.alice.editor)).toEqual([]);
    for (const ownGroup of [false, true]) {
      later();
      await insertBlocks(r.alice, { ownGroup });
      await converged(r);
      step(r.alice, 'undo');
      if (ownGroup) step(r.alice, 'undo');
      expect(await converged(r)).toBe(original);
      expect(reviewItems(r.bob.editor)).toEqual([]);
    }
  });

  test('an own group that also deletes the next paragraph', async () => {
    const r = await room(p('One.') + p('Two.') + p('Next.', CENTERED) + p('Three.'));
    const original = await converged(r);
    await insertBlocks(r.alice, { ownGroup: true, also: 'Next.' });
    await converged(r);
    step(r.alice, 'undo');
    step(r.alice, 'undo');
    expect(await converged(r)).toBe(original);
    expect(reviewItems(r.bob.editor)).toEqual([]);
  });

  test("a peer's edits beside the group stay", async () => {
    const r = await room(p('One.') + p('Two.') + LOCKED + p('Three.'));
    await insertBlocks(r.alice);
    await converged(r);
    r.bob.editor.setEditingMode('editing');
    for (const [paragraph, offset, text] of [
      ['Two.', 0, 'Bob '],
      ['Three.', 6, ' Bob'],
    ] as const) {
      caret(r.bob.editor, paragraph, offset);
      r.bob.editor.surface!.type(text);
    }
    await converged(r);
    step(r.alice, 'undo');
    await converged(r);
    expect(lines(r.alice.editor)).toEqual(['One.', 'Bob Two.', 'Next.', 'Three. Bob']);
    expect(reviewItems(r.alice.editor)).toEqual([]);
    step(r.alice, 'redo');
    step(r.alice, 'undo');
    await converged(r);
    expect(lines(r.bob.editor)).toEqual(['One.', 'Bob Two.', 'Next.', 'Three. Bob']);
    expect(reviewItems(r.bob.editor)).toEqual([]);
  });

  for (const offlineUndo of [false, true])
    test(`a group made offline${offlineUndo ? ' and undone offline' : ''} converges after a reconnect`, async () => {
      const r = await room(p('One.') + p('Two.') + TABLE + p('Three.'));
      r.pair.pause();
      await insertBlocks(r.alice);
      caret(r.bob.editor, 'Two.', 4);
      r.bob.editor.surface!.type(' Bob');
      r.sync();
      if (offlineUndo) step(r.alice, 'undo');
      r.sync();
      r.pair.resume();
      await converged(r);
      if (!offlineUndo) step(r.alice, 'undo');
      await converged(r);
      expect(lines(r.alice.editor)).toEqual(['One.', 'Two. Bob', 'Next.', 'Three.']);
      for (const { editor } of [r.alice, r.bob]) expect(reviewItems(editor)).toEqual([]);
      const carol = mount(await r.harness.join(r.pair.alice, 'carol'), 'Carol');
      expect(await bodyXml(carol.editor)).toBe(await bodyXml(r.alice.editor));
    });
});

describe("another author's earlier break stays after the undo", () => {
  /** Bob proposes a break after "Two.", so that paragraph's mark holds his `w:ins`. */
  const proposeBreak = (r: Awaited<ReturnType<typeof room>>) => {
    r.bob.editor.setEditingMode('suggesting');
    caret(r.bob.editor, 'Two.Rest.', 4);
    expect(r.bob.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
    later();
  };

  for (const ownGroup of [false, true])
    test(`with the deletion in ${ownGroup ? 'its own' : 'the same'} group`, async () => {
      const r = await room(p('One.') + p('Two.Rest.') + p('Three.'));
      proposeBreak(r);
      const proposed = await converged(r);
      expect(reviewItems(r.alice.editor)).toHaveLength(1);
      await insertBlocks(r.alice, { ownGroup });
      const grouped = await converged(r);
      for (let cycle = 0; cycle < 3; cycle += 1) {
        step(r.alice, 'undo');
        if (ownGroup) step(r.alice, 'undo');
        expect(await converged(r)).toBe(proposed);
        step(r.alice, 'redo');
        if (ownGroup) step(r.alice, 'redo');
        expect(await converged(r)).toBe(grouped);
      }
    });

  test('but not when that author undoes it before', async () => {
    const r = await room(p('One.') + p('Two.Rest.') + p('Three.'));
    proposeBreak(r);
    await converged(r);
    await insertBlocks(r.alice);
    await converged(r);
    step(r.bob, 'undo');
    await converged(r);
    step(r.alice, 'undo');
    await converged(r);
    expect(lines(r.alice.editor)).toEqual(['One.', 'Two.Rest.', 'Three.']);
    for (const { editor } of [r.alice, r.bob]) expect(reviewItems(editor)).toEqual([]);
  });

  for (const { label, ids } of ORDERS)
    test(`when a concurrent split moves it (${label})`, async () => {
      const r = await room(p('One.') + p('Two.Rest.') + p('Three.'), ids);
      proposeBreak(r);
      await converged(r);
      r.pair.pause();
      await insertBlocks(r.alice);
      later();
      caret(r.bob.editor, 'Two.', 2);
      expect(r.bob.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
      r.sync();
      r.pair.resume();
      await converged(r);
      step(r.alice, 'undo');
      const xml = await converged(r);
      expect(lines(r.alice.editor)).toEqual(['One.', 'Tw', 'o.', 'Rest.', 'Three.']);
      expect(xml.match(/<w:ins [^>]*w:author="Bob"/g)).toHaveLength(2);
      expect(xml).not.toContain('w:author="Alice"');
    });
});

test('undo of a tracked table takes back the break of the paragraph it adds', async () => {
  const r = await room(p('Title') + TABLE + p('Tail'));
  const original = await converged(r);
  await r.alice.runtime.run(async (context) => {
    context.document.changeTrackingMode = 'TrackMineOnly';
    context.document.body.paragraphs
      .getLast()
      .getRange('Content')
      .insertTable(2, 1, 'Before', [['Header'], ['Added']]);
    await context.sync();
  });
  const inserted = await converged(r);
  for (let cycle = 0; cycle < 2; cycle += 1) {
    step(r.alice, 'undo');
    expect(await converged(r)).toBe(original);
    for (const { editor } of [r.alice, r.bob]) expect(reviewItems(editor)).toEqual([]);
    step(r.alice, 'redo');
    expect(await converged(r)).toBe(inserted);
  }
});
