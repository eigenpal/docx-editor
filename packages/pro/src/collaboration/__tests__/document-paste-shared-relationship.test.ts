/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// One relationship can serve several links with the same target (`w:hyperlink`, CT_Hyperlink,
// ECMA-376 Part 1, 17.16.22). The undo of a paste must not remove a relationship that content
// from another participant uses.
import { afterEach, describe, expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { readOoxmlPackage, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import type { OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { BODY, R, REL, createPeerHarness, walk, zipDocument } from './document-peer-support.ts';
import type { Peer } from './document-peer-support.ts';

const harness = createPeerHarness('paste-shared-relationship-room', { offlineEditing: true });
afterEach(() => harness.cleanup());

const URL = 'https://example.com/';
const NOTES = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const paragraph = (runs: string) => `<w:p>${runs}</w:p>`;
const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const link = (value: string, id = 'rId7') =>
  `<w:hyperlink r:id="${id}">${text(value)}</w:hyperlink>`;
const linkRel = `<Relationship Id="rId7" Type="${R}/hyperlink" Target="${URL}" TargetMode="External"/>`;
const rels = (entries: string) => `<Relationships xmlns="${REL}">${entries}</Relationships>`;
const NOTES_CT =
  '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>';
const footnotes = (notes: string) =>
  `<w:footnotes xmlns:w="${NOTES}" xmlns:r="${R}">` +
  '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
  `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>${notes}</w:footnotes>`;

const HOST = zipDocument(`${paragraph(text('One'))}${paragraph(text('Two'))}<w:sectPr/>`);
const LINK_FRAGMENT = zipDocument(paragraph(text('See ') + link('site')), {
  documentRels: rels(linkRel),
});

const NOTE_HOST = zipDocument(
  paragraph(`${text('One')}<w:r><w:footnoteReference w:id="1"/></w:r>`) +
    `${paragraph(text('Two'))}<w:sectPr/>`,
  {
    overrides: NOTES_CT,
    documentRels: rels(`<Relationship Id="rId3" Type="${R}/footnotes" Target="footnotes.xml"/>`),
    extraXml: {
      'word/footnotes.xml': footnotes(
        `<w:footnote w:id="1">${paragraph(text('note'))}</w:footnote>`
      ),
    },
  }
);
const noteFragment = (value: string) =>
  zipDocument(paragraph(`${text(value)}<w:r><w:footnoteReference w:id="1"/></w:r>`), {
    overrides: NOTES_CT,
    documentRels: rels(`<Relationship Id="rId3" Type="${R}/footnotes" Target="footnotes.xml"/>`),
    extraXml: {
      'word/footnotes.xml': footnotes(
        `<w:footnote w:id="1">${paragraph(link(`${value} note`))}</w:footnote>`
      ),
      'word/_rels/footnotes.xml.rels': rels(linkRel),
    },
  });

function paste(peer: Peer, fragmentBytes: Uint8Array, index: number) {
  const pasted = peer.store.applyFragmentPaste(BODY, {
    paragraphId: harness.paragraphIdAt(peer, index),
    offset: 0,
    fragmentBytes,
    lastMarkCovered: false,
  });
  if (!pasted.ok) throw new Error(pasted.detail ?? pasted.reason);
  peer.port.flushPendingJournals();
}

/** Each `r:*` id that a part names, with the target it resolves to or null. */
function references(pkg: OoxmlPackage, partName: string): (string | null)[] {
  const found: (string | null)[] = [];
  const part = pkg.parts.get(partName);
  if (!part) return found;
  walk(part.root, (node) => {
    if (node.kind === 'textValue') return;
    for (const attribute of node.attributes) {
      if (attribute.namespaceUri !== R) continue;
      const external = pkg.externalTargets.find(
        (entry) => entry.ownerPart === partName && entry.id === attribute.value
      );
      const internal = (pkg.relationships.get(partName) ?? []).find(
        (entry) => entry.id === attribute.value
      );
      found.push(external?.rawTarget ?? internal?.rawTarget ?? null);
    }
  });
  return found;
}

const undo = (peer: Peer) => {
  peer.room.session.undo();
  peer.port.flushPendingJournals();
};
const redo = (peer: Peer) => {
  peer.room.session.redo();
  peer.port.flushPendingJournals();
};

/** Both participants and the saved file resolve every reference of `part`. */
function expectTargets(alice: Peer, bob: Peer, part: string, targets: readonly string[]) {
  harness.expectConverged(alice, bob);
  const saved = readOoxmlPackage(writeOoxmlPackage(harness.packageOf(alice)));
  if (!saved.ok) throw new Error(saved.reason);
  for (const pkg of [harness.packageOf(alice), harness.packageOf(bob), saved.package])
    expect(references(pkg, part)).toEqual([...targets]);
}

describe.each([
  ['a text link', HOST, LINK_FRAGMENT, '/word/document.xml'],
  ['a link in a footnote', NOTE_HOST, noteFragment('x'), '/word/footnotes.xml'],
  ['a link in the first footnote', HOST, noteFragment('x'), '/word/footnotes.xml'],
] as const)('%s that two participants paste', (_name, host, fragment, part) => {
  test('keeps its target when one participant undoes the paste', async () => {
    const { alice, bob } = await harness.pair(host);
    paste(alice, fragment, 0);
    paste(bob, fragment, 1);
    undo(alice);
    expectTargets(alice, bob, part, [URL]);
    redo(alice);
    expectTargets(alice, bob, part, [URL, URL]);
    undo(bob);
    expectTargets(alice, bob, part, [URL]);
    undo(alice);
    expectTargets(alice, bob, part, []);
    redo(alice);
    expectTargets(alice, bob, part, [URL]);
  });
});

test.each([
  ['a text link', HOST, LINK_FRAGMENT, '/word/document.xml'],
  ['a link in a footnote', NOTE_HOST, noteFragment('x'), '/word/footnotes.xml'],
] as const)(
  '%s keeps its target when the undo and the other paste happen at once',
  async (_name, host, fragment, part) => {
    const { alice, bob, pause, resume } = await harness.pair(host);
    paste(alice, fragment, 0);
    pause();
    undo(alice);
    paste(bob, fragment, 1);
    resume();
    expectTargets(alice, bob, part, [URL]);
  }
);

test('a link that another participant adds keeps its target when the paste is undone', async () => {
  const { alice, bob } = await harness.pair(HOST);
  paste(alice, LINK_FRAGMENT, 0);
  bob.detach();
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: bob.room.document,
    modules: [collaborationModule({ session: bob.room.session })],
  });
  try {
    const ids = editor.surface!.session.paragraphIds();
    const paragraphId = ids[ids.length - 1]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 3 },
    });
    expect(editor.exec({ type: 'insertHyperlink', href: URL }).ok).toBe(true);
    bob.room.session.flushPendingJournals();
    undo(alice);
    for (const pkg of [harness.packageOf(alice), editor.surface!.session.currentPackage()])
      expect(references(pkg, '/word/document.xml')).toEqual([URL]);
  } finally {
    editor.destroy();
  }
});
