/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { recordsOf } from './room-records-support.ts';
import { afterEach, expect, test } from 'bun:test';
import { interruptUndo } from './history-interruption.ts';
import { readOoxmlPackage, type OoxmlPackage, type StoryScope } from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import { readCollaborationDocument } from '../document-session.ts';
import {
  BODY,
  R,
  REL,
  W,
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const room = createPeerHarness('restored-content', { offlineEditing: true });
afterEach(room.cleanup);

type Story = 'text box' | 'footnote' | 'endnote';
const text = (value: string) => '<w:r><w:t>' + value + '</w:t></w:r>';

// A math zone (m:oMath, CT_OMath, §22.1.2.77) can keep its ID when a
// writer replaces a run (m:r, CT_R, §22.1.2.87) or its m:t (CT_Text, §22.1.2.116).
const formula =
  '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath>';

function setEquation(peer: Peer, scope: StoryScope, linear: string) {
  const part = peer.store.partFor(scope);
  if (!part) throw new Error('Missing story');
  const ids: string[] = [];
  walk(part.root, (node) => {
    if (node.kind !== 'textValue' && node.localName === 'oMath') ids.push(node.id);
  });
  expect(ids).toHaveLength(1);
  room.apply(peer, [{ op: 'setMathEquation', equationId: ids[0]!, linear }], scope);
}

// w:drawing (CT_Drawing, §17.3.3.9) contains a text box. The paragraph
// in txbxContent (CT_TxbxContent, §20.4.2.38) has its own shared text.
// wp:anchor (CT_Anchor, §20.4.2.3) stores the box position in
// wp:positionH (CT_PosH, §20.4.2.10) and wp:positionV (CT_PosV, §20.4.2.11).
function box(content: string, placement: 'offset' | 'aligned' | 'inline' = 'inline') {
  const wp = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
  const floating = placement !== 'inline';
  const start = floating
    ? '<wp:anchor xmlns:wp="' +
      wp +
      '" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
      '<wp:simplePos x="0" y="0"/>' +
      '<wp:positionH relativeFrom="column">' +
      (placement === 'aligned'
        ? '<wp:align>center</wp:align>'
        : '<wp:posOffset>100</wp:posOffset>') +
      '</wp:positionH><wp:positionV relativeFrom="paragraph">' +
      (placement === 'aligned' ? '<wp:align>top</wp:align>' : '<wp:posOffset>200</wp:posOffset>') +
      '</wp:positionV>'
    : '<wp:inline xmlns:wp="' + wp + '">';
  return (
    '<w:r><w:drawing>' +
    start +
    '<wp:extent cx="900000" cy="900000"/>' +
    (floating ? '<wp:wrapNone/>' : '') +
    '<wp:docPr id="1" name="Box"/>' +
    '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    '<a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    '<wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    '<wps:cNvSpPr/><wps:spPr/><wps:txbx><w:txbxContent><w:p>' +
    content +
    '</w:p></w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic>' +
    (floating ? '</wp:anchor>' : '</wp:inline>') +
    '</w:drawing></w:r>'
  );
}

function documentWith(story: Story, table: boolean, equation = '') {
  const content = text('blue') + equation;
  const object =
    story === 'text box' ? box(content) : '<w:r><w:' + story + 'Reference w:id="2"/></w:r>';
  const paragraph = '<w:p>' + text('X') + object + '</w:p>';
  const body =
    (table
      ? '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
        '<w:tr><w:tc><w:p>' +
        text('Left') +
        '</w:p></w:tc><w:tc>' +
        paragraph +
        '</w:tc></w:tr></w:tbl>'
      : paragraph) +
    '<w:p>' +
    text('Tail') +
    '</w:p>';
  if (story === 'text box') return zipDocument(body);
  // w:footnoteReference (§17.11.14) and w:endnoteReference (§17.11.7)
  // use CT_FtnEdnRef. Their CT_FtnEdn bodies live in separate parts.
  const name = story + 's';
  const part = 'word/' + name + '.xml';
  const notes =
    '<w:' +
    name +
    ' xmlns:w="' +
    W +
    '">' +
    '<w:' +
    story +
    ' w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:' +
    story +
    '>' +
    '<w:' +
    story +
    ' w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:' +
    story +
    '>' +
    '<w:' +
    story +
    ' w:id="2"><w:p><w:r><w:' +
    story +
    'Ref/></w:r>' +
    content +
    '</w:p></w:' +
    story +
    '></w:' +
    name +
    '>';
  return zipDocument(body, {
    overrides:
      '<Override PartName="/' +
      part +
      '" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.' +
      name +
      '+xml"/>',
    documentRels:
      '<Relationships xmlns="' +
      REL +
      '"><Relationship Id="rId9" Type="' +
      R +
      '/' +
      name +
      '" Target="' +
      name +
      '.xml"/></Relationships>',
    extraXml: { [part]: notes },
  });
}

function content(pkg: OoxmlPackage, story: Story) {
  const result: string[] = [];
  for (const part of pkg.parts.values())
    walk(part.root, (node) => {
      if (node.kind === 'textValue') return;
      if (
        story === 'text box'
          ? node.localName === 'txbxContent'
          : node.kind === 'note' &&
            node.localName === story &&
            node.attributes.some((a) => a.localName === 'id' && a.value === '2')
      )
        result.push(nodeText(node));
    });
  return result;
}

async function verify(alice: Peer, bob: Peer, story: Story, want: string[]) {
  const late = await room.joinDetached(alice, 'late');
  for (const peer of [alice, bob, late]) {
    room.expectConverged(alice, peer);
    expect(content(room.packageOf(peer), story)).toEqual(want);
    const saved = readOoxmlPackage(await readCollaborationDocument(peer.ydoc));
    if (!saved.ok) throw new Error(saved.reason);
    expect(content(saved.package, story)).toEqual(want);
  }
  room.leave(late);
}

function edit(peer: Peer, story: Story, table = false) {
  const scope: StoryScope = story === 'text box' ? BODY : { kind: 'notesPart', noteKind: story };
  const paragraphId = room.paragraphIdAt(peer, story === 'text box' && !table ? 1 : 2, scope);
  room.apply(
    peer,
    [{ op: 'insertText', paragraphId, offset: story === 'text box' ? 0 : 1, text: 'XY' }],
    scope
  );
}

function clear(alice: Peer, table: boolean, block = false) {
  const paragraphId = room.paragraphIdAt(alice, table ? 1 : 0);
  const group = table ? alice.room.session.beginUndoGroup() : null;
  room.apply(alice, [
    block
      ? { op: 'deleteBlock', blockId: paragraphId }
      : { op: 'deleteText', paragraphId, start: 0, end: 2 },
  ]);
  if (group) {
    const cellIds: string[] = [];
    let tableId = '';
    walk(alice.store.bodyStore().part.root, (n) => {
      if (n.kind === 'table') tableId = n.id;
      if (n.kind === 'tableCell') cellIds.push(n.id);
    });
    room.apply(alice, [{ op: 'mergeTableCells', tableId, cellIds }]);
    group.end();
  }
}

function refuse(peer: Peer) {
  const before = Y.encodeStateAsUpdate(peer.ydoc);
  const session = peer.room.session;
  expect(session.canRedo()).toBe(false);
  expect(session.redo()).toBe(false);
  expect(Y.encodeStateAsUpdate(peer.ydoc)).toEqual(before);
}

for (const story of ['text box', 'footnote', 'endnote'] as const) {
  for (const table of [false, true]) {
    // Undo restores the text box (txbxContent, CT_TxbxContent, §20.4.2.38) or
    // the note (w:footnote and w:endnote, CT_FtnEdn, §17.11.10 and §17.11.2).
    test.each([false, true])(
      'redo protects typing in a restored ' +
        story +
        (table ? ' after a cell merge' : '') +
        ' (interrupt repair: %s)',
      async (interrupt) => {
        const { alice, bob, pause, resume } = await room.pair(documentWith(story, table));
        const history = alice.room.session;
        clear(alice, table);
        await verify(alice, bob, story, []);
        if (interrupt) interruptUndo(recordsOf(alice), () => history.undo(), 2);
        else expect(history.undo()).toBe(true);
        await verify(alice, bob, story, ['blue']);
        expect(history.canRedo()).toBe(true);
        pause();
        edit(bob, story, table);
        resume();
        await verify(alice, bob, story, ['XYblue']);
        refuse(alice);
        await verify(alice, bob, story, ['XYblue']);
        expect(bob.room.session.undo()).toBe(true);
        expect(history.canRedo()).toBe(true);
        expect(history.redo()).toBe(true);
        await verify(alice, bob, story, []);
        expect(history.undo()).toBe(true);
        expect(bob.room.session.redo()).toBe(true);
        refuse(alice);
        await verify(alice, bob, story, ['XYblue']);
      }
    );
  }
  test(
    'full state keeps the restored ' + story + ' when delivery stops during repair',
    async () => {
      const { alice, bob } = await room.pair(documentWith(story, false));
      clear(alice, false);
      const session = alice.room.session;
      interruptUndo(recordsOf(alice), () => session.undo(), 2, 'afterTransactionCleanup');
      await Promise.resolve();
      expect(session.status()).toBe('error');
      refuse(alice);
      Y.applyUpdate(bob.ydoc, Y.encodeStateAsUpdate(alice.ydoc), 'join');
      await verify(alice, bob, story, ['blue']);
    }
  );

  test('typing arrives before undo of a deleted ' + story, async () => {
    const { alice, bob, pause, resume } = await room.pair(documentWith(story, false));
    pause();
    clear(alice, false, story === 'text box');
    edit(bob, story);
    resume();
    expect(alice.room.session.undo()).toBe(true);
    await verify(alice, bob, story, ['XYblue']);
    refuse(alice);
    expect(bob.room.session.undo()).toBe(true);
    expect(alice.room.session.redo()).toBe(true);
    await verify(alice, bob, story, []);
  });

  test('redo distinguishes replacement letters in a restored ' + story, async () => {
    const { alice, bob } = await room.pair(documentWith(story, false));
    const history = alice.room.session;
    clear(alice, false);
    expect(history.undo()).toBe(true);
    expect(history.canRedo()).toBe(true);
    const scope: StoryScope = story === 'text box' ? BODY : { kind: 'notesPart', noteKind: story };
    const paragraphId = room.paragraphIdAt(bob, story === 'text box' ? 1 : 2, scope);
    const start = story === 'text box' ? 0 : 1;
    const replacement = bob.room.session.beginUndoGroup();
    room.apply(bob, [{ op: 'deleteText', paragraphId, start, end: start + 1 }], scope);
    room.apply(bob, [{ op: 'insertText', paragraphId, offset: start, text: 'b' }], scope);
    replacement.end();
    await verify(alice, bob, story, ['blue']);
    refuse(alice);
    expect(bob.room.session.undo()).toBe(true);
    expect(history.canRedo()).toBe(true);
    expect(history.redo()).toBe(true);
    await verify(alice, bob, story, []);
  });

  test(
    'redo distinguishes a received equation from earlier edits in a restored ' + story,
    async () => {
      const { alice, bob } = await room.pair(documentWith(story, false, formula));
      const history = alice.room.session;
      const scope: StoryScope =
        story === 'text box' ? BODY : { kind: 'notesPart', noteKind: story };
      const paragraphId = room.paragraphIdAt(alice, story === 'text box' ? 1 : 2, scope);
      const start = story === 'text box' ? 0 : 1;
      const group = history.beginUndoGroup();
      room.apply(alice, [{ op: 'deleteText', paragraphId, start, end: start + 2 }], scope);
      setEquation(alice, scope, 'x^2');
      clear(alice, false);
      group.end();
      expect(history.undo()).toBe(true);
      await verify(alice, bob, story, ['bluex']);
      expect(history.canRedo()).toBe(true);
      setEquation(bob, scope, 'x+y');
      refuse(alice);
      await verify(alice, bob, story, ['bluex+y']);
      expect(bob.room.session.undo()).toBe(true);
      expect(history.redo()).toBe(true);
      await verify(alice, bob, story, []);
    }
  );

  test('redo deletes a restored ' + story + ' after unrelated typing', async () => {
    const { alice, bob } = await room.pair(documentWith(story, false));
    const history = alice.room.session;
    clear(alice, false);
    expect(history.undo()).toBe(true);
    const paragraphId = room.paragraphIdAt(bob, story === 'text box' ? 2 : 1);
    room.apply(bob, [{ op: 'insertText', paragraphId, offset: 4, text: '!' }]);
    expect(history.canRedo()).toBe(true);
    expect(history.redo()).toBe(true);
    await verify(alice, bob, story, []);
    expect(nodeText(alice.store.bodyStore().part.root)).toBe('Tail!');
  });
}

// A table (w:tbl, CT_Tbl, §17.4.37), row (w:tr, CT_Row, §17.4.78),
// or block control (w:sdt, CT_SdtBlock, §17.5.2.29) can leave the
// document without an edit to the paragraph that holds the drawing.
for (const kind of ['table', 'row', 'control']) {
  test('redo checks the text box inside a restored ' + kind, async () => {
    const control = kind === 'control';
    const paragraph = '<w:p>' + box(text('blue')) + '</w:p>';
    const host = control
      ? '<w:sdt><w:sdtPr/><w:sdtContent>' + paragraph + '</w:sdtContent></w:sdt>'
      : '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>' +
        paragraph +
        '</w:tc></w:tr><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>';
    const { alice, bob } = await room.pair(zipDocument(host + '<w:p>' + text('Tail') + '</w:p>'));
    const history = alice.room.session;
    const ids = new Map<string, string>();
    walk(alice.store.bodyStore().part.root, (n) => {
      if (n.kind !== 'textValue' && !ids.has(n.localName)) ids.set(n.localName, n.id);
    });
    const tableId = ids.get('tbl')!;
    if (control)
      room.apply(alice, [
        { op: 'removeContentControl', controlId: ids.get('sdt')!, keepContent: false },
      ]);
    else if (kind === 'table') room.apply(alice, [{ op: 'deleteBlock', blockId: tableId }]);
    else room.apply(alice, [{ op: 'deleteTableRow', tableId, rowId: ids.get('tr')! }]);
    await verify(alice, bob, 'text box', []);
    expect(history.undo()).toBe(true);
    expect(history.canRedo()).toBe(true);
    edit(bob, 'text box');
    refuse(alice);
    await verify(alice, bob, 'text box', ['XYblue']);
    expect(bob.room.session.undo()).toBe(true);
    expect(history.redo()).toBe(true);
    await verify(alice, bob, 'text box', []);
  });
}

// wp:posOffset (ST_PositionOffset, §20.4.2.12) and wp:align (ST_AlignH,
// §20.4.2.1 or ST_AlignV, §20.4.2.2) can change independently of the text.
for (const placement of ['offset', 'aligned'] as const) {
  for (const when of ['before', 'after'] as const) {
    test('redo after a peer moves the ' + placement + ' box ' + when + ' undo', async () => {
      const input = zipDocument(
        '<w:p>' + text('X') + box(text('blue'), placement) + '</w:p><w:p>' + text('Tail') + '</w:p>'
      );
      const { alice, bob, pause, resume } = await room.pair(input);
      const history = alice.room.session;
      if (when === 'before') pause();
      clear(alice, false);
      if (when === 'after') expect(history.undo()).toBe(true);
      let drawingNodeId = '';
      walk(bob.store.bodyStore().part.root, (node) => {
        if (node.kind === 'drawing') drawingNodeId = node.id;
      });
      room.apply(bob, [
        {
          op: 'positionDrawing',
          drawingNodeId,
          position: { horizontalEmu: 7000, verticalEmu: 8000 },
        },
      ]);
      if (when === 'before') {
        resume();
        expect(history.undo()).toBe(true);
      }
      const offsets: string[] = [];
      walk(alice.store.bodyStore().part.root, (node) => {
        if (node.kind !== 'textValue' && node.localName === 'posOffset')
          offsets.push(nodeText(node));
      });
      expect(offsets).toEqual(['7000', '8000']);
      await verify(alice, bob, 'text box', ['blue']);
      expect(history.canRedo()).toBe(true);
      expect(history.redo()).toBe(true);
      await verify(alice, bob, 'text box', []);
      expect(history.undo()).toBe(true);
      expect(bob.room.session.undo()).toBe(true);
      expect(history.canRedo()).toBe(true);
      edit(bob, 'text box');
      refuse(alice);
      await verify(alice, bob, 'text box', ['XYblue']);
    });
  }
}

test('redo keeps a tab inserted inside the restored box', async () => {
  const { alice, bob } = await room.pair(documentWith('text box', false));
  const history = alice.room.session;
  clear(alice, false);
  expect(history.undo()).toBe(true);
  // A tab (w:tab, CT_Empty, §17.3.3.32) has no letter identity.
  room.apply(bob, [{ op: 'insertTab', paragraphId: room.paragraphIdAt(bob, 1), offset: 2 }]);
  refuse(alice);
  await verify(alice, bob, 'text box', ['blue']);
  const reopened = readOoxmlPackage(await readCollaborationDocument(alice.ydoc));
  if (!reopened.ok) throw new Error(reopened.reason);
  let tabs = 0;
  for (const part of reopened.package.parts.values())
    walk(part.root, (node) => {
      if (node.kind !== 'textValue' && node.localName === 'tab') tabs++;
    });
  expect(tabs).toBe(1);
  expect(bob.room.session.undo()).toBe(true);
  expect(history.redo()).toBe(true);
  await verify(alice, bob, 'text box', []);
});
