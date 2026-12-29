/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two peers edit a cell line that a larger run narrows beside the paragraph's own picture.
// ECMA-376 Part 1: w:tc (CT_Tc, §17.4.65), w:sz (CT_HpsMeasure, §17.3.2.38), and wp:wrapSquare
// (CT_WrapSquare, §20.4.2.17). The line breaks come from the document alone, so peers that
// converge must show the same lines, and a saved copy must show them again.

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  createFixedMeasurer,
  layoutSemanticDocument,
  paragraphFragmentsOf,
} from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { layoutContext } from '../../../../core/src/layout/__tests__/anchored-drawing-test-fixtures.ts';
import { CT, OD, R, REL, W, createPeerHarness } from './document-peer-support.ts';
import { loadPackage, mainPart } from './document-support.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  ),
  (char) => char.charCodeAt(0)
);
const emu = (pt: number) => Math.round(pt * 12_700);

const run = (text: string, halfPoints: number) =>
  `<w:r><w:rPr><w:sz w:val="${halfPoints}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

/** A 180pt by 30pt picture, 96pt across and 12pt down, with 9pt between it and the text. */
const PICTURE =
  '<w:r><w:drawing>' +
  '<wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
  '<wp:simplePos x="0" y="0"/>' +
  `<wp:positionH relativeFrom="column"><wp:posOffset>${emu(96)}</wp:posOffset></wp:positionH>` +
  `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${emu(12)}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="${emu(180)}" cy="${emu(30)}"/>` +
  '<wp:wrapSquare wrapText="bothSides" distL="114300" distR="114300"/><wp:docPr id="1" name="pic"/>' +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
  `<pic:spPr><a:xfrm><a:ext cx="${emu(180)}" cy="${emu(30)}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic>` +
  '</wp:anchor></w:drawing></w:r>';

const PHRASE = 'H08 Start (Tested–Period)  ';

/** One 287pt cell: 9pt text, a 13pt `X`, more 9pt text, and then the anchor of the picture. */
function cellDocument(): Uint8Array {
  const body =
    '<w:tbl><w:tblPr><w:tblW w:w="5740" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
    '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="5740"/></w:tblGrid>' +
    '<w:tr><w:tc><w:tcPr><w:tcW w:w="5740" w:type="dxa"/></w:tcPr>' +
    `<w:p>${run(PHRASE, 18)}${run('X', 26)}${run('  Other details', 18)}${PICTURE}</w:p>` +
    '</w:tc></w:tr></w:tbl><w:p/>';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="png" ContentType="image/png"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/image" Target="media/image1.png"/></Relationships>`
    ),
    'word/media/image1.png': PNG,
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}">` +
        `<w:body>${body}</w:body></w:document>`
    ),
  });
}

/** The text and the top of each line in the cell, in points. */
function cellLines(pkg: OoxmlPackage) {
  const part = mainPart(pkg);
  const layout = layoutSemanticDocument(part, 1, {
    // 9pt text is 4.5pt wide and 10.35pt high. 13pt text is 6.5pt wide and 14.95pt high.
    measurer: createFixedMeasurer(5.5, 12.65),
    compatibilityMode: 15,
    inlineDrawingLayout: layoutContext(part),
  });
  return paragraphFragmentsOf(layout.pages[0]!)[0]!.lines.map((line) => ({
    text: line.spans.map((span) => span.text).join(''),
    y: line.box.y,
    height: line.box.height,
  }));
}

describe('a larger run beside a picture in a shared cell', () => {
  const harness = createPeerHarness('own-wrap-rebreak');
  afterEach(harness.cleanup);

  test('concurrent edits converge on the same line breaks and survive reopening', async () => {
    const { alice, bob, pause, resume } = await harness.pair(cellDocument());
    for (const peer of [alice, bob])
      expect(cellLines(harness.packageOf(peer))[0]!.text).toBe('H08 Start (Tested–');

    pause();
    harness.apply(alice, [
      { op: 'insertText', paragraphId: harness.paragraphIdAt(alice, 0), offset: 0, text: 'My ' },
    ]);
    // After `X`, so the letter takes its 13pt size.
    harness.apply(bob, [
      {
        op: 'insertText',
        paragraphId: harness.paragraphIdAt(bob, 0),
        offset: PHRASE.length + 1,
        text: 'Y',
      },
    ]);
    resume();

    harness.expectConverged(alice, bob);
    const lines = cellLines(harness.packageOf(alice));
    // `(Tested–` no longer fits the 87pt beside the picture.
    expect(lines[0]!.text).toBe('My H08 Start ');
    expect(lines[0]!.height).toBeCloseTo(10.35, 3);
    expect(lines[1]!.text).toStartWith('(Tested–Period)');
    expect(lines.map((line) => line.text).join('')).toBe(`My ${PHRASE}XY  Other details`);
    expect(cellLines(harness.packageOf(bob))).toEqual(lines);
    expect(cellLines(loadPackage(writeOoxmlPackage(harness.packageOf(alice))))).toEqual(lines);
  });

  test('deleting the larger run while a peer types gives the line its width back', async () => {
    const { alice, bob, pause, resume } = await harness.pair(cellDocument());

    pause();
    harness.apply(alice, [
      {
        op: 'deleteText',
        paragraphId: harness.paragraphIdAt(alice, 0),
        start: PHRASE.length,
        end: PHRASE.length + 1,
      },
    ]);
    harness.apply(bob, [
      { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 0), offset: 0, text: 'My ' },
    ]);
    resume();

    harness.expectConverged(alice, bob);
    const lines = cellLines(harness.packageOf(alice));
    expect(lines[0]!.text).toStartWith(`My ${PHRASE}`);
    expect(cellLines(harness.packageOf(bob))).toEqual(lines);
  });
});
