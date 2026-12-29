/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A justified line (`w:jc`, CT_Jc, ECMA-376 Part 1 §17.3.1.13) that shrinks its spaces to keep
// the empty text form field (FORMTEXT, §17.16.5.22) ending its paragraph stays derived layout:
// two peers converge through edits, history, reconnect, and save.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('terminal-form-field-shrink-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const EN = '\u2002';
const LABEL = 'aa aa aa aa aa ';
const run = (content: string) => `<w:r><w:rPr><w:sz w:val="22"/></w:rPr>${content}</w:r>`;
const text = (value: string) => run(`<w:t xml:space="preserve">${value}</w:t>`);
// Every 11 pt character, a space too, is 6 pt on the 114 pt measure. The label and the five
// placeholder spaces are 120 pt, and the five U+0020 spaces can give up 1.5 pt each.
const body = (result: string) =>
  '<w:p><w:pPr><w:jc w:val="both"/></w:pPr>' +
  text(LABEL) +
  run(
    '<w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Text1"/><w:enabled/>' +
      '<w:calcOnExit w:val="0"/><w:textInput/></w:ffData></w:fldChar>'
  ) +
  run('<w:instrText xml:space="preserve"> FORMTEXT </w:instrText>') +
  run('<w:fldChar w:fldCharType="separate"/>') +
  result +
  run('<w:fldChar w:fldCharType="end"/>') +
  '</w:p><w:sectPr><w:pgSz w:w="3480" w:h="10000"/>' +
  '<w:pgMar w:top="600" w:bottom="600" w:left="600" w:right="600"/></w:sectPr>';
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const SOURCE = {
  overrides:
    `<Override PartName="/word/styles.xml" ContentType="${CT}.styles+xml"/>` +
    `<Override PartName="/word/settings.xml" ContentType="${CT}.settings+xml"/>`,
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '<Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>' +
    '</Relationships>',
  extraXml: {
    'word/styles.xml': `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Noto Sans CJK JP"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    'word/settings.xml':
      `<w:settings xmlns:w="${W}">` +
      '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>',
  },
};
type Line = {
  spans: readonly {
    text: string;
    box: { x: number; width: number };
    style: { shaping?: { wordSpacingPt?: number } };
  }[];
};
function paragraphLines(editor: Editor): Line[] {
  return editor
    .surface!.layout()
    .pages.flatMap((page) =>
      page.fragments.flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
    );
}
/** Each line's text, and the total spacing its spaces give up. */
function lines(editor: Editor) {
  return paragraphLines(editor).map((line) => ({
    text: line.spans.map((span) => span.text).join(''),
    // A shrunk space overlaps the next span, or carries negative word spacing on a bidi line.
    shrink: line.spans.reduce((sum, span, index) => {
      const next = line.spans[index + 1];
      const overlap =
        next && next.box.x > span.box.x ? Math.max(0, span.box.x + span.box.width - next.box.x) : 0;
      return sum - overlap + (span.style.shaping?.wordSpacingPt ?? 0);
    }, 0),
  }));
}
function select(editor: Editor, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

for (const [name, result] of [
  ['one run', text(EN.repeat(5))],
  ['five runs', text(EN).repeat(5)],
] as const) {
  test(`space shrinking before a final empty form field in ${name} converges`, async () => {
    const peers = await harness.pair(zipDocument(body(result), SOURCE));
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
    const flush = () => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
    };
    const converged = () => {
      flush();
      const a = alice.surface!.session.currentPackage(),
        b = bob.surface!.session.currentPackage();
      expect(packageFingerprint(a)).toBe(packageFingerprint(b));
      expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
      expect(lines(alice)).toEqual(lines(bob));
    };
    const texts = () => lines(alice).map((line) => line.text);
    converged();
    // The whole field stays on the line: the spaces give up the 6 pt it overflows by.
    expect(texts()).toEqual([LABEL + EN.repeat(5)]);
    expect(lines(alice)[0]!.shrink).toBeCloseTo(-6, 6);
    const before = lines(alice);
    // A caret inside the field keeps its model offset for the other participant.
    select(alice, 17);
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'relay'
    );
    expect(peers.bob.room.session.remoteSelections()[0]!.head.offset).toBe(17);

    // Alice deletes one letter while Bob types two. The field then needs 12 pt and wraps whole.
    peers.pause();
    select(alice, 0, 1);
    expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
    select(bob, 5);
    expect(bob.exec({ type: 'insertText', text: 'bb' }).ok).toBe(true);
    flush();
    peers.resume();
    converged();
    expect(texts()).toEqual(['a aabb aa aa aa ', EN.repeat(5)]);
    // Without Bob's letters the line fits at its natural spacing.
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(texts()).toEqual(['a aa aa aa aa ' + EN.repeat(5)]);
    expect(lines(alice)[0]!.shrink).toBe(0);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(lines(alice)).toEqual(before);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converged();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(lines(alice)).toEqual(before);

    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: await alice.save(),
    });
    editors.push(reopened);
    expect(lines(reopened)).toEqual(before);

    // Alice removes the placeholder's last space while Bob edits the label.
    peers.pause();
    select(alice, 19, 20);
    expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
    select(bob, 5);
    expect(bob.exec({ type: 'insertText', text: 'b' }).ok).toBe(true);
    flush();
    peers.resume();
    converged();
    expect(texts()).toEqual(['aa aab aa aa aa ' + EN.repeat(4)]);
    expect(lines(alice)[0]!.shrink).toBeCloseTo(-6, 6);
  });
}
