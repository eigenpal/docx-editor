import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage, writeOoxmlPackage, type OoxmlPackage } from '../../ooxml-package.ts';
import { readChartFormatOf } from '../data.ts';
import { withChartType } from '../format.ts';
import { withChartSpace, withNewChart } from '../package.ts';
import { elements, NS, parseXmlPart, serializeXmlPart, type Element } from '../tree.ts';
import { CHART_TYPES } from '../type.ts';
import type { ChartType } from '../types.ts';

// A type change keeps the series parts the new series type holds (ECMA-376 Part 1, §21.2.2.167
// to §21.2.2.172): data points (§21.2.2.52), data labels (§21.2.2.49), trendlines
// (§21.2.2.211), and error bars (§21.2.2.55).

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const PART = '/word/charts/chart1.xml';

function blank(): OoxmlPackage {
  const read = readOoxmlPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(`<Relationships xmlns="${REL}"/>`),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p/></w:body></w:document>`
      ),
    })
  );
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

/** A new chart of `type` whose series markup `edit` changes. */
function chartWith(type: ChartType, edit: (xml: string) => string): Element {
  const added = withNewChart(blank(), '/word/document.xml', type, undefined);
  const root = added.pkg.parts.get(added.chartPart)!.root as Element;
  const xml = edit(serializeXmlPart(PART, root));
  const read = parseXmlPart(PART, xml);
  if (!read.ok) throw new Error(read.reason);
  return read.part.root;
}

const find = (el: Element, local: string): Element[] => {
  const out: Element[] = [];
  const walk = (e: Element): void => {
    if (e.namespaceUri === NS.c && e.localName === local) out.push(e);
    for (const k of elements(e)) walk(k);
  };
  walk(el);
  return out;
};

const kidNames = (el: Element): string[] => elements(el).map((e) => e.localName);
const firstSeries = (space: Element): Element => find(space, 'ser')[0]!;
const valOf = (el: Element): string | undefined =>
  el.attributes.find((a) => a.localName === 'val')?.value;

const LABELS =
  '<c:dLbls><c:dLbl><c:idx val="1"/><c:dLblPos val="inBase"/><c:showLegendKey val="0"/><c:showVal val="1"/>' +
  '<c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbl>' +
  '<c:dLblPos val="inEnd"/><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/>' +
  '<c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>';
const POINT =
  '<c:dPt><c:idx val="2"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/><c:spPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></c:spPr></c:dPt>';
const TREND = '<c:trendline><c:trendlineType val="linear"/></c:trendline>';
const ERRORS =
  '<c:errBars><c:errBarType val="both"/><c:errValType val="stdErr"/><c:noEndCap val="0"/></c:errBars>';

/** A clustered column chart whose first series has every part the issue names. */
const fullColumn = (): Element =>
  chartWith('columnClustered', (xml) =>
    xml.replace(
      '<c:invertIfNegative val="0"/>',
      `<c:invertIfNegative val="1"/>${POINT}${LABELS}${TREND}${ERRORS}`
    )
  );

/** The schema sequence of every series type, as one list (see `SERIES_ORDER`). */
const ORDER = [
  'idx',
  'order',
  'tx',
  'spPr',
  'explosion',
  'invertIfNegative',
  'pictureOptions',
  'marker',
  'dPt',
  'dLbls',
  'trendline',
  'errBars',
  'cat',
  'xVal',
  'val',
  'yVal',
  'shape',
  'smooth',
  'extLst',
];

const inSchemaOrder = (names: string[]): boolean =>
  names.every((n, i) => i === 0 || ORDER.indexOf(names[i - 1]!) <= ORDER.indexOf(n));

describe('a chart type change keeps the series parts the new type holds', () => {
  test('column to line keeps labels, points, trendlines, and error bars; drops a bar position', () => {
    const next = withChartType(fullColumn(), 'line');
    const ser = firstSeries(next);
    expect(kidNames(ser)).toEqual([
      'idx',
      'order',
      'tx',
      'marker',
      'dPt',
      'dLbls',
      'trendline',
      'errBars',
      'cat',
      'val',
      'smooth',
    ]);
    const labels = find(ser, 'dLbls')[0]!;
    // `inEnd` and `inBase` are bar positions: a line label takes its default position.
    expect(find(labels, 'dLblPos')).toEqual([]);
    expect(find(labels, 'dLbl').length).toBe(1);
    const format = readChartFormatOf({ ownerPart: '', part: PART, chartSpace: next });
    expect(format.ok && format.format.dataLabels).toBe(true);
  });

  test('column to stacked bar keeps the bar positions inside the bar and invertIfNegative', () => {
    const ser = firstSeries(withChartType(fullColumn(), 'barStacked'));
    expect(valOf(find(ser, 'invertIfNegative')[0]!)).toBe('1');
    expect(find(ser, 'dLblPos').map(valOf)).toEqual(['inBase', 'inEnd']);
    expect(find(ser, 'trendline').length).toBe(1);
  });

  test('column to pie keeps labels and points, and drops trendlines and error bars', () => {
    const ser = firstSeries(withChartType(fullColumn(), 'pie'));
    expect(kidNames(ser)).toEqual(['idx', 'order', 'tx', 'dPt', 'dLbls', 'cat', 'val']);
    // A pie draws labels inside the end of a slice.
    expect(find(ser, 'dLblPos').map(valOf)).toEqual(['inEnd']);
  });

  test('column to scatter gives the error bars their Y direction', () => {
    const ser = firstSeries(withChartType(fullColumn(), 'scatterLines'));
    const bars = find(ser, 'errBars');
    expect(bars.length).toBe(1);
    expect(kidNames(bars[0]!)[0]).toBe('errDir');
    expect(valOf(find(bars[0]!, 'errDir')[0]!)).toBe('y');
  });

  test('scatter to line keeps only the error bars along the values', () => {
    const xy = chartWith('scatterLines', (xml) =>
      xml.replace(
        /(<c:ser>(?:(?!<\/c:ser>).)*?)(<c:xVal>)/s,
        `$1<c:errBars><c:errDir val="x"/><c:errBarType val="both"/><c:errValType val="stdErr"/></c:errBars>` +
          `<c:errBars><c:errDir val="y"/><c:errBarType val="plus"/><c:errValType val="stdErr"/></c:errBars>$2`
      )
    );
    expect(find(firstSeries(xy), 'errBars').length).toBe(2);
    const bars = find(firstSeries(withChartType(xy, 'line')), 'errBars');
    expect(bars.length).toBe(1);
    expect(valOf(find(bars[0]!, 'errDir')[0]!)).toBe('y');
  });

  test('pie to doughnut keeps the slice explosion; pie to column drops it and the slice colors', () => {
    const pie = chartWith('pie', (xml) =>
      xml.replace(/(<c:ser>(?:(?!<\/c:ser>).)*?)(<c:dPt>|<c:cat>)/s, `$1<c:explosion val="12"/>$2`)
    );
    const doughnut = firstSeries(withChartType(pie, 'doughnut'));
    expect(find(doughnut, 'explosion').length).toBe(1);
    const column = firstSeries(withChartType(pie, 'columnClustered'));
    expect(find(column, 'explosion')).toEqual([]);
    expect(find(column, 'dPt')).toEqual([]);
  });

  test('the labels of the whole plot lose a position the new plot cannot draw', () => {
    const space = chartWith('columnClustered', (xml) =>
      xml.replace(
        /<c:gapWidth /,
        '<c:dLbls><c:dLblPos val="outEnd"/><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/>' +
          '<c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls><c:gapWidth '
      )
    );
    const plot = find(withChartType(space, 'area'), 'areaChart')[0]!;
    const labels = elements(plot).find((e) => e.localName === 'dLbls')!;
    expect(find(labels, 'dLblPos')).toEqual([]);
    expect(find(labels, 'showVal').length).toBe(1);
  });

  test('every type change writes series in schema order and survives save and reopen', () => {
    for (const from of CHART_TYPES) {
      const start = from === 'columnClustered' ? fullColumn() : withChartType(fullColumn(), from);
      for (const to of CHART_TYPES) {
        if (to === from) continue;
        const next = withChartType(start, to);
        for (const ser of find(next, 'ser')) expect(inSchemaOrder(kidNames(ser))).toBe(true);
        const added = withNewChart(blank(), '/word/document.xml', 'columnClustered', undefined);
        const read = readOoxmlPackage(
          writeOoxmlPackage(withChartSpace(added.pkg, added.chartPart, next))
        );
        if (!read.ok) throw new Error(read.reason);
        const root = read.package.parts.get(added.chartPart)!.root as Element;
        const format = readChartFormatOf({
          ownerPart: '',
          part: added.chartPart,
          chartSpace: root,
        });
        expect(format.ok && format.format.type).toBe(to);
      }
    }
  });
});
