/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// With `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, ECMA-376 Part 1 §17.15.3.3), one space
// (`w:t`, CT_Text, §17.3.3.31) after `w:tab` (CT_Empty, §17.3.3.32) or `w:br` (CT_Br, §17.3.3.1)
// takes the balanced width. The width is derived layout: both editors place the same text and
// carets through concurrent edits, history, and save, and the package keeps the authored space.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  readOoxmlPackage,
  serializeOoxmlPart,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { NO_THEME_FONTS } from '../../../../core/src/layout/run-style.ts';
import { caretAt } from '../../../../core/src/layout/semantic-interaction.ts';
import { layoutSemanticDocument } from '../../../../core/src/layout/semantic-layout.ts';
import { linesOf, type TextMeasurer } from '../../../../core/src/layout/semantic-records.ts';
import { buildStyleCascadeTable } from '../../../../core/src/layout/style-cascade.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, REL, R } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('balanced-space-after-tab-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

/** At 11 pt a letter is 6.6 pt and a natural space 3.3 pt. A balanced space is 5.5 pt. */
const measurer: TextMeasurer = {
  measure: (text, style) =>
    [...text].reduce((sum, char) => sum + (char === ' ' ? 0.3 : 0.6), 0) * style.fontSizePt +
    text.length * style.characterSpacingPt,
  lineMetrics: () => ({ height: 14, baseline: 11 }),
};
function layoutOf(pkg: OoxmlPackage) {
  return layoutSemanticDocument(pkg.parts.get(pkg.mainDocumentPart)!, 0, {
    measurer,
    compatibilityMode: 15,
    styleCascade: buildStyleCascadeTable(
      pkg.parts.get('/word/styles.xml')!.root,
      { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
      pkg.parts.get('/word/settings.xml')!.root
    ),
    geometry: { width: 420, height: 500, margin: { top: 10, bottom: 10, left: 10, right: 10 } },
  });
}
/** Where the caret stands at a model offset, from the left edge of its line. */
function caretX(pkg: OoxmlPackage, offset: number): number {
  const result = layoutOf(pkg);
  const line = linesOf(result)[0]!;
  return (
    caretAt(result, { paragraphId: line.range.paragraphId, offset }, measurer)!.x - line.contentX
  );
}
const spans = (pkg: OoxmlPackage) =>
  linesOf(layoutOf(pkg)).map((line) => line.spans.map(({ text, box }) => ({ text, box })));

test.each([
  ['a tab', '<w:tab/>', '\t', 216],
  ['a line break', '<w:br/>', '\n', 0],
])('two editors agree on one space after %s', async (_name, mark, character, origin) => {
  const source = `A01${character} B01`;
  const peers = await harness.pair(
    zipDocument(
      '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="4320"/></w:tabs></w:pPr>' +
        `<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>A01</w:t>${mark}` +
        '<w:t xml:space="preserve"> B01</w:t></w:r></w:p>',
      {
        documentRels: `<Relationships xmlns="${REL}"><Relationship Id="styles" Type="${R}/styles" Target="styles.xml"/><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
        extraXml: {
          'word/styles.xml': `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Test CJK"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
          'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat><w:balanceSingleByteDoubleByteWidth/><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`,
        },
      }
    )
  );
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
  const packageOf = (editor: Editor) => editor.surface!.session.currentPackage();
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const select = (editor: Editor, from: number, to = from) => {
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: from },
      head: { paragraphId, offset: to },
    });
  };
  /** Both peers hold `text`, and `B` stands at `x` for each of them. */
  const converged = (text: string, x: number) => {
    flush();
    const [a, b] = [packageOf(alice), packageOf(bob)];
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
    expect(spans(b)).toEqual(spans(a));
    expect(
      spans(a)
        .flat()
        .map((span) => span.text)
        .join('')
    ).toBe(text);
    for (const pkg of [a, b]) expect(caretX(pkg, text.indexOf('B'))).toBeCloseTo(x, 6);
    expect(serializeOoxmlPart(a.parts.get(a.mainDocumentPart)!)).not.toContain('w:spacing');
  };
  const remoteCaret = () => {
    select(alice, 5);
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'test'
    );
    const { nodeId, offset } = peers.bob.room.session.remoteSelections()[0]!.head;
    expect(offset).toBe(5);
    const caret = caretAt(layoutOf(packageOf(bob)), { paragraphId: nodeId, offset }, measurer);
    expect(caret).not.toBeNull();
    expect(caret).toEqual(
      caretAt(layoutOf(packageOf(alice)), alice.surface!.state().selection.head, measurer)
    );
  };
  const NATURAL = 3.3;
  const LETTER = 6.6;

  converged(source, origin + 5.5);
  remoteCaret();

  // Offline, Alice deletes the tab or break while Bob types at the end of the text.
  peers.pause();
  select(alice, 3, 4);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, source.length);
  expect(bob.exec({ type: 'insertText', text: '2' }).ok).toBe(true);
  flush();
  peers.resume();
  // The space now stands between Latin letters, so it keeps its own advance.
  converged('A01 B012', 3 * LETTER + NATURAL);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged(source + '2', origin + 5.5);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged('A01 B012', 3 * LETTER + NATURAL);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged(source, origin + 5.5);

  // Text typed between the mark and the space ends the leading position for both peers.
  peers.pause();
  select(alice, 4);
  expect(alice.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
  select(bob, 0);
  expect(bob.exec({ type: 'insertText', text: 'y' }).ok).toBe(true);
  flush();
  peers.resume();
  converged(`yA01${character}x B01`, origin + LETTER + NATURAL);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged(source, origin + 5.5);
  remoteCaret();

  const saved = readOoxmlPackage(new Uint8Array(await bob.save()));
  if (!saved.ok) throw Error(saved.reason);
  expect(spans(saved.package)).toEqual(spans(packageOf(alice)));
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: await alice.save(),
  });
  editors.push(reopened);
  expect(caretX(packageOf(reopened), source.indexOf('B'))).toBeCloseTo(origin + 5.5, 6);
});
