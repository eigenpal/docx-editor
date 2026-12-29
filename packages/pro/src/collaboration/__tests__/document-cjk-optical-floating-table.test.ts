/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Punctuation compression (`w:characterSpacingControl`, CT_CharacterSpacing, ECMA-376 Part 1
// §17.15.1.18) on a page with a floating table (`w:tblpPr`, CT_TblPPr, §17.4.57). A line that the
// table does not narrow compresses, and a line beside it does not. The fit is derived layout: two
// peers see the same geometry through concurrent edits, history, and save.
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
import { caretAt, selectionRects } from '../../../../core/src/layout/semantic-interaction.ts';
import { layoutSemanticDocument } from '../../../../core/src/layout/semantic-layout.ts';
import type {
  ParagraphFragmentRecord,
  TextMeasurer,
} from '../../../../core/src/layout/semantic-records.ts';
import { buildStyleCascadeTable } from '../../../../core/src/layout/style-cascade.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, REL, R } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('cjk-optical-floating-table-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

// 12 pt characters. Each parenthesis is blank on one side.
const INK: Record<string, [number, number]> = { '（': [0.66, 0.9], '）': [0.1, 0.34] };
const measurer: TextMeasurer = {
  measure: (text, style) => text.length * (style.fontSizePt + style.characterSpacingPt),
  lineMetrics: () => ({ height: 16, baseline: 12 }),
  hasResolvedFont: () => true,
  inkBounds(text, { fontSizePt }) {
    const [left, right] = INK[text] ?? [0.05, 0.95];
    return { left: left * fontSizePt, right: right * fontSizePt };
  },
};
const TEXT = '甲乙（丙丁）戊己庚辛壬癸子丑';
const FITTED = ['甲乙（丙丁）戊己', '庚辛壬癸子丑'];
/** The layout of one peer's document through the measurement port above: 92 pt of text width. */
function layoutOf(pkg: OoxmlPackage) {
  return layoutSemanticDocument(pkg.parts.get(pkg.mainDocumentPart)!, 0, {
    measurer,
    compatibilityMode: 14,
    styleCascade: buildStyleCascadeTable(
      pkg.parts.get('/word/styles.xml')!.root,
      { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
      pkg.parts.get('/word/settings.xml')!.root
    ),
    geometry: { width: 112, height: 500, margin: { top: 10, bottom: 10, left: 10, right: 10 } },
  });
}
/** The lines of the last paragraph. */
const lines = (pkg: OoxmlPackage) =>
  layoutOf(pkg)
    .pages.flatMap((page) => page.fragments)
    .filter((block): block is ParagraphFragmentRecord => block.kind === 'paragraph')
    .at(-1)!
    .lines.map((line) =>
      line.spans.map(({ text, box, glyphOffsetPt, style }) => ({
        text,
        box,
        glyphOffsetPt,
        spacing: style.characterSpacingPt,
      }))
    );
type Lines = ReturnType<typeof lines>;
const texts = (geometry: Lines) => geometry.map((line) => line.map((span) => span.text).join(''));
const compressed = (geometry: Lines) =>
  geometry.flat().filter((span) => span.box.width < span.text.length * 12 - 0.001);

const TABLE =
  '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" w:horzAnchor="page" w:tblpX="200" w:tblpY="1600"/>' +
  '<w:tblW w:type="dxa" w:w="240"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/>' +
  '<w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="240"/></w:tblGrid>' +
  '<w:tr><w:trPr><w:trHeight w:val="1600" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>' +
  '<w:tcW w:w="240" w:type="dxa"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>';
const LEAD = '<w:p><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>春</w:t></w:r></w:p>';

/** The test paragraph after the blocks `before`. */
const documentOf = (before: string) =>
  zipDocument(
    `${before}<w:p><w:pPr><w:overflowPunct w:val="0"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr>` +
      '<w:rFonts w:ascii="Test Latin" w:hAnsi="Test Latin" w:eastAsia="Test CJK"/>' +
      `<w:sz w:val="24"/><w:lang w:eastAsia="zh-CN"/></w:rPr><w:t>${TEXT}</w:t></w:r></w:p>`,
    {
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="styles" Type="${R}/styles" Target="styles.xml"/><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
      extraXml: {
        'word/styles.xml': `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Test CJK"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
        'word/settings.xml': `<w:settings xmlns:w="${W}"><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:balanceSingleByteDoubleByteWidth/><w:useFELayout/><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="14"/></w:compat></w:settings>`,
      },
    }
  );
/** An editor on each peer's session. */
const editorsOf = (peers: Awaited<ReturnType<typeof harness.pair>>) =>
  [peers.alice, peers.bob].map((peer) => {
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
const select = (editor: Editor, paragraphId: string, from: number, to = from) =>
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });

test('lines clear of a floating table compress the same for two peers', async () => {
  const peers = await harness.pair(documentOf(TABLE + LEAD));
  const [alice, bob] = editorsOf(peers);
  const ids = alice.surface!.session.paragraphIds();
  const target = ids.at(-1)!;
  const lead = ids.at(-2)!;
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const converged = (expected: string) => {
    flush();
    const [a, b] = [packageOf(alice), packageOf(bob)];
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
    const geometry = lines(a);
    expect(lines(b)).toEqual(geometry);
    expect(texts(geometry).join('')).toBe(expected);
    expect(serializeOoxmlPart(a.parts.get(a.mainDocumentPart)!)).not.toContain('w:spacing');
    return geometry;
  };
  // Bob's view of Alice's selection covers both compressed marks.
  const remoteGeometry = () => {
    select(alice, target, 2, 6);
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'test'
    );
    const range = peers.bob.room.session.remoteSelections()[0]!;
    const remote = {
      anchor: { paragraphId: range.anchor.nodeId, offset: range.anchor.offset },
      head: { paragraphId: range.head.nodeId, offset: range.head.offset },
    };
    const [mine, theirs] = [layoutOf(packageOf(alice)), layoutOf(packageOf(bob))];
    const local = alice.surface!.state().selection;
    const order = bob.surface!.session.paragraphIds();
    expect(caretAt(theirs, remote.head)).toEqual(caretAt(mine, local.head));
    const rects = selectionRects(theirs, remote, order);
    expect(rects.length).toBeGreaterThan(0);
    expect(rects).toEqual(selectionRects(mine, local, order));
    // The caret crosses the opening mark by its fitted advance, not by its natural 12 pt.
    const x = (offset: number) => caretAt(theirs, { ...remote.head, offset })!.x;
    expect(x(3) - x(2)).toBeCloseTo(10, 6);
  };

  const before = converged(TEXT);
  expect(texts(before)).toEqual(FITTED);
  expect(compressed(before).map((span) => span.text)).toEqual(['（', '）']);
  remoteGeometry();

  // Offline, Alice deletes a mark while Bob types at the end.
  peers.pause();
  select(alice, target, 2, 3);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, target, TEXT.length);
  expect(bob.exec({ type: 'insertText', text: '山' }).ok).toBe(true);
  flush();
  peers.resume();
  const edited = TEXT.replace('（', '') + '山';
  converged(edited);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(texts(converged(TEXT + '山'))[0]).toBe(FITTED[0]);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged(edited);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged(TEXT)).toEqual(before);

  // Bob moves the paragraph beside the table while Alice edits its text.
  peers.pause();
  select(alice, target, TEXT.length);
  expect(alice.exec({ type: 'insertText', text: '水' }).ok).toBe(true);
  select(bob, lead, 0);
  const splits = 4;
  for (let index = 0; index < splits; index += 1)
    expect(bob.exec({ type: 'splitParagraph' }).ok).toBe(true);
  flush();
  peers.resume();
  const beside = converged(TEXT + '水');
  expect(texts(beside)[0]).toBe('甲乙（丙丁）');
  expect(compressed(beside)).toEqual([]);
  expect(beside[0]![0]!.box.x).toBeGreaterThanOrEqual(12);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  for (let index = 0; index < splits; index += 1)
    if (bob.surface!.session.paragraphIds().length > ids.length)
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged(TEXT)).toEqual(before);
  remoteGeometry();

  const saved = readOoxmlPackage(new Uint8Array(await bob.save()));
  if (!saved.ok) throw Error(saved.reason);
  expect(lines(saved.package)).toEqual(before);
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: await alice.save(),
  });
  editors.push(reopened);
  expect(reopened.snapshot().canUndo).toBe(false);
  expect(lines(packageOf(reopened))).toEqual(before);
});

test('lines above a table that their own paragraph anchors compress the same for two peers', async () => {
  // The table is placed 40 pt below the top of the paragraph that follows it: under two lines.
  const own = TABLE.replace('w:vertAnchor="page"', 'w:vertAnchor="text"').replace(
    'w:tblpY="1600"',
    'w:tblpY="800"'
  );
  const peers = await harness.pair(documentOf(LEAD + own));
  const [alice, bob] = editorsOf(peers);
  const target = alice.surface!.session.paragraphIds().at(-1)!;
  const converged = (expected: string) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const [a, b] = [packageOf(alice), packageOf(bob)];
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
    const geometry = lines(a);
    expect(lines(b)).toEqual(geometry);
    expect(texts(geometry).join('')).toBe(expected);
    return geometry;
  };
  const before = converged(TEXT);
  expect(texts(before)).toEqual(FITTED);
  expect(compressed(before).map((span) => span.text)).toEqual(['（', '）']);

  // Offline, Alice adds lines that reach the table while Bob deletes a mark.
  const added = '（山川）草木'.repeat(3);
  peers.pause();
  select(alice, target, TEXT.length);
  expect(alice.exec({ type: 'insertText', text: added }).ok).toBe(true);
  select(bob, target, 2, 3);
  expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  peers.resume();
  converged(TEXT.replace('（', '') + added);

  // With the mark back, the first line compresses and the lines beside the table do not.
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  const grown = converged(TEXT + added);
  expect(grown[0]).toEqual(before[0]!);
  const beside = grown.filter((line) => line[0]!.box.y >= 16 + before[1]![0]!.box.y);
  expect(beside.length).toBeGreaterThan(1);
  expect(beside[0]![0]!.box.x).toBeGreaterThanOrEqual(12);
  expect(compressed(beside)).toEqual([]);
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  converged(TEXT.replace('（', '') + added);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged(TEXT)).toEqual(before);

  // Alice's selection over both marks has the same place in Bob's layout.
  select(alice, target, 2, 6);
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const range = peers.bob.room.session.remoteSelections()[0]!;
  const remote = {
    anchor: { paragraphId: range.anchor.nodeId, offset: range.anchor.offset },
    head: { paragraphId: range.head.nodeId, offset: range.head.offset },
  };
  const rects = selectionRects(
    layoutOf(packageOf(bob)),
    remote,
    bob.surface!.session.paragraphIds()
  );
  expect(rects.length).toBeGreaterThan(0);
  expect(rects).toEqual(
    selectionRects(
      layoutOf(packageOf(alice)),
      alice.surface!.state().selection,
      alice.surface!.session.paragraphIds()
    )
  );

  const saved = readOoxmlPackage(new Uint8Array(await bob.save()));
  if (!saved.ok) throw Error(saved.reason);
  expect(lines(saved.package)).toEqual(before);
});
