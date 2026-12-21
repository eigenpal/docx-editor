import { describe, expect, test } from 'bun:test';
import { readChartFormatOf } from '../data.ts';
import { NS, parseXmlPart, type Element, type Node } from '../tree.ts';
import type { ChartColor } from '../types.ts';

// ECMA-376 Part 1. c:pieChart (CT_PieChart, §21.2.2.141) and c:doughnutChart
// (CT_DoughnutChart, §21.2.2.50) use c:dPt (CT_DPt, §21.2.2.52) in the first
// series. c:idx (CT_UnsignedInt, §21.2.2.84) identifies a point. The editor uses
// the first exact match. Each generated override contains c:spPr (CT_ShapeProperties,
// §21.2.2.197), a:solidFill (CT_SolidColorFillProperties, §20.1.8.54), and
// a:srgbClr (CT_SRgbColor, §20.1.2.3.32). Other points keep their automatic color.

const PART = '/word/charts/chart1.xml';
const C = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"';
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';

type Kind = 'pie' | 'doughnut';

/** The hex color of generated point `n`. */
const hex = (n: number): string => (0x100000 + n * 7919).toString(16).slice(-6).toUpperCase();

/** A `c:dPt`: `idx` is the raw `c:idx` element, or null for none. */
const dPt = (idx: string | null, color: string): string =>
  `<c:dPt>${idx === null ? '' : idx}<c:bubble3D val="0"/>` +
  `<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr></c:dPt>`;

const idxVal = (val: string): string => `<c:idx val="${val}"/>`;

/** The color the read gives for a `c:dPt` of hex color `color`. */
const rgb = (color: string): string => `#${color}`;

/** A chart part of `kind` with `n` categories and the `c:dPt` markup `points`. */
function chartXml(kind: Kind, n: number, points: string): string {
  let cats = '';
  let vals = '';
  for (let i = 0; i < n; i++) {
    cats += `<c:pt idx="${i}"><c:v>Category ${i + 1}</c:v></c:pt>`;
    vals += `<c:pt idx="${i}"><c:v>${(i % 9) + 1}</c:v></c:pt>`;
  }
  const plot = kind === 'pie' ? 'c:pieChart' : 'c:doughnutChart';
  const tail = kind === 'pie' ? '' : '<c:holeSize val="50"/>';
  return (
    `<c:chartSpace ${C} ${A}><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>` +
    `<${plot}><c:varyColors val="1"/><c:ser><c:idx val="0"/><c:order val="0"/>` +
    `<c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/>` +
    `<c:pt idx="0"><c:v>Series 1</c:v></c:pt></c:strCache></c:strRef></c:tx>${points}` +
    `<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$${n + 1}</c:f><c:strCache><c:ptCount val="${n}"/>` +
    `${cats}</c:strCache></c:strRef></c:cat>` +
    `<c:val><c:numRef><c:f>Sheet1!$B$2:$B$${n + 1}</c:f><c:numCache>` +
    `<c:formatCode>General</c:formatCode><c:ptCount val="${n}"/>${vals}</c:numCache></c:numRef>` +
    `</c:val></c:ser><c:firstSliceAng val="0"/>${tail}</${plot}></c:plotArea>` +
    `<c:plotVisOnly val="1"/></c:chart></c:chartSpace>`
  );
}

function parse(xml: string): Element {
  const read = parseXmlPart(PART, xml);
  if (!read.ok) throw new Error(read.reason);
  return read.part.root;
}

/** The point colors the Chart tab reads, through the production chart format read. */
function pointColors(chartSpace: Element): (ChartColor | null)[] {
  const read = readChartFormatOf({ ownerPart: '/word/document.xml', part: PART, chartSpace });
  if (!read.ok) throw new Error(read.reason);
  expect(read.format.colorsBy).toBe('point');
  return read.format.colors.map((c) => c.color);
}

const colorsOf = (kind: Kind, n: number, points: string) =>
  pointColors(parse(chartXml(kind, n, points)));

/** A deterministic shuffle (linear congruential generator). */
function shuffled<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const KINDS: Kind[] = ['pie', 'doughnut'];

describe('pie and doughnut point colors', () => {
  for (const kind of KINDS) {
    test(`${kind}: the first point with an exact index wins`, () => {
      const points =
        dPt(idxVal('2'), 'AA0002') +
        dPt(idxVal('0'), 'AA0000') +
        dPt(idxVal('2'), 'BB0002') + // duplicate: the first one wins
        dPt(null, 'CC0000') + // no index: applies to no category
        dPt(idxVal('01'), 'CC0001') + // not the exact string "1"
        dPt(idxVal('1.0'), 'CC0002') +
        dPt(idxVal(' 3'), 'CC0003') +
        dPt(idxVal('-0'), 'CC0004') +
        dPt(idxVal(''), 'CC0005') +
        dPt(idxVal('1e0'), 'CC0006') +
        dPt(idxVal('4294967295'), 'CC0007') + // past the categories
        dPt(idxVal('5'), 'AA0005') +
        dPt(idxVal('4'), 'AA0004'); // reversed order
      expect(colorsOf(kind, 6, points)).toEqual([
        rgb('AA0000'),
        null,
        rgb('AA0002'),
        null,
        rgb('AA0004'),
        rgb('AA0005'),
      ]);
    });

    test(`${kind}: a point without a fill keeps the automatic color`, () => {
      const points =
        `<c:dPt>${idxVal('0')}<c:bubble3D val="0"/></c:dPt>` + dPt(idxVal('0'), 'AA0000');
      expect(colorsOf(kind, 2, points)).toEqual([null, null]);
    });

    test(`${kind}: sparse, shuffled, and duplicate indices match a direct search`, () => {
      const n = 300;
      const ids = shuffled(
        Array.from({ length: n * 2 }, (_, k) => k % (n + 40)), // duplicates and indices past n
        kind === 'pie' ? 7 : 11
      ).filter((_, k) => k % 3 !== 0); // sparse
      const specs = ids.map((id, k) => ({ val: String(id), color: hex(k) }));
      const expected = Array.from({ length: n }, (_, i) => {
        const s = specs.find((p) => p.val === String(i));
        return s ? rgb(s.color) : null;
      });
      const points = specs.map((s) => dPt(idxVal(s.val), s.color)).join('');
      expect(colorsOf(kind, n, points)).toEqual(expected);
    });
  }
});

/**
 * A copy of `chartSpace` in which each `c:dPt` counts the reads of its children. The parsed
 * tree is frozen, so the copy is a plain clone.
 */
function counted(chartSpace: Element): { root: Element; reads: () => number } {
  let reads = 0;
  const root = structuredClone(chartSpace) as Element;
  const walk = (el: Element): void => {
    const kids = el.children as Node[];
    for (let k = 0; k < kids.length; k++) {
      const kid = kids[k]!;
      if (kid.kind === 'textValue') continue;
      const e = kid as Element;
      if (e.namespaceUri === NS.c && e.localName === 'dPt') {
        kids[k] = new Proxy(e, {
          get(target, key, receiver) {
            if (key === 'children') reads++;
            return Reflect.get(target, key, receiver);
          },
        });
      } else walk(e);
    }
  };
  walk(root);
  return { root, reads: () => reads };
}

describe('pie and doughnut point color reads', () => {
  for (const kind of KINDS) {
    test(`${kind}: one read visits each data point a fixed number of times`, () => {
      const perPoint: number[] = [];
      for (const n of [64, 1024]) {
        const points = shuffled(
          Array.from({ length: n }, (_, i) => dPt(idxVal(String(i)), hex(i))),
          n
        ).join('');
        const { root, reads } = counted(parse(chartXml(kind, n, points)));
        const colors = pointColors(root);
        expect(colors).toEqual(Array.from({ length: n }, (_, i) => rgb(hex(i))));
        perPoint.push(reads() / n);
      }
      // A search per category read each point about n / 2 times: 512 times at 1024 points.
      for (const r of perPoint) expect(r).toBeLessThanOrEqual(4);
      expect(perPoint[1]).toBe(perPoint[0]!);
    });
  }
});
