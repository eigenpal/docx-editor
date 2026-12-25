/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Range deletion of covered content and the caret after a picture insert, in two editors
// (issues 2301, 2302, 2303). A covered TOC goes with `removeToc`; an anchored drawing
// (`wp:anchor`, ECMA-376 Part 1, 20.4.2.3) at a paragraph end goes with its paragraph.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { detectBodyTocs } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('range-delete-covered-content', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const opened: { editor: Editor; container: HTMLElement }[] = [];

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inner}</w:p>`;
const BEGIN =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-1" \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
const END = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const TOC = `<w:sdt><w:sdtPr><w:id w:val="7"/><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${para(BEGIN + run('Alpha 1'), 'TOC1')}${para(run('Beta 1'), 'TOC1')}${para(END)}</w:sdtContent></w:sdt>`;
const ANCHORED_SHAPE =
  '<w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
  '<mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
  'relativeHeight="2" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="column"><wp:posOffset>3600000</wp:posOffset></wp:positionH>' +
  '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
  '<wp:extent cx="635000" cy="254000"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>' +
  '<wp:docPr id="31" name="Callout"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
  '<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="254000"/></a:xfrm>' +
  '<a:prstGeom prst="rect"/></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing>' +
  '</mc:Choice><mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent></w:r>';
const cell = (inner: string, merge = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${merge}</w:tcPr>${para(inner)}</w:tc>`;
const MERGED_TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${cell(run('Span'), '<w:vMerge w:val="restart"/>')}${cell(run('Q1'))}</w:tr>` +
  `<w:tr>${cell('', '<w:vMerge/>')}${cell(run('Q2'))}</w:tr></w:tbl>`;

const png = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (char) => char.charCodeAt(0)
);
const image = {
  type: 'insertImage' as const,
  data: png,
  mime: 'image/png' as const,
  widthPoints: 12,
  heightPoints: 12,
};

afterEach(() => {
  for (const { editor, container } of opened.splice(0)) {
    editor.destroy();
    container.remove();
  }
  harness.cleanup();
});

function open(peer: Peer): Editor {
  peer.detach();
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    imageDecodePort: {
      decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }),
    },
    modules: [collaborationModule({ session: peer.room.session })],
  });
  opened.push({ editor, container });
  return editor;
}

function caret(editor: Editor, paragraph: number, offset: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

function converged(alice: Editor, bob: Editor, peers: { alice: Peer; bob: Peer }) {
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  const left = alice.surface!.session.currentPackage();
  const right = bob.surface!.session.currentPackage();
  expect(packageFingerprint(left)).toBe(packageFingerprint(right));
  expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
}

const xmlOf = (editor: Editor) =>
  JSON.stringify(editor.surface!.session.part().root).includes('"anchor"');

test('one deletion clears the numbered paragraph after a bookmark in both editors', async () => {
  const peers = await harness.pair(
    zipDocument(
      para('<w:bookmarkStart w:id="1" w:name="intro"/>' + run('Title')) +
        '<w:bookmarkEnd w:id="1"/>' +
        para('<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>' + run('Item')) +
        para('<w:r><w:br w:type="page"/></w:r>' + run('More')) +
        '<w:p/><w:sectPr/>'
    )
  );
  const alice = open(peers.alice);
  const bob = open(peers.bob);
  const cleared = () => {
    converged(alice, bob, peers);
    for (const editor of [alice, bob]) {
      expect(editor.surface!.session.paragraphIds()).toHaveLength(1);
      expect(editor.surface!.session.bodyText()).toBe('');
      expect(JSON.stringify(editor.surface!.session.part().root)).not.toContain('"numPr"');
    }
  };
  const original = bob.surface!.session.bodyText();
  peers.pause();
  alice.surface!.selectAll();
  alice.surface!.deleteBackward();
  peers.resume();
  cleared();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged(alice, bob, peers);
  expect(bob.surface!.session.bodyText()).toBe(original);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  cleared();
});

test('Select All then Delete removes a TOC, a merged table, and an anchored shape in both editors', async () => {
  const peers = await harness.pair(
    zipDocument(
      para(run('Intro')) +
        TOC +
        MERGED_TABLE +
        para(run('Callout.') + ANCHORED_SHAPE) +
        para(run('End')) +
        '<w:sectPr/>'
    )
  );
  const alice = open(peers.alice);
  const bob = open(peers.bob);

  // Bob types at the start while Alice deletes everything.
  peers.pause();
  alice.surface!.selectAll();
  expect(alice.surface!.deleteSelection()).toBe(true);
  expect(alice.surface!.state().lastRejection).toBeNull();
  caret(bob, 0, 0);
  expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
  peers.resume();
  converged(alice, bob, peers);
  for (const editor of [alice, bob]) {
    expect(detectBodyTocs(editor.surface!.session.part())).toHaveLength(0);
    expect(xmlOf(editor)).toBe(false);
    expect(editor.surface!.session.bodyText()).not.toContain('Callout');
  }

  // Undo and redo replicate.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged(alice, bob, peers);
  expect(detectBodyTocs(bob.surface!.session.part())).toHaveLength(1);
  expect(xmlOf(bob)).toBe(true);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged(alice, bob, peers);
  expect(detectBodyTocs(bob.surface!.session.part())).toHaveLength(0);

  // Save and reopen keep the result; a late joiner sees the same document.
  const container = document.createElement('div');
  document.body.append(container);
  const reopened = createDocxEditor({ container, document: await alice.save() });
  opened.push({ editor: reopened, container });
  expect(reopened.surface!.session.bodyText()).toBe(alice.surface!.session.bodyText());
  bob.destroy();
  harness.leave(peers.bob);
  const joined = open(await harness.join(peers.alice, 'joined'));
  expect(packageFingerprint(joined.surface!.session.currentPackage())).toBe(
    packageFingerprint(alice.surface!.session.currentPackage())
  );
});

test('text typed after an inserted picture follows it in both editors', async () => {
  const peers = await harness.pair(zipDocument(para(run('Alpha')) + '<w:sectPr/>'));
  const alice = open(peers.alice);
  const bob = open(peers.bob);
  caret(alice, 0, 5);
  expect((await alice.executeImageCommand(image)).ok).toBe(true);
  expect(alice.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
  converged(alice, bob, peers);
  expect(bob.surface!.session.bodyText()).toBe('Alpha￼x');

  // A concurrent edit before the picture keeps the order.
  peers.pause();
  caret(bob, 0, 0);
  expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
  expect(alice.exec({ type: 'insertText', text: 'y' }).ok).toBe(true);
  peers.resume();
  converged(alice, bob, peers);
  expect(alice.surface!.session.bodyText()).toBe('BAlpha￼xy');
});
