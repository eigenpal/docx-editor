/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A package stored with `\` ZIP item names and a percent-encoded relationship target, in a real
// collaboration room with two editors. Both open it, edits converge, and the save writes
// canonical part names that reopen. A zero-byte file shares as a blank document. ECMA-376 Part 2,
// 6.4.1 and 7.3.3.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness } from './document-peer-support';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>';
const RELS =
  '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document%2Exml"/>' +
  '</Relationships>';
const DOCUMENT =
  '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:body><w:p><w:r><w:t>First paragraph</w:t></w:r></w:p><w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p></w:body></w:document>';

/** Backslash item names and a percent-encoded main document target. */
const NON_CANONICAL = zipSync({
  '[Content_Types].xml': strToU8(CONTENT_TYPES),
  '_rels\\.rels': strToU8(RELS),
  'word\\document.xml': strToU8(DOCUMENT),
});

function mount(
  document: Uint8Array,
  session: Parameters<typeof collaborationModule>[0]['session']
): Editor {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  const editor = createDocxEditor({
    container,
    document,
    author: 'Writer',
    modules: [reviewModule(), collaborationModule({ session })],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  return editor;
}

async function room(bytes: Uint8Array) {
  const harness = createPeerHarness('package-open-names', { offlineEditing: true });
  const pair = await harness.pair(bytes);
  pair.alice.detach();
  pair.bob.detach();
  const alice = mount(pair.alice.room.document, pair.alice.room.session);
  const bob = mount(pair.bob.room.document, pair.bob.room.session);
  cleanups.push(() => harness.cleanup());
  const sync = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  return { alice, bob, pair, sync };
}

const text = (editor: Editor) => editor.surface!.session.bodyText();

function typeAt(editor: Editor, paragraph: number, offset: number, value: string): void {
  const id = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset },
    head: { paragraphId: id, offset },
  });
  editor.surface!.type(value);
}

test('both editors open the package, concurrent edits converge, and undo moves both', async () => {
  const r = await room(NON_CANONICAL);
  expect(r.alice.snapshot().openFailure).toBeNull();
  expect(r.bob.snapshot().openFailure).toBeNull();
  expect(text(r.bob)).toContain('Second paragraph');

  r.pair.pause();
  typeAt(r.alice, 0, 0, 'Alice ');
  typeAt(r.bob, 1, 0, 'Bob ');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe(text(r.bob));
  expect(text(r.alice)).toContain('Alice First paragraph');
  expect(text(r.alice)).toContain('Bob Second paragraph');

  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.bob)).not.toContain('Alice ');
  expect(text(r.bob)).toContain('Bob Second paragraph');
});

test('a save writes canonical part names, and the saved file reopens', async () => {
  const r = await room(NON_CANONICAL);
  typeAt(r.bob, 0, 0, 'Edited ');
  r.sync();
  const saved = new Uint8Array(await r.alice.save());
  const names = Object.keys(unzipSync(saved));
  expect(names).toContain('word/document.xml');
  expect(names).toContain('_rels/.rels');
  expect(names.some((name) => name.includes('\\'))).toBe(false);
  const reopened = createDocxEditor({
    container: globalThis.document.createElement('div'),
    document: saved,
  });
  expect(reopened.snapshot().openFailure).toBeNull();
  expect(reopened.surface!.session.bodyText()).toBe(text(r.bob));
  reopened.destroy();
});

test('a zero-byte file shares as a blank document', async () => {
  const blank = createDocxEditor({
    container: globalThis.document.createElement('div'),
    document: new Uint8Array(0),
  });
  const bytes = new Uint8Array(await blank.save());
  blank.destroy();
  const r = await room(bytes);
  expect(r.alice.snapshot().openFailure).toBeNull();
  typeAt(r.alice, 0, 0, 'Shared');
  r.sync();
  expect(text(r.bob)).toBe(text(r.alice));
  expect(text(r.bob)).toContain('Shared');
});
