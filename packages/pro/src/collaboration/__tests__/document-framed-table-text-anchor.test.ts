/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A table and an empty paragraph with identical w:framePr (CT_FramePr, ECMA-376 Part 1
// §17.3.1.11) share one text-anchored frame (ST_VAnchor, §17.18.100). Both editors must start
// the text after the frame below the height that the table and the paragraph take together.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, R, REL, W } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('framed-table-text-anchor-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const FRAME =
  '<w:framePr w:w="7800" w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:x="0" w:y="1"/>';
const line = (text: string, points: number, frame = '') =>
  `<w:p><w:pPr>${frame}<w:spacing w:before="0" w:after="0" w:line="${points * 20}" w:lineRule="exact"/></w:pPr>` +
  (text ? `<w:r><w:t>${text}</w:t></w:r>` : '') +
  '</w:p>';
const row = (text: string) =>
  '<w:tr><w:trPr><w:trHeight w:val="480" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>' +
  `<w:tcW w:w="7800" w:type="dxa"/></w:tcPr>${line(text, 12, FRAME)}</w:tc></w:tr>`;
const SOURCE =
  line('Lead', 12) +
  '<w:tbl><w:tblPr><w:tblW w:w="7800" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  `<w:tblGrid><w:gridCol w:w="7800"/></w:tblGrid>${row('First')}${row('Second')}</w:tbl>` +
  line('', 14, FRAME) +
  line('After', 12) +
  '<w:sectPr><w:pgSz w:w="9000" w:h="6000"/>' +
  '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
const DOCUMENT = zipDocument(SOURCE, {
  overrides:
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
  documentRels: `<Relationships xmlns="${REL}"><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
  extraXml: {
    'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="15"/></w:compat></w:settings>`,
  },
});

test('both editors keep the text below a shared frame while a peer edits its table', async () => {
  const peers = await harness.pair(DOCUMENT);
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
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const idOf = (editor: Editor, text: string) => {
    const { session } = editor.surface!;
    return session.paragraphIds().find((id) => paragraphTextOf(session.part(), id) === text)!;
  };
  /** The tops of the table, the empty frame line, and the text after the frame. */
  const tops = (editor: Editor, after: string) => {
    const { fragments } = editor.surface!.layout().pages[0]!;
    const table = fragments.find((block) => block.kind === 'table')!;
    const blank = fragments.find((block) => block.kind === 'paragraph' && block.positionedFrame)!;
    const id = idOf(editor, after);
    const text = fragments.find((block) => block.kind === 'paragraph' && block.paragraphId === id);
    if (text?.kind !== 'paragraph') throw Error('Missing text');
    return [table.box.y, blank.box.y, text.lines[0]!.box.y];
  };
  const select = (editor: Editor, text: string) => {
    const point = { paragraphId: idOf(editor, text), offset: text.length };
    editor.surface!.setSelection({ anchor: point, head: point });
  };
  const converge = (rows: number, after: string) => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const found = tops(alice, after);
    expect(tops(bob, after)).toEqual(found);
    // The rows are 24 points high and the empty line 14. Font metrics set the frame's own top.
    const [table, blank, text] = found as [number, number, number];
    expect(table).toBeGreaterThanOrEqual(12.05);
    expect(blank - table).toBeCloseTo(rows * 24, 5);
    expect(text - blank).toBeCloseTo(14, 5);
    return table;
  };
  const top = converge(2, 'After');

  peers.pause();
  select(alice, 'Second');
  select(bob, 'After');
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  bob.surface!.type('s');
  sync();
  peers.resume();
  expect(converge(1, 'Afters')).toBeCloseTo(top, 5);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(converge(2, 'Afters')).toBeCloseTo(top, 5);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(converge(1, 'Afters')).toBeCloseTo(top, 5);
});
