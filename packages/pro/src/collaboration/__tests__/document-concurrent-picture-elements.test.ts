/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants edit one picture before either receives the other's change, and each edit
// creates an element that ECMA-376 Part 1 allows once:
// - a crop is `a:srcRect` (§20.1.8.55) in `pic:blipFill` (`CT_BlipFillProperties`, §20.2.2.1);
// - a turn or flip is `a:xfrm` (§20.1.7.6) in `pic:spPr` (`CT_ShapeProperties`, §20.2.2.6);
// - a lock is `a:graphicFrameLocks` (§20.1.2.2.19) in `wp:cNvGraphicFramePr` (§20.4.2.4);
// - a link is `a:hlinkClick` (§21.1.2.3.5) in `wp:docPr` (`CT_NonVisualDrawingProps`, §20.4.2.5).
//
// Two crops or two turns made a typed picture invalid, and the session ended for the room.
// A wrap change next to one of these edits did the same, because it writes a new `wp:anchor`.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  readOoxmlPackage,
  serializeOoxmlPart,
  writeOoxmlPackage,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { BODY, createPeerHarness, walk, zipDocument, type Peer } from './document-peer-support.ts';

type Harness = ReturnType<typeof createPeerHarness>;
let harness: Harness;
afterEach(() => harness.cleanup());

/** Concurrent inserts order by Yjs client id, so each order shows another participant's copy. */
const ORDERS = {
  'the first participant sorts first': { alice: 1, bob: 2, late: 3 },
  'the second participant sorts first': { alice: 2, bob: 1, late: 3 },
};

const DRAWINGML = 'http://schemas.openxmlformats.org/drawingml/2006';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NAMESPACES =
  `xmlns:wp="${DRAWINGML}/wordprocessingDrawing" xmlns:a="${DRAWINGML}/main" ` +
  `xmlns:pic="${DRAWINGML}/picture" ` +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"';

const PICTURE =
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>';
const ALTERNATE =
  `<mc:AlternateContent><mc:Choice Requires="wps">${PICTURE}</mc:Choice>` +
  `<mc:Fallback>${PICTURE}</mc:Fallback></mc:AlternateContent>`;
const PROPERTIES = '<wp:docPr id="1" name="Picture"/><wp:cNvGraphicFramePr/>';
const graphic = (content: string) =>
  `<a:graphic><a:graphicData uri="${DRAWINGML}/picture">${content}</a:graphicData></a:graphic>`;
const inline = (content: string) =>
  `<wp:inline><wp:extent cx="381000" cy="1143000"/>${PROPERTIES}${graphic(content)}</wp:inline>`;

const DRAWINGS = {
  'an inline picture': inline(PICTURE),
  'a floating picture':
    '<wp:anchor simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `<wp:extent cx="381000" cy="1143000"/><wp:wrapNone/>${PROPERTIES}${graphic(PICTURE)}</wp:anchor>`,
  'a picture in alternate content': inline(ALTERNATE),
  // `wp:cNvGraphicFramePr` is optional in `CT_Inline` (§20.4.2.8), so a lock creates it.
  'a picture without frame properties': inline(PICTURE).replace('<wp:cNvGraphicFramePr/>', ''),
};
type Drawing = keyof typeof DRAWINGS;
const cases = (Object.keys(DRAWINGS) as Drawing[]).flatMap((drawing) =>
  (Object.keys(ORDERS) as (keyof typeof ORDERS)[]).map((order) => [drawing, order] as const)
);

const fixture = (drawing: string) =>
  zipDocument(
    `<w:p><w:r><w:drawing ${NAMESPACES}>${drawing}</w:drawing></w:r></w:p>` +
      '<w:p><w:r><w:t>Tail</w:t></w:r></w:p>',
    {
      overrides: '<Default Extension="png" ContentType="image/png"/>',
      documentRels:
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        `<Relationship Id="rId1" Type="${OFFICE}/image" Target="media/image1.png"/></Relationships>`,
      extraXml: { 'word/media/image1.png': 'image' },
    }
  );

function drawingId(peer: Peer): string {
  let id = '';
  walk(peer.store.bodyStore().part.root, (node) => {
    if (id === '' && node.kind === 'drawing') id = node.id;
  });
  if (id === '') throw new Error('no drawing');
  return id;
}

const crop = (peer: Peer, left: number) =>
  harness.apply(peer, [
    {
      op: 'cropDrawing',
      drawingNodeId: drawingId(peer),
      crop: { left, top: 0, right: 0, bottom: 0 },
    },
  ]);
const turn = (peer: Peer, action: 'rotateCW' | 'rotateCCW') =>
  harness.apply(peer, [{ op: 'transformDrawing', drawingNodeId: drawingId(peer), action }]);
const lock = (peer: Peer, locks: Extract<TreeDocOp, { op: 'setDrawingLocks' }>['locks']) =>
  harness.apply(peer, [{ op: 'setDrawingLocks', drawingNodeId: drawingId(peer), locks }]);
function link(peer: Peer, href: string): void {
  const result = peer.store.setDrawingMetadataWithHyperlink(BODY, drawingId(peer), '', '', href);
  if (!result.ok) throw new Error(result.detail ?? result.reason);
  peer.port.flushPendingJournals();
}

/** The drawing as saved, without the copy in `mc:Fallback`, which no edit writes. */
const xmlOf = (peer: Peer): string =>
  serializeOoxmlPart(peer.store.bodyStore().part).replace(/<mc:Fallback>.*<\/mc:Fallback>/s, '');
const crops = (peer: Peer) =>
  [...xmlOf(peer).matchAll(/<a:srcRect [^>]*\bl="(\d+)"/g)].map((m) => m[1]);
const turns = (peer: Peer) =>
  [...xmlOf(peer).matchAll(/<a:xfrm(?: rot="(\d+)")?/g)].map((m) => m[1]);

function expectHealthy(...peers: Peer[]): void {
  for (const peer of peers) expect(peer.room.session.status()).toBe('ready');
  for (const peer of peers.slice(1)) harness.expectConverged(peers[0]!, peer);
}

/** A participant who joins now sees the same document, and it opens after a save. */
async function expectOpens(alice: Peer, bob: Peer): Promise<void> {
  const late = await harness.join(bob, 'late');
  expectHealthy(alice, bob, late);
  const saved = readOoxmlPackage(writeOoxmlPackage(late.store.currentPackage()));
  if (!saved.ok) throw new Error('the saved document did not open');
}

/** Both edits, made apart. */
async function race(drawing: Drawing, first: (peer: Peer) => void, second: (peer: Peer) => void) {
  const pair = await harness.pair(fixture(DRAWINGS[drawing]));
  pair.pause();
  first(pair.alice);
  second(pair.bob);
  pair.resume();
  expectHealthy(pair.alice, pair.bob);
  return pair;
}

const EDITS: Record<string, readonly [string, (peer: Peer) => void, (peer: Peer) => void]> = {
  crops: ['<a:srcRect', (peer) => crop(peer, 10_000), (peer) => crop(peer, 20_000)],
  turns: ['<a:xfrm', (peer) => turn(peer, 'rotateCW'), (peer) => turn(peer, 'rotateCCW')],
  locks: [
    '<a:graphicFrameLocks',
    (peer) => lock(peer, { changeAspect: true }),
    (peer) => lock(peer, { move: true }),
  ],
  links: [
    '<a:hlinkClick',
    (peer) => link(peer, 'https://example.com/one'),
    (peer) => link(peer, 'https://example.com/two'),
  ],
};

describe.each(cases)('two participants edit %s at once, %s', (drawing, order) => {
  beforeEach(() => {
    harness = createPeerHarness('concurrent-picture-elements-room', undefined, ORDERS[order]);
  });

  test.each(Object.keys(EDITS))('two %s leave one', async (name) => {
    const [element, first, second] = EDITS[name]!;
    const { alice, bob } = await race(drawing, first, second);
    expect(xmlOf(alice).split(element)).toHaveLength(2);
    await expectOpens(alice, bob);
  });

  // A turn can also create `wp:effectExtent` (`CT_EffectExtent`, §20.4.2.6) in the drawing.
  test('two turns that keep their room leave one room, and undo removes it', async () => {
    const room = (peer: Peer, action: 'rotateCW' | 'rotateCCW') =>
      harness.apply(peer, [
        { op: 'transformDrawing', drawingNodeId: drawingId(peer), action, turnRoom: 'effect' },
      ]);
    const { alice, bob } = await race(
      drawing,
      (peer) => room(peer, 'rotateCW'),
      (peer) => room(peer, 'rotateCCW')
    );
    // The frame is 30 by 90 pt, so a quarter turn reaches 30 pt past the left and the right.
    const effect = '<wp:effectExtent b="0" l="381000" r="381000" t="0"/>';
    const effects = (): string[] => xmlOf(alice).match(/<wp:effectExtent [^>]*>/g) ?? [];
    expect(effects()).toEqual([effect]);
    // The next turn of either participant takes the room away again.
    room(bob, 'rotateCW');
    expectHealthy(alice, bob);
    expect(effects().join()).not.toContain('381000');
    for (const peer of [bob, alice, bob]) peer.room.session.undo();
    expectHealthy(alice, bob);
    expect(effects()).toEqual([]);
  });

  test('a turn and a wrap change that keep the room converge, and undo returns the file', async () => {
    const wrap = drawing === 'a floating picture' ? 'inline' : 'square';
    const { alice, bob } = await race(
      drawing,
      (peer) =>
        harness.apply(peer, [
          {
            op: 'transformDrawing',
            drawingNodeId: drawingId(peer),
            action: 'rotateCW',
            turnRoom: 'effect',
          },
        ]),
      (peer) =>
        harness.apply(peer, [
          { op: 'setDrawingWrap', drawingNodeId: drawingId(peer), wrap, turnRoom: 'effect' },
        ])
    );
    expect(xmlOf(alice).match(/<wp:effectExtent /g) ?? []).toHaveLength(1);
    expect(xmlOf(alice)).toContain('rot="5400000"');
    await expectOpens(alice, bob);
    // The next edit of each participant reaches the merged drawing.
    for (const peer of [alice, bob]) {
      crop(peer, 10_000);
      expectHealthy(alice, bob);
      expect(crops(alice)).toEqual(['10000']);
      peer.room.session.undo();
      expectHealthy(alice, bob);
      expect(crops(alice)).toEqual([]);
    }
    for (const peer of [bob, alice]) peer.room.session.undo();
    expectHealthy(alice, bob);
    expect(xmlOf(alice)).not.toContain('<wp:effectExtent');
  });

  // The wrap change writes a new `wp:anchor` (`CT_Anchor`, §20.4.2.3), whose children have an order.
  test('a lock and a wrap change converge, and the saved document opens', async () => {
    const { alice, bob } = await race(
      drawing,
      (peer) => lock(peer, { move: true }),
      (peer) =>
        harness.apply(peer, [
          { op: 'setDrawingWrap', drawingNodeId: drawingId(peer), wrap: 'square' },
        ])
    );
    expect(xmlOf(alice)).toMatch(/<wp:docPr .*<wp:cNvGraphicFramePr>.*noMove="1".*<a:graphic>/s);
    await expectOpens(alice, bob);
  });

  test('undo of the shown crop shows the other one, and redo returns one', async () => {
    const { alice, bob } = await race(
      drawing,
      (peer) => crop(peer, 10_000),
      (peer) => crop(peer, 20_000)
    );
    const shown = crops(alice)[0];
    const [author, other] = shown === '10000' ? [alice, bob] : [bob, alice];
    author.room.session.undo();
    expectHealthy(alice, bob);
    expect(crops(alice)).toEqual([shown === '10000' ? '20000' : '10000']);
    author.room.session.redo();
    expectHealthy(alice, bob);
    expect(crops(alice)).toHaveLength(1);
    author.room.session.undo();
    other.room.session.undo();
    expectHealthy(alice, bob);
    expect(crops(alice)).toEqual([]);
  });

  test('the next crop and turn of each participant show for both', async () => {
    const { alice, bob } = await race(
      drawing,
      (peer) => {
        crop(peer, 10_000);
        turn(peer, 'rotateCW');
      },
      (peer) => {
        crop(peer, 20_000);
        turn(peer, 'rotateCW');
      }
    );
    expect(turns(alice)).toEqual(['5400000']);
    for (const [peer, left] of [
      [alice, 30_000],
      [bob, 40_000],
    ] as const) {
      crop(peer, left);
      turn(peer, 'rotateCW');
      expectHealthy(alice, bob);
      expect([crops(alice), crops(bob)]).toEqual([[String(left)], [String(left)]]);
    }
    expect(turns(bob)).toEqual(['16200000']);
  });

  test('a crop while the other participant deletes the picture converges', async () => {
    const { alice } = await race(
      drawing,
      (peer) => crop(peer, 10_000),
      (peer) => harness.apply(peer, [{ op: 'deleteDrawing', drawingNodeId: drawingId(peer) }])
    );
    expect(xmlOf(alice)).not.toContain('<w:drawing');
  });
});

// `CT_Inline` (§20.4.2.8) is a sequence. A file can break it, and an edit keeps the file's order.
test.each(['turn', 'lock'])(
  'a %s in a drawing with another child order converges',
  async (edit) => {
    harness = createPeerHarness('picture-file-order-room');
    const extent = '<wp:extent cx="381000" cy="1143000"/>';
    const docPr = '<wp:docPr id="1" name="Picture"/>';
    const frame = edit === 'turn' ? '<wp:cNvGraphicFramePr/>' : '';
    const { alice, bob } = await harness.pair(
      fixture(`<wp:inline>${docPr}${extent}${graphic(PICTURE)}${frame}</wp:inline>`)
    );
    if (edit === 'lock') lock(alice, { move: true });
    else
      harness.apply(alice, [
        {
          op: 'transformDrawing',
          drawingNodeId: drawingId(alice),
          action: 'rotateCW',
          turnRoom: 'effect',
        },
      ]);
    expectHealthy(alice, bob);
    expect(xmlOf(alice)).toMatch(/<wp:docPr .*<wp:extent /s);
    expect(xmlOf(alice)).toContain(edit === 'turn' ? '<wp:effectExtent ' : 'noMove="1"');
    await expectOpens(alice, bob);
    alice.room.session.undo();
    expectHealthy(alice, bob);
  }
);

// Where layout gives a turned picture its turned box, `wp:effectExtent` (§20.4.2.6) holds what the
// picture takes past that box, so a quarter turn of a tilted picture swaps the sides.
test('a quarter turn and a crop of a tilted picture converge with one room', async () => {
  harness = createPeerHarness('tilted-picture-room');
  // 30 by 90 pt at 30 degrees reaches 20.49 pt past the sides, and 1.47 pt past the top.
  const tilted = inline(
    PICTURE.replace(
      '<pic:spPr>',
      '<pic:spPr><a:xfrm rot="1800000"><a:off x="0" y="0"/><a:ext cx="381000" cy="1143000"/></a:xfrm>'
    )
  ).replace('<wp:docPr', '<wp:effectExtent l="260228" t="18684" r="260228" b="18684"/><wp:docPr');
  const { alice, bob, pause, resume } = await harness.pair(fixture(tilted));
  const effects = () => xmlOf(bob).match(/<wp:effectExtent [^>]*>/g);
  const before = effects();
  pause();
  harness.apply(alice, [
    {
      op: 'transformDrawing',
      drawingNodeId: drawingId(alice),
      action: 'rotateCW',
      turnRoom: 'box',
    },
  ]);
  crop(bob, 10_000);
  resume();
  expectHealthy(alice, bob);
  expect(effects()).toEqual(['<wp:effectExtent b="260228" l="18684" r="18684" t="260228"/>']);
  expect(xmlOf(bob)).toContain('rot="7200000"');
  expect(crops(alice)).toEqual(['10000']);
  await expectOpens(alice, bob);
  alice.room.session.undo();
  expectHealthy(alice, bob);
  expect(effects()).toEqual(before);
  alice.room.session.redo();
  expectHealthy(alice, bob);
  expect(xmlOf(bob)).toContain('rot="7200000"');
});
