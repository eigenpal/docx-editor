/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Removing a section break between two editors in one room removes the footer part that only
// the removed section referenced, on both replicas, and keeps the header another section uses.
// The footer's picture, chart (with the chart's workbook), and embedded object that nothing else
// uses go with it; a picture both footers show stays. Replacing the body's blocks, which removes
// the section marks too, removes the parts they referenced in the same way.
//
// The references are `w:headerReference` (ECMA-376 §17.10.5) and `w:footerReference`
// (§17.10.2), `CT_HdrFtrRef`, in the `w:sectPr` (§17.6.18) that the removal deletes. The part
// removal rides in the same package unit as the join, so undo, redo, a concurrent edit, and a
// participant who joins afterwards all see the same package.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('section-break-furniture-parts-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const PAGE = '<w:pgSz w:w="12240" w:h="15840"/>';
const story = (root: string, text: string) =>
  `<w:${root} xmlns:w="${W}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${root}>`;

/** Section one: the shared header and its own footer. Section two: the header and a footer. */
function document3(): Uint8Array {
  const first =
    '<w:sectPr><w:headerReference w:type="default" r:id="rHead"/>' +
    `<w:footerReference w:type="default" r:id="rFootOne"/>${PAGE}</w:sectPr>`;
  return zipDocument(
    `<w:p><w:pPr>${first}</w:pPr><w:r><w:t>One</w:t></w:r></w:p>` +
      '<w:p><w:r><w:t>Two</w:t></w:r></w:p>' +
      '<w:sectPr><w:headerReference w:type="default" r:id="rHead"/>' +
      `<w:footerReference w:type="default" r:id="rFootTwo"/>${PAGE}</w:sectPr>`,
    {
      overrides:
        `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/>` +
        `<Override PartName="/word/footer2.xml" ContentType="${WML}.footer+xml"/>` +
        '<Override PartName="/word/media/image1.png" ContentType="image/png"/>' +
        '<Override PartName="/word/media/image2.png" ContentType="image/png"/>' +
        `<Override PartName="/word/charts/chart1.xml" ContentType="${CHART}"/>` +
        '<Override PartName="/word/embeddings/book1.xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>' +
        '<Override PartName="/word/embeddings/oleObject1.bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>',
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rHead" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rFootOne" Type="${R}/footer" Target="footer1.xml"/>` +
        `<Relationship Id="rFootTwo" Type="${R}/footer" Target="footer2.xml"/></Relationships>`,
      extraXml: {
        'word/header1.xml': story('hdr', 'Shared header'),
        'word/footer1.xml': story('ftr', 'First footer'),
        'word/footer2.xml': story('ftr', 'Second footer'),
        // The removed footer's own relationships go with it on both replicas, and so does the
        // picture only it reaches. The picture the second footer also reaches stays.
        'word/_rels/footer1.xml.rels':
          `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rImg" Type="${R}/image" Target="media/image1.png"/>` +
          `<Relationship Id="rShared" Type="${R}/image" Target="media/image2.png"/>` +
          `<Relationship Id="rChart" Type="${R}/chart" Target="charts/chart1.xml"/>` +
          `<Relationship Id="rOle" Type="${R}/oleObject" Target="embeddings/oleObject1.bin"/>` +
          '</Relationships>',
        'word/charts/chart1.xml': `<c:chartSpace xmlns:c="${C}"><c:chart/></c:chartSpace>`,
        'word/charts/_rels/chart1.xml.rels':
          `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rBook" Type="${R}/package" Target="../embeddings/book1.xlsx"/>` +
          '</Relationships>',
        'word/embeddings/book1.xlsx': 'XLSX',
        'word/embeddings/oleObject1.bin': 'OLE',
        'word/_rels/footer2.xml.rels':
          `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rShared" Type="${R}/image" Target="media/image2.png"/></Relationships>`,
        'word/media/image1.png': 'PNG',
        'word/media/image2.png': 'PNG',
      },
    }
  );
}

const furniture = (pkg: OoxmlPackage) =>
  [...pkg.parts.keys()].filter((name) => /\/(header|footer)\d+\.xml$/i.test(name)).sort();
const media = (pkg: OoxmlPackage) =>
  [...new Set([...pkg.parts.keys(), ...pkg.partBytes.keys()])]
    .filter((name) => /\/(media|charts|embeddings)\/[^_]/i.test(name))
    .sort();
const footerOneRelationships = (pkg: OoxmlPackage) => pkg.relationships.get('/word/footer1.xml');
const ALL = ['/word/footer1.xml', '/word/footer2.xml', '/word/header1.xml'];
const REMOVED = ['/word/footer2.xml', '/word/header1.xml'];
const ALL_MEDIA = [
  '/word/charts/chart1.xml',
  '/word/embeddings/book1.xlsx',
  '/word/embeddings/oleObject1.bin',
  '/word/media/image1.png',
  '/word/media/image2.png',
];
const KEPT_MEDIA = ['/word/media/image2.png'];

async function pair() {
  const peers = await harness.pair(document3());
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const converged = (): string[] => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(bob.surface!.session.bodyText()).toBe(alice.surface!.session.bodyText());
    expect(furniture(right)).toEqual(furniture(left));
    expect(media(right)).toEqual(media(left));
    return furniture(left);
  };
  return { peers, alice, bob, converged, pause: peers.pause, resume: peers.resume };
}

function caretAtEnd(editor: Editor, index: number): void {
  expect(editor.surface!.setActiveScope({ kind: 'body' })).toBe(true);
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[index]!;
  const offset = surface.session.bodyText().split('\n')[index]!.length;
  surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

test('a removed break removes its footer on both replicas through typing, undo, and redo', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  expect(converged()).toEqual(ALL);

  pause();
  caretAtEnd(alice, 0);
  expect(alice.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
  caretAtEnd(bob, 1);
  bob.surface!.type(' more');
  resume();
  expect(converged()).toEqual(REMOVED);
  expect(media(bob.surface!.session.currentPackage())).toEqual(KEPT_MEDIA);
  expect(alice.surface!.session.bodyText()).toBe('OneTwo more');
  expect(footerOneRelationships(bob.surface!.session.currentPackage()) ?? []).toEqual([]);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged()).toEqual(ALL);
  expect(media(bob.surface!.session.currentPackage())).toEqual(ALL_MEDIA);
  expect(alice.surface!.session.bodyText()).toBe('One\nTwo more');
  expect(footerOneRelationships(bob.surface!.session.currentPackage())?.map((r) => r.id)).toEqual([
    'rImg',
    'rShared',
    'rChart',
    'rOle',
  ]);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(converged()).toEqual(REMOVED);
  expect(media(bob.surface!.session.currentPackage())).toEqual(KEPT_MEDIA);
});

test('a peer that edits the removed footer at the same time converges', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  pause();
  caretAtEnd(alice, 0);
  expect(alice.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
  expect(bob.surface!.setActiveScope({ kind: 'headerFooter', rId: 'rFootOne' })).toBe(true);
  bob.surface!.type('Edited ');
  resume();
  // The removal wins: the footer has no reference left on either replica.
  expect(converged()).toEqual(REMOVED);
});

test('a participant who joins after the removal opens the same package', async () => {
  const { peers, alice, converged } = await pair();
  caretAtEnd(alice, 0);
  expect(alice.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
  expect(converged()).toEqual(REMOVED);
  peers.alice.room.session.flushPendingJournals();
  const carol = await harness.join(peers.alice, 'Carol');
  expect(furniture(harness.packageOf(carol))).toEqual(REMOVED);
  expect(media(harness.packageOf(carol))).toEqual(KEPT_MEDIA);
  expect(packageFingerprint(harness.packageOf(carol))).toBe(
    packageFingerprint(alice.surface!.session.currentPackage())
  );
});

test('replacing the body blocks removes the parts of the section marks it removed', async () => {
  const peers = await harness.pair(document3());
  const body = (pkg: OoxmlPackage) => {
    const root = pkg.parts.get(pkg.mainDocumentPart)!.root;
    return root.children.find((child) => child.kind !== 'textValue' && child.localName === 'body')!;
  };
  const storyRootId = body(harness.packageOf(peers.alice)).id;
  harness.apply(peers.alice, [{ op: 'replaceStoryBlocks', storyRootId, paragraphs: ['New'] }]);
  peers.alice.room.session.flushPendingJournals();
  for (const peer of [peers.alice, peers.bob]) {
    expect(furniture(harness.packageOf(peer))).toEqual(REMOVED);
    expect(media(harness.packageOf(peer))).toEqual(KEPT_MEDIA);
  }
  harness.expectConverged(peers.alice, peers.bob);
  expect(peers.alice.room.session.undo()).toBe(true);
  peers.alice.room.session.flushPendingJournals();
  for (const peer of [peers.alice, peers.bob]) {
    expect(furniture(harness.packageOf(peer))).toEqual(ALL);
    expect(media(harness.packageOf(peer))).toEqual(ALL_MEDIA);
  }
});

test('replacing the body blocks also removes the footnote whose reference it removed', async () => {
  const notes =
    `<w:footnotes xmlns:w="${W}">` +
    '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
    '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
    '<w:footnote w:id="1"><w:p><w:r><w:t>Note text</w:t></w:r></w:p></w:footnote></w:footnotes>';
  const peers = await harness.pair(
    zipDocument('<w:p><w:r><w:t>Text</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>', {
      overrides: `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/>`,
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rNotes" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
      extraXml: { 'word/footnotes.xml': notes },
    })
  );
  const noteIds = (pkg: OoxmlPackage) =>
    pkg.parts
      .get('/word/footnotes.xml')!
      .root.children.flatMap((child) =>
        child.kind !== 'textValue' && child.localName === 'footnote'
          ? [child.attributes.find((attribute) => attribute.localName === 'id')!.value]
          : []
      );
  expect(noteIds(harness.packageOf(peers.alice))).toEqual(['-1', '0', '1']);
  const root = harness.packageOf(peers.alice).parts.get('/word/document.xml')!.root;
  const body = root.children.find(
    (child) => child.kind !== 'textValue' && child.localName === 'body'
  )!;
  harness.apply(peers.alice, [
    { op: 'replaceStoryBlocks', storyRootId: body.id, paragraphs: ['New'] },
  ]);
  peers.alice.room.session.flushPendingJournals();
  harness.expectConverged(peers.alice, peers.bob);
  expect(noteIds(harness.packageOf(peers.bob))).toEqual(['-1', '0']);
});
