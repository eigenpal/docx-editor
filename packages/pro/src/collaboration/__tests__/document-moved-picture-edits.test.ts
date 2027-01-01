/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// A move of a picture in the line takes its `w:drawing` (CT_Drawing, ECMA-376 Part 1
// §17.3.3.9) to the text of another paragraph (`w:p`, CT_P, §17.3.1.22) and keeps its
// identity. A text wrap change right after it replaces `wp:inline` (CT_Inline, §20.4.2.8) with
// `wp:anchor` (CT_Anchor, §20.4.2.3) and rewrites that paragraph. The rewrite still looked for
// the picture in the paragraph it left, so it took the picture from every other participant.
//
// A join leaves the shared text of the paragraph that went. A picture that another participant
// moves into that paragraph at the same time shows from there in the paragraph that stays, also
// when it has no character before it, and also when a second move put the picture elsewhere.
//
// A deletion of a paragraph deletes the pictures in it. A picture that another participant
// moved out at the same time stays where they put it. A deletion of the picture alone stands.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlElement,
  type OoxmlPackage,
  type StoryScope,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import {
  BODY,
  createPeerHarness,
  nodeText,
  W,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const ORDERS = [
  { label: 'alice has the lower client ID', ids: { alice: 10, bob: 20, carol: 30 } },
  { label: 'alice has the higher client ID', ids: { alice: 20, bob: 10, carol: 30 } },
] as const;

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const DRAWINGML = 'http://schemas.openxmlformats.org/drawingml/2006';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PICTURE =
  `<w:drawing xmlns:wp="${DRAWINGML}/wordprocessingDrawing" xmlns:a="${DRAWINGML}/main" ` +
  `xmlns:pic="${DRAWINGML}/picture"><wp:inline><wp:extent cx="381000" cy="1143000"/>` +
  '<wp:docPr id="1" name="Picture"/><wp:cNvGraphicFramePr/>' +
  `<a:graphic><a:graphicData uri="${DRAWINGML}/picture"><pic:pic>` +
  '<pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
const p = (text: string, picture = '') =>
  `<w:p><w:r><w:t>${text}</w:t></w:r>${picture && `<w:r>${picture}</w:r>`}</w:p>`;
const PARAGRAPHS = `${p('One', PICTURE)}${p('Two')}${p('Three')}`;
const relationships = (...entries: string[]) =>
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `${entries.join('')}</Relationships>`;
const IMAGE = `<Relationship Id="rId1" Type="${OFFICE}/image" Target="media/image1.png"/>`;
const PNG = '<Default Extension="png" ContentType="image/png"/>';

const body = (paragraphs: string) => ({
  scope: BODY,
  part: '/word/document.xml',
  bytes: zipDocument(`${paragraphs}<w:sectPr/>`, {
    overrides: PNG,
    documentRels: relationships(IMAGE),
    extraXml: { 'word/media/image1.png': 'image' },
  }),
});

/** The story that holds the picture, and a document with it. */
const STORIES = {
  body: body(PARAGRAPHS),
  long: body(`${PARAGRAPHS}${p('Four')}${p('Five')}`),
  last: body(`${p('One')}${p('Two')}${p('Three')}${p('Four')}${p('Five', PICTURE)}`),
  table: body(
    `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>` +
      `<w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>${p('One', PICTURE)}</w:tc></w:tr></w:tbl>` +
      `${p('Two')}${p('Three')}`
  ),
  header: {
    scope: { kind: 'headerFooter', rId: 'rId7' },
    part: '/word/header1.xml',
    bytes: zipDocument(
      `${p('Body')}<w:sectPr><w:headerReference w:type="default" r:id="rId7"/></w:sectPr>`,
      {
        overrides:
          `${PNG}<Override PartName="/word/header1.xml" ` +
          'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
        documentRels: relationships(
          `<Relationship Id="rId7" Type="${OFFICE}/header" Target="header1.xml"/>`
        ),
        extraXml: {
          'word/header1.xml': `<w:hdr xmlns:w="${W}" xmlns:r="${OFFICE}">${PARAGRAPHS}</w:hdr>`,
          'word/_rels/header1.xml.rels': relationships(IMAGE),
          'word/media/image1.png': 'image',
        },
      }
    ),
  },
} as const satisfies Record<string, { scope: StoryScope; part: string; bytes: Uint8Array }>;
type Story = keyof typeof STORIES;

function elements(root: OoxmlElement, localName: string): OoxmlElement[] {
  const found: OoxmlElement[] = [];
  walk(root, (node) => {
    if (node.kind !== 'textValue' && node.localName === localName) found.push(node);
  });
  return found;
}
const textOf = (paragraph: OoxmlElement): string => elements(paragraph, 't').map(nodeText).join('');

/** Each paragraph as its text and the placement of each picture in it, such as `Two inline`. */
const paragraphsOf = (pkg: OoxmlPackage, story: Story): string[] =>
  elements(pkg.parts.get(STORIES[story].part)!.root, 'p').map((paragraph) =>
    [
      textOf(paragraph),
      ...elements(paragraph, 'drawing').flatMap((drawing) =>
        (drawing.children as readonly OoxmlElement[]).map((placement) => placement.localName)
      ),
    ].join(' ')
  );

/** Each paragraph as its text, with `*` where a picture stands, such as `Two*Three`. */
const linesOf = (pkg: OoxmlPackage, story: Story): string[] =>
  elements(pkg.parts.get(STORIES[story].part)!.root, 'p').map((paragraph) => {
    let line = '';
    walk(paragraph, (node) => {
      if (node.kind === 'textValue') return;
      if (node.localName === 't') line += nodeText(node);
      else if (node.localName === 'drawing') line += '*';
    });
    return line;
  });

async function openRoom(ids: Readonly<Record<string, number>>, story: Story = 'body') {
  const harness = createPeerHarness('moved-picture-edits', { offlineEditing: true }, ids);
  cleanups.push(harness.cleanup);
  const pair = await harness.pair(STORIES[story].bytes);
  const { alice, bob } = pair;
  const rootOf = (peer: Peer) => harness.packageOf(peer).parts.get(STORIES[story].part)!.root;
  const apply = (peer: Peer, op: TreeDocOp) => harness.apply(peer, [op], STORIES[story].scope);
  /** Every replica, and the file each of them saves, has these paragraphs. */
  const expectShown = (paragraphs: readonly string[], ...others: Peer[]): void => {
    for (const peer of [alice, bob, ...others]) {
      expect(peer.room.session.status()).toBe('ready');
      harness.expectConverged(alice, peer);
      const pkg = harness.packageOf(peer);
      expect(paragraphsOf(pkg, story)).toEqual([...paragraphs]);
      const reopened = readOoxmlPackage(writeOoxmlPackage(pkg));
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(paragraphsOf(reopened.package, story)).toEqual([...paragraphs]);
    }
  };
  /** As `expectShown`, with the place of the picture in each line. */
  const expectLines = (lines: readonly string[], ...others: Peer[]): void => {
    for (const peer of [alice, bob, ...others]) {
      expect(peer.room.session.status()).toBe('ready');
      harness.expectConverged(alice, peer);
      const pkg = harness.packageOf(peer);
      expect(linesOf(pkg, story)).toEqual([...lines]);
      const reopened = readOoxmlPackage(writeOoxmlPackage(pkg));
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(linesOf(reopened.package, story)).toEqual([...lines]);
    }
  };
  /** Join the paragraph at `index` with the one after it. */
  const join = (peer: Peer, index: number) => {
    const [first, second] = elements(rootOf(peer), 'p').slice(index);
    apply(peer, { op: 'joinParagraphs', firstId: first!.id, secondId: second!.id });
  };
  const drawing = (peer: Peer) => elements(rootOf(peer), 'drawing')[0]!.id;
  /** Each edit is one undo step, also when it comes right after another. */
  const edit = (peer: Peer, op: (drawingNodeId: string) => TreeDocOp) => {
    (peer.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
    apply(peer, op(drawing(peer)));
  };
  const paragraph = (peer: Peer, text: string) =>
    elements(rootOf(peer), 'p').find((node) => textOf(node) === text)!.id;
  const move = (peer: Peer, text: string, offset = 0) => {
    const paragraphId = paragraph(peer, text);
    edit(peer, (drawingNodeId) => ({
      op: 'moveInlineDrawing',
      drawingNodeId,
      paragraphId,
      offset,
    }));
  };
  return { ...pair, harness, expectShown, expectLines, apply, paragraph, join, edit, move };
}

const square = (drawingNodeId: string): TreeDocOp => ({
  op: 'setDrawingWrap',
  drawingNodeId,
  wrap: 'square',
});
const EDITS: Record<string, { readonly op: (id: string) => TreeDocOp; readonly after: string }> = {
  'text wrap': { op: square, after: ' anchor' },
  crop: {
    op: (drawingNodeId) => ({
      op: 'cropDrawing',
      drawingNodeId,
      crop: { left: 10000, top: 0, right: 0, bottom: 0 },
    }),
    after: ' inline',
  },
  turn: {
    op: (drawingNodeId) => ({ op: 'transformDrawing', drawingNodeId, action: 'rotateCW' }),
    after: ' inline',
  },
  size: {
    op: (drawingNodeId) => ({
      op: 'resizeDrawing',
      drawingNodeId,
      extentEmu: { cx: 762000, cy: 762000 },
    }),
    after: ' inline',
  },
  delete: { op: (drawingNodeId) => ({ op: 'deleteDrawing', drawingNodeId }), after: '' },
};

for (const { label, ids } of ORDERS) {
  describe(`an edit of a picture right after its move: ${label}`, () => {
    for (const [name, { op, after }] of Object.entries(EDITS)) {
      const stories = ['body', 'header'] as const;
      test.each(stories)(`${name} by the participant who moved it, in the %s`, async (story) => {
        const room = await openRoom(ids, story);
        const { alice, expectShown, edit, move } = room;
        move(alice, 'Two');
        expectShown(['One', 'Two inline', 'Three']);
        edit(alice, op);
        expectShown(['One', `Two${after}`, 'Three']);

        alice.room.session.undo();
        expectShown(['One', 'Two inline', 'Three']);
        alice.room.session.undo();
        expectShown(['One inline', 'Two', 'Three']);
        alice.room.session.redo();
        alice.room.session.redo();
        expectShown(['One', `Two${after}`, 'Three'], await room.harness.join(room.bob, 'carol'));
      });
    }

    test('text wrap after two moves', async () => {
      const { alice, expectShown, edit, move } = await openRoom(ids);
      move(alice, 'Two');
      move(alice, 'Three');
      edit(alice, square);
      expectShown(['One', 'Two', 'Three anchor']);
    });

    for (const [name, { op, after }] of Object.entries(EDITS)) {
      for (const by of ['alice', 'bob'] as const) {
        test(`${name} by ${by} after a join of the paragraph the picture came to`, async () => {
          const room = await openRoom(ids);
          const { alice, bob, expectShown, apply, paragraph, edit, move } = room;
          room.pause();
          apply(alice, {
            op: 'joinParagraphs',
            firstId: paragraph(alice, 'Two'),
            secondId: paragraph(alice, 'Three'),
          });
          move(bob, 'Three', 1);
          room.resume();
          expectShown(['One', 'TwoThree inline']);

          edit(room[by], op);
          expectShown(['One', `TwoThree${after}`]);
          const carol = await room.harness.join(bob, 'carol');
          for (const peer of [alice, bob]) {
            const paragraphId = paragraph(peer, 'TwoThree');
            apply(peer, { op: 'insertText', paragraphId, offset: 0, text: 'x' });
            apply(peer, { op: 'deleteText', paragraphId, start: 0, end: 1 });
          }
          expectShown(['One', `TwoThree${after}`], carol);
        });
      }
    }

    test('text wrap while another participant types in both paragraphs', async () => {
      const room = await openRoom(ids);
      const { alice, bob, expectShown, apply, paragraph, edit, move } = room;
      room.pause();
      for (const text of ['One', 'Two']) {
        const paragraphId = paragraph(bob, text);
        apply(bob, { op: 'insertText', paragraphId, offset: 3, text: '!' });
      }
      move(alice, 'Two');
      edit(alice, square);
      room.resume();
      expectShown(['One!', 'Two! anchor', 'Three'], await room.harness.join(bob, 'carol'));
    });
  });
}

/** What alice does to the paragraph `Three` before the join, and how it reads then. */
const JOINED: Record<string, { readonly text: string; readonly ops: (id: string) => TreeDocOp[] }> =
  {
    'as it is in the file': { text: 'Three', ops: () => [] },
    'with typed text at the start': {
      text: 'xThree',
      ops: (paragraphId) => [{ op: 'insertText', paragraphId, offset: 0, text: 'x' }],
    },
    'with bold text at the start': {
      text: 'Three',
      ops: (paragraphId) => [
        {
          op: 'setRunProperties',
          paragraphId,
          start: 0,
          end: 2,
          properties: [{ localName: 'b', value: null }],
        },
      ],
    },
    'without its first character': {
      text: 'hree',
      ops: (paragraphId) => [{ op: 'deleteText', paragraphId, start: 0, end: 1 }],
    },
    'without its text': {
      text: '',
      ops: (paragraphId) => [{ op: 'deleteText', paragraphId, start: 0, end: 5 }],
    },
  };

for (const { label, ids } of ORDERS) {
  describe(`a picture moves into a paragraph another participant joins: ${label}`, () => {
    for (const [name, { text, ops }] of Object.entries(JOINED)) {
      for (const offset of new Set([0, Math.min(1, text.length), text.length])) {
        test(`the paragraph ${name}, at offset ${offset}`, async () => {
          const room = await openRoom(ids);
          const { alice, bob, expectLines, apply, paragraph, join, move } = room;
          for (const op of ops(paragraph(alice, 'Three'))) apply(alice, op);
          room.pause();
          join(alice, 1);
          move(bob, text, offset);
          room.resume();
          const joined = `Two${text.slice(0, offset)}*${text.slice(offset)}`;
          expectLines(['One', joined], await room.harness.join(bob, 'carol'));
          // The next edit writes the paragraph again.
          apply(alice, {
            op: 'insertText',
            paragraphId: paragraph(alice, `Two${text}`),
            offset: 0,
            text: 'y',
          });
          expectLines(['One', `y${joined}`]);
        });
      }
    }

    test('in a header', async () => {
      const room = await openRoom(ids, 'header');
      room.pause();
      room.join(room.alice, 1);
      room.move(room.bob, 'Three');
      room.resume();
      room.expectLines(['One', 'Two*Three'], await room.harness.join(room.bob, 'carol'));
    });

    test.each([0, 1, 5])('undo and redo of the join, offset %d', async (offset) => {
      const room = await openRoom(ids);
      const { alice, bob, expectLines, join, move } = room;
      const three = `${'Three'.slice(0, offset)}*${'Three'.slice(offset)}`;
      room.pause();
      join(alice, 1);
      move(bob, 'Three', offset);
      room.resume();
      alice.room.session.undo();
      expectLines(['One', 'Two', three]);
      alice.room.session.redo();
      expectLines(['One', `Two${three}`], await room.harness.join(bob, 'carol'));
    });

    test.each([0, 1, 5])('undo and redo of the move, offset %d', async (offset) => {
      const room = await openRoom(ids);
      const { alice, bob, expectLines, join, move } = room;
      room.pause();
      join(alice, 1);
      move(bob, 'Three', offset);
      room.resume();
      bob.room.session.undo();
      expectLines(['One*', 'TwoThree']);
      bob.room.session.redo();
      const three = `${'Three'.slice(0, offset)}*${'Three'.slice(offset)}`;
      expectLines(['One', `Two${three}`], await room.harness.join(bob, 'carol'));
    });

    test.each([0, 1, 5])(
      'undo and redo of the join, then of the move, offset %d',
      async (offset) => {
        const room = await openRoom(ids);
        const { alice, bob, expectLines, join, move } = room;
        const three = `${'Three'.slice(0, offset)}*${'Three'.slice(offset)}`;
        room.pause();
        join(alice, 1);
        move(bob, 'Three', offset);
        room.resume();
        alice.room.session.undo();
        alice.room.session.redo();
        for (let round = 0; round < 3; round += 1) {
          bob.room.session.undo();
          expectLines(['One*', 'TwoThree']);
          bob.room.session.redo();
          expectLines(['One', `Two${three}`]);
        }
        alice.room.session.undo();
        expectLines(['One', 'Two', three], await room.harness.join(bob, 'carol'));
      }
    );

    test('the participant who joins also moves the picture to another paragraph', async () => {
      const room = await openRoom(ids);
      const { alice, bob, expectLines, join, move } = room;
      room.pause();
      move(alice, 'Two');
      join(bob, 0);
      move(bob, 'Three', 5);
      room.resume();
      expectLines(['OneTwo', 'Three*']);
      // Each participant can still move the one picture.
      move(alice, 'OneTwo', 3);
      expectLines(['One*Two', 'Three']);
      move(bob, 'Three', 2);
      expectLines(['OneTwo', 'Th*ree'], await room.harness.join(bob, 'carol'));
    });

    test('the paragraph with one of two moves of the picture is deleted', async () => {
      const room = await openRoom(ids);
      const { alice, bob, expectLines, apply, paragraph, move } = room;
      room.pause();
      move(alice, 'Two', 1);
      move(bob, 'Three', 1);
      apply(bob, { op: 'deleteBlock', blockId: paragraph(bob, 'Two') });
      room.resume();
      expectLines(['One', 'T*hree']);
      bob.room.session.undo();
      room.harness.expectConverged(alice, bob);
      expect(linesOf(room.harness.packageOf(bob), 'body').join('/').match(/\*/g)).toHaveLength(1);
    });

    test.each([
      { at: 0, joined: 'ThreeFour*Five' },
      { at: 2, joined: 'ThreeFourFi*ve' },
      { at: 4, joined: 'ThreeFourFive*' },
    ])('two participants join in a row, offset $at', async ({ at, joined }) => {
      const room = await openRoom(ids, 'long');
      const { alice, bob, expectLines, join, move } = room;
      room.pause();
      move(alice, 'Five', at);
      join(alice, 2);
      join(bob, 3);
      room.resume();
      expectLines(['One', 'Two', joined], await room.harness.join(bob, 'carol'));
    });

    test.each([
      { shared: false, last: 'Two', lines: ['One', '*Two', 'Three', 'FourxFive'] },
      { shared: true, last: 'One', lines: ['*One', 'Two', 'Three', 'FourxFive'] },
      { shared: true, last: 'Two', lines: ['One', '*Two', 'Three', 'FourxFive'] },
    ])('text typed where the picture stood stays, $last, shared: $shared', async (step) => {
      const room = await openRoom(ids, 'long');
      const { alice, bob, expectLines, apply, paragraph, join, move } = room;
      if (!step.shared) room.pause();
      move(alice, 'Five', 0);
      if (step.shared) room.pause();
      move(alice, step.last, 0);
      apply(alice, {
        op: 'insertText',
        paragraphId: paragraph(alice, 'Five'),
        offset: 0,
        text: 'x',
      });
      join(bob, 3);
      room.resume();
      expectLines(step.lines, await room.harness.join(bob, 'carol'));
    });

    // The join copies the picture, and no stored field marks that copy. So the copy shows, at
    // the place the picture had.
    test.each([1, 2, 3, 4])('a move inside joined paragraph %s keeps one picture', async (at) => {
      const words = ['One', 'Two', 'Three', 'Four', 'Five'];
      const room = await openRoom(ids, 'long');
      const { alice, bob, expectLines, join, move } = room;
      const word = words[at]!;
      move(alice, word, word.length);
      room.pause();
      move(alice, word, 2);
      join(bob, at - 1);
      room.resume();
      words.splice(at - 1, 2, `${words[at - 1]}${word}*`);
      expectLines(words, await room.harness.join(bob, 'carol'));
    });

    test('a move out of the joined paragraph keeps one picture', async () => {
      const room = await openRoom(ids, 'long');
      const { alice, bob, expectLines, join, move } = room;
      move(alice, 'Three', 2);
      room.pause();
      move(alice, 'Five', 2);
      join(bob, 1);
      room.resume();
      expectLines(['One', 'TwoTh*ree', 'Four', 'Five'], await room.harness.join(bob, 'carol'));
    });

    test('the picture goes in front of text that a join brought', async () => {
      const room = await openRoom(ids, 'long');
      const { alice, bob, expectLines, join, move } = room;
      room.pause();
      join(alice, 2);
      move(alice, 'ThreeFour', 5);
      join(bob, 1);
      room.resume();
      expectLines(['One', 'TwoThree*Four', 'Five'], await room.harness.join(bob, 'carol'));
    });

    test.each([
      { at: 0, joined: 'Three*FourFive' },
      { at: 2, joined: 'ThreeFo*urFive' },
      { at: 4, joined: 'ThreeFour*Five' },
    ])('a join behind the picture keeps its order, offset $at', async ({ at, joined }) => {
      const room = await openRoom(ids, 'long');
      const { alice, bob, expectLines, join, move } = room;
      room.pause();
      move(alice, 'Four', at);
      join(alice, 3);
      join(bob, 2);
      room.resume();
      expectLines(['One', 'Two', joined], await room.harness.join(bob, 'carol'));
    });

    test.each([0, 2])('undo of a deletion that took the picture, offset %d', async (offset) => {
      const room = await openRoom(ids, 'long');
      const { alice, bob, expectLines, apply, paragraph, join, move } = room;
      const three = `${'Three'.slice(0, offset)}*${'Three'.slice(offset)}`;
      room.pause();
      move(alice, 'Three', offset);
      join(bob, 1);
      (bob.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
      apply(bob, { op: 'deleteBlock', blockId: paragraph(bob, 'One') });
      room.resume();
      bob.room.session.undo();
      expectLines(['One', `Two${three}`, 'Four', 'Five']);
      const paragraphId = paragraph(bob, 'TwoThree');
      apply(bob, { op: 'splitParagraph', paragraphId, offset: 3 });
      room.harness.expectConverged(alice, bob);
      expect(linesOf(room.harness.packageOf(bob), 'long').join('').split('*')).toHaveLength(2);
    });

    test('one of two moves of the picture goes to a paragraph that is joined', async () => {
      const room = await openRoom(ids, 'long');
      const { alice, bob, expectLines, apply, paragraph, join, move } = room;
      room.pause();
      move(alice, 'Two', 1);
      join(alice, 2);
      apply(bob, { op: 'deleteBlock', blockId: paragraph(bob, 'Two') });
      move(bob, 'Four', 1);
      room.resume();
      expectLines(['One', 'ThreeF*our', 'Five'], await room.harness.join(bob, 'carol'));
    });
    // Bob's deletion leaves his own edit no place until Alice's edits arrive. It then waited for
    // a character that a paragraph out of the document passes on, and he never saw it.
    test.each([
      { kind: 'text', lines: ['TwoThreexFour', 'Five*'] },
      { kind: 'picture', lines: ['TwoThree*Four', 'Five'] },
    ])('$kind that waits for a place shows for its author', async ({ kind, lines }) => {
      const room = await openRoom(ids, 'last');
      const { alice, bob, expectLines, apply, paragraph, join, move } = room;
      room.pause();
      join(alice, 0);
      join(alice, 1);
      const paragraphId = paragraph(alice, 'OneTwo');
      apply(alice, { op: 'splitParagraph', paragraphId, offset: 3 });
      join(bob, 1);
      apply(bob, { op: 'deleteBlock', blockId: paragraph(bob, 'One') });
      if (kind === 'picture') move(bob, 'Four');
      else {
        const four = paragraph(bob, 'Four');
        apply(bob, { op: 'insertText', paragraphId: four, offset: 0, text: 'x' });
      }
      room.resume();
      expectLines(lines, await room.harness.join(bob, 'carol'));
    });
  });
}

type Room = Awaited<ReturnType<typeof openRoom>>;
/** The edits of the two participants, by name, for `peer`. */
const editsOf = ({ apply, paragraph, move, join }: Room) => ({
  move: (peer: Peer, text: string) => move(peer, text, 1),
  remove: (peer: Peer, text: string) =>
    apply(peer, { op: 'deleteBlock', blockId: paragraph(peer, text) }),
  enter: (peer: Peer, text: string, offset: number) =>
    apply(peer, { op: 'splitParagraph', paragraphId: paragraph(peer, text), offset }),
  removePicture: (peer: Peer, text = 'One', start = 3) =>
    apply(peer, { op: 'deleteText', paragraphId: paragraph(peer, text), start, end: start + 1 }),
  join,
});
type Edits = ReturnType<typeof editsOf>;

/** What the participant who moves and the one who deletes do apart, and the lines after it. */
const DELETIONS: readonly {
  readonly name: string;
  readonly mover: (edits: Edits, peer: Peer) => void;
  readonly deleter: (edits: Edits, peer: Peer) => void;
  readonly lines: readonly string[];
}[] = [
  {
    name: 'a move stays when its old paragraph goes',
    mover: ({ move }, peer) => move(peer, 'Two'),
    deleter: ({ remove }, peer) => remove(peer, 'One'),
    lines: ['T*wo', 'Three'],
  },
  {
    name: 'a move and Enter beside the picture stay',
    mover: ({ move, enter }, peer) => {
      move(peer, 'Two');
      enter(peer, 'Two', 1);
    },
    deleter: ({ remove }, peer) => remove(peer, 'One'),
    lines: ['T', '*wo', 'Three'],
  },
  {
    name: 'a move and a join of its new paragraph stay',
    mover: ({ move, join }, peer) => {
      move(peer, 'Two');
      join(peer, 1);
    },
    deleter: ({ remove }, peer) => remove(peer, 'One'),
    lines: ['T*woThree'],
  },
  {
    name: 'two moves stay when the first paragraph goes',
    mover: ({ move }, peer) => {
      move(peer, 'Two');
      move(peer, 'Three');
    },
    deleter: ({ remove }, peer) => remove(peer, 'One'),
    lines: ['Two', 'T*hree'],
  },
  {
    name: 'two moves stay when both paragraphs they left go',
    mover: ({ move }, peer) => {
      move(peer, 'Two');
      move(peer, 'Three');
    },
    deleter: ({ remove }, peer) => {
      remove(peer, 'Two');
      remove(peer, 'One');
    },
    lines: ['T*hree'],
  },
  {
    name: 'a move, undone and redone, stays',
    mover: ({ move }, peer) => {
      move(peer, 'Two');
      peer.room.session.undo();
      peer.room.session.redo();
    },
    deleter: ({ remove }, peer) => remove(peer, 'One'),
    lines: ['T*wo', 'Three'],
  },
  {
    name: 'a picture that someone deletes alone goes',
    mover: ({ move }, peer) => move(peer, 'Two'),
    deleter: ({ removePicture }, peer) => removePicture(peer),
    lines: ['One', 'Two', 'Three'],
  },
  {
    name: 'a picture that someone deletes before its paragraph goes',
    mover: ({ move }, peer) => move(peer, 'Two'),
    deleter: ({ remove, removePicture }, peer) => {
      removePicture(peer);
      remove(peer, 'One');
    },
    lines: ['Two', 'Three'],
  },
  {
    name: 'a picture goes with the text that Enter moves',
    mover: ({ enter }, peer) => enter(peer, 'One', 2),
    deleter: ({ remove }, peer) => remove(peer, 'One'),
    lines: ['', 'Two', 'Three'],
  },
  {
    name: 'a picture alone behind Enter goes',
    mover: ({ enter }, peer) => enter(peer, 'One', 3),
    deleter: ({ remove }, peer) => remove(peer, 'One'),
    lines: ['', 'Two', 'Three'],
  },
  {
    name: 'a picture that someone moves and returns goes',
    mover: ({ move }, peer) => {
      move(peer, 'Two');
      move(peer, 'One');
    },
    deleter: ({ remove }, peer) => remove(peer, 'One'),
    lines: ['Two', 'Three'],
  },
  {
    name: 'a picture goes with both of its paragraphs',
    mover: ({ move }, peer) => move(peer, 'Two'),
    deleter: ({ remove }, peer) => {
      remove(peer, 'One');
      remove(peer, 'Two');
    },
    lines: ['Three'],
  },
];

/** A picture that someone deletes on its own, after the paragraph it left went, goes. */
const ALONE: readonly {
  readonly name: string;
  readonly before: (edits: Edits, mover: Peer, other: Peer, room: Room) => void;
  readonly offline: (edits: Edits, mover: Peer, other: Peer) => void;
  readonly lines: readonly string[];
}[] = [
  {
    name: 'a picture deleted after its old paragraph goes beside Enter',
    before: ({ move, remove }, mover, other) => {
      move(mover, 'Two');
      remove(other, 'One');
    },
    offline: ({ enter, removePicture }, mover, other) => {
      removePicture(other, 'Two', 1);
      enter(mover, 'Two', 1);
    },
    lines: ['T', 'wo', 'Three'],
  },
  {
    name: 'a picture deleted by the participant who moved it goes beside Enter',
    before: ({ move, remove }, mover) => {
      move(mover, 'Two');
      remove(mover, 'One');
    },
    offline: ({ enter, removePicture }, mover, other) => {
      removePicture(mover, 'Two', 1);
      enter(other, 'Two', 1);
    },
    lines: ['T', 'wo', 'Three'],
  },
  {
    name: 'a picture deleted with its new paragraph goes beside Enter',
    before: ({ move, remove }, mover, other) => {
      move(mover, 'Two');
      remove(other, 'One');
    },
    offline: ({ enter, remove }, mover, other) => {
      remove(other, 'Two');
      enter(mover, 'Two', 1);
    },
    lines: ['', 'Three'],
  },
  {
    name: 'a picture deleted after its old paragraph goes beside another move',
    before: ({ move, remove }, mover, other) => {
      move(mover, 'Two');
      remove(other, 'One');
    },
    offline: ({ move, removePicture }, mover, other) => {
      removePicture(other, 'Two', 1);
      move(mover, 'Three');
    },
    lines: ['Two', 'Three'],
  },
  {
    name: 'a picture that stayed once goes when someone deletes it',
    before: ({ move, remove }, mover, other, room) => {
      room.pause();
      move(mover, 'Two');
      remove(other, 'One');
      room.resume();
      room.expectLines(['T*wo', 'Three']);
    },
    offline: ({ enter, removePicture }, mover, other) => {
      removePicture(other, 'Two', 1);
      enter(mover, 'Two', 1);
    },
    lines: ['T', 'wo', 'Three'],
  },
];

for (const { label, ids } of ORDERS) {
  describe(`a deletion of the paragraph a picture leaves: ${label}`, () => {
    for (const { name, mover, deleter, lines } of DELETIONS) {
      test.each(['alice', 'bob'] as const)(`${name}, moved by %s`, async (by) => {
        const room = await openRoom(ids);
        const { alice, bob, expectLines } = room;
        const edits = editsOf(room);
        room.pause();
        mover(edits, by === 'alice' ? alice : bob);
        deleter(edits, by === 'alice' ? bob : alice);
        room.resume();
        expectLines(lines, await room.harness.join(bob, 'carol'));
      });

      // Each participant was offline, and sends one update with all of their edits.
      test.each(['mover', 'deleter'] as const)(
        `${name}, when the %s syncs first`,
        async (first) => {
          const room = await openRoom({ ...ids, alice: 1, carol: ids.alice, dave: ids.bob });
          const { alice, harness } = room;
          const carol = await harness.joinDetached(alice, 'carol');
          const dave = await harness.joinDetached(alice, 'dave');
          const edits = editsOf(room);
          mover(edits, carol);
          deleter(edits, dave);
          const send = (from: Peer, to: Peer) =>
            Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)));
          const order = first === 'mover' ? [carol, dave] : [dave, carol];
          for (const peer of order) send(peer, alice);
          for (const peer of [...order, ...order]) {
            send(alice, peer);
            send(peer, alice);
          }
          for (const peer of order) send(alice, peer);
          room.expectLines(lines, carol, dave, await harness.join(alice, 'erin'));
        }
      );
    }

    test('undo and redo by each participant', async () => {
      const room = await openRoom(ids);
      const { alice, bob, expectLines } = room;
      const edits = editsOf(room);
      room.pause();
      edits.move(alice, 'Two');
      edits.remove(bob, 'One');
      room.resume();
      bob.room.session.undo();
      expectLines(['One', 'T*wo', 'Three']);
      bob.room.session.redo();
      expectLines(['T*wo', 'Three']);
      alice.room.session.undo();
      expectLines(['Two', 'Three']);
      alice.room.session.redo();
      expectLines(['T*wo', 'Three']);
      alice.room.session.undo();
      bob.room.session.undo();
      expectLines(['One*', 'Two', 'Three'], await room.harness.join(bob, 'carol'));
    });

    // Only one of the two can write that the picture stays: the other one has left.
    test.each(['mover', 'deleter'] as const)('the %s leaves first', async (first) => {
      const room = await openRoom({ ...ids, alice: 1, carol: ids.alice, dave: ids.bob });
      const { alice, harness } = room;
      const carol = await harness.joinDetached(alice, 'carol');
      const dave = await harness.joinDetached(alice, 'dave');
      const edits = editsOf(room);
      edits.move(carol, 'Two');
      edits.remove(dave, 'One');
      const [leaves, stays] = first === 'mover' ? [carol, dave] : [dave, carol];
      const send = (from: Peer, to: Peer) =>
        Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)));
      send(leaves, alice);
      harness.leave(leaves);
      send(alice, stays);
      send(stays, alice);
      room.expectLines(['T*wo', 'Three'], stays, await harness.join(alice, 'erin'));
    });

    // The move is already in the room. Later one deletes the old paragraph and then the picture.
    for (const { name, before, offline, lines } of ALONE) {
      test.each(['alice', 'bob'] as const)(`${name}, moved by %s`, async (by) => {
        const room = await openRoom(ids);
        const { alice, bob, expectLines } = room;
        const edits = { ...editsOf(room), edit: room.edit };
        const [mover, other] = by === 'alice' ? [alice, bob] : [bob, alice];
        before(edits, mover, other, room);
        room.pause();
        offline(edits, mover, other);
        room.resume();
        expectLines(lines, await room.harness.join(bob, 'carol'));
      });
    }

    // One update can arrive while an earlier one of its author is still missing.
    test.each(['mover', 'deleter'] as const)(
      'a move stays while an earlier update of the %s is missing',
      async (late) => {
        const room = await openRoom({ ...ids, alice: 1, carol: ids.alice, dave: ids.bob });
        const { alice, harness, apply, paragraph } = room;
        const carol = await harness.joinDetached(alice, 'carol');
        const dave = await harness.joinDetached(alice, 'dave');
        const author = late === 'mover' ? carol : dave;
        const edits = editsOf(room);
        const since = (peer: Peer, from: Uint8Array) => Y.encodeStateAsUpdate(peer.ydoc, from);
        const start = Y.encodeStateVector(author.ydoc);
        const text = paragraph(author, 'Three');
        apply(author, { op: 'insertText', paragraphId: text, offset: 5, text: '!' });
        const missing = since(author, start);
        const typed = Y.encodeStateVector(author.ydoc);
        edits.move(carol, 'Two');
        edits.remove(dave, 'One');
        const other = author === carol ? dave : carol;
        // Each of them sends what it writes at once, as a live room does.
        let writes = 0;
        const relay = (from: Peer, to: Peer) => {
          const send = (update: Uint8Array, origin: unknown) => {
            if (origin === 'wire') return;
            writes += 1;
            if (writes > 50) throw new Error('the participants answer each other without end');
            Y.applyUpdate(to.ydoc, update, 'wire');
          };
          from.ydoc.on('update', send);
        };
        const first = since(author, typed);
        const second = since(other, start);
        relay(carol, dave);
        relay(dave, carol);
        Y.applyUpdate(author.ydoc, second, 'wire');
        Y.applyUpdate(other.ydoc, first, 'wire');
        Y.applyUpdate(other.ydoc, missing, 'wire');
        expect(writes).toBeLessThan(4);
        Y.applyUpdate(alice.ydoc, Y.encodeStateAsUpdate(carol.ydoc));
        room.expectLines(['T*wo', 'Three!'], carol, dave, await harness.join(alice, 'erin'));
      }
    );

    test('a deletion that arrives before the move writes little', async () => {
      const room = await openRoom(ids);
      const edits = editsOf(room);
      room.pause();
      edits.remove(room.bob, 'One');
      edits.move(room.alice, 'Two');
      let writes = 0;
      for (const peer of [room.alice, room.bob]) peer.ydoc.on('update', () => (writes += 1));
      room.resume();
      expect(writes).toBeLessThan(10);
      room.expectLines(['T*wo', 'Three'], await room.harness.join(room.bob, 'carol'));
    });

    test('two moves beside two splits show each letter once', async () => {
      const room = await openRoom(ids);
      const { alice, bob, move, apply, paragraph } = room;
      const split = (peer: Peer, offset: number) =>
        apply(peer, { op: 'splitParagraph', paragraphId: paragraph(peer, 'Three'), offset });
      room.pause();
      split(alice, 1);
      split(bob, 2);
      room.resume();
      room.expectLines(['One*', 'Two', 'T', 'h', 'ree']);
      room.pause();
      move(alice, 'h');
      move(bob, 'T', 1);
      room.resume();
      room.expectLines(['One', 'Two', 'T*', 'h', 'ree'], await room.harness.join(bob, 'carol'));
    });

    test('a move in a header', async () => {
      const room = await openRoom(ids, 'header');
      const edits = editsOf(room);
      room.pause();
      edits.move(room.alice, 'Two');
      edits.remove(room.bob, 'One');
      room.resume();
      room.expectLines(['T*wo', 'Three'], await room.harness.join(room.bob, 'carol'));
    });

    test('a move out of a table that goes', async () => {
      const room = await openRoom(ids, 'table');
      const { alice, bob, harness } = room;
      const edits = editsOf(room);
      const [table] = elements(harness.packageOf(bob).parts.get(STORIES.table.part)!.root, 'tbl');
      room.pause();
      edits.move(alice, 'Two');
      room.apply(bob, { op: 'deleteBlock', blockId: table!.id });
      room.resume();
      room.expectLines(['T*wo', 'Three'], await harness.join(bob, 'carol'));
      bob.room.session.undo();
      room.expectLines(['One', 'T*wo', 'Three']);
    });
  });
}
