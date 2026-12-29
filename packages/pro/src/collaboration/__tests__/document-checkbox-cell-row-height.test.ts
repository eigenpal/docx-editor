/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A legacy checkbox (`w:checkBox`, CT_FFCheckBox, ECMA-376 Part 1, §17.16.7) alone in a table
// cell sizes its row. Without the box, the cell end mark (`w:rPr`, CT_ParaRPr, §17.3.1.29) does.
// The row height is the same for every participant.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { TextMeasurer } from '@docx-editor.dev/core/layout';
import { updateSurfaceMeasurement } from '../../../../core/src/editor/surface-measurement.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { checkPeers } from './document-form-peer-support.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('checkbox-cell-row-height-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const measurer: TextMeasurer = {
  measure: (text, style) => text.length * style.fontSizePt * 0.5,
  lineMetrics: (style) => ({ height: style.fontSizePt * 1.15, baseline: style.fontSizePt * 0.9 }),
};
const BOX_LINE = 10 * 1.15;
const MARK_LINE = 18 * 1.15;

const run = (content: string) => `<w:r><w:rPr><w:sz w:val="20"/></w:rPr>${content}</w:r>`;
const BOX =
  run(
    '<w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Choice"/><w:enabled/>' +
      '<w:checkBox><w:sizeAuto/><w:default w:val="0"/></w:checkBox></w:ffData></w:fldChar>'
  ) +
  run('<w:instrText xml:space="preserve"> FORMCHECKBOX </w:instrText>') +
  run('<w:fldChar w:fldCharType="separate"/>') +
  run('<w:fldChar w:fldCharType="end"/>');
const LABEL =
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="100" w:lineRule="exact"/></w:pPr>' +
  '<w:r><w:t>Label</w:t></w:r></w:p>';
const cell = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const BODY =
  '<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid><w:tr>' +
  cell(LABEL) +
  cell(
    // Single spacing (`w:spacing`, CT_Spacing, §17.3.1.33), so the row is as tall as its line.
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>' +
      `<w:rPr><w:sz w:val="36"/></w:rPr></w:pPr>${BOX}</w:p>`
  ) +
  '</w:tr></w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p>' +
  '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/>' +
  '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';

for (const mode of [11, 14, 15])
  test(`two editors keep the checkbox row height while they toggle and edit in mode ${mode}`, async () => {
    await checkPeers(BODY, mode, [['Label']], {
      checkbox: true,
      measurer,
      checkTable: (table) => expect(table.rows[0]!.box.height).toBeCloseTo(BOX_LINE, 5),
    });
  });

test('a deleted checkbox gives every participant the mark height until undo', async () => {
  const peers = await harness.pair(zipDocument(BODY));
  const hosts = new Map<Editor, HTMLElement>();
  const open = (
    source: Parameters<typeof createDocxEditor>[0]['document'],
    modules: Parameters<typeof createDocxEditor>[0]['modules']
  ) => {
    const container = document.createElement('div');
    const editor = createDocxEditor({ fonts: [], container, document: source, modules });
    editors.push(editor);
    hosts.set(editor, container);
    updateSurfaceMeasurement(editor.surface!, { measurer });
    return editor;
  };
  const mount = (peer: typeof peers.alice) => {
    peer.detach();
    return open(peer.room.document, [collaborationModule({ session: peer.room.session })]);
  };
  const alice = mount(peers.alice);
  const bob = mount(peers.bob);
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const boxIn = (editor: Editor) => hosts.get(editor)!.querySelector('[data-docx-form-checkbox]');
  const rowHeight = (editor: Editor) => {
    const table = editor
      .surface!.layout()
      .pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
    if (table?.kind !== 'table') throw new Error('Missing table');
    return table.rows[0]!.box.height;
  };
  /** Both peers and the saved file have one document, and the row fits its box or its mark. */
  const converged = async (shown: boolean) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const reopened = open(await alice.save(), []);
    for (const editor of [alice, bob, reopened]) {
      expect(rowHeight(editor)).toBeCloseTo(shown ? BOX_LINE : MARK_LINE, 5);
      expect(boxIn(editor) !== null).toBe(shown);
    }
  };
  const [labelId, boxId] = alice.surface!.session.paragraphIds() as [string, string];
  const select = (editor: Editor, paragraphId: string, start: number, end = start) =>
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: start },
      head: { paragraphId, offset: end },
    });
  await converged(true);

  // One peer deletes the checkbox while the other peer edits the label and toggles the box.
  peers.pause();
  select(alice, boxId, 0, 1);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  expect(rowHeight(alice)).toBeCloseTo(MARK_LINE, 5);
  select(bob, labelId, 5);
  expect(bob.exec({ type: 'insertText', text: ' two' }).ok).toBe(true);
  boxIn(bob)!.dispatchEvent(
    new PointerEvent('pointerdown', {
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      bubbles: true,
      cancelable: true,
    })
  );
  expect(boxIn(bob)!.getAttribute('aria-checked')).toBe('true');
  expect(rowHeight(bob)).toBeCloseTo(BOX_LINE, 5);
  flush();
  peers.resume();
  await converged(false);
  expect(alice.findMatches('Label two')).toHaveLength(1);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converged(true);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converged(false);
});
