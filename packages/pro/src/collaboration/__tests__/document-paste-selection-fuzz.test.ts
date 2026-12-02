/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Seeded random pastes of two to five lines over a selection, as plain text and as HTML
// paragraphs, list items, or a table (`paste-fragment-support.ts`). The
// selection starts and ends at random places in one paragraph or across two or three, so the
// paste deletes text, joins paragraphs, and splits the joined paragraph. Small alphabets make
// the pasted lines share letters with the deleted and the kept text. Each replica of a
// collaboration session must show what a local editor shows after the same paste, in editing
// and in suggesting mode, where the paste marks the selection deleted (w:del,
// CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.14) and keeps it. Then the paste is undone and
// redone on each side. Set PASTE_SELECTION_FUZZ_CASES to run more.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, W, walk, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';
import { FRAGMENT_SHAPES, fragmentHtml } from './paste-fragment-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('paste-selection-fuzz', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const CASES = Number(process.env.PASTE_SELECTION_FUZZ_CASES ?? 100);
const ALPHABETS = ['ab.', 'a. ', 'mn', 'c,', 'It. ', 'a.\t', 'z-\t'];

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
    if (node.localName === 't' || node.localName === 'delText') {
      return node.children.map((child) => (child.kind === 'textValue' ? child.value : '')).join('');
    }
    return node.children.map(textOf).join('');
  };
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') out.push(textOf(node));
  });
  return out;
}

interface Selection {
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
}

function paste(
  editor: Editor,
  selection: Selection,
  html: string,
  text: string,
  suggesting: boolean
) {
  if (suggesting) {
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  }
  const ids = editor.surface!.session.paragraphIds();
  editor.surface!.setSelection({
    anchor: { paragraphId: ids[selection.from[0]]!, offset: selection.from[1] },
    head: { paragraphId: ids[selection.to[0]]!, offset: selection.to[1] },
  });
  return editor.exec({ type: 'paste', html, text });
}

for (let seed = 1; seed <= CASES; seed += 1) {
  for (const suggesting of [false, true])
    test(`seed ${seed}${suggesting ? ', suggesting' : ''}`, async () => {
      const next = random(seed * 2246822519);
      const alphabet = ALPHABETS[next(ALPHABETS.length)]!;
      const own = Array.from({ length: 3 }, () => word(next, alphabet, next(7)));
      const lines = Array.from({ length: 2 + next(4) }, () =>
        word(next, alphabet.replaceAll('\t', ''), next(6))
      );
      const asHtml = next(2) === 0;
      const shape = FRAGMENT_SHAPES[next(FRAGMENT_SHAPES.length)]!;
      const html = asHtml ? fragmentHtml(lines, shape) : '';
      const text = lines.join('\n');
      const first = next(3);
      const last = first + next(3 - first);
      const start = next(own[first]!.length + 1);
      const end =
        last === first ? start + next(own[first]!.length - start + 1) : next(own[last]!.length + 1);
      const selection: Selection = { from: [first, start], to: [last, end] };
      const bytes = zipDocument(`${own.map(paragraph).join('')}${paragraph('Next.')}`);
      const local = createDocxEditor({
        container: document.createElement('div'),
        document: bytes,
        author: 'Alice',
        modules: [reviewModule()],
      });
      editors.push(local);
      const result = paste(local, selection, html, text, suggesting);
      const expected = texts(local.surface!.session.currentPackage());

      const pair = await harness.pair(bytes);
      const open = (peer: Peer, author: string) => {
        peer.detach();
        const editor = createDocxEditor({
          container: document.createElement('div'),
          document: peer.room.document,
          author,
          modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
        });
        editors.push(editor);
        return editor;
      };
      const alice = open(pair.alice, 'Alice');
      const bob = open(pair.bob, 'Bob');
      expect(paste(alice, selection, html, text, suggesting)).toEqual(result);
      pair.alice.room.session.flushPendingJournals();
      const case_ = JSON.stringify({ own, selection, lines, asHtml, shape, suggesting });
      expect([case_, texts(alice.surface!.session.currentPackage())]).toEqual([case_, expected]);
      expect([case_, texts(bob.surface!.session.currentPackage())]).toEqual([case_, expected]);
      expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(
        packageFingerprint(alice.surface!.session.currentPackage())
      );
      // The undo restores the text the paste deleted and the paragraphs it joined; the redo
      // pastes again. Each replica shows what the local editor shows.
      for (const step of ['undo', 'redo'] as const) {
        expect(local.exec({ type: step }).ok).toBe(true);
        expect(alice.exec({ type: step }).ok).toBe(true);
        pair.alice.room.session.flushPendingJournals();
        const shown = texts(local.surface!.session.currentPackage());
        expect([case_, step, texts(alice.surface!.session.currentPackage())]).toEqual([
          case_,
          step,
          shown,
        ]);
        expect([case_, step, texts(bob.surface!.session.currentPackage())]).toEqual([
          case_,
          step,
          shown,
        ]);
      }
    });
}
