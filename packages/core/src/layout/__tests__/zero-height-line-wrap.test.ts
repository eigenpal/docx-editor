// A floating object with no height under top-and-bottom wrapping. A DrawingML line
// (`wp:wrapTopAndBottom`, CT_WrapTopBottom, ECMA-376 Part 1, 20.4.2.20) keeps text off its band
// only when its effect extent (`wp:effectExtent`, CT_EffectExtent, 20.4.2.6) reaches above it.
// A VML line (`v:line`, CT_Line, Part 4, 19.1.2.12, with `w10:wrap` `type="topAndBottom"`,
// CT_Wrap, 19.3.2.6) keeps text off its stroke (`v:stroke`, CT_Stroke, 19.1.2.21) in
// compatibility mode 14 and modern modes (`w:compatSetting`, CT_CompatSetting, Part 1,
// 17.15.3.4). In other modes only a thick line does.

import { VML, WORD_VML } from '../../store/package/legacy-vml-values.ts';
import { WPS_NAMESPACE_URI } from '../../store/package/ooxml-drawing-rules.ts';
import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  indexInlineDrawingProjectionsInPart,
  projectDrawing,
} from '../../store/package/drawing-projection.ts';
import { WML_NAMESPACE_URI, readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  COMPAT_SETTING_URI,
  compatibilityProfileFromSettings,
} from '../compatibility/compatibility-profile.ts';
import type { InlineDrawingLayoutContext } from '../drawing-layout.ts';
import { drawingAtomIdentities } from '../inline-drawing-source.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { unwrapZeroHeightObjects } from '../zero-height-line-wrap.ts';
import { load } from './anchored-drawing-test-fixtures.ts';

const NS =
  `xmlns:w="${WML_NAMESPACE_URI}" xmlns:v="${VML}" ` +
  `xmlns:w10="${WORD_VML}" ` +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  `xmlns:wps="${WPS_NAMESPACE_URI}"`;
const EMU = 12_700;

/** A horizontal line 16 pt below the top of its paragraph. */
const VML_LINE =
  '<w:r><w:pict><v:line style="position:absolute;mso-position-horizontal-relative:page;' +
  'mso-position-vertical-relative:paragraph;z-index:1" from="72pt,16pt" to="400pt,16pt" ' +
  'stroked="true" strokeweight=".5pt"><w10:wrap type="topAndBottom"/></v:line></w:pict></w:r>';
const drawingLine = (effectTop: number) =>
  '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" ' +
  'behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="margin"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
  `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${16 * EMU}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="${300 * EMU}" cy="0"/><wp:effectExtent l="0" t="${effectTop * EMU}" r="0" b="0"/>` +
  '<wp:wrapTopAndBottom/>' +
  '<wp:docPr id="1" name="Line"/><wp:cNvGraphicFramePr/><a:graphic>' +
  `<a:graphicData uri="${WPS_NAMESPACE_URI}"><wps:wsp>` +
  `<wps:cNvCnPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${300 * EMU}" cy="0"/></a:xfrm>` +
  '<a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="6350"/></wps:spPr><wps:bodyPr/></wps:wsp>' +
  '</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';

const paragraph = (inner: string) => `<w:p>${inner}</w:p>`;
const text = (value: string) => paragraph(`<w:r><w:t>${value}</w:t></w:r>`);

/** The top of the `Next` line after an empty paragraph that anchors `line`. */
function nextTop(line: string, legacyShapesWrap: boolean): number {
  const part = load(
    `<w:document ${NS}><w:body>${text('Lead')}${paragraph(line)}${text('Next')}` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="0" w:right="1440" w:bottom="0" ' +
      'w:left="1440" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>'
  );
  const projections = unwrapZeroHeightObjects(
    indexInlineDrawingProjectionsInPart(part),
    drawingAtomIdentities(part),
    legacyShapesWrap
  );
  const drawings: InlineDrawingLayoutContext = {
    ownerPartName: '/word/document.xml',
    projectionForAtom: (atomId) => projections.get(atomId) ?? null,
    project: (node) =>
      projections.get(node.id) ??
      projectDrawing(node, {
        ownerPartName: '/word/document.xml',
        limits: DEFAULT_DRAWING_PROJECTION_LIMITS,
      }),
    resourceOf: () => Object.freeze({ kind: 'unrenderable', reason: 'shape' }) as never,
  };
  const layout = layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(6, 11),
    inlineDrawingLayout: drawings,
    compatibilityMode: 15,
  });
  const next = linesOf(layout).find((line) => line.spans.some((span) => span.text === 'Next'));
  return next!.box.y;
}

describe('a top-and-bottom line with no height', () => {
  // Lines are 10 pt: Lead at 0, the anchor paragraph at 10, Next at 20 when nothing moves it.
  test('a DrawingML line moves the text below it only with an effect extent', () => {
    expect(nextTop(drawingLine(0), true)).toBe(20);
    expect(nextTop(drawingLine(0), false)).toBe(20);
    expect(nextTop(drawingLine(1), false)).toBeGreaterThanOrEqual(26);
  });

  test('a VML line moves the text below it only where legacy shapes wrap', () => {
    expect(nextTop(VML_LINE, false)).toBe(20);
    expect(nextTop(VML_LINE, true)).toBeGreaterThanOrEqual(26);
  });
});

describe('zeroHeightLegacyShapesWrap', () => {
  const settings = (compat: string) => {
    const result = readOoxmlPart(
      `<w:settings xmlns:w="${WML_NAMESPACE_URI}"><w:compat>${compat}</w:compat></w:settings>`,
      {
        name: '/word/settings.xml',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml',
      }
    );
    if (!result.ok) throw new Error(result.reason);
    return result.part.root;
  };
  const mode = (value: number) =>
    `<w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="${value}"/>`;

  test.each([
    [11, false],
    [12, false],
    [14, true],
    [15, true],
  ])('mode %p: %p', (value, wraps) => {
    expect(
      compatibilityProfileFromSettings(settings(mode(value))).has('zeroHeightLegacyShapesWrap')
    ).toBe(wraps);
  });

  test('a document without a declared mode lets text flow across', () => {
    expect(compatibilityProfileFromSettings(settings('')).has('zeroHeightLegacyShapesWrap')).toBe(
      false
    );
  });
});

test('a thin horizontal VML path clears one point in modes that wrap legacy lines', () => {
  const rule = (height: number) =>
    '<w:r><w:pict><v:shape style="position:absolute;margin-left:80pt;margin-top:16pt;' +
    `width:180pt;height:${height}pt;z-index:-25;mso-position-horizontal-relative:page" ` +
    'coordorigin="0,0" coordsize="3600,0" path="m0,0r3600,e" filled="f" strokeweight=".5pt">' +
    '<v:path arrowok="t"/><w10:wrap type="topAndBottom" anchorx="page"/></v:shape></w:pict></w:r>';
  expect(nextTop(rule(0.1), false)).toBeCloseTo(26.1);
  expect(nextTop(rule(0.1), true)).toBeCloseTo(27);
  expect(nextTop(rule(1.5), true)).toBeCloseTo(27.5);
});

describe('a stroked horizontal VML line', () => {
  /** A `v:line` that starts `from` points below its paragraph and ends at `to`. */
  const vmlLine = (options: {
    readonly attributes: string;
    readonly from?: number;
    readonly to?: number;
    readonly style?: string;
    readonly stroke?: string;
    readonly wrap?: string;
  }) => {
    const from = options.from ?? 16;
    return (
      '<w:r><w:pict><v:line style="position:absolute;mso-position-horizontal-relative:page;' +
      `mso-position-vertical-relative:paragraph;z-index:1${options.style ?? ''}" ` +
      `from="72pt,${from}pt" to="400pt,${options.to ?? from}pt" ${options.attributes}>` +
      `${options.stroke ?? ''}<w10:wrap type="${options.wrap ?? 'topAndBottom'}"/>` +
      '</v:line></w:pict></w:r>'
    );
  };
  const weighted = (weight: number) => vmlLine({ attributes: `strokeweight="${weight}pt"` });
  /** The line paints at 26 pt; `Next` starts at 20 pt when text flows across the line. */
  const LINE = 26;
  const FLOWS = 20;

  // Clearance in points below the line; null where text flows across it.
  test.each([
    [0.25, null, 1],
    [1, null, 1],
    [1.49, null, 1],
    [1.5, 0, 1],
    [1.75, 0, 1],
    [1.9, 0, 1],
    [2, 0, 1],
    [2.1, 0, 1],
    [2.25, 0, 1],
    [2.5, 1, 2],
    [3, 1, 2],
    [4, 1, 2],
    [5, 2, 3],
    [6, 2, 3],
    [8, 3, 4],
    [10, 4, 5],
  ] as const)('of %p pt clears %p pt in legacy modes and %p pt after', (weight, legacy, modern) => {
    expect(nextTop(weighted(weight), false)).toBeCloseTo(legacy === null ? FLOWS : LINE + legacy);
    expect(nextTop(weighted(weight), true)).toBeCloseTo(LINE + modern);
  });

  test('takes the weight of its stroke element over its own', () => {
    const line = vmlLine({
      attributes: 'strokeweight=".5pt"',
      stroke: '<v:stroke weight="5pt"/>',
    });
    expect(nextTop(line, false)).toBeCloseTo(LINE + 2);
    expect(nextTop(line, true)).toBeCloseTo(LINE + 3);
  });

  test('adds its authored distance below', () => {
    const line = vmlLine({
      attributes: 'strokeweight="5pt"',
      style: ';mso-wrap-distance-bottom:3pt',
    });
    expect(nextTop(line, false)).toBeCloseTo(LINE + 5);
    expect(nextTop(line, true)).toBeCloseTo(LINE + 6);
  });

  test('that crosses its own paragraph moves the mark, then the text after it', () => {
    // The line is 4 pt below the paragraph top, inside its 10 pt mark.
    const line = vmlLine({ attributes: 'strokeweight="5pt"', from: 4 });
    expect(nextTop(line, false)).toBeCloseTo(14 + 2 + 10);
    expect(nextTop(line, true)).toBeCloseTo(14 + 3 + 10);
  });

  test.each([
    ['stroked is false', vmlLine({ attributes: 'stroked="false" strokeweight="5pt"' })],
    [
      'the stroke element is off',
      vmlLine({ attributes: 'strokeweight="5pt"', stroke: '<v:stroke on="false"/>' }),
    ],
    ['the weight is zero', vmlLine({ attributes: 'strokeweight="0pt"' })],
    [
      'the shape is not a v:line',
      '<w:r><w:pict><v:shape style="position:absolute;margin-left:80pt;margin-top:16pt;' +
        'width:180pt;height:0;z-index:1;mso-position-horizontal-relative:page" ' +
        'coordsize="3600,0" path="m0,0l3600,0e" filled="f" strokeweight="5pt">' +
        '<w10:wrap type="topAndBottom"/></v:shape></w:pict></w:r>',
    ],
  ])('gains no clearance when %s', (_name, line) => {
    expect(nextTop(line, false)).toBeCloseTo(FLOWS);
    expect(nextTop(line, true)).toBeCloseTo(LINE);
  });

  const projected = (line: string, legacyShapesWrap: boolean) => {
    const part = load(`<w:document ${NS}><w:body>${paragraph(line)}</w:body></w:document>`);
    const authored = indexInlineDrawingProjectionsInPart(part);
    const layout = unwrapZeroHeightObjects(authored, drawingAtomIdentities(part), legacyShapesWrap);
    return { authored, layout };
  };

  test.each([
    ['a diagonal line', vmlLine({ attributes: 'strokeweight="5pt"', to: 20 })],
    ['a square wrap', vmlLine({ attributes: 'strokeweight="5pt"', wrap: 'square' })],
    ['no wrap', vmlLine({ attributes: 'strokeweight="5pt"', wrap: 'none' })],
  ])('keeps the authored projection for %s', (_name, line) => {
    for (const legacyShapesWrap of [false, true]) {
      const { authored, layout } = projected(line, legacyShapesWrap);
      expect(authored.size).toBe(1);
      expect(layout).toBe(authored);
    }
  });

  test('changes only the bottom distance of the layout copy', () => {
    const { authored, layout } = projected(weighted(5), true);
    const [atomId, original] = [...authored][0]!;
    const copy = layout.get(atomId)!;
    expect(original.wrapGeometry!.distancesEmu.bottom).toBe(0);
    expect(copy).toEqual({
      ...original,
      wrapGeometry: {
        ...original.wrapGeometry!,
        distancesEmu: { ...original.wrapGeometry!.distancesEmu, bottom: 3 * EMU },
      },
    });
  });
});
