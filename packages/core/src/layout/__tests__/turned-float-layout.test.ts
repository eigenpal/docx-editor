// A floating text box that turns a quarter turn (`a:xfrm/@rot`, ECMA-376 Part 1, 20.1.7.6)
// aligns and wraps text by its turned box in compatibility modes 11, 14, and 15 and later
// (`w:compatSetting`, 17.15.3.4). Mode 12, a document without a mode, and other turns lay out
// by the unturned extent (`wp:extent`, 20.4.2.7). An offset (`wp:posOffset`) places the extent.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { createInlineDrawingLayoutBundle } from '../inline-drawing-source.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { LineRecord } from '../semantic-records.ts';
import { linesOf } from '../semantic-records.ts';
import { compatibilityProfileFromSettings } from '../compatibility/compatibility-profile.ts';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { floatRun, turnedFloatDocx } from './turned-float-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** 108 pt by 360 pt: a tall box that turns into a wide one. */
const CX = 108 * 12_700;
const CY = 360 * 12_700;
const PAGE = { width: 600, height: 800, margin: 50 };
const CONTENT_WIDTH = PAGE.width - 2 * PAGE.margin;

const ALIGNED = {
  h: '<wp:positionH relativeFrom="margin"><wp:align>right</wp:align></wp:positionH>',
  v: '<wp:positionV relativeFrom="margin"><wp:align>top</wp:align></wp:positionV>',
};

function textBox(rot: number, position = ALIGNED): string {
  return (
    `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/>${position.h}${position.v}` +
    `<wp:extent cx="${CX}" cy="${CY}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Box"/>` +
    `<a:graphic><a:graphicData uri="${WPS}"><wps:wsp><wps:cNvSpPr txBox="1"/>` +
    `<wps:spPr><a:xfrm rot="${rot}"><a:off x="0" y="0"/><a:ext cx="${CX}" cy="${CY}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>` +
    `<wps:txbx><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></wps:txbx>` +
    `<wps:bodyPr upright="1"/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`
  );
}

const words = 'word '.repeat(400).trim();

interface PackageOptions {
  readonly rot: number;
  readonly mode?: number;
  readonly position?: typeof ALIGNED;
  /** Put the text box in a one-cell table, with the words in a body paragraph below it. */
  readonly inCell?: boolean;
}

function packageFor(options: PackageOptions) {
  const settings =
    options.mode === undefined
      ? null
      : `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${options.mode}"/></w:compat></w:settings>`;
  const box = textBox(options.rot, options.position);
  const body = options.inCell
    ? `<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="8000"/></w:tblGrid>` +
      `<w:tr><w:tc><w:tcPr><w:tcW w:w="8000" w:type="dxa"/></w:tcPr><w:p>${box}</w:p></w:tc></w:tr></w:tbl>` +
      `<w:p><w:r><w:t>${words}</w:t></w:r></w:p>`
    : `<w:p>${box}<w:r><w:t>${words}</w:t></w:r></w:p>`;
  const document =
    `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}"><w:body>` +
    `${body}</w:body></w:document>`;
  const loaded = readOoxmlPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
          `<Override PartName="/word/settings.xml" ContentType="${TYPE}.settings+xml"/></Types>`
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}">${settings ? `<Relationship Id="rId2" Type="${R}/settings" Target="settings.xml"/>` : ''}</Relationships>`
      ),
      'word/document.xml': strToU8(document),
      ...(settings ? { 'word/settings.xml': strToU8(settings) } : {}),
    })
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.package;
}

type Package = ReturnType<typeof packageFor>;

/** A drawing layout bundle over a package the test can replace, as an edit replaces it. */
function sessionOver(initial: Package) {
  let pkg = initial;
  let revision = 0;
  const reader = {
    currentPackage: () => pkg,
    packageRevision: () => revision,
    part: () => pkg.parts.get(pkg.mainDocumentPart)!,
  };
  const bundle = createInlineDrawingLayoutBundle({
    session: reader,
    decodePort: {
      async decode() {
        throw new Error('A text box needs no raster decode');
      },
    },
    onResourcesChanged: () => {},
  });
  return {
    reader,
    bundle,
    /** Replace the package and sync the bundle, as a host does after an edit. */
    replace(next: Package) {
      pkg = next;
      revision += 1;
      bundle.sync(reader);
    },
  };
}

function layout(options: { rot: number; mode?: number; position?: typeof ALIGNED }) {
  const { reader, bundle } = sessionOver(packageFor(options));
  return layoutWith(reader, bundle);
}

function layoutWith(
  reader: ReturnType<typeof sessionOver>['reader'],
  bundle: ReturnType<typeof sessionOver>['bundle']
) {
  const result = layoutSemanticDocument(reader.part(), 0, {
    measurer: createFixedMeasurer(6, 12),
    inlineDrawingLayout: bundle.bodyContext,
    geometry: {
      width: PAGE.width,
      height: PAGE.height,
      margin: { top: PAGE.margin, bottom: PAGE.margin, left: PAGE.margin, right: PAGE.margin },
    },
  });
  const page = result.pages[0]!;
  const drawing = page.anchoredDrawings![0]!;
  // The body lines: the text box story holds only "Box".
  const lines = linesOf(result).filter((line) =>
    line.spans.some((span) => span.text.includes('word'))
  );
  return { drawing, lines: lines as LineRecord[] };
}

/** The lines whose band crosses `top` to `bottom`, with the right end of their text. */
function linesAcross(lines: readonly LineRecord[], top: number, bottom: number) {
  return lines.filter((line) => line.box.y < bottom && line.box.y + line.box.height > top);
}

const lineRight = (line: LineRecord) =>
  Math.max(...line.spans.map((span) => span.box.x + span.box.width));

describe('a floating text box that turns a quarter turn', () => {
  for (const mode of [11, 14, 15, 16]) {
    test(`aligns and wraps by its turned box in mode ${mode}`, () => {
      const { drawing, lines } = layout({ rot: 5_400_000, mode });
      // The turned box is 360 pt wide and 108 pt tall, about the extent centre.
      const centreX = drawing.x + drawing.width / 2;
      const centreY = drawing.y + drawing.height / 2;
      expect(centreX + 180).toBeCloseTo(CONTENT_WIDTH, 5);
      expect(centreY - 54).toBeCloseTo(0, 5);
      // Text beside the turned box fits in the 140 pt left of it, and text below it is full.
      const beside = linesAcross(lines, 0, 108);
      expect(beside.length).toBeGreaterThan(0);
      for (const line of beside) expect(lineRight(line)).toBeLessThanOrEqual(140 + 1e-6);
      const below = linesAcross(lines, 108, 360);
      expect(below.length).toBeGreaterThan(0);
      expect(Math.max(...below.map(lineRight))).toBeGreaterThan(400);
    });
  }

  test('turns at 270 degrees the same way', () => {
    const { drawing } = layout({ rot: 16_200_000, mode: 15 });
    expect(drawing.x + drawing.width / 2 + 180).toBeCloseTo(CONTENT_WIDTH, 5);
  });

  for (const mode of [12, undefined]) {
    test(`keeps its extent in ${mode === undefined ? 'a document without a mode' : `mode ${mode}`}`, () => {
      const { drawing, lines } = layout({ rot: 5_400_000, mode });
      expect(drawing.x + drawing.width).toBeCloseTo(CONTENT_WIDTH, 5);
      expect(drawing.y).toBeCloseTo(0, 5);
      // Text wraps beside the unturned extent, for its full height: not beside its turned box.
      const beside = linesAcross(lines, 0, 360);
      for (const line of beside) expect(lineRight(line)).toBeLessThanOrEqual(392 + 1e-6);
      expect(Math.max(...beside.map(lineRight))).toBeGreaterThan(300);
    });
  }

  test('a turn short of 45 degrees keeps its extent', () => {
    const { drawing, lines } = layout({ rot: 1_800_000, mode: 15 });
    expect(drawing.x + drawing.width).toBeCloseTo(CONTENT_WIDTH, 5);
    const beside = linesAcross(lines, 0, 360);
    expect(Math.max(...beside.map(lineRight))).toBeGreaterThan(300);
  });

  test('an offset places the extent, which turns about its centre', () => {
    const { drawing } = layout({
      rot: 5_400_000,
      mode: 15,
      position: {
        h: `<wp:positionH relativeFrom="margin"><wp:posOffset>${300 * 12_700}</wp:posOffset></wp:positionH>`,
        v: `<wp:positionV relativeFrom="margin"><wp:posOffset>${20 * 12_700}</wp:posOffset></wp:positionV>`,
      },
    });
    expect(drawing.x).toBeCloseTo(300, 5);
    expect(drawing.y).toBeCloseTo(20, 5);
  });
});

test('a new compatibility mode on a laid-out document changes the turned layout', () => {
  const session = sessionOver(packageFor({ rot: 5_400_000, mode: 12 }));
  const before = layoutWith(session.reader, session.bundle).drawing;
  expect(before.x + before.width).toBeCloseTo(CONTENT_WIDTH, 5);
  // The same package with only a mode 15 settings part, as a settings edit gives it: the
  // pictures and relationships stay, so the drawing slot must see the mode change itself.
  session.replace(withMode(session.reader.currentPackage(), 15));
  const after = layoutWith(session.reader, session.bundle).drawing;
  expect(after.x + after.width / 2 + 180).toBeCloseTo(CONTENT_WIDTH, 5);
});

/** A package with only its settings part replaced by one that declares `mode`. */
function withMode(pkg: Package, mode: number): Package {
  const settings = readOoxmlPart(
    `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`,
    { name: '/word/settings.xml', contentType: `${TYPE}.settings+xml` }
  );
  if (!settings.ok) throw new Error(settings.reason);
  return { ...pkg, parts: new Map(pkg.parts).set('/word/settings.xml', settings.part) };
}

/** The top of the first body line below the object's table or paragraph. */
function firstLineBelow(session: ReturnType<typeof sessionOver>): number {
  const result = layoutSemanticDocument(session.reader.part(), 0, {
    measurer: createFixedMeasurer(6, 12),
    inlineDrawingLayout: session.bundle.bodyContext,
    geometry: {
      width: PAGE.width,
      height: PAGE.height,
      margin: { top: PAGE.margin, bottom: PAGE.margin, left: PAGE.margin, right: PAGE.margin },
    },
  });
  const line = linesOf(result).find((candidate) =>
    candidate.spans.some((span) => span.text.includes('word'))
  );
  return line!.box.y;
}

test('a new compatibility mode changes the room a turned object takes in a table cell', () => {
  // A paragraph-relative offset (`wp:posOffset`, 20.4.2.12) of 0: the row grows to the bottom
  // of the box the object lays out by, which the mode decides.
  const position = {
    h: '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>',
    v: '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>',
  };
  const fresh = (mode: number) =>
    firstLineBelow(sessionOver(packageFor({ rot: 5_400_000, mode, position, inCell: true })));
  for (const [from, to] of [
    [15, 12],
    [12, 15],
  ] as const) {
    const session = sessionOver(packageFor({ rot: 5_400_000, mode: from, position, inCell: true }));
    expect(firstLineBelow(session)).toBeCloseTo(fresh(from), 5);
    session.replace(withMode(session.reader.currentPackage(), to));
    expect(firstLineBelow(session)).toBeCloseTo(fresh(to), 5);
  }
  // The turned box ends 126 pt above the extent bottom.
  expect(fresh(12) - fresh(15)).toBeCloseTo(126, 5);
});

test('a new compatibility mode changes the room a turned object takes on its line', () => {
  // `wp:inline` (20.4.2.8): 120 pt by 80 pt, so the turned box is 40 pt taller than the extent.
  for (const kind of ['picture', 'textbox'] as const) {
    const run = floatRun({ kind, inline: true, size: { width: 120, height: 80 } });
    const load = (mode: number) => {
      const loaded = readOoxmlPackage(
        turnedFloatDocx({
          mode,
          float: {},
          blocks: `<w:p>${run}</w:p><w:p><w:r><w:t>word</w:t></w:r></w:p>`,
        })
      );
      if (!loaded.ok) throw new Error(loaded.reason);
      return loaded.package;
    };
    const session = sessionOver(load(12));
    const extentRoom = firstLineBelow(session);
    session.replace(withMode(session.reader.currentPackage(), 15));
    expect(firstLineBelow(session) - extentRoom).toBeCloseTo(40, 5);
    session.replace(withMode(session.reader.currentPackage(), 12));
    expect(firstLineBelow(session)).toBeCloseTo(extentRoom, 5);
  }
});

test('modes 11, 14, and 15 and later apply the turned layout rule', () => {
  const applies = (mode: string | null) => {
    const xml =
      mode === null
        ? `<w:settings xmlns:w="${W}"/>`
        : `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`;
    const read = readOoxmlPart(xml, { name: '/word/settings.xml', contentType: 'application/xml' });
    if (!read.ok) throw new Error(read.reason);
    return compatibilityProfileFromSettings(read.part.root).has(
      'quarterTurnedDrawingsLayOutTurned'
    );
  };
  expect([null, '11', '12', '13', '14', '15', '16'].map(applies)).toEqual([
    false,
    true,
    false,
    false,
    true,
    true,
    true,
  ]);
});
