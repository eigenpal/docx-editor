/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Seeded random pastes of two to four lines into a paragraph, as plain text and as HTML
// paragraphs, list items, or a table (`paste-fragment-support.ts`), at a
// random caret. Small alphabets with periods, spaces, and tabs make the pasted lines share
// letters with the text around the caret. Each replica of a collaboration session must show
// what a local editor shows after the same paste. Set PASTE_SPLIT_FUZZ_CASES to run more.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, W, walk, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';
import { FRAGMENT_SHAPES, fragmentHtml } from './paste-fragment-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('paste-split-fuzz', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const CASES = Number(process.env.PASTE_SPLIT_FUZZ_CASES ?? 300);
const ALPHABETS = ['ab.', 'a. ', 'ab .', 'It. ', 'a.\t', 'ab.\t'];

function random(seed: number): (limit: number) => number {
  let state = seed >>> 0 || 1;
  return (limit) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

const word = (next: (limit: number) => number, alphabet: string, length: number) =>
  Array.from({ length }, () => alphabet[next(alphabet.length)]).join('');

/** A paragraph of `text`, with each tab as its own run. */
const paragraph = (text: string) =>
  '<w:p>' +
  text
    .split('\t')
    .map((piece) => (piece ? `<w:r><w:t xml:space="preserve">${piece}</w:t></w:r>` : ''))
    .join('<w:r><w:tab/></w:r>') +
  '</w:p>';

function texts(pkg: OoxmlPackage): string[] {
  const out: string[] = [];
  const textOf = (node: OoxmlNode): string => {
    if (node.kind === 'textValue') return '';
    if (node.localName === 'tab' && node.namespaceUri === W) return '\t';
    if (node.localName === 't') {
      return node.children.map((child) => (child.kind === 'textValue' ? child.value : '')).join('');
    }
    return node.children.map(textOf).join('');
  };
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') out.push(textOf(node));
  });
  return out;
}

function paste(editor: Editor, offset: number, html: string, text: string) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  const caret = { paragraphId, offset };
  editor.surface!.setSelection({ anchor: caret, head: caret });
  return editor.exec({ type: 'paste', html, text });
}

for (let seed = 1; seed <= CASES; seed += 1) {
  test(`seed ${seed}`, async () => {
    const next = random(seed * 2654435761);
    const alphabet = ALPHABETS[next(ALPHABETS.length)]!;
    const own = word(next, alphabet, 1 + next(9));
    const lines = Array.from({ length: 2 + next(3) }, () =>
      word(next, alphabet.replaceAll('\t', ''), next(5))
    );
    const asHtml = next(2) === 0;
    const shape = FRAGMENT_SHAPES[next(FRAGMENT_SHAPES.length)]!;
    const html = asHtml ? fragmentHtml(lines, shape) : '';
    const text = lines.join('\n');
    const offset = next(own.length + 1);
    const bytes = zipDocument(`${paragraph(own)}${paragraph('Next.')}`);
    const local = createDocxEditor({ container: document.createElement('div'), document: bytes });
    editors.push(local);
    const result = paste(local, offset, html, text);
    const expected = texts(local.surface!.session.currentPackage());

    const pair = await harness.pair(bytes);
    const open = (peer: Peer) => {
      peer.detach();
      const editor = createDocxEditor({
        container: document.createElement('div'),
        document: peer.room.document,
        modules: [collaborationModule({ session: peer.room.session })],
      });
      editors.push(editor);
      return editor;
    };
    const alice = open(pair.alice);
    const bob = open(pair.bob);
    expect(paste(alice, offset, html, text)).toEqual(result);
    pair.alice.room.session.flushPendingJournals();
    const case_ = JSON.stringify({ own, offset, lines, asHtml, shape });
    expect([case_, texts(alice.surface!.session.currentPackage())]).toEqual([case_, expected]);
    expect([case_, texts(bob.surface!.session.currentPackage())]).toEqual([case_, expected]);
    expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(
      packageFingerprint(alice.surface!.session.currentPackage())
    );
  });
}
