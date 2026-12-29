// A lone inline `w:numPicBullet` (`CT_NumPicBullet`, ECMA-376 Part 1 §17.9.20) reserves an
// inline box on the first line of the first body paragraph, also when no level names it with
// `w:lvlPicBulletId` (`CT_DecimalNumber`, §17.9.9). The box is geometry only.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage, readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { applyTreeOp, type TreeDocOp } from '../../store/store/tree-ops.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import {
  buildNumberingIndex,
  numberingIndexOf,
  parseNumberingDefinitions,
  resolveNumberingStyleLinks,
  type NumberingIndex,
} from '../numbering-index.ts';
import { pictureBulletPixelHeights } from '../picture-bullet-pixels.ts';
import { pictureDefinitionBoxOf } from '../picture-definition-box.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf, type SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NAMESPACES =
  `xmlns:w="${W}" xmlns:r="${R}" xmlns:v="urn:schemas-microsoft-com:vml" ` +
  'xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w10="urn:schemas-microsoft-com:office:word"';

// Unsized text is 10pt: each character is 5pt wide, and a line is 10pt high with its baseline
// 8pt down.
const measurer = createFixedMeasurer(5.5, 11);

function read(xml: string, name: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const EDGES = ['top', 'left', 'bottom', 'right'];
const borders = (width: number, sides = EDGES, type = 'single') =>
  sides.map((side) => `<w10:border${side} type="${type}" width="${width}"/>`).join('');

interface ShapeOptions {
  readonly style?: string;
  readonly inner?: string;
  readonly image?: string;
  readonly attributes?: string;
  readonly type?: string;
}
const size = (width: number, height = width) => `width:${width}pt;height:${height}pt`;
const shape = ({
  style = size(10.5),
  inner = '',
  image = '<v:imagedata r:id="rId1" o:title=""/>',
  attributes = '',
  type = '#_x0000_t75',
}: ShapeOptions = {}) =>
  `<v:shape id="_x0000_i1026" type="${type}" style="${style}" o:bullet="t" ${attributes}>${image}${inner}</v:shape>`;
const definition = (content: string, id = '0') =>
  `<w:numPicBullet w:numPicBulletId="${id}"><w:pict>` +
  '<v:shapetype id="_x0000_t75" coordsize="21600,21600" o:spt="75" filled="f" stroked="f"/>' +
  `${content}</w:pict></w:numPicBullet>`;
const LIST =
  '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/>' +
  '<w:lvlText w:val="-"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>' +
  '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>';

const EDGED = definition(shape({ inner: borders(6) }));
const PLAIN = definition(shape());

const numberingRoot = (xml: string) =>
  read(`<w:numbering ${NAMESPACES}>${xml}</w:numbering>`, '/word/numbering.xml').root;

/** An index whose only internal image is `rId1`. The image itself is never read. */
function indexOf(xml: string): NumberingIndex {
  const heightOf = Object.assign(() => undefined, {
    isInternalImage: (id: string) => id === 'rId1',
  });
  const root = numberingRoot(xml);
  return numberingIndexOf(root, parseNumberingDefinitions(root), heightOf);
}

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const p = (text: string, properties = '') =>
  `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${text ? run(text) : ''}</w:p>`;
const NUMBERED = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';

const body = (xml: string) =>
  read(
    `<w:document ${NAMESPACES}><w:body>${xml}<w:sectPr/></w:body></w:document>`,
    '/word/document.xml'
  );

function layout(
  part: OoxmlPart,
  numberingIndex: NumberingIndex,
  compatibilityMode: number | null = 15
): SemanticLayout {
  return layoutSemanticDocument(part, 1, {
    measurer,
    numberingIndex,
    ...(compatibilityMode === null ? {} : { compatibilityMode }),
  });
}

function lines(laid: SemanticLayout) {
  return laid.pages.flatMap((page) =>
    paragraphFragmentsOf(page).flatMap((fragment) =>
      fragment.lines.map((line) => ({
        text: line.spans.map((span) => span.text).join(''),
        x: line.contentX,
        spanX: line.spans.map((span) => span.box.x),
        y: line.box.y,
        height: line.box.height,
        baseline: line.baseline,
      }))
    )
  );
}

/** The first line's change against the same document without any picture definition. */
function change(xml: string, numbering: string, mode: number | null = 15) {
  const part = body(xml);
  const [with_, without] = [indexOf(numbering + LIST), indexOf(LIST)].map((index) =>
    lines(layout(part, index, mode))
  );
  return {
    x: with_![0]!.x - without![0]!.x,
    baseline: with_![0]!.baseline - without![0]!.baseline,
    height: with_![0]!.height - without![0]!.height,
    second: with_![1] ? with_![1].y - without![1]!.y : undefined,
    secondX: with_![1] ? with_![1].x - without![1]!.x : undefined,
  };
}
const NO_CHANGE = { x: 0, baseline: 0, height: 0, second: 0, secondX: 0 };
/** What the 13pt box adds to a line of 10pt text, whose baseline is 8pt down. */
const TEXT_RISE = { baseline: 5, height: 5, second: 5 };
const TWO = p('First') + p('Second');

describe('the box size', () => {
  const boxOf = (options: ShapeOptions) =>
    pictureDefinitionBoxOf(indexOf(definition(shape(options)) + LIST));

  test('rounds each side and adds the four edges in whole points', () => {
    expect(boxOf({})).toEqual({ width: 11, height: 11 });
    for (const [side, box] of [
      [10.5, 13],
      [11.65, 14],
      [16, 18],
      [5, 7],
    ] as const)
      expect(boxOf({ style: size(side), inner: borders(6) })).toEqual({ width: box, height: box });
    expect(boxOf({ style: size(11.3), inner: borders(16) })).toEqual({ width: 15, height: 15 });
    expect(boxOf({ style: size(11.3, 18), inner: borders(6) })).toEqual({ width: 13, height: 20 });
  });

  test('fewer than four edges add nothing', () => {
    for (const sides of [['left'], ['top'], ['top', 'left', 'bottom']])
      expect(boxOf({ inner: borders(6, sides) })).toEqual({ width: 11, height: 11 });
  });

  test('keeps the box through resolved numbering style links', () => {
    const linked = indexOf(
      `${EDGED}${LIST}<w:abstractNum w:abstractNumId="1"><w:numStyleLink w:val="L"/></w:abstractNum>`
    );
    const resolved = resolveNumberingStyleLinks(linked, () => '1');
    expect(resolved).not.toBe(linked);
    expect(resolved.pictureBullets).toBe(linked.pictureBullets);
    expect(pictureDefinitionBoxOf(resolved)).toEqual({ width: 13, height: 13 });
  });
});

describe('the first body line', () => {
  test('starts after the box, and later lines only move down', () => {
    // The 13pt box raises an 8pt baseline by 5pt and adds no descent.
    const edged = { x: 13, baseline: 5, height: 5, second: 5, secondX: 0 };
    expect(change(TWO, EDGED)).toEqual(edged);
    expect(change(TWO, EDGED, 14)).toEqual(edged);
    expect(change(TWO, PLAIN)).toEqual({ x: 11, baseline: 3, height: 3, second: 3, secondX: 0 });
  });

  test('keeps its height when the text is taller than the box', () => {
    const tall = `<w:p><w:r><w:rPr><w:sz w:val="48"/></w:rPr><w:t>Tall</w:t></w:r></w:p>`;
    expect(change(tall + p('Second'), EDGED)).toEqual({ ...NO_CHANGE, x: 13 });
  });

  test('keeps an exact line height', () => {
    const exact = '<w:spacing w:line="200" w:lineRule="exact"/>';
    const moved = change(p('First', exact) + p('Second'), EDGED);
    expect(moved.x).toBe(13);
    expect(moved.height).toBe(0);
    expect(moved.second).toBe(0);
  });

  test('centers the text together with the box', () => {
    const wide = definition(shape({ style: size(16), inner: borders(6) }));
    expect(change(p('First', '<w:jc w:val="center"/>') + p('Second'), wide).x).toBeCloseTo(9, 6);
    expect(change(p('First', '<w:jc w:val="right"/>') + p('Second'), wide).x).toBeCloseTo(0, 6);
  });

  test('leaves tab stops in place', () => {
    const tabbed =
      '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="1440"/></w:tabs></w:pPr>' +
      '<w:r><w:tab/><w:t>Text</w:t></w:r></w:p>';
    const textX = (index: NumberingIndex) => lines(layout(body(tabbed), index))[0]!.spanX.at(-1);
    expect(textX(indexOf(EDGED + LIST))).toBe(textX(indexOf(LIST)));
  });

  test('makes the line of an empty paragraph as high as the box, without added descent', () => {
    // The 10pt line grows to the 13pt box. Text on the same line keeps its 2pt descent below it.
    const empty = { x: 13, baseline: 3, height: 3, second: 3, secondX: 0 };
    expect(change(p('') + p('Second'), EDGED)).toEqual(empty);
    expect(change(p('') + p('Second'), EDGED, 14)).toEqual(empty);
    expect(change(p('First') + p('Second'), EDGED)).toEqual({ ...empty, ...TEXT_RISE });
    const [first, second] = lines(layout(body(p('') + p('Second')), indexOf(EDGED + LIST)));
    expect(first).toMatchObject({ height: 13, baseline: 11 });
    expect(second!.y - first!.y).toBe(13);
  });

  test('wraps only its own first line earlier', () => {
    const part = body(p('word '.repeat(60).trim()));
    const laid = lines(layout(part, indexOf(EDGED + LIST)));
    expect(laid.length).toBeGreaterThan(2);
    expect(laid[0]!.x - laid[1]!.x).toBe(13);
    expect(laid[2]!.x).toBe(laid[1]!.x);
    expect(laid.map((line) => line.text).join('')).toBe('word '.repeat(60).trim());
  });

  test('lays out a box as wide as the bound without losing text', () => {
    const huge = definition(shape({ style: size(1584, 10) }));
    const laid = lines(layout(body(TWO), indexOf(huge + LIST)));
    expect(laid.map((line) => line.text).join('')).toBe('FirstSecond');
  });

  test('publishes no marker, drawing, or character', () => {
    const part = body(TWO);
    const [first] = layout(part, indexOf(EDGED + LIST)).pages;
    const [plain] = layout(part, indexOf(LIST)).pages;
    const [fragment, control] = [first!, plain!].map((page) => paragraphFragmentsOf(page)[0]!);
    expect(fragment!.marker).toBeUndefined();
    expect(fragment!.range).toEqual(control!.range);
    expect(fragment!.lines[0]!.range).toEqual(control!.lines[0]!.range);
    expect(JSON.stringify(first)).not.toContain('rId1');
    expect(JSON.stringify(first)).not.toContain('picture');
  });
});

describe('no box', () => {
  test('for a numbered first paragraph, and the paragraph after it', () => {
    expect(change(p('First', NUMBERED) + p('Second'), EDGED)).toEqual(NO_CHANGE);
  });

  test('when the first body block is not an ordinary paragraph', () => {
    const table =
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p('Cell')}</w:tc></w:tr></w:tbl>`;
    const control = `<w:sdt><w:sdtContent>${p('Held')}</w:sdtContent></w:sdt>`;
    for (const first of [
      table,
      control,
      p('First', '<w:framePr w:w="2000" w:hAnchor="page" w:x="3000" w:y="1"/>'),
      p('First', '<w:bidi/>'),
      p('', '<w:sectPr/>'),
    ]) {
      const part = body(first + TWO);
      expect(lines(layout(part, indexOf(EDGED + LIST)))).toEqual(
        lines(layout(part, indexOf(LIST)))
      );
    }
  });

  test('outside mode 14 and the modern modes', () => {
    for (const mode of [null, 11, 12, 13]) expect(change(TWO, EDGED, mode)).toEqual(NO_CHANGE);
    expect(change(TWO, EDGED, 16).x).toBe(13);
  });

  test('for more than one definition, also a malformed one', () => {
    const second = definition(shape(), '1');
    const malformed = '<w:numPicBullet w:numPicBulletId="1"/>';
    for (const numbering of ['', EDGED + second, EDGED + malformed, malformed + EDGED])
      expect(change(TWO, numbering)).toEqual(NO_CHANGE);
  });

  test('for a definition outside the inline picture form', () => {
    const style = (extra: string) => shape({ style: `${size(10.5)};${extra}` });
    const image = (attributes: string) => shape({ image: `<v:imagedata ${attributes}/>` });
    const cases: Record<string, string> = {
      hidden: style('visibility:hidden'),
      undisplayed: style('display:none'),
      absolute: style('position:absolute'),
      margin: style('margin-left:4pt'),
      positioned: style('mso-position-horizontal:left'),
      turned: style('rotation:90'),
      contradictory: style('width:12pt'),
      sizeless: shape({ style: 'width:10.5pt' }),
      zero: shape({ style: size(0) }),
      negative: shape({ style: size(-4) }),
      huge: shape({ style: size(1585) }),
      percent: shape({ style: 'width:10%;height:10%' }),
      wrapped: shape({ inner: '<w10:wrap type="square"/>' }),
      doubled: shape({ inner: borders(6, EDGES, 'double') }),
      repeatedEdge: shape({ inner: borders(6) + borders(6, ['top']) }),
      badEdge: shape({ inner: borders(-6) }),
      text: shape({ inner: '<v:textbox/>' }),
      otherType: shape({ type: '#_x0000_t202' }),
      stroked: shape({ attributes: 'stroked="t"' }),
      linkedShape: shape({ attributes: 'href="https://example.com"' }),
      twoShapes: shape() + shape(),
      grouped: `<v:group>${shape()}</v:group>`,
      noImage: shape({ image: '' }),
      twoImages: shape({ image: '<v:imagedata r:id="rId1"/><v:imagedata r:id="rId1"/>' }),
      unknownImage: image('r:id="rId9"'),
      linkedImage: image('r:id="rId1" r:href="rId2"'),
      sourcedImage: image('r:id="rId1" src="https://example.com/a.png"'),
    };
    for (const [name, content] of Object.entries(cases))
      expect([name, pictureDefinitionBoxOf(indexOf(definition(content)))]).toEqual([
        name,
        undefined,
      ]);
  });

  test('without a package to check the image relationship against', () => {
    expect(pictureDefinitionBoxOf(buildNumberingIndex(numberingRoot(EDGED)))).toBeUndefined();
  });
});

describe('the image', () => {
  const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  function readImages(numbering: string, target = 'Target="media/a.png"') {
    const loaded = readOoxmlPackage(
      zipSync({
        '[Content_Types].xml': strToU8(
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="png" ContentType="image/png"/>' +
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
            '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'
        ),
        '_rels/.rels': strToU8(
          `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
        ),
        'word/_rels/document.xml.rels': strToU8(
          `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/numbering" Target="numbering.xml"/></Relationships>`
        ),
        'word/_rels/numbering.xml.rels': strToU8(
          `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/image" ${target}/></Relationships>`
        ),
        'word/document.xml': strToU8(`<w:document xmlns:w="${W}"><w:body/></w:document>`),
        'word/numbering.xml': strToU8(`<w:numbering ${NAMESPACES}>${numbering}</w:numbering>`),
        'word/media/a.png': new Uint8Array([1, 2, 3]),
      })
    );
    if (!loaded.ok) throw new Error(loaded.reason);
    const reads: string[] = [];
    const partBytes = new Map(loaded.package.partBytes);
    const get = partBytes.get.bind(partBytes);
    partBytes.get = (name) => (reads.push(name), get(name));
    const { root } = loaded.package.parts.get('/word/numbering.xml')!;
    const heights = pictureBulletPixelHeights({ ...loaded.package, partBytes }, root);
    const index = numberingIndexOf(root, parseNumberingDefinitions(root), heights);
    return { box: pictureDefinitionBoxOf(index), reads };
  }

  test('is never read when no level names it', () => {
    expect(readImages(EDGED + LIST)).toEqual({ box: { width: 13, height: 13 }, reads: [] });
    const named = LIST.replace('<w:lvlText', '<w:lvlPicBulletId w:val="0"/><w:lvlText');
    expect(readImages(EDGED + named)).toEqual({
      box: { width: 13, height: 13 },
      reads: ['/word/media/a.png'],
    });
  });

  test('must be inside the package', () => {
    const external = 'Target="https://example.com/a.png" TargetMode="External"';
    expect(readImages(EDGED, external)).toEqual({ box: undefined, reads: [] });
  });
});

test('edits that move the box lay out like a new session', () => {
  const index = indexOf(EDGED + LIST);
  let part = body(TWO + p('Third'));
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const options = { measurer, numberingIndex: index, compatibilityMode: 15 };
  let revision = 0;
  const check = (offsets: readonly number[]) => {
    revision += 1;
    const live = layoutSemanticDocument(part, revision, { ...options, session, cache });
    const fresh = layoutSemanticDocument(part, revision, options);
    expect(live.pages).toEqual(fresh.pages);
    const all = lines(live);
    const left = all.at(-1)!.x;
    expect(all.map((line) => line.x - left)).toEqual([...offsets]);
  };
  const apply = (op: TreeDocOp) => {
    const result = applyTreeOp(part, op);
    if (!result.ok) throw new Error(result.reason);
    part = result.part;
  };
  const block = (at: number) => {
    const story = part.root.children[0]!;
    if (story.kind === 'textValue') throw new Error('Missing body');
    return story.children[at]!.id;
  };
  check([13, 0, 0]);
  apply({ op: 'insertText', paragraphId: block(0), offset: 5, text: ' more' });
  check([13, 0, 0]);
  // A paragraph before the old first one takes the box from it.
  apply({ op: 'splitParagraph', paragraphId: block(0), offset: 0 });
  check([13, 0, 0, 0]);
  apply({ op: 'deleteBlock', blockId: block(0) });
  check([13, 0, 0]);
  // A list marker replaces the box, and removing the list restores it.
  apply({ op: 'setListNumbering', paragraphId: block(0), numId: '1' });
  check([36, 0, 0]);
  apply({ op: 'setListNumbering', paragraphId: block(0), numId: null });
  const restored = lines(layoutSemanticDocument(part, 9, { ...options, session, cache }));
  expect(restored).toEqual(lines(layoutSemanticDocument(part, 9, options)));
});
