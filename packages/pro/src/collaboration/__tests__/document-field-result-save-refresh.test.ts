/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A save in a collaboration session refreshes stale PAGEREF and REF results (ECMA-376 Part 1,
// §17.16.5.45 PAGEREF, §17.16.5.51 REF) through shared state. The saved file, every open peer,
// and a peer that joins later then agree on the result the pages show.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('field-result-save-refresh', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const field = (instr: string, result: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  `<w:r><w:instrText xml:space="preserve">${instr}</w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  `<w:r><w:t>${result}</w:t></w:r>` +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

// The cached results are fresh on open (target on page 1, bookmark text "Target"), so the
// fields go live; a page break before the target then makes the PAGEREF cache stale.
function fixture(): Uint8Array {
  return zipDocument(
    `<w:p><w:r><w:t>See page </w:t></w:r>${field(' PAGEREF target \\h ', '1')}</w:p>` +
      `<w:p><w:r><w:t>Name: </w:t></w:r>${field(' REF target \\h ', 'Target')}</w:p>` +
      '<w:p><w:bookmarkStart w:id="1" w:name="target"/><w:r><w:t>Target</w:t></w:r>' +
      '<w:bookmarkEnd w:id="1"/></w:p>' +
      '<w:sectPr/>'
  );
}

function mount(options: Parameters<typeof createDocxEditor>[0]) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return editor;
}

// One mounted editor per test. Editors in one process share layout caches, which two
// browser tabs do not; the other participants write through their stores, as a tab's
// editor does.
async function room() {
  const peers = await harness.pair(fixture());
  peers.alice.detach();
  const alice = mount({
    document: peers.alice.room.document,
    modules: [collaborationModule({ session: peers.alice.room.session })],
  });
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = harness.packageOf(peers.bob);
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  };
  // The session's attach is an outside change, so its layout pass runs in the scheduler's own
  // task. A browser runs that task before a peer's edit arrives; run it here too, so the fields
  // calibrate against the fresh caches they opened with.
  alice.surface!.layout();
  return { peers, alice, converge };
}

/** Bob moves the target to page 2 and renames it, so both field caches go stale. */
function moveAndRenameTarget(bob: Peer) {
  const target = harness.paragraphIdAt(bob, 2);
  harness.apply(bob, [{ op: 'insertText', paragraphId: target, offset: 3, text: 's' }]);
  harness.apply(bob, [{ op: 'insertPageBreak', paragraphId: target, offset: 0 }]);
}

/** The PAGEREF numbers the editor paints. */
function paintedPageRefs(editor: Editor): string[] {
  return editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
    .flatMap((line) => line.spans)
    .filter((span) => span.fieldAtom?.pageRef)
    .map((span) => span.text);
}

/** The cached result text of each complex field in a document part, in document order. */
function results(xml: string): string[] {
  const pattern =
    /w:fldCharType="separate"\/><\/w:r><w:r>(?:<w:rPr>.*?<\/w:rPr>)?<w:t[^>]*>([^<]*)</g;
  return [...xml.matchAll(pattern)].map((match) => match[1]!);
}

const savedResults = (bytes: Uint8Array) =>
  results(strFromU8(unzipSync(bytes)['word/document.xml']!));

test('a save refreshes stale field results for every peer and the saved file', async () => {
  const { peers, alice, converge } = await room();
  moveAndRenameTarget(peers.bob);
  converge();
  expect(alice.surface!.layout().pages).toHaveLength(2);
  expect(paintedPageRefs(alice)).toEqual(['2']);

  const saved = new Uint8Array(await alice.save());
  expect(savedResults(saved)).toEqual(['2', 'Tarsget']);
  converge();
  // A peer that joins after the save opens the refreshed results.
  const carol = await harness.join(peers.bob, 'carol');
  expect(packageFingerprint(harness.packageOf(carol))).toBe(
    packageFingerprint(alice.surface!.session.currentPackage())
  );
  expect(savedResults(new Uint8Array(await alice.save()))).toEqual(['2', 'Tarsget']);
});

test('a concurrent equal refresh from another peer merges into one result', async () => {
  const { peers, alice, converge } = await room();
  moveAndRenameTarget(peers.bob);
  converge();
  const fieldParagraph = harness.paragraphIdAt(peers.bob, 0);
  const fieldNodeId = alice.surface!.session.part().root.id.replace(/#.*$/, '#0.0.0.1.0');
  peers.pause();
  // Bob's editor saves at the same time and writes the same refreshed number.
  harness.apply(peers.bob, [
    {
      op: 'refreshFieldResults',
      updates: [{ paragraphId: fieldParagraph, fieldNodeId, text: '2' }],
    },
  ]);
  const saved = new Uint8Array(await alice.save());
  // Bob's earlier edits leave their layout pass to the scheduler's own task (#2393). A browser
  // runs that task before Bob's concurrent refresh arrives; run it here too, so the field
  // keeps the calibration it opened with.
  alice.surface!.layout();
  peers.resume();
  converge();
  expect(savedResults(saved)).toEqual(['2', 'Tarsget']);
  // Both refreshes wrote '2', so the merged cache holds it twice. The pages paint the computed
  // number, and the next save writes it once.
  expect(paintedPageRefs(alice)).toEqual(['2']);
  const again = strFromU8(unzipSync(new Uint8Array(await alice.save()))['word/document.xml']!);
  expect(results(again)).toEqual(['2', 'Tarsget']);
  expect(again).not.toContain('<w:t>2</w:t><w:t>2</w:t>');
  expect(again.match(/<w:t>2<\/w:t>/g)).toHaveLength(1);
});

test('undo after a save reverses the last edit and keeps the refresh on every peer', async () => {
  const { peers, alice, converge } = await room();
  moveAndRenameTarget(peers.bob);
  converge();
  // Alice's last edit before the save: a word at the start of the REF paragraph.
  const nameParagraph = alice.surface!.session.paragraphIds()[1]!;
  alice.surface!.setSelection({
    anchor: { paragraphId: nameParagraph, offset: 0 },
    head: { paragraphId: nameParagraph, offset: 0 },
  });
  alice.surface!.type('My ');
  const fresh = new Uint8Array(await alice.save());
  expect(savedResults(fresh)).toEqual(['2', 'Tarsget']);
  converge();
  const bobResults = () =>
    results(serializeOoxmlPart(harness.packageOf(peers.bob).parts.get('/word/document.xml')!));
  expect(bobResults()).toEqual(['2', 'Tarsget']);

  // The refresh is no undo step (#2500): the undo takes back the typing, on every peer, and
  // the refreshed results stay.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(alice.surface!.session.bodyText()).not.toContain('My ');
  expect(bobResults()).toEqual(['2', 'Tarsget']);

  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(alice.surface!.session.bodyText()).toContain('My Name');
  expect(bobResults()).toEqual(['2', 'Tarsget']);
});

test('a save during remote typing in the field paragraph converges', async () => {
  const { peers, alice, converge } = await room();
  moveAndRenameTarget(peers.bob);
  converge();
  peers.pause();
  const fieldParagraph = harness.paragraphIdAt(peers.bob, 0);
  harness.apply(peers.bob, [
    { op: 'insertText', paragraphId: fieldParagraph, offset: 0, text: 'Now ' },
  ]);
  const saved = new Uint8Array(await alice.save());
  peers.resume();
  converge();
  expect(savedResults(saved)).toEqual(['2', 'Tarsget']);
  const after = new Uint8Array(await alice.save());
  expect(savedResults(after)).toEqual(['2', 'Tarsget']);
  expect(strFromU8(unzipSync(after)['word/document.xml']!)).toContain('Now See page');
});

test('a save while another peer deletes the field paragraph converges', async () => {
  const { peers, alice, converge } = await room();
  moveAndRenameTarget(peers.bob);
  converge();
  peers.pause();
  const fieldParagraph = harness.paragraphIdAt(peers.bob, 0);
  harness.apply(peers.bob, [{ op: 'deleteBlock', blockId: fieldParagraph }]);
  const saved = new Uint8Array(await alice.save());
  peers.resume();
  converge();
  expect(savedResults(saved)).toEqual(['2', 'Tarsget']);
  // The deletion wins: the PAGEREF field is gone on every peer.
  expect(savedResults(new Uint8Array(await alice.save()))).toEqual(['Tarsget']);
});

test('a save refreshes a footnote REF result for every peer', async () => {
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const footnotes =
    `<w:footnotes xmlns:w="${W}">` +
    '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
    `<w:footnote w:id="1"><w:p><w:r><w:t xml:space="preserve">see </w:t></w:r>${field(' REF target \\h ', 'Target')}</w:p></w:footnote>` +
    '</w:footnotes>';
  const bytes = zipDocument(
    '<w:p><w:bookmarkStart w:id="1" w:name="target"/><w:r><w:t>Target</w:t></w:r>' +
      '<w:bookmarkEnd w:id="1"/></w:p>' +
      '<w:p><w:r><w:t>cites</w:t><w:footnoteReference w:id="1"/></w:r></w:p><w:sectPr/>',
    {
      overrides:
        '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>',
      documentRels: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdF" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
      extraXml: { 'word/footnotes.xml': footnotes },
    }
  );
  const peers = await harness.pair(bytes);
  peers.alice.detach();
  const alice = mount({
    document: peers.alice.room.document,
    modules: [collaborationModule({ session: peers.alice.room.session })],
  });
  // Run the attach's layout pass before the peer's edit, as `room()` explains.
  alice.surface!.layout();
  const target = harness.paragraphIdAt(peers.bob, 0);
  harness.apply(peers.bob, [{ op: 'insertText', paragraphId: target, offset: 0, text: 'The ' }]);
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  alice.surface!.layout();

  const saved = new Uint8Array(await alice.save());
  expect(strFromU8(unzipSync(saved)['word/footnotes.xml']!)).toContain('The Target');
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  // The note part change reached Bob's replica in the same commit.
  expect(packageFingerprint(harness.packageOf(peers.bob))).toBe(
    packageFingerprint(alice.surface!.session.currentPackage())
  );
});
