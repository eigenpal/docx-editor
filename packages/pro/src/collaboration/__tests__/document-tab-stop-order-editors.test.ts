/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A `w:tab` (CT_TabStop, ECMA-376 Part 1 §17.3.1.37) at or before an earlier stop of the same
// `w:tabs` (CT_Tabs, §17.3.1.38) adds no stop. The rule changes local layout only, so both
// editors and a reopened copy place the text after a tab (`w:tab`, CT_Empty, §17.3.3.32) at
// the same stop, and the package keeps the authored stops.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  caretAt,
  type ParagraphFragmentRecord,
  type SemanticLayout,
  type TabLeader,
} from '@docx-editor.dev/core/layout';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { checkPeers } from './document-form-peer-support.ts';
import { createPeerHarness, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('tab-stop-order-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const AUTHORED =
  '<w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/>' +
  '<w:tab w:val="left" w:pos="1471"/>';
/** Two tabs before a title. `lead` is text that a peer can edit without touching the tabs. */
const title = (lead = '', style = '') =>
  `<w:p><w:pPr>${style}<w:tabs>${AUTHORED}</w:tabs></w:pPr>` +
  `<w:r><w:t>${lead}</w:t><w:tab/><w:tab/><w:t>Title</w:t></w:r></w:p>`;
/** A text area of 468pt. */
const SECTION =
  '<w:sectPr><w:pgSz w:w="12240" w:h="7200"/>' +
  '<w:pgMar w:top="720" w:bottom="720" w:left="1440" w:right="1440"/></w:sectPr>';

const titleLine = (fragments: readonly { readonly kind: string }[]) => {
  const first = fragments[0] as ParagraphFragmentRecord;
  expect(first.kind).toBe('paragraph');
  expect(first.lines).toHaveLength(1);
  return first.lines[0]!;
};
/** Where the text after the tabs ends: the right stop, whatever the text is. */
const textEnd = (line: ReturnType<typeof titleLine>) => {
  const last = line.spans.at(-1)!;
  return last.box.x + last.box.width;
};

test.each([11, 14, 15])(
  'both editors and a reopened copy skip the late stop in mode %d',
  async (mode) => {
    const table =
      '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
      '<w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>';
    await checkPeers(title('Lead') + table + SECTION, mode, [['Lead']], {
      checkTable: (_table, page) => expect(textEnd(titleLine(page.fragments))).toBeCloseTo(468, 5),
    });
  }
);

test.each<[string, string, TabLeader | undefined]>([
  [
    'an inherited stop at the late position',
    '<w:tab w:val="left" w:pos="1471" w:leader="dot"/>',
    'dot',
  ],
  [
    'a stop after stops that repeat the style',
    '<w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/>',
    undefined,
  ],
])('%s stays in both editors', async (_name, inherited, leader) => {
  const styles =
    `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="S"><w:pPr><w:tabs>` +
    `${inherited}</w:tabs></w:pPr></w:style></w:styles>`;
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
    '<w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>';
  await checkPeers(title('Lead', '<w:pStyle w:val="S"/>') + table + SECTION, 14, [['Lead']], {
    styles,
    checkTable(_table, page) {
      const line = titleLine(page.fragments);
      expect(line.spans.find((span) => span.text === '\t')!.tabLeader).toBe(leader);
      const last = line.spans.at(-1)!;
      const start = line.spans.filter((span) => span.text === '\t').at(-1)!;
      // The first tab reaches the left stop, and the second tab reaches the center stop.
      expect((start.box.x + start.box.width + last.box.x + last.box.width) / 2).toBeCloseTo(234, 5);
    },
  });
});

test('a tab stop edit converges with typing, and undo restores the authored stops', async () => {
  const peers = await harness.pair(zipDocument(title() + '<w:p/>' + SECTION));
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
  const lineOf = (layout: SemanticLayout) => titleLine(layout.pages[0]!.fragments);
  const spans = (editor: Editor) =>
    lineOf(editor.surface!.layout()).spans.map((span) => [span.text, span.box]);
  const authoredStops = (editor: Editor) => {
    const xml = serializeOoxmlPart(editor.surface!.session.part());
    return [...xml.matchAll(/w:pos="(\d+)"/g)].map((match) => Number(match[1]));
  };
  /** Both editors and a reopened copy agree, and the text ends at the right stop. */
  const converge = async () => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(spans(bob)).toEqual(spans(alice));
    const cold = createDocxEditor({
      container: document.createElement('div'),
      document: await alice.save(),
    });
    editors.push(cold);
    expect(spans(cold)).toEqual(spans(alice));
    expect(authoredStops(cold)).toEqual(authoredStops(alice));
    expect(textEnd(lineOf(alice.surface!.layout()))).toBeCloseTo(468, 5);
  };
  /** Bob places the remote caret of Alice where Alice sees it. */
  const checkRemoteCaret = () => {
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'test'
    );
    const { nodeId, offset } = peers.bob.room.session.remoteSelections()[0]!.head;
    const local = caretAt(alice.surface!.layout(), alice.surface!.state().selection.head);
    expect(local).toBeTruthy();
    expect(caretAt(bob.surface!.layout(), { paragraphId: nodeId, offset })).toEqual(local);
  };
  const select = (editor: Editor, offset: number) => {
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset },
    });
  };

  await converge();
  select(alice, 2);
  checkRemoteCaret();
  // The controls show the stops that a tab can reach.
  expect(alice.surface!.formatting().tabStops).toEqual([
    { positionTwips: 4680, alignment: 'center' },
    { positionTwips: 9360, alignment: 'right' },
  ]);

  peers.pause();
  expect(
    alice.exec({
      type: 'setParagraphFormat',
      tabStops: [
        { positionTwips: 2880, alignment: 'left' },
        { positionTwips: 9360, alignment: 'right' },
      ],
    }).ok
  ).toBe(true);
  select(bob, 7);
  expect(bob.exec({ type: 'insertText', text: 's' }).ok).toBe(true);
  sync();
  peers.resume();
  await converge();
  checkRemoteCaret();
  expect(bob.findMatches('Titles')).toHaveLength(1);
  const edited = authoredStops(bob);
  expect(edited).not.toContain(1471);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge();
  expect(authoredStops(bob)).toEqual([4680, 9360, 1471]);
  expect(alice.findMatches('Titles')).toHaveLength(1);
  checkRemoteCaret();
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge();
  expect(authoredStops(bob)).toEqual(edited);
});
