/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Shading (`w:shd`, CT_Shd, ECMA-376 Part 1 §17.4.32) and the borders around it
// (`w:tcBorders`, CT_TcBorders, §17.4.66; `w:pBdr`, CT_PBdr, §17.3.1.24) share their edges
// in an exported PDF, so no strip of fill shows beside a rule.
import { expect, test } from 'bun:test';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { exportPdf } from '../src/index.ts';
import { docx } from './fixture.ts';

type Rect = readonly [left: number, bottom: number, width: number, height: number];

/** The rectangles filled in the `rg` color `rgb`, in page order. */
async function rects(bytes: Uint8Array, rgb: string): Promise<Rect[]> {
  const parsed = await PDFDocument.load(bytes);
  const stream = parsed.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) =>
      object instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(object).decode())]
        : []
    )
    .join('\n');
  const number = '(-?[\\d.]+)';
  const pattern = new RegExp(`${rgb} rg\\s+${number} ${number} ${number} ${number} re`, 'g');
  return [...stream.matchAll(pattern)].map((m) => [+m[1]!, +m[2]!, +m[3]!, +m[4]!] as const);
}

const RED = '1 0 0';
const YELLOW = '1 1 0';
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const horizontal = (r: Rect) => r[2] > r[3];
const edges = (r: Rect) => ({ left: r[0], bottom: r[1], right: r[0] + r[2], top: r[1] + r[3] });

/** Export `body` after an empty paragraph whose `w:after` spacing (twips) moves it down. */
async function exported(body: string, after = 0) {
  const spacer =
    `<w:p><w:pPr><w:spacing w:before="0" w:after="${after}" w:line="240" ` +
    `w:lineRule="exact"/></w:pPr></w:p>`;
  const options = { fidelityPolicy: 'best-effort', useSystemFonts: false } as const;
  const bytes = (await exportPdf(docx(`${spacer}${body}<w:p/>`), options)).bytes;
  return { fills: await rects(bytes, YELLOW), rules: await rects(bytes, RED) };
}

const edge = (side: string, size: number) =>
  `<w:${side} w:val="single" w:sz="${size}" w:color="FF0000"/>`;
const shd = '<w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>';
const cell = (width: number) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shd}</w:tcPr>` +
  `<w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc>`;
const table = (borders: readonly string[], widths: readonly number[], rows = 1, size = 18) =>
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>` +
  `${borders.map((side) => edge(side, size)).join('')}</w:tblBorders></w:tblPr>` +
  `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>` +
  `${`<w:tr>${widths.map(cell).join('')}</w:tr>`.repeat(rows)}</w:tbl>`;

test('horizontal rules end where the shading ends when no side rule covers it', async () => {
  // Top, left, bottom and inside horizontal rules only: nothing covers the last cell's right end.
  const { fills, rules } = await exported(
    table(['top', 'left', 'bottom', 'insideH'], [2011, 2011], 2)
  );
  const fillRight = Math.max(...fills.map((r) => edges(r).right));
  const ruleRights = rules.filter(horizontal).map((r) => edges(r).right);
  expect(ruleRights.length).toBeGreaterThan(0);
  expect(Math.max(...ruleRights)).toBeCloseTo(fillRight, 6);
  // Adjacent cells' rules meet with no break between them.
  const lefts = new Set(rules.filter(horizontal).map((r) => edges(r).left.toFixed(2)));
  for (const right of ruleRights.filter((r) => !near(r, fillRight)))
    expect(lefts.has(right.toFixed(2))).toBe(true);
});

test("a cell's top and bottom rules share the shading's top and bottom edges", async () => {
  // A 1.5pt rule (`w:sz` in eighths of a point) at a position off the paint grid.
  const { fills, rules } = await exported(
    table(['top', 'left', 'bottom', 'right'], [2007], 1, 12),
    1
  );
  const fill = edges(fills[0]!);
  const across = rules.filter(horizontal).map(edges);
  expect(across.some((r) => near(r.top, fill.top))).toBe(true);
  expect(across.some((r) => near(r.bottom, fill.bottom))).toBe(true);
});

test('each paragraph border shares the edge of the shading it borders', async () => {
  // A 1.5pt box with indents that put its edges off the paint grid.
  const { fills, rules } = await exported(
    `<w:p><w:pPr><w:pBdr>${['top', 'left', 'bottom', 'right'].map((s) => edge(s, 12)).join('')}` +
      `</w:pBdr>${shd}<w:ind w:left="36" w:right="60"/></w:pPr><w:r><w:t>Boxed</w:t></w:r></w:p>`,
    12
  );
  const fill = edges(fills[0]!);
  const across = rules.filter(horizontal).map(edges);
  const down = rules.filter((r) => !horizontal(r)).map(edges);
  expect(across.some((r) => near(r.top, fill.top))).toBe(true);
  expect(across.some((r) => near(r.bottom, fill.bottom))).toBe(true);
  expect(down.some((r) => near(r.left, fill.left))).toBe(true);
  expect(down.some((r) => near(r.right, fill.right))).toBe(true);
});
