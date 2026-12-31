/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An inline group that holds only a picture, turned 90 degrees, in two sessions. Both people
// see the line as tall as the turned group (`wp:inline`, ECMA-376 Part 1, 20.4.2.8, and
// `wpg:grpSpPr/a:xfrm/@rot`, 20.1.7.5) through concurrent edits, undo, redo and a save.
import { expect, test } from 'bun:test';
import { linesOf } from '@docx-editor.dev/core/layout';
import {
  mountPaginatedSurface,
  type PaginatedSurface,
} from '../../../../core/src/editor/paginated-surface.ts';
import {
  floatRun,
  text,
  turnedFloatDocx,
} from '../../../../core/src/layout/__tests__/turned-float-fixture.ts';
import { createPeerHarness, type Peer } from './document-peer-support.ts';

const group = floatRun({
  kind: 'picture-group',
  rot: 5_400_000,
  size: { width: 120, height: 80 },
  inline: true,
});
const DOCUMENT = turnedFloatDocx({
  float: {},
  mode: 15,
  blocks: `<w:p>${text('Before ')}${group}${text(' after')}</w:p><w:p>${text('Next')}</w:p>`,
});

function open(bytes: Uint8Array, peer?: Peer) {
  peer?.detach();
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, bytes, {
    scale: 1,
    ...(peer ? { collaborationModel: { session: peer.room.session } } : {}),
  });
  if (!opened.ok) throw new Error(opened.reason);
  return { surface: opened.surface, container };
}
type View = ReturnType<typeof open>;

/** The text of each line with its place, and the place of the group. */
const geometry = (surface: PaginatedSurface) =>
  linesOf(surface.layout()).map((line) => ({
    y: line.box.y,
    height: line.box.height,
    text: line.spans.map((span) => span.text).join(''),
    drawings: (line.drawings ?? []).map(({ x, y, width, height }) => ({ x, y, width, height })),
  }));

function type(view: View, paragraph: number, at: number, value: string) {
  const paragraphId = view.surface.session.paragraphIds()[paragraph]!;
  const position = { paragraphId, offset: at };
  view.surface.setSelection({ anchor: position, head: position });
  view.surface.type(value);
}

test('two people see the same line height for a turned group with only a picture', async () => {
  const harness = createPeerHarness('turned-picture-group', { offlineEditing: true });
  const views: View[] = [];
  try {
    const peers = await harness.pair(DOCUMENT);
    const alice = open(peers.alice.room.document, peers.alice);
    const bob = open(peers.bob.room.document, peers.bob);
    views.push(alice, bob);
    const expectTurnedLine = (first: string, second: string) => {
      expect(geometry(bob.surface)).toEqual(geometry(alice.surface));
      const [line, next] = geometry(alice.surface);
      expect([line!.text, next!.text]).toEqual([first, second]);
      expect(line!.drawings).toHaveLength(1);
      // The turned group is 120 pt tall, though its extent is 80 pt.
      expect(line!.height).toBeGreaterThanOrEqual(120);
    };
    expectTurnedLine('Before  after', 'Next');

    peers.pause();
    type(alice, 0, 0, 'A');
    type(bob, 1, 0, 'B');
    peers.resume();
    expectTurnedLine('ABefore  after', 'BNext');

    alice.surface.undo();
    expectTurnedLine('Before  after', 'BNext');
    alice.surface.redo();
    expectTurnedLine('ABefore  after', 'BNext');

    const reopened = open(bob.surface.save());
    views.push(reopened);
    expect(geometry(reopened.surface)).toEqual(geometry(alice.surface));
  } finally {
    for (const view of views) {
      view.surface.destroy();
      view.container.remove();
    }
    harness.cleanup();
  }
});
