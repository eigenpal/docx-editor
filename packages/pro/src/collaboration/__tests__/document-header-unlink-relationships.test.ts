/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// "Same as previous" turned off for a header (`unlinkHeaderFooterFromPrevious`) in a shared
// room. The section gets its own `w:headerReference` (ECMA-376 Part 1 §17.10.5,
// `CT_HdrFtrRef`) to a copy of the inherited part, and the copy gets the source part's
// relationships in its own part Relationships part (ECMA-376 Part 2 §6.5.2.3). A picture and
// a link in the copied header then resolve on both replicas, after undo, and after a reopen.
import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('header-unlink-relationships-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  ),
  (char) => char.charCodeAt(0)
);
const PICTURE =
  '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  '<wp:extent cx="95250" cy="95250"/><wp:docPr id="1" name="Logo"/>' +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
  '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:nvPicPr><pic:cNvPr id="1" name="Logo"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rIdLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="95250" cy="95250"/></a:xfrm>' +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

/** Two sections; the second inherits header1.xml, which holds a picture and a link. */
function docx(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="png" ContentType="image/png"/>' +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/></Relationships>`
    ),
    'word/_rels/header1.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rIdLogo" Type="${R}/image" Target="media/logo.png"/>` +
        `<Relationship Id="rIdSite" Type="${R}/hyperlink" Target="https://example.com/" TargetMode="External"/>` +
        '</Relationships>'
    ),
    'word/media/logo.png': PNG,
    'word/header1.xml': strToU8(
      `<w:hdr xmlns:w="${W}" xmlns:r="${R}"><w:p>${PICTURE}` +
        '<w:hyperlink r:id="rIdSite"><w:r><w:t>Site</w:t></w:r></w:hyperlink></w:p></w:hdr>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
        '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr></w:pPr>' +
        '<w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>' +
        '<w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:body></w:document>'
    ),
  });
}

async function pair() {
  const peers = await harness.pair(docx());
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
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
  };
  return { alice, bob, sync };
}

/** Each header part in the saved file, with the relationship ids its `.rels` part holds. */
async function headerRelationships(editor: Editor): Promise<Record<string, string[]>> {
  const files = unzipSync(new Uint8Array(await editor.save()));
  return Object.fromEntries(
    Object.keys(files)
      .filter((name) => /^word\/header\d+\.xml$/.test(name))
      .sort()
      .map((name) => {
        const rels = files[name.replace(/^word\//, 'word/_rels/') + '.rels'];
        const ids = rels ? [...strFromU8(rels).matchAll(/Id="([^"]+)"/g)].map((m) => m[1]!) : [];
        return [name, ids.sort()];
      })
  );
}

const unlink = (editor: Editor) =>
  editor.exec({ type: 'unlinkHeaderFooterFromPrevious', position: 'header', sectionIndex: 1 });

describe('unlinking a header in a shared room', () => {
  test('the copy keeps the picture and link relationships on both replicas', async () => {
    const { alice, bob, sync } = await pair();
    expect(unlink(alice)).toMatchObject({ ok: true, changed: true });
    sync();
    for (const editor of [alice, bob]) {
      const headers = await headerRelationships(editor);
      expect(Object.keys(headers)).toHaveLength(2);
      for (const ids of Object.values(headers)) expect(ids).toEqual(['rIdLogo', 'rIdSite']);
    }
  });

  test('undo removes the copy on both replicas, and redo brings it back whole', async () => {
    const { alice, bob, sync } = await pair();
    expect(unlink(alice).ok).toBe(true);
    sync();
    alice.surface!.undo();
    sync();
    for (const editor of [alice, bob])
      expect(await headerRelationships(editor)).toEqual({
        'word/header1.xml': ['rIdLogo', 'rIdSite'],
      });
    alice.surface!.redo();
    sync();
    for (const editor of [alice, bob]) {
      const headers = await headerRelationships(editor);
      expect(Object.keys(headers)).toHaveLength(2);
      for (const ids of Object.values(headers)) expect(ids).toEqual(['rIdLogo', 'rIdSite']);
    }
  });

  test('a reopen of the saved file keeps the relationships of the copy', async () => {
    const { bob, alice, sync } = await pair();
    expect(unlink(alice).ok).toBe(true);
    sync();
    const container = document.createElement('div');
    document.body.append(container);
    const reopened = createDocxEditor({ container, document: new Uint8Array(await bob.save()) });
    editors.push(reopened);
    const headers = await headerRelationships(reopened);
    expect(Object.keys(headers)).toHaveLength(2);
    for (const ids of Object.values(headers)) expect(ids).toEqual(['rIdLogo', 'rIdSite']);
  });
});
