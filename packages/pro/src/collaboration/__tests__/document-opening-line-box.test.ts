/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two peers edit the empty opening paragraph where a lone `w:numPicBullet` (`CT_NumPicBullet`,
// ECMA-376 Part 1 §17.9.20) reserves a box. The line depends on whether the paragraph has content,
// so a remote edit must change it as a local edit does, and a saved copy must agree.

import { afterEach, expect, test } from 'bun:test';
import {
  createDocumentStyleDependencies,
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
  paragraphFragmentsOf,
} from '@docx-editor.dev/core/layout';
import {
  headlessViewOfStore,
  openHeadlessDocument,
  writeOoxmlPackage,
  type HeadlessDocumentView,
} from '@docx-editor.dev/core/store';
import { R, REL, W, createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

const BOX = 17;
// A single line is 1.15 times its font size, and its baseline is 0.8 of the line down.
const measurer = createFixedMeasurer(5.5, 12.65);
const lineOf = (fontSize: number) => fontSize * 1.15;

const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const override = (name: string) =>
  `<Override PartName="/word/${name}.xml" ContentType="${TYPE}.${name}+xml"/>`;
const relationship = (id: number, type: string, target: string) =>
  `<Relationship Id="rId${id}" Type="${R}/${type}" Target="${target}"/>`;
const relationships = (records: string) =>
  `<Relationships xmlns="${REL}">${records}</Relationships>`;
const EMPTY = '<w:p><w:pPr><w:rPr><w:sz w:val="20"/></w:rPr></w:pPr></w:p>';

/** Two empty paragraphs with 10pt marks in a 14pt style, and one paragraph with text. */
const documentBytes = () =>
  zipDocument(`${EMPTY}${EMPTY}<w:p><w:r><w:t>Last</w:t></w:r></w:p><w:sectPr/>`, {
    overrides: ['styles', 'numbering', 'settings'].map(override).join(''),
    documentRels: relationships(
      relationship(1, 'styles', 'styles.xml') +
        relationship(2, 'numbering', 'numbering.xml') +
        relationship(3, 'settings', 'settings.xml')
    ),
    extraXml: {
      'word/styles.xml':
        `<w:styles xmlns:w="${W}"><w:docDefaults><w:pPrDefault><w:pPr>` +
        '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
        '</w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal">' +
        '<w:name w:val="Normal"/><w:rPr><w:sz w:val="28"/></w:rPr></w:style></w:styles>',
      'word/settings.xml':
        `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
        'w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>',
      'word/numbering.xml':
        `<w:numbering xmlns:w="${W}" xmlns:r="${R}" xmlns:v="urn:schemas-microsoft-com:vml" ` +
        'xmlns:o="urn:schemas-microsoft-com:office:office">' +
        '<w:numPicBullet w:numPicBulletId="0"><w:pict>' +
        `<v:shape id="_x0000_i1026" type="#_x0000_t75" style="width:${BOX}pt;height:${BOX}pt" ` +
        'o:bullet="t"><v:imagedata r:id="rId1" o:title=""/></v:shape></w:pict></w:numPicBullet>' +
        '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/>' +
        '<w:lvlText w:val="-"/></w:lvl></w:abstractNum>' +
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
      // The box reads only this relationship, so the package needs no image bytes.
      'word/_rels/numbering.xml.rels': relationships(relationship(1, 'image', 'media/a.png')),
    },
  });

/** Lay out a view with one session for its lifetime, and compare each pass with a new session. */
function layoutReader(view: HeadlessDocumentView) {
  const styles = createDocumentStyleDependencies(view);
  const session = createLayoutSession();
  return () => {
    const options = {
      measurer,
      styleCascade: styles.styleCascade(),
      numberingIndex: styles.numberingIndex(),
      compatibilityMode: styles.compatibilityMode?.(),
    };
    const revision = view.packageRevision();
    const live = layoutSemanticDocument(view.part(), revision, { ...options, session });
    expect(live.pages).toEqual(layoutSemanticDocument(view.part(), revision, options).pages);
    return live.pages.flatMap((page) =>
      paragraphFragmentsOf(page).flatMap((fragment) =>
        fragment.lines.map((line) => ({
          text: line.spans.map((span) => span.text).join(''),
          x: line.contentX,
          y: line.box.y,
          height: line.box.height,
          baseline: line.baseline,
        }))
      )
    );
  };
}
const peerReader = (peer: Peer) => layoutReader(headlessViewOfStore(peer.store));
type Lines = ReturnType<ReturnType<typeof layoutReader>>;

const harness = createPeerHarness('opening-line-box');
afterEach(() => harness.cleanup());

function savedLines(peer: Peer): Lines {
  const reopened = openHeadlessDocument(writeOoxmlPackage(harness.packageOf(peer)));
  if (!reopened.ok) throw new Error(reopened.reason);
  return layoutReader(reopened.view)();
}

function expectEmptyOpening(lines: Lines, nextMark: number) {
  const [first, second, third] = lines;
  expect(first!.text).toBe('');
  expect(first!.height).toBeCloseTo(BOX, 6);
  expect(second!.y - first!.y).toBeCloseTo(BOX, 6);
  expect(third!.y - second!.y).toBeCloseTo(lineOf(nextMark), 6);
}

function expectTextOpening(lines: Lines, text: string) {
  const [first] = lines;
  expect(first!.text).toBe(text);
  expect(first!.baseline).toBeCloseTo(BOX, 6);
  expect(first!.height).toBeGreaterThan(BOX);
}

test('typing, deletion, and mark changes give both peers the same opening line', async () => {
  const { alice, bob, pause, resume } = await harness.pair(documentBytes());
  const readAlice = peerReader(alice);
  const readBob = peerReader(bob);
  const everyLayout = () => {
    harness.expectConverged(alice, bob);
    return [readAlice(), readBob(), savedLines(alice), savedLines(bob)];
  };
  for (const lines of everyLayout()) expectEmptyOpening(lines, 10);

  pause();
  harness.apply(alice, [
    { op: 'insertText', paragraphId: harness.paragraphIdAt(alice, 0), offset: 0, text: 'Draft' },
  ]);
  harness.apply(bob, [
    {
      op: 'setParagraphMarkProperties',
      paragraphId: harness.paragraphIdAt(bob, 0),
      properties: [{ localName: 'sz', attributes: { val: '60' } }],
    },
  ]);
  expectTextOpening(readAlice(), 'Draft');
  expectEmptyOpening(readBob(), 10);
  resume();
  for (const lines of everyLayout()) expectTextOpening(lines, 'Draft');

  // The other peer empties the paragraph, whose mark is now 30pt.
  harness.apply(bob, [
    { op: 'deleteText', paragraphId: harness.paragraphIdAt(bob, 0), start: 0, end: 5 },
  ]);
  for (const lines of everyLayout()) expectEmptyOpening(lines, 10);

  harness.apply(alice, [
    {
      op: 'setParagraphMarkProperties',
      paragraphId: harness.paragraphIdAt(alice, 1),
      properties: [{ localName: 'sz', attributes: { val: '40' } }],
    },
  ]);
  for (const lines of everyLayout()) expectEmptyOpening(lines, 20);

  const returned = await harness.remount(bob);
  harness.expectConverged(alice, returned);
  expectEmptyOpening(peerReader(returned)(), 20);
});

test('a peer deletes the opening paragraph while the other types in it', async () => {
  const { alice, bob, pause, resume } = await harness.pair(documentBytes());
  const readAlice = peerReader(alice);
  const readBob = peerReader(bob);
  expect(readAlice()).toEqual(readBob());

  pause();
  harness.apply(alice, [
    { op: 'insertText', paragraphId: harness.paragraphIdAt(alice, 0), offset: 0, text: 'Draft' },
  ]);
  harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 0) }]);
  // The next empty paragraph now opens the body and takes the box.
  const [opening, last] = readBob();
  expect(opening!.height).toBeCloseTo(BOX, 6);
  expect(last!.text).toBe('Last');
  resume();

  harness.expectConverged(alice, bob);
  const merged = readAlice();
  expect(readBob()).toEqual(merged);
  expect(savedLines(alice)).toEqual(merged);
  expect(savedLines(bob)).toEqual(merged);
  expect(merged[0]!.x - merged.at(-1)!.x).toBeCloseTo(BOX, 6);
});
