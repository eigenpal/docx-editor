/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A content control (`w:sdt`, CT_SdtBlock, ECMA-376 Part 1 §17.5.2.29) saved without content shows
// the placeholder text that it names (`w:placeholder`, CT_Placeholder, §17.5.2.25) in a room too.

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { openBaselinePackage } from '../document-bootstrap.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { collectKind, nodeText, packageFingerprint } from './document-support.ts';

const harness = createPeerHarness('control-empty-at-open', { offlineEditing: true });
const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const GLOSSARY =
  `<w:glossaryDocument xmlns:w="${W}"><w:docParts><w:docPart><w:docPartPr><w:name w:val="Place"/>` +
  '<w:category><w:name w:val="General"/><w:gallery w:val="placeholder"/></w:category>' +
  '<w:types><w:type w:val="bbPlcHdr"/></w:types></w:docPartPr>' +
  '<w:docPartBody><w:p><w:r><w:t>Town</w:t></w:r></w:p></w:docPartBody></w:docPart>' +
  '</w:docParts></w:glossaryDocument>';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const empty = (type: string) =>
  `<w:sdt><w:sdtPr><w:placeholder><w:docPart w:val="Place"/></w:placeholder>${type}</w:sdtPr>` +
  '<w:sdtContent/></w:sdt>';

const documentWith = (body: string) =>
  zipDocument(body, {
    overrides:
      '<Override PartName="/word/glossary/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.glossary+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${R}/glossaryDocument" Target="glossary/document.xml"/></Relationships>`,
    extraXml: { 'word/glossary/document.xml': GLOSSARY },
  });

function mount(options: Parameters<typeof createDocxEditor>[0]): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return editor;
}

/** The text of each w:t (CT_Text, §17.3.3.31), also inside a block control. */
const text = (editor: DocxEditorInstance) =>
  [...serializeOoxmlPart(editor.surface!.session.part()).matchAll(/<w:t(?: [^>]*)?>[^<]*/g)]
    .map(([match]) => match.slice(match.indexOf('>') + 1))
    .filter(Boolean)
    .join('|');
/** The paragraph that shows the placeholder text, and where the text starts in it. */
function placeholderIn(editor: DocxEditorInstance): { id: string; offset: number } {
  const { session } = editor.surface!;
  const body = session.part();
  const pkg = { ...session.currentPackage(), parts: new Map([[body.name, body]]) };
  for (const paragraph of collectKind(pkg, 'paragraph')) {
    const offset = nodeText(paragraph).indexOf('Town');
    if (offset >= 0) return { id: paragraph.id, offset };
  }
  throw new Error('no paragraph shows the placeholder text');
}
const fingerprint = (editor: DocxEditorInstance) =>
  packageFingerprint(editor.surface!.session.currentPackage());

for (const { name, body, shown, typed } of [
  {
    name: 'block',
    body: `<w:p>${run('before')}</w:p>${empty('<w:richText/>')}<w:p>${run('after')}</w:p>`,
    shown: 'before|Town|after',
    typed: 'before|X|after',
  },
  {
    name: 'inline',
    body: `<w:p>${run('A ')}${empty('<w:text/>')}${run(' B')}</w:p>`,
    shown: 'A |Town| B',
    typed: 'A |X| B',
  },
])
  test(`an empty ${name} control shows its placeholder text to everyone in a room`, async () => {
    const bytes = documentWith(body);
    const alone = mount({ document: bytes });
    expect(text(alone)).toBe(shown);

    const pair = await harness.pair(bytes);
    const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
      peer.detach();
      return mount({
        document: peer.room.document,
        modules: [collaborationModule({ session: peer.room.session })],
      });
    }) as [DocxEditorInstance, DocxEditorInstance];
    const flush = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    };
    const check = (expected: string) => {
      flush();
      expect([text(alice), text(bob)]).toEqual([expected, expected]);
      expect(fingerprint(alice)).toBe(fingerprint(bob));
    };
    check(shown);

    const saved = await alice.save();
    expect(text(mount({ document: saved as never }))).toBe(shown);

    // The first typed character replaces the placeholder text, and an undo shows it again.
    const { id: paragraphId, offset } = placeholderIn(bob);
    bob.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset: offset + 'Town'.length },
    });
    bob.surface!.type('X');
    check(typed);
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    check(shown);
  });

test('an empty control read back out of a room stays as the room holds it', () => {
  const kept = openBaselinePackage(documentWith(empty('<w:richText/>')), undefined, {
    keepBound: true,
  });
  expect(JSON.stringify(kept.parts.get(kept.mainDocumentPart)!.root)).not.toContain('Town');
});
