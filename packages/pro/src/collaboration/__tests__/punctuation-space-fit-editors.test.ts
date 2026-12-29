/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A full-width mark beside spaces gives up its blank side to fit a line
// (`w:characterSpacingControl`, CT_CharacterSpacing, ECMA-376 Part 1 §17.15.1.18). The fit is
// derived layout: two peers converge on the same geometry through concurrent edits, history,
// and save, and the saved text keeps every space (`w:t`, CT_Text, §17.3.3.31).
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
import { linesOf, type TextMeasurer } from '../../../../core/src/layout/semantic-records.ts';
import { buildStyleCascadeTable } from '../../../../core/src/layout/style-cascade.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, REL, R } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('punctuation-space-fit-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

// Ink edges in ems.
const INK: Record<string, [number, number]> = {
  '：': [0.13, 0.23],
  '，': [0.08, 0.34],
  '（': [0.66, 0.9],
};
// A 14 pt em; a balanced U+0020 is half of it.
const measurer: TextMeasurer = {
  measure: (text, style) =>
    [...text].reduce((sum, char) => sum + (char === ' ' ? 0.278 : 1), 0) * style.fontSizePt +
    text.length * style.characterSpacingPt,
  lineMetrics: () => ({ height: 16, baseline: 12 }),
  hasResolvedFont: () => true,
  inkBounds(text, { fontSizePt }) {
    if (!text.trim()) return undefined;
    const [left, right] = INK[text] ?? [0.05, 0.95];
    return { left: left * fontSizePt, right: right * fontSizePt };
  },
  textOutline: () => undefined,
};
/** The layout of one peer's document through the measurement port above. */
function layoutOf(pkg: OoxmlPackage) {
  return layoutSemanticDocument(pkg.parts.get(pkg.mainDocumentPart)!, 0, {
    measurer,
    compatibilityMode: 15,
    styleCascade: buildStyleCascadeTable(
      pkg.parts.get('/word/styles.xml')!.root,
      { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
      pkg.parts.get('/word/settings.xml')!.root
    ),
    // 122 pt of text width: one mark gives up 4 pt of a 126 pt line.
    geometry: { width: 142, height: 500, margin: { top: 10, bottom: 10, left: 10, right: 10 } },
  });
}
const lines = (pkg: OoxmlPackage) =>
  linesOf(layoutOf(pkg)).map((line) =>
    line.spans.map(({ text, range, box, glyphOffsetPt, style }) => ({
      text,
      range,
      box,
      glyphOffsetPt,
      spacing: style.characterSpacingPt,
    }))
  );
const text = (line: readonly { text: string }[]) => line.map((span) => span.text).join('');
const SOURCE = {
  documentRels: `<Relationships xmlns="${REL}"><Relationship Id="styles" Type="${R}/styles" Target="styles.xml"/><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
  extraXml: {
    'word/styles.xml': `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Test CJK"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    'word/settings.xml': `<w:settings xmlns:w="${W}"><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:balanceSingleByteDoubleByteWidth/><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`,
  },
};

test.each([
  ['a colon before U+0020', '山水天地：  竹石风', '：', 4],
  ['a colon before U+3000', '山水天地：\u3000竹石风', '：', 4],
  ['an opening mark after U+0020', '山水天地  （竹石风', '（', 6],
])('%s fits the same for two peers', async (_name, source, mark, markOffset) => {
  const peers = await harness.pair(
    zipDocument(
      '<w:p><w:pPr><w:overflowPunct w:val="0"/><w:jc w:val="both"/></w:pPr><w:r><w:rPr>' +
        '<w:rFonts w:ascii="Test Latin" w:hAnsi="Test Latin" w:eastAsia="Test CJK"/>' +
        `<w:sz w:val="28"/><w:lang w:eastAsia="zh-CN"/></w:rPr><w:t xml:space="preserve">${source}</w:t></w:r></w:p>`,
      SOURCE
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
  const converged = (expected: string) => {
    flush();
    const [a, b] = [packageOf(alice), packageOf(bob)];
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
    const geometry = lines(a);
    expect(lines(b)).toEqual(geometry);
    expect(geometry.map(text).join('')).toBe(expected);
    // Every space keeps its advance, and the fit never reaches the document.
    for (const span of geometry.flat())
      if (/^ +$/u.test(span.text)) expect(span.box.width).toBeCloseTo(span.text.length * 7, 6);
    expect(serializeOoxmlPart(a.parts.get(a.mainDocumentPart)!)).not.toContain('w:spacing');
    return geometry;
  };
  const fitted = (geometry: ReturnType<typeof lines>, expected: string) => {
    expect(geometry.map(text)).toEqual([expected]);
    expect(geometry[0]!.find((span) => span.text === mark)!.box.width).toBeCloseTo(10, 6);
  };
  // Bob's view of Alice's selection covers the spaces and the compressed mark.
  const remoteGeometry = () => {
    select(alice, 3, 7);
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
    expect([remote.anchor.offset, remote.head.offset]).toEqual([3, 7]);
    const [mine, theirs] = [layoutOf(packageOf(alice)), layoutOf(packageOf(bob))];
    const local = alice.surface!.state().selection;
    const ids = bob.surface!.session.paragraphIds();
    expect(caretAt(theirs, remote.head)).not.toBeNull();
    expect(caretAt(theirs, remote.head)).toEqual(caretAt(mine, local.head));
    const rects = selectionRects(theirs, remote, ids);
    expect(rects.length).toBeGreaterThan(0);
    expect(rects).toEqual(selectionRects(mine, local, ids));
    // The caret crosses the mark by its fitted advance, not by its natural 14 pt.
    const x = (offset: number) => caretAt(theirs, { ...remote.head, offset })!.x;
    expect(x(markOffset + 1) - x(markOffset)).toBeCloseTo(10, 6);
  };

  const before = converged(source);
  fitted(before, source);
  remoteGeometry();

  // Offline, Alice deletes the mark while Bob types a character at the end.
  peers.pause();
  select(alice, markOffset, markOffset + 1);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, source.length);
  expect(bob.exec({ type: 'insertText', text: '春' }).ok).toBe(true);
  flush();
  peers.resume();
  const without = source.replace(mark, '') + '春';
  // Without the mark nothing can compress, so the added character wraps.
  expect(converged(without).map(text)).toEqual([without.slice(0, -1), '春']);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  // Two characters no longer fit beside one mark.
  expect(converged(source + '春').map(text)[0]).toBe(source);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged(without);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged(source)).toEqual(before);
  remoteGeometry();

  // Both peers edit the spaces beside the mark at the same time.
  const space = source.includes('\u3000') ? '\u3000' : ' ';
  const spaceOffset = source.indexOf(space);
  peers.pause();
  select(alice, spaceOffset, spaceOffset + 1);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, 1);
  expect(bob.exec({ type: 'insertText', text: '云' }).ok).toBe(true);
  flush();
  peers.resume();
  const edited = '山云' + source.slice(1).replace(space, '');
  converged(edited);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged(source)).toEqual(before);

  const saved = readOoxmlPackage(new Uint8Array(await bob.save()));
  if (!saved.ok) throw Error(saved.reason);
  expect(
    lines(saved.package).map((line) => line.map(({ range: _range, ...span }) => span))
  ).toEqual(before.map((line) => line.map(({ range: _range, ...span }) => span)));
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: await alice.save(),
  });
  editors.push(reopened);
  expect(reopened.surface!.session.bodyText()).toBe(source);
  expect(reopened.snapshot().canUndo).toBe(false);
  fitted(lines(packageOf(reopened)), source);
});

test('a character after spaces and its final mark fit the same for two peers', async () => {
  // `w:overflowPunct` (CT_OnOff, §17.3.1.21) is on, and the line is 133 pt wide. The three
  // commas before the spaces give 11 pt, so the final comma stays whole inside 122 pt.
  const group = '山，水，云，   竹，';
  const source = `${group}石风`;
  const peers = await harness.pair(
    zipDocument(
      '<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:rPr>' +
        '<w:rFonts w:ascii="Test Latin" w:hAnsi="Test Latin" w:eastAsia="Test CJK"/>' +
        `<w:sz w:val="28"/><w:lang w:eastAsia="zh-CN"/></w:rPr><w:t xml:space="preserve">${source}</w:t></w:r></w:p>`,
      SOURCE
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
  const converged = () => {
    flush();
    const [a, b] = [packageOf(alice), packageOf(bob)];
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
    const geometry = lines(a);
    expect(lines(b)).toEqual(geometry);
    return geometry;
  };
  const fitted = (geometry: ReturnType<typeof lines>) => {
    expect(geometry.map(text)).toEqual([group, '石风']);
    const line = geometry[0]!;
    const final = line.at(-1)!;
    expect(final.box.x + final.box.width - line[0]!.box.x).toBeCloseTo(122, 6);
    expect(line.find((span) => span.text === '，')!.box.width).toBeCloseTo(14 - 11 / 3, 6);
  };
  const before = converged();
  fitted(before);

  // Offline, Alice deletes the spaces while Bob types a character before them.
  peers.pause();
  select(alice, 6, 9);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, 1);
  expect(bob.exec({ type: 'insertText', text: '春' }).ok).toBe(true);
  flush();
  peers.resume();
  expect(converged().map(text).join('')).toBe('山春，水，云，竹，石风');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged()).toEqual(before);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(converged().map(text).join('')).toBe(source.replace('   ', ''));
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged()).toEqual(before);

  const saved = readOoxmlPackage(new Uint8Array(await bob.save()));
  if (!saved.ok) throw Error(saved.reason);
  fitted(lines(saved.package));
});
