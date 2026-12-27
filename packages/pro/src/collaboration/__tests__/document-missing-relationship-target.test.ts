/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants edit a document that holds relationships to parts that are not in the
// package: a picture in the body and one in the header. `Relationship/@Target` names a part
// (`CT_Relationship`, ECMA-376 Part 2, 6.5.3.4), and the parts were missing before the room
// opened, so they stop no edit. Every replica and every saved copy keeps the relationships.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { loadPackage, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('missing-relationship-target', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const opened: { editor: Editor; container: HTMLElement }[] = [];

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const MAIN = '/word/document.xml';
const HEADER = '/word/header1.xml';

const picture =
  `<w:r><w:drawing><wp:inline xmlns:wp="${WP}" distT="0" distB="0" distL="0" distR="0">` +
  '<wp:extent cx="254000" cy="254000"/><wp:docPr id="1" name="Picture 1"/>' +
  `<a:graphic xmlns:a="${A}"><a:graphicData uri="${PIC}"><pic:pic xmlns:pic="${PIC}">` +
  '<pic:nvPicPr><pic:cNvPr id="1" name="Picture 1"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="254000" cy="254000"/></a:xfrm>' +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData>' +
  '</a:graphic></wp:inline></w:drawing></w:r>';

const source = (omitHeader = false) =>
  zipDocument(
    '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>' +
      `<w:p>${picture}</w:p><w:p><w:r><w:t>Bravo</w:t></w:r></w:p>` +
      '<w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr>',
    {
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId1" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rId2" Type="${R}/image" Target="media/missing.png"/></Relationships>`,
      overrides: `<Override PartName="${HEADER}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>`,
      extraXml: {
        ...(omitHeader
          ? {}
          : {
              'word/header1.xml': `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:hdr>`,
            }),
        'word/_rels/header1.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/image" Target="NULL"/></Relationships>`,
      },
    }
  );

afterEach(() => {
  for (const { editor, container } of opened.splice(0)) {
    editor.destroy();
    container.remove();
  }
  harness.cleanup();
});

function mount(document_: Uint8Array, peer?: Peer): Editor {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: document_,
    ...(peer ? { modules: [collaborationModule({ session: peer.room.session })] } : {}),
  });
  opened.push({ editor, container });
  return editor;
}

function open(peer: Peer): Editor {
  peer.detach();
  return mount(peer.room.document, peer);
}

const packageOf = (editor: Editor): OoxmlPackage => editor.surface!.session.currentPackage();
const bodyText = (editor: Editor) => editor.surface!.session.bodyText();
const targets = (pkg: OoxmlPackage, owner: string) =>
  (pkg.relationships.get(owner) ?? []).map((record) => record.rawTarget).sort();

function type(editor: Editor, paragraph: number, offset: number, text: string): void {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  const at = { paragraphId, offset };
  editor.surface!.setSelection({ anchor: at, head: at });
  expect(editor.exec({ type: 'insertText', text })).toMatchObject({ ok: true });
}

function deletePicture(peer: Peer, editor: Editor): void {
  const find = (node: OoxmlNode): string | null => {
    if (node.kind === 'drawing') return node.id;
    if (node.kind === 'textValue') return null;
    for (const child of node.children) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  const drawing = find(packageOf(editor).parts.get(MAIN)!.root)!;
  expect(drawing).not.toBeNull();
  expect(editor.surface!.deleteImage(drawing)).toMatchObject({ ok: true });
  peer.room.session.flushPendingJournals();
}

/** Every replica is ready and holds one package, and a saved copy reopens to the same one. */
async function expectSame(
  peers: readonly Peer[],
  editors: readonly Editor[],
  body: string,
  documentTargets: readonly string[]
): Promise<void> {
  for (const peer of peers) peer.room.session.flushPendingJournals();
  for (const [index, editor] of editors.entries()) {
    expect(peers[index]!.room.session.status()).toBe('ready');
    expect(bodyText(editor)).toBe(body);
    expect(packageFingerprint(packageOf(editor))).toBe(packageFingerprint(packageOf(editors[0]!)));
    expect(saveReopenDigest(packageOf(editor))).toEqual(saveReopenDigest(packageOf(editors[0]!)));
    const saved = loadPackage(new Uint8Array(await editor.save()));
    for (const pkg of [packageOf(editor), saved]) {
      expect(targets(pkg, MAIN)).toEqual([...documentTargets]);
      expect(targets(pkg, HEADER)).toEqual(['NULL']);
    }
  }
}

const ALL = ['header1.xml', 'media/missing.png'];

test('history preserves a relationships part whose owner was absent when the room opened', async () => {
  const pair = await harness.pair(source(true));
  const peers = [pair.alice, pair.bob];
  const alice = open(pair.alice);
  const editors = [alice, open(pair.bob)];
  type(alice, 0, 5, '1');
  await expectSame(peers, editors, 'Alpha1\n\uFFFC\nBravo', ALL);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await expectSame(peers, editors, 'Alpha\n\uFFFC\nBravo', ALL);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await expectSame(peers, editors, 'Alpha1\n\uFFFC\nBravo', ALL);
});

test('concurrent edits, undo, redo, reconnect, and a late participant converge', async () => {
  const pair = await harness.pair(source());
  const peers = [pair.alice, pair.bob];
  const alice = open(pair.alice);
  const bob = open(pair.bob);
  const editors = [alice, bob];
  type(alice, 0, 5, '1');
  await expectSame(peers, editors, 'Alpha1\n\uFFFC\nBravo', ALL);
  type(bob, 2, 5, '2');
  await expectSame(peers, editors, 'Alpha1\n\uFFFC\nBravo2', ALL);

  pair.pause();
  type(alice, 0, 0, 'A');
  type(bob, 0, 6, 'B');
  pair.resume();
  await expectSame(peers, editors, 'AAlpha1B\n\uFFFC\nBravo2', ALL);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await expectSame(peers, editors, 'Alpha1B\n\uFFFC\nBravo2', ALL);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await expectSame(peers, editors, 'AAlpha1B\n\uFFFC\nBravo2', ALL);

  const carolPeer = await harness.join(pair.alice, 'carol');
  const carol = open(carolPeer);
  type(carol, 2, 0, 'C');
  await expectSame([...peers, carolPeer], [...editors, carol], 'AAlpha1B\n\uFFFC\nCBravo2', ALL);
  const reopened = mount(new Uint8Array(await bob.save()));
  type(reopened, 0, 0, 'Z');
  expect(bodyText(reopened)).toBe('ZAAlpha1B\n\uFFFC\nCBravo2');
});

test('a deleted picture whose part is missing comes back with undo for every participant', async () => {
  const pair = await harness.pair(source());
  const peers = [pair.alice, pair.bob];
  const alice = open(pair.alice);
  const bob = open(pair.bob);
  pair.pause();
  deletePicture(pair.alice, alice);
  type(bob, 2, 0, 'B');
  pair.resume();
  await expectSame(peers, [alice, bob], 'Alpha\n\nBBravo', ALL);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await expectSame(peers, [alice, bob], 'Alpha\n\uFFFC\nBBravo', ALL);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await expectSame(peers, [alice, bob], 'Alpha\n\nBBravo', ALL);
});

test('a participant who joins after picture deletion receives undo and redo', async () => {
  const pair = await harness.pair(source());
  const alice = open(pair.alice);
  const bob = open(pair.bob);
  deletePicture(pair.alice, alice);
  await expectSame([pair.alice, pair.bob], [alice, bob], 'Alpha\n\nBravo', ALL);
  const carolPeer = await harness.join(pair.alice, 'carol');
  const peers = [pair.alice, pair.bob, carolPeer];
  const editors = [alice, bob, open(carolPeer)];
  await expectSame(peers, editors, 'Alpha\n\nBravo', ALL);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await expectSame(peers, editors, 'Alpha\n\uFFFC\nBravo', ALL);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await expectSame(peers, editors, 'Alpha\n\nBravo', ALL);
});

test('a shared header clone keeps a missing image through late join, undo and redo', async () => {
  const bytes = zipDocument(
    '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr></w:pPr>' +
      '<w:r><w:t>One</w:t></w:r></w:p><w:p><w:r><w:t>Two</w:t></w:r></w:p><w:sectPr/>',
    {
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/header" Target="header1.xml"/></Relationships>`,
      overrides: `<Override PartName="${HEADER}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>`,
      extraXml: {
        'word/header1.xml': `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:hdr>`,
        'word/_rels/header1.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/image" Target="NULL"/></Relationships>`,
      },
    }
  );
  const pair = await harness.pair(bytes);
  const alice = open(pair.alice);
  const bob = open(pair.bob);
  expect(
    alice.exec({ type: 'unlinkHeaderFooterFromPrevious', position: 'header', sectionIndex: 1 }).ok
  ).toBe(true);
  pair.alice.room.session.flushPendingJournals();
  const copy = [...packageOf(alice).parts.keys()].find((name) =>
    /header(?!1\.)\d+\.xml$/.test(name)
  )!;
  expect(copy).toBeDefined();
  expect(targets(packageOf(bob), copy)).toEqual(['NULL']);
  const carol = await harness.join(pair.alice, 'carol');
  const peers = [pair.alice, pair.bob, carol];
  const editors = [alice, bob, open(carol)];
  const all = targets(packageOf(alice), MAIN);
  await expectSame(peers, editors, 'One\nTwo', all);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await expectSame(peers, editors, 'One\nTwo', ['header1.xml']);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await expectSame(peers, editors, 'One\nTwo', all);
  for (const editor of editors) expect(targets(packageOf(editor), copy)).toEqual(['NULL']);
});

test('a broken shared header stays intact if removing it would make undo invalid', async () => {
  const pair = await harness.pair(source());
  const alice = open(pair.alice);
  const bob = open(pair.bob);
  const removal = alice.exec({ type: 'removeHeaderFooter', position: 'header', sectionIndex: 0 });
  expect(removal.ok).toBe(false);
  if (!removal.ok) expect(removal.reason).toContain('missing-relationship-target');
  const carol = await harness.join(pair.alice, 'carol');
  const peers = [pair.alice, pair.bob, carol];
  const editors = [alice, bob, open(carol)];
  await expectSame(peers, editors, 'Alpha\n\uFFFC\nBravo', ALL);
  type(alice, 0, 0, 'X');
  await expectSame(peers, editors, 'XAlpha\n\uFFFC\nBravo', ALL);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await expectSame(peers, editors, 'Alpha\n\uFFFC\nBravo', ALL);
});

test('a replacement that makes shared undo invalid preserves the document and history', async () => {
  const pair = await harness.pair(source());
  const alice = open(pair.alice);
  const bob = open(pair.bob);
  type(alice, 0, 0, 'X');
  const complete = zipDocument('<w:p><w:r><w:t>Complete file</w:t></w:r></w:p><w:sectPr/>');
  expect(alice.exec({ type: 'replaceDocument', docx: complete })).toMatchObject({
    ok: false,
    code: 'unsupported',
    replaceDocument: { code: 'editUnsupported', reason: 'unsupportedDifference' },
  });
  const carol = await harness.join(pair.alice, 'carol');
  const peers = [pair.alice, pair.bob, carol];
  const editors = [alice, bob, open(carol)];
  await expectSame(peers, editors, 'XAlpha\n\uFFFC\nBravo', ALL);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await expectSame(peers, editors, 'Alpha\n\uFFFC\nBravo', ALL);
});

function twoDamagedHeaders() {
  const header = (label: string) =>
    `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>${label}</w:t></w:r></w:p></w:hdr>`;
  const missing = `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/image" Target="NULL"/></Relationships>`;
  return zipDocument(
    '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId7"/></w:sectPr></w:pPr>' +
      '<w:r><w:t>One</w:t></w:r></w:p><w:p><w:r><w:t>Two</w:t></w:r></w:p>' +
      '<w:sectPr><w:headerReference w:type="default" r:id="rId8"/></w:sectPr>',
    {
      documentRels:
        `<Relationships xmlns="${REL}"><Relationship Id="rId7" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rId8" Type="${R}/header" Target="header2.xml"/></Relationships>`,
      overrides: [1, 2]
        .map(
          (n) =>
            `<Override PartName="/word/header${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>`
        )
        .join(''),
      extraXml: {
        'word/header1.xml': header('First'),
        'word/header2.xml': header('Second'),
        'word/_rels/header1.xml.rels': missing,
        'word/_rels/header2.xml.rels': missing,
      },
    }
  );
}

test('concurrent deletions cannot use another damaged header as evidence for undo', async () => {
  const pair = await harness.pair(twoDamagedHeaders());
  const alice = open(pair.alice);
  const bob = open(pair.bob);
  type(alice, 0, 0, 'X');
  pair.alice.room.session.flushPendingJournals();
  pair.pause();
  for (const [sectionIndex, editor] of [alice, bob].entries()) {
    const result = editor.exec({ type: 'removeHeaderFooter', position: 'header', sectionIndex });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('missing-relationship-target');
  }
  pair.resume();
  const carol = await harness.join(pair.alice, 'carol');
  const peers = [pair.alice, pair.bob, carol];
  const editors = [alice, bob, open(carol)];
  const headers = ['header1.xml', 'header2.xml'];
  await expectSame(peers, editors, 'XOne\nTwo', headers);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await expectSame(peers, editors, 'One\nTwo', headers);
  for (const editor of editors)
    expect(targets(packageOf(editor), '/word/header2.xml')).toEqual(['NULL']);
});

test('removing the section break cannot discard the only reference to a damaged header', async () => {
  const pair = await harness.pair(twoDamagedHeaders());
  const alice = open(pair.alice);
  const bob = open(pair.bob);
  type(alice, 1, 0, 'X');
  pair.alice.room.session.flushPendingJournals();
  const end = { paragraphId: alice.surface!.session.paragraphIds()[0]!, offset: 3 };
  alice.surface!.setSelection({ anchor: end, head: end });
  const removal = alice.exec({ type: 'removeSectionBreak' });
  expect(removal.ok).toBe(false);
  if (!removal.ok) expect(removal.reason).toBe('package-invariant');
  const carol = await harness.join(pair.alice, 'carol');
  const peers = [pair.alice, pair.bob, carol];
  const editors = [alice, bob, open(carol)];
  const headers = ['header1.xml', 'header2.xml'];
  await expectSame(peers, editors, 'One\nXTwo', headers);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await expectSame(peers, editors, 'One\nTwo', headers);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await expectSame(peers, editors, 'One\nXTwo', headers);
});
