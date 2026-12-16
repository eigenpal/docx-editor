/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Update field on the PAGE field (ECMA-376 Part 1, §17.16.5.44) of a shared footer part
// (§11.3.6; `w:ftr`, `CT_HdrFtr`, §17.10.3). Each page paints its own value, so the update
// writes nothing to the shared document. A peer that types in the footer, deletes the field,
// undoes, redoes, or reconnects converges with the peer that updated, and every page of both
// peers and of a cold reopen shows its own number.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('footer-page-field-update-room', { offlineEditing: true });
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
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const PAGE =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  '<w:r><w:rPr><w:sz w:val="30"/></w:rPr><w:t>1</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
/** "Page " (5 units), then the PAGE field atom. */
const FIELD_AT = 5;
const BREAK = '<w:r><w:br w:type="page"/></w:r>';

async function pair() {
  const body =
    ['One', 'Two', 'Three']
      .map((text, i) => `<w:p>${run(text)}${i < 2 ? BREAK : ''}</w:p>`)
      .join('') + '<w:sectPr><w:footerReference w:type="default" r:id="rFooter"/></w:sectPr>';
  const peers = await harness.pair(
    zipDocument(body, {
      overrides: `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/>`,
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rFooter" Type="${R}/footer" Target="footer1.xml"/></Relationships>`,
      extraXml: {
        'word/footer1.xml': `<w:ftr xmlns:w="${W}"><w:p>${run('Page ')}${PAGE}</w:p></w:ftr>`,
      },
    })
  );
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
  /** Both peers hold one package, and each page of both and of a cold reopen shows its number. */
  const converged = (): string[] => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const shown = footers(alice);
    expect(footers(bob)).toEqual(shown);
    const cold = createDocxEditor({
      container: document.createElement('div'),
      document: alice.surface!.session.save(),
    });
    try {
      expect(footers(cold)).toEqual(shown);
    } finally {
      cold.destroy();
    }
    return shown;
  };
  return { alice, bob, converged, pause: peers.pause, resume: peers.resume };
}

/** The footer text that each page of `editor` lays out. */
function footers(editor: Editor): string[] {
  return editor.surface!.layout().pages.map((page) =>
    (page.footer?.fragments ?? [])
      .flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
      .map((line) => {
        for (const span of line.spans) {
          if (/^[0-9]+$/.test(span.text)) expect(span.style.fontSizePt).toBe(9);
        }
        return line.spans.map((span) => span.text).join('');
      })
      .join('|')
  );
}

/** Open the footer on page `pageIndex` and put the caret at `offset`. */
function caretInFooter(editor: Editor, pageIndex: number, offset: number): string {
  const surface = editor.surface!;
  expect(surface.enterHeaderFooter({ rId: 'rFooter', pageIndex })).toBe(true);
  const paragraphId = surface.state().selection.head.paragraphId;
  surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
  return paragraphId;
}

test('an update of a footer PAGE field converges with typing, undo, redo, and reconnect', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  expect(converged()).toEqual(['Page 1', 'Page 2', 'Page 3']);

  pause();
  caretInFooter(alice, 2, FIELD_AT);
  expect(alice.snapshot().fieldUpdate?.atSelection).toBe(true);
  const aliceCanUndo = alice.snapshot().canUndo;
  expect(alice.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
  expect(alice.snapshot().canUndo).toBe(aliceCanUndo);
  caretInFooter(bob, 0, 0);
  bob.surface!.type('No. ');
  resume();
  const typed = converged();
  expect(typed).toEqual(['No. Page 1', 'No. Page 2', 'No. Page 3']);

  // Bob's typing moved Alice's caret with the field: she still sees and updates it.
  expect(alice.surface!.state().selection.head.offset).toBe(FIELD_AT + 4);
  expect(alice.snapshot().fieldUpdate?.atSelection).toBe(true);
  expect(alice.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
  expect(converged()).toEqual(typed);

  bob.surface!.undo();
  expect(converged()).toEqual(['Page 1', 'Page 2', 'Page 3']);
  bob.surface!.redo();
  expect(converged()).toEqual(typed);
});

test('a peer deletes the footer PAGE field at the caret of the peer that updates it', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  caretInFooter(alice, 1, FIELD_AT);
  expect(alice.snapshot().fieldUpdate?.atSelection).toBe(true);

  pause();
  const paragraphId = caretInFooter(bob, 0, FIELD_AT);
  bob.surface!.setSelection({
    anchor: { paragraphId, offset: FIELD_AT },
    head: { paragraphId, offset: FIELD_AT + 1 },
  });
  bob.surface!.deleteSelection();
  // Offline, Alice still holds the field and updates it.
  expect(alice.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
  resume();
  expect(converged()).toEqual(['Page ', 'Page ', 'Page ']);
  expect(alice.snapshot().fieldUpdate?.atSelection).toBe(false);
  expect(alice.exec({ type: 'updateFields' })).toMatchObject({ ok: false, code: 'notFound' });

  bob.surface!.undo();
  expect(converged()).toEqual(['Page 1', 'Page 2', 'Page 3']);
  caretInFooter(alice, 1, FIELD_AT);
  expect(alice.snapshot().fieldUpdate?.atSelection).toBe(true);
  expect(alice.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
  bob.surface!.redo();
  expect(converged()).toEqual(['Page ', 'Page ', 'Page ']);
});
