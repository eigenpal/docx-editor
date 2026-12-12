/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A Strict conformance document (ECMA-376 Part 1, 2.1) opens in a collaboration room as its
// Transitional equivalent. Two peers edit it concurrently, delete text that the other peer
// edits, undo and redo, and both replicas converge and save consistent Transitional markup.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('strict-conformance-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const S = 'http://purl.oclc.org/ooxml/';
const SW = `${S}wordprocessingml/main`;
const SR = `${S}officeDocument/relationships`;
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';

const p = (text: string) =>
  `<w:p><w:pPr><w:ind w:start="0.5in"/></w:pPr>` +
  `<w:r><w:rPr><w:sz w:val="11pt"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;

const strictBytes = () =>
  zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rDoc" Type="${SR}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${SW}" xmlns:r="${SR}" w:conformance="strict"><w:body>` +
        p('Alpha line') +
        p('Bravo line') +
        p('Charlie line') +
        `<w:sectPr><w:pgSz w:w="612pt" w:h="792pt"/></w:sectPr></w:body></w:document>`
    ),
  });

function text(editor: Editor): string {
  return editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) =>
      fragment.kind === 'paragraph'
        ? [fragment.lines.flatMap((line) => line.spans.map((span) => span.text)).join('')]
        : []
    )
    .join(' | ');
}

function caretAfter(editor: Editor, value: string): void {
  const match = editor.findMatches(value)[0]!;
  const at = { paragraphId: match.blockId, offset: match.start + match.length };
  editor.surface!.setSelection({ anchor: at, head: at });
}

function select(editor: Editor, value: string): void {
  const match = editor.findMatches(value)[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId: match.blockId, offset: match.start },
    head: { paragraphId: match.blockId, offset: match.start + match.length },
  });
}

async function pair() {
  const peers = await harness.pair(strictBytes());
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const converged = (): string => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(text(bob)).toBe(text(alice));
    return text(alice);
  };
  return { alice, bob, converged, pause: peers.pause, resume: peers.resume };
}

function expectTransitionalSave(editor: Editor): string {
  const saved = editor.surface!.session.save();
  const entries = unzipSync(saved);
  for (const [name, bytes] of Object.entries(entries)) {
    if (!/\.(xml|rels)$/.test(name)) continue;
    expect(strFromU8(bytes)).not.toContain('purl.oclc.org/ooxml');
    expect(strFromU8(bytes)).not.toContain('conformance');
  }
  const cold = createDocxEditor({ container: document.createElement('div'), document: saved });
  try {
    return text(cold);
  } finally {
    cold.destroy();
  }
}

test('two peers edit a Strict document and save consistent Transitional markup', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  const opened = converged();
  expect(opened).toBe('Alpha line | Bravo line | Charlie line');
  // The page keeps its points-based size (`ST_TwipsMeasure` as a universal measure).
  const page = alice.surface!.layout().pages[0]!;
  expect([page.box.width, page.box.height]).toEqual([612, 792]);

  pause();
  caretAfter(alice, 'Alpha');
  alice.surface!.type(' one');
  // Bob deletes the line that Alice types into.
  select(bob, 'Alpha line');
  bob.surface!.deleteSelection();
  caretAfter(bob, 'Charlie');
  bob.surface!.type(' three');
  resume();
  const edited = converged();
  expect(edited).toContain('Charlie three line');
  expect(edited).toContain('Bravo line');

  bob.surface!.undo();
  bob.surface!.undo();
  const undone = converged();
  expect(undone).toContain('Alpha one line');
  expect(undone).toContain('Charlie line');
  bob.surface!.redo();
  bob.surface!.redo();
  expect(converged()).toBe(edited);

  expect(expectTransitionalSave(alice)).toBe(text(alice));
  expect(expectTransitionalSave(bob)).toBe(text(bob));
});
