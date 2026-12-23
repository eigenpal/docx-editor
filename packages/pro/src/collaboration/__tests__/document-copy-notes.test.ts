/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Alice copies text that cites footnotes and endnotes (`w:footnoteReference`,
// `w:endnoteReference`, CT_FtnEdnRef, ECMA-376 Part 1 §17.11.14, §17.11.7) and pastes it while
// Bob types. Each pasted reference must name its own note on both participants, through undo,
// redo, and save and reopen.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import {
  createPeerHarness,
  nodeText,
  R,
  REL,
  W,
  walk,
  zipDocument,
} from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
const harness = createPeerHarness('copy-notes', { offlineEditing: true });
const editors: { readonly editor: Editor; readonly container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of editors.splice(0)) {
    editor.destroy();
    container.remove();
  }
  harness.cleanup();
});

function mount(options: Parameters<typeof createDocxEditor>[0]): Editor {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push({ editor, container });
  return editor;
}

const KINDS = ['footnote', 'endnote'] as const;
const NOTES = 6;
const ids = Array.from({ length: NOTES }, (_, index) => index + 1);
const p = (content: string) => `<w:p>${content}</w:p>`;
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;

function notedDocument(): Uint8Array {
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  // The definitions are in reverse order, so an id and a position never agree by chance.
  const notes = (kind: string) =>
    `<w:${kind}s xmlns:w="${W}">` +
    [...ids]
      .reverse()
      .map((id) => `<w:${kind} w:id="${id}">${p(run(`${kind} ${id}`))}</w:${kind}>`)
      .join('') +
    `</w:${kind}s>`;
  const refs = (id: number) =>
    KINDS.map((kind) => `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`).join('');
  return zipDocument(ids.map((id) => p(run(`Line ${id}`) + refs(id))).join('') + p(run('End')), {
    overrides: KINDS.map(
      (kind) => `<Override PartName="/word/${kind}s.xml" ContentType="${type}.${kind}s+xml"/>`
    ).join(''),
    documentRels:
      `<Relationships xmlns="${REL}">` +
      KINDS.map(
        (kind) => `<Relationship Id="${kind}" Type="${R}/${kind}s" Target="${kind}s.xml"/>`
      ).join('') +
      '</Relationships>',
    extraXml: Object.fromEntries(KINDS.map((kind) => [`word/${kind}s.xml`, notes(kind)])),
  });
}

const idOf = (node: OoxmlNode) =>
  node.kind === 'textValue'
    ? undefined
    : node.attributes.find((attribute) => attribute.localName === 'id')?.value;

/** The text of the note behind each reference in the body. */
function citedNotes(pkg: OoxmlPackage): string[] {
  const found: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind !== 'noteReference') return;
    const kind = node.localName === 'footnoteReference' ? 'footnote' : 'endnote';
    const notes = pkg.parts
      .get(`/word/${kind}s.xml`)!
      .root.children.filter((note) => idOf(note) === idOf(node));
    found.push(notes.map(nodeText).join('|'));
  });
  return found;
}

const packageOf = (editor: Editor) => editor.surface!.session.currentPackage();

function clipboardEvent(editor: Editor, type: 'copy' | 'paste', data = new DataTransfer()) {
  const { container } = editors.find((entry) => entry.editor === editor)!;
  const event = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: data });
  container.querySelector('.docx-pages')!.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  return data;
}

test('pasted references name their own notes on both participants', async () => {
  const pair = await harness.pair(notedDocument());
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
  const own = ids.flatMap((id) => KINDS.map((kind) => `${kind} ${id}`));
  const expectBoth = (cited: readonly string[]) => {
    flush();
    expect(packageFingerprint(packageOf(alice))).toBe(packageFingerprint(packageOf(bob)));
    for (const editor of [alice, bob]) {
      expect(citedNotes(packageOf(editor))).toEqual([...cited]);
      expect(editor.surface!.session.bodyText()).toContain('Bob: ');
    }
  };

  const paragraphs = alice.surface!.session.paragraphIds();
  const end = { paragraphId: paragraphs.at(-1)!, offset: 0 };
  alice.surface!.setSelection({ anchor: { paragraphId: paragraphs[0]!, offset: 0 }, head: end });
  const copied = clipboardEvent(alice, 'copy');
  const listed = copied.getData('text/html').match(/id="(?:ftn|edn)\d+"/g) ?? [];
  expect(listed).toHaveLength(NOTES * 2);

  pair.pause();
  const first = { paragraphId: bob.surface!.session.paragraphIds()[0]!, offset: 0 };
  bob.surface!.setSelection({ anchor: first, head: first });
  bob.surface!.type('Bob: ');
  alice.surface!.setSelection({ anchor: end, head: end });
  clipboardEvent(alice, 'paste', copied);
  flush();
  pair.resume();
  expectBoth([...own, ...own]);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth(own);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth([...own, ...own]);

  const reopened = mount({ document: new Uint8Array(await bob.save()) });
  expect(citedNotes(packageOf(reopened))).toEqual([...own, ...own]);
});
