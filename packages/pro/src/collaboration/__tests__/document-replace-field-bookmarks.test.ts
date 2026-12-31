/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The result of a field can hold `w:bookmarkStart` and `w:bookmarkEnd` (ECMA-376 Part 1,
// 17.13.6.2 and 17.13.6.1), in `w:fldSimple` (17.16.19) or in a `w:fldChar` field (17.16.18).
// Text that replaces the field takes the bookmark, for every participant.
import { afterEach, describe, expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('replace-field-bookmarks-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const mark = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const START = '<w:bookmarkStart w:id="1" w:name="Client"/>';
const END = '<w:bookmarkEnd w:id="1"/>';
const FIELDS = {
  simple: (result: string) => `<w:fldSimple w:instr=" DOCPROPERTY Client ">${result}</w:fldSimple>`,
  complex: (result: string) =>
    `${mark('begin')}<w:r><w:instrText> DOCPROPERTY Client </w:instrText></w:r>` +
    `${mark('separate')}${result}${mark('end')}`,
};

function mount(
  document: Uint8Array,
  modules: Parameters<typeof createDocxEditor>[0]['modules'] = []
) {
  const container = globalThis.document.createElement('div');
  const editor = createDocxEditor({ container, document, modules });
  editors.push(editor);
  return editor;
}

/** The body text, with `[` and `]` for the bookmark and `|` between paragraphs. */
const shown = (editor: Editor) =>
  [
    ...serializeOoxmlPart(editor.surface!.session.part()).matchAll(
      /<w:bookmark(Start|End)[^>]*>|<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<\/w:p>/g
    ),
  ]
    .map(([, marker, text]) => (marker ? (marker === 'Start' ? '[' : ']') : (text ?? '|')))
    .join('');

async function room(body: string) {
  const peers = await harness.pair(zipDocument(body));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer.room.document, [collaborationModule({ session: peer.room.session })]);
  }) as [Editor, Editor];
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  /** Both participants and a saved copy hold the same document. Returns its text. */
  const agreed = () => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
    const text = shown(alice);
    expect(shown(bob)).toBe(text);
    expect(shown(mount(writeOoxmlPackage(left)))).toBe(text);
    return text;
  };
  /** Run both edits while the participants are apart, then join them again. */
  const apart = (edits: () => void) => {
    flush();
    peers.pause();
    edits();
    flush();
    peers.resume();
    return agreed();
  };
  return { alice, bob, agreed, apart };
}

const at = (editor: Editor, text: string) => editor.findMatches(text)[0]!;
const replace = (editor: Editor, query: string, text: string) =>
  expect(editor.exec({ type: 'replaceMatch', match: at(editor, query), text })).toEqual({
    ok: true,
    changed: true,
  });
function type(editor: Editor, before: string, text: string) {
  const { blockId: paragraphId, start } = at(editor, before);
  const caret = { paragraphId, offset: start };
  editor.surface!.setSelection({ anchor: caret, head: caret });
  expect(editor.exec({ type: 'insertText', text })).toMatchObject({ ok: true });
}

for (const [name, field] of Object.entries(FIELDS)) {
  describe(`a bookmark in a ${name} field`, () => {
    const body = `<w:p>${run('One ')}${field(START + run('cat') + END)}${run(' end.')}</w:p>`;

    test('stays around the text that replaces the field, also after undo and redo', async () => {
      const { alice, agreed } = await room(body);
      replace(alice, 'cat', 'bird');
      expect(agreed()).toBe('One [bird] end.|');
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expect(agreed()).toBe('One [cat] end.|');
      expect(at(alice, 'cat').length).toBe(1);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      expect(agreed()).toBe('One [bird] end.|');
    });

    test('stays when another participant types beside the field at the same time', async () => {
      const { alice, bob, agreed, apart } = await room(body);
      const text = apart(() => {
        replace(alice, 'cat', 'bird');
        type(bob, 'end', 'very ');
        type(bob, 'One', 'Only ');
      });
      expect(text).toBe('Only One [bird] very end.|');
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expect(agreed()).toBe('Only One [cat] very end.|');
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      agreed();
    });

    test('has one start and one end after two replacements at the same time', async () => {
      const { alice, bob, apart } = await room(body);
      const text = apart(() => {
        replace(alice, 'cat', 'bird');
        replace(bob, 'cat', 'fish');
      });
      expect(text.match(/\[/g)).toHaveLength(1);
      expect(text.match(/\]/g)).toHaveLength(1);
      expect(text.replace(/[[\]]/g, '')).toMatch(/^One (birdfish|fishbird) end\.\|$/);
    });
  });

  test(`a marker in a deleted ${name} field stays when its range ends after the field`, async () => {
    const { alice, bob, agreed, apart } = await room(
      `<w:p>${run('One ')}${field(START + run('cat'))}${run(' mid')}${END}${run(' end.')}</w:p>`
    );
    const text = apart(() => {
      const { blockId: paragraphId, start, length } = at(alice, 'cat');
      alice.surface!.setSelection({
        anchor: { paragraphId, offset: start },
        head: { paragraphId, offset: start + length },
      });
      expect(alice.surface!.deleteSelection()).toBe(true);
      type(bob, 'mid', 'the ');
    });
    expect(text).toBe('One [ the mid] end.|');
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect(agreed()).toBe('One [cat the mid] end.|');
  });
}

test('a deleted field in the result of another field takes its bookmark with it', async () => {
  const inner = FIELDS.simple(run('cat'));
  const { alice, bob, agreed, apart } = await room(
    `<w:p>${run('One ')}${FIELDS.complex(run('the ') + START + inner + END)}${run(' end.')}</w:p>`
  );
  const text = apart(() => {
    const { blockId: paragraphId, start, length } = at(alice, 'cat');
    alice.surface!.setSelection({
      anchor: { paragraphId, offset: start },
      head: { paragraphId, offset: start + length },
    });
    expect(alice.surface!.deleteSelection()).toBe(true);
    type(bob, 'end', 'very ');
  });
  expect(text).toBe('One the  very end.|');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(agreed()).toBe('One the [cat] very end.|');
});
