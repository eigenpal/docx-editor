/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Bold (`w:b`, §17.3.2.1) over a selection that reaches a generated table of contents
// (§17.16.5.68) skips the read-only rows. The toggle state reads the text the write changes,
// so a second press clears the bold. Both presses replicate: through a concurrent edit by the
// peer, undo and redo, and a cold reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('toc-toggle-mark-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const BODY =
  `<w:p>${run('Before')}</w:p>` +
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText>TOC \\o "1-1" \\h</w:instrText>' +
  `<w:fldChar w:fldCharType="separate"/></w:r>${run('Entry')}</w:p>` +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  `<w:p>${run('After')}</w:p>`;

const STYLES =
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
  '<w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>';
const heading = (text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run(text)}</w:p>`;
/** {@link BODY} with headings after it, so a refresh writes rows for them. */
const STYLED = zipDocument(BODY + heading('Introduction') + heading('Details'), {
  overrides:
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
  extraXml: { 'word/styles.xml': STYLES },
});

async function pairedEditors(source: Uint8Array = zipDocument(BODY)) {
  const peers = await harness.pair(source);
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  /** The converged main part, checked against the peer and a cold reopen. */
  const converged = (): string => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const cold = createDocxEditor({
      container: document.createElement('div'),
      document: alice.surface!.session.save(),
    });
    try {
      expect(saveReopenDigest(cold.surface!.session.currentPackage())).toEqual(
        saveReopenDigest(left)
      );
    } finally {
      cold.destroy();
    }
    return serializeOoxmlPart(bob.surface!.session.part());
  };
  return { alice, bob, converged, pause: peers.pause, resume: peers.resume };
}

const BOLD = { type: 'toggleMark', mark: 'bold' } as const;
const runOf = (xml: string, text: string) =>
  (xml.match(/<w:r\b[\s\S]*?<\/w:r>/g) ?? []).find((r) => r.includes(`>${text}<`)) ?? '';
const bold = (xml: string, text: string) => /<w:b\/>/.test(runOf(xml, text));

test('bold over a selection with a TOC turns on and off on both peers', async () => {
  const { alice, converged } = await pairedEditors();
  alice.surface!.selectAll();
  expect(alice.exec(BOLD)).toMatchObject({ ok: true, changed: true });
  let xml = converged();
  expect([bold(xml, 'Before'), bold(xml, 'Entry'), bold(xml, 'After')]).toEqual([
    true,
    false,
    true,
  ]);
  expect(alice.exec(BOLD)).toMatchObject({ ok: true, changed: true });
  xml = converged();
  expect([bold(xml, 'Before'), bold(xml, 'After')]).toEqual([false, false]);

  alice.surface!.undo();
  xml = converged();
  expect([bold(xml, 'Before'), bold(xml, 'After')]).toEqual([true, true]);
  alice.surface!.redo();
  xml = converged();
  expect([bold(xml, 'Before'), bold(xml, 'After')]).toEqual([false, false]);
});

test('a peer typing while the other toggles bold over the TOC converges', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  pause();
  alice.surface!.selectAll();
  expect(alice.exec(BOLD)).toMatchObject({ ok: true, changed: true });
  const ids = bob.surface!.session.paragraphIds();
  const last = ids[ids.length - 1]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: last, offset: 5 },
    head: { paragraphId: last, offset: 5 },
  });
  bob.surface!.insertPlainText('!');
  resume();
  const xml = converged();
  expect(xml).toContain('After');
  expect(bold(xml, 'Before')).toBe(true);
  expect(bold(xml, 'Entry')).toBe(false);
});

/** Whether the heading itself (its last run, after the row the refresh wrote) is bold. */
const headingBold = (xml: string) =>
  /<w:b\/>/.test(
    (xml.match(/<w:r\b[\s\S]*?<\/w:r>/g) ?? [])
      .filter((r) => r.includes('>Introduction<'))
      .at(-1) ?? ''
  );

test('after one peer refreshes the TOC, bold over it turns on and off on the other', async () => {
  // The refresh writes rows with an absolute position tab (`w:ptab`, §17.3.3.23) before a
  // PAGEREF field (§17.16.5.45). The tab takes no model offset.
  const { alice, bob, converged } = await pairedEditors(STYLED);
  expect(alice.exec({ type: 'refreshToc', mode: 'entire' })).toMatchObject({ ok: true });
  let xml = converged();
  expect(xml).toContain('<w:ptab ');
  bob.surface!.selectAll();
  expect(bob.exec(BOLD)).toMatchObject({ ok: true, changed: true });
  xml = converged();
  expect([bold(xml, 'Before'), headingBold(xml), bold(xml, 'After')]).toEqual([true, true, true]);
  // The row the refresh wrote for the heading stays as it was.
  expect(runOf(xml, 'Introduction')).not.toContain('<w:b/>');
  expect(bob.surface!.formatting().bold).toBe(true);
  expect(bob.exec(BOLD)).toMatchObject({ ok: true, changed: true });
  xml = converged();
  expect([bold(xml, 'Before'), headingBold(xml), bold(xml, 'After')]).toEqual([
    false,
    false,
    false,
  ]);
  bob.surface!.undo();
  xml = converged();
  expect(bold(xml, 'After')).toBe(true);
});
