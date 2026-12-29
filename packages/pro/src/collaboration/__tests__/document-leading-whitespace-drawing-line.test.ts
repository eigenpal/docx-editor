/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two editors change the tab (`w:tab`, CT_Empty, ECMA-376 Part 1 §17.3.3.32) before an inline
// drawing (`wp:inline`, CT_Inline, §20.4.2.8) in a mode 14 document. The font size of the tab
// (`w:sz`, CT_HpsMeasure, §17.3.2.38) sets the extra line spacing (`w:spacing`, CT_Spacing,
// §17.3.1.33), so a concurrent edit must give every participant the same line height.

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { paragraphFragmentsOf } from '@docx-editor.dev/core/layout';
import { canonicalOoxmlFingerprint, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule, reviewModule } from '../../index.ts';
import { createPeerHarness, R, REL, W, zipDocument, type Peer } from './document-peer-support.ts';
import { loadPackage, mainPart } from './document-support.ts';

const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const PICTURE_HEIGHT = 66;
const SIZE = `cx="${40 * 12_700}" cy="${PICTURE_HEIGHT * 12_700}"`;

// A drawing group needs no media part.
const DRAWING =
  '<w:r><w:rPr><w:sz w:val="2"/></w:rPr>' +
  `<w:drawing xmlns:wp="${DML}/wordprocessingDrawing" xmlns:a="${DML}/main"` +
  ` xmlns:wps="${WPS}" xmlns:wpg="${WPG}"><wp:inline distT="0" distB="0" distL="0" distR="0">` +
  `<wp:extent ${SIZE}/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="1" name="d"/>` +
  `<a:graphic><a:graphicData uri="${WPG}"><wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm>` +
  `<a:off x="0" y="0"/><a:ext ${SIZE}/><a:chOff x="0" y="0"/><a:chExt ${SIZE}/></a:xfrm>` +
  '</wpg:grpSpPr><wps:wsp><wps:cNvPr id="2" name=""/><wps:cNvSpPr/><wps:spPr><a:xfrm>' +
  `<a:off x="0" y="0"/><a:ext ${SIZE}/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill>` +
  '<a:srgbClr val="000000"/></a:solidFill></wps:spPr><wps:bodyPr/></wps:wsp></wpg:wgp>' +
  '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

/** A paragraph with single spacing, whose line has the natural height of its font. */
const sample = (halfPoints: number) =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>' +
  `<w:r><w:rPr><w:sz w:val="${halfPoints}"/></w:rPr><w:t>Sample</w:t></w:r></w:p>`;

const DOCUMENT = zipDocument(
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="276" w:lineRule="auto"/></w:pPr>' +
    `<w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:tab/></w:r>${DRAWING}</w:p>` +
    sample(24) +
    sample(48),
  {
    overrides:
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
    documentRels:
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/settings"` +
      ' Target="settings.xml"/></Relationships>',
    extraXml: {
      'word/settings.xml':
        `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode"` +
        ' w:uri="http://schemas.microsoft.com/office/word" w:val="14"/></w:compat></w:settings>',
    },
  }
);

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function open(bytes: Uint8Array, author: string, peer?: Peer): DocxEditorInstance {
  peer?.detach();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = createDocxEditor({
    container,
    author,
    document: bytes,
    fonts: [],
    modules: peer
      ? [reviewModule(), collaborationModule({ session: peer.room.session })]
      : [reviewModule()],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  return editor;
}

async function openPair(documentId: string) {
  const harness = createPeerHarness(documentId, { offlineEditing: true });
  cleanups.push(() => harness.cleanup());
  const pair = await harness.pair(DOCUMENT);
  const alice = open(pair.alice.room.document, 'Alice', pair.alice);
  const bob = open(pair.bob.room.document, 'Bob', pair.bob);
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  return { ...pair, harness, aliceEditor: alice, bobEditor: bob, flush };
}

/** The height of the first line of each paragraph. */
const heights = (editor: DocxEditorInstance) =>
  paragraphFragmentsOf(editor.surface!.layout().pages[0]!).map(
    (fragment) => fragment.lines[0]!.box.height
  );

/** The line height that 115% spacing gives beside whitespace of natural height `band`. */
const spaced = (band: number) => PICTURE_HEIGHT + 0.15 * band;

const fingerprint = (pkg: OoxmlPackage) => canonicalOoxmlFingerprint(mainPart(pkg));

/** Checks that both editors, and each saved file, show one document and one line height. */
async function expectSame(editors: readonly DocxEditorInstance[]): Promise<number> {
  const [first] = editors;
  const height = heights(first!)[0]!;
  const live = fingerprint(first!.surface!.session.currentPackage());
  let saved: string | undefined;
  for (const editor of editors) {
    expect(heights(editor)[0]).toBeCloseTo(height, 6);
    expect(fingerprint(editor.surface!.session.currentPackage())).toBe(live);
    const bytes = new Uint8Array(await editor.save());
    const print = fingerprint(loadPackage(bytes));
    saved ??= print;
    expect(print).toBe(saved);
    expect(heights(open(bytes, 'Reader'))[0]).toBeCloseTo(height, 6);
  }
  return height;
}

function select(editor: DocxEditorInstance, start: number, end: number): void {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

test('two editors keep one line height when one resizes the tab and the other adds a tab', async () => {
  const { alice, harness, pause, resume, flush, aliceEditor, bobEditor } =
    await openPair('leading-tab-resize');
  const [start, small, large] = heights(aliceEditor);
  expect(large).toBeGreaterThan(small!);
  expect(start).toBeCloseTo(spaced(small!), 3);
  expect(await expectSame([aliceEditor, bobEditor])).toBeCloseTo(spaced(small!), 3);

  pause();
  select(aliceEditor, 0, 1);
  expect(aliceEditor.surface!.setRunProperty('sz', { val: '48' })).toBeNull();
  select(bobEditor, 1, 1);
  bobEditor.surface!.insertTab();
  flush();
  expect(heights(aliceEditor)[0]).toBeCloseTo(spaced(large!), 3);
  expect(heights(bobEditor)[0]).toBeCloseTo(spaced(small!), 3);
  resume();
  flush();
  expect(await expectSame([aliceEditor, bobEditor])).toBeCloseTo(spaced(large!), 3);

  expect(aliceEditor.exec({ type: 'undo' }).ok).toBe(true);
  flush();
  expect(await expectSame([aliceEditor, bobEditor])).toBeCloseTo(spaced(small!), 3);
  expect(aliceEditor.exec({ type: 'redo' }).ok).toBe(true);
  flush();

  // A participant that joins later reads the same geometry from the shared state.
  const carol = await harness.joinDetached(alice, 'carol');
  const carolEditor = open(carol.room.document, 'Carol', carol);
  expect(await expectSame([aliceEditor, bobEditor, carolEditor])).toBeCloseTo(spaced(large!), 3);
});

test('two editors agree when one deletes the tab that the other resizes', async () => {
  const { pause, resume, flush, aliceEditor, bobEditor } = await openPair('leading-tab-delete');
  const [, small] = heights(aliceEditor);

  pause();
  select(aliceEditor, 0, 1);
  expect(aliceEditor.surface!.setRunProperty('sz', { val: '48' })).toBeNull();
  select(bobEditor, 0, 1);
  bobEditor.surface!.deleteBackward();
  flush();
  resume();
  flush();
  // No whitespace leads the drawing, so its own 1pt run gives the extra spacing.
  expect(await expectSame([aliceEditor, bobEditor])).toBeCloseTo(spaced(small! / 12), 2);

  expect(bobEditor.exec({ type: 'undo' }).ok).toBe(true);
  flush();
  expect(await expectSame([aliceEditor, bobEditor])).toBeGreaterThan(spaced(small!) - 0.001);
  expect(bobEditor.exec({ type: 'redo' }).ok).toBe(true);
  flush();
  expect(await expectSame([aliceEditor, bobEditor])).toBeCloseTo(spaced(small! / 12), 2);
});
