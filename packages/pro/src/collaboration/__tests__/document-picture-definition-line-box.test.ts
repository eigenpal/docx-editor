/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A lone w:numPicBullet (CT_NumPicBullet, ECMA-376 Part 1 §17.9.20) that no w:lvlPicBulletId
// (CT_DecimalNumber, §17.9.9) names reserves a box on the first body line. Both editors must
// place that line alike, and the box must never become document content.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { paragraphFragmentsOf } from '../../../../core/src/layout/semantic-records.ts';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, R, REL, W } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('picture-definition-line-box-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const OFFICE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const edges = ['top', 'left', 'bottom', 'right']
  .map((side) => `<w10:border${side} type="single" width="6"/>`)
  .join('');
// A 10.5pt square with 0.75pt edges reserves a 13pt box.
const NUMBERING =
  `<w:numbering xmlns:w="${W}" xmlns:r="${R}" xmlns:v="urn:schemas-microsoft-com:vml" ` +
  'xmlns:o="urn:schemas-microsoft-com:office:office" ' +
  'xmlns:w10="urn:schemas-microsoft-com:office:word"><w:numPicBullet w:numPicBulletId="0">' +
  '<w:pict><v:shapetype id="_x0000_t75" coordsize="21600,21600" o:spt="75"/>' +
  '<v:shape id="_x0000_i1025" type="#_x0000_t75" style="width:10.5pt;height:10.5pt" o:bullet="t">' +
  `<v:imagedata r:id="rId1" o:title=""/>${edges}</v:shape></w:pict></w:numPicBullet></w:numbering>`;
const SOURCE =
  '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:r><w:t>Beta</w:t></w:r></w:p>' +
  '<w:sectPr><w:pgSz w:w="9000" w:h="6000"/>' +
  '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
const DOCUMENT = zipDocument(SOURCE, {
  overrides:
    `<Override PartName="/word/settings.xml" ContentType="${OFFICE}.settings+xml"/>` +
    `<Override PartName="/word/numbering.xml" ContentType="${OFFICE}.numbering+xml"/>` +
    '<Override PartName="/word/media/a.png" ContentType="image/png"/>',
  documentRels:
    `<Relationships xmlns="${REL}">` +
    `<Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/>` +
    `<Relationship Id="numbering" Type="${R}/numbering" Target="numbering.xml"/></Relationships>`,
  extraXml: {
    'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="15"/></w:compat></w:settings>`,
    'word/numbering.xml': NUMBERING,
    'word/_rels/numbering.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/image" Target="media/a.png"/></Relationships>`,
    'word/media/a.png': 'unused',
  },
});

test('both editors keep the box on the first line through concurrent edits, undo, and reopen', async () => {
  const peers = await harness.pair(DOCUMENT);
  const mount = (options: Omit<Parameters<typeof createDocxEditor>[0], 'container'>) => {
    const editor = createDocxEditor({ container: document.createElement('div'), ...options });
    editors.push(editor);
    return editor;
  };
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Editor, Editor];
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const lines = (editor: Editor) =>
    editor.surface!.layout().pages.flatMap((page) =>
      paragraphFragmentsOf(page).flatMap((fragment) =>
        fragment.lines.map((line) => ({
          text: line.spans.map((span) => span.text).join(''),
          x: line.spans[0]?.box.x,
          y: line.box.y,
          height: line.box.height,
          marker: fragment.marker !== undefined,
        }))
      )
    );
  const place = (editor: Editor, text: string, offset: number) => {
    const { session } = editor.surface!;
    const paragraphId = session
      .paragraphIds()
      .find((id) => paragraphTextOf(session.part(), id) === text)!;
    const point = { paragraphId, offset };
    editor.surface!.setSelection({ anchor: point, head: point });
  };
  const converge = (texts: readonly string[]) => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const laid = lines(alice);
    expect(lines(bob)).toEqual(laid);
    expect(laid.map((line) => line.text)).toEqual([...texts]);
    expect(laid.some((line) => line.marker)).toBe(false);
    for (const line of laid.slice(1)) expect(laid[0]!.x! - line.x!).toBeCloseTo(13, 5);
    return laid;
  };
  converge(['Alpha', 'Beta']);

  // Alice splits the first paragraph while Bob types in it and stays offline.
  peers.pause();
  place(alice, 'Alpha', 2);
  place(bob, 'Alpha', 5);
  alice.surface!.splitParagraph();
  bob.surface!.type('s');
  sync();
  peers.resume();
  converge(['Al', 'phas', 'Beta']);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge(['Alphas', 'Beta']);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  const laid = converge(['Al', 'phas', 'Beta']);

  const reopened = mount({ document: new Uint8Array(await bob.save()) });
  expect(lines(reopened)).toEqual(laid);
});
