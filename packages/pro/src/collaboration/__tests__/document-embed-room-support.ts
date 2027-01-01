/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// A room of three participants whose paragraphs hold tabs (`w:tab`, CT_Empty, ECMA-376 Part 1
// §17.3.3.32), line breaks (`w:br`, CT_Br, §17.3.3.1) and pictures (`w:drawing`, CT_Drawing,
// §17.3.3.9). Tests write each paragraph as one line of text.

import { expect, setSystemTime } from 'bun:test';
import * as Y from 'yjs';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlPackage,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so each action is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

const cleanups: (() => void)[] = [];
/** Close every room a test opened, and return to the real clock. Run it after each test. */
export function closeRooms(): void {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  setSystemTime();
}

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

/** One paragraph from its text, where `>` is a tab, `|` a line break and `*` a picture. */
const paragraph = (line: string): string =>
  `<w:p>${[...line.matchAll(/[^>|*]+|[>|*]/g)]
    .map(([part]) =>
      part === '>'
        ? '<w:tab/>'
        : part === '|'
          ? '<w:br/>'
          : part === '*'
            ? PICTURE
            : `<w:t xml:space="preserve">${part}</w:t>`
    )
    .map((content) => `<w:r>${content}</w:r>`)
    .join('')}</w:p>`;

const documentOf = (lines: readonly string[]): Uint8Array =>
  zipDocument(`${lines.map(paragraph).join('')}<w:sectPr/>`, {
    overrides: '<Default Extension="png" ContentType="image/png"/>',
    documentRels:
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="${OFFICE}/image" Target="media/image1.png"/></Relationships>`,
    extraXml: { 'word/media/image1.png': 'image' },
  });

/** Each body paragraph in the notation of `paragraph`. */
export function linesOf(pkg: OoxmlPackage): string[] {
  const lines: string[] = [];
  walk(pkg.parts.get('/word/document.xml')!.root, (node) => {
    if (node.kind === 'textValue') return;
    if (node.localName === 'p') lines.push('');
    else if (node.localName === 't') lines[lines.length - 1] += nodeText(node);
    else if (node.localName === 'tab') lines[lines.length - 1] += '>';
    else if (node.localName === 'br') lines[lines.length - 1] += '|';
    else if (node.localName === 'drawing') lines[lines.length - 1] += '*';
  });
  return lines;
}

/** Three participants of one document. An edit reaches the others only through `exchange`. */
export async function openRoom(
  name: string,
  lines: readonly string[],
  ids: { readonly alice: number; readonly bob: number; readonly carol: number }
) {
  const harness = createPeerHarness(name, undefined, ids);
  cleanups.push(harness.cleanup);
  const { alice, bob, pause } = await harness.pair(documentOf(lines));
  const carol = await harness.joinDetached(alice, 'carol');
  pause();
  const peers = [alice, bob, carol];
  const edit = (peer: Peer, op: (id: (index: number) => string) => TreeDocOp): void => {
    later();
    harness.apply(peer, [op((index) => harness.paragraphIdAt(peer, index))]);
  };
  return {
    alice,
    bob,
    carol,
    join: (peer: Peer, index: number) =>
      edit(peer, (id) => ({ op: 'joinParagraphs', firstId: id(index), secondId: id(index + 1) })),
    split: (peer: Peer, index: number, offset: number) =>
      edit(peer, (id) => ({ op: 'splitParagraph', paragraphId: id(index), offset })),
    type: (peer: Peer, index: number, offset: number, text: string) =>
      edit(peer, (id) => ({ op: 'insertText', paragraphId: id(index), offset, text })),
    remove: (peer: Peer, index: number, start: number, end: number) =>
      edit(peer, (id) => ({ op: 'deleteText', paragraphId: id(index), start, end })),
    /** Drag the first picture to a place in a paragraph. */
    drag: (peer: Peer, index: number, offset: number) => {
      let picture = '';
      walk(peer.store.currentPackage().parts.get('/word/document.xml')!.root, (node) => {
        if (!picture && node.kind !== 'textValue' && node.localName === 'drawing')
          picture = node.id;
      });
      edit(peer, (id) => ({
        op: 'moveInlineDrawing',
        drawingNodeId: picture,
        paragraphId: id(index),
        offset,
      }));
    },
    step: (peer: Peer, direction: 'undo' | 'redo') => {
      later();
      expect(peer.room.session[direction]()).toBe(true);
    },
    /** Deliver every edit to everyone. The second time delivers what a peer wrote in reply. */
    exchange: () => {
      for (let time = 0; time < 2; time += 1) {
        for (const from of peers) {
          for (const { ydoc } of peers) {
            if (ydoc === from.ydoc) continue;
            const update = Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(ydoc));
            Y.applyUpdate(ydoc, update, 'relay');
          }
        }
      }
    },
    expectLines: (expected: readonly string[]) => {
      for (const peer of peers) {
        const pkg = peer.store.currentPackage();
        expect(linesOf(pkg)).toEqual([...expected]);
        const saved = readOoxmlPackage(writeOoxmlPackage(pkg));
        if (!saved.ok) throw new Error('the saved document does not open');
        expect(linesOf(saved.package)).toEqual([...expected]);
      }
    },
  };
}
