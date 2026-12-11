/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { PDFDocument, PDFDict, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { exportPdf } from '../src/index.ts';
import { docx } from './fixture.ts';

function input(open = false, unsupported = false) {
  const polygon = (low: number, high: number) =>
    `<a:moveTo><a:pt x="${low}" y="${low}"/></a:moveTo><a:lnTo><a:pt x="${high}" y="${low}"/></a:lnTo><a:lnTo><a:pt x="${high}" y="${high}"/></a:lnTo><a:lnTo><a:pt x="${low}" y="${high}"/></a:lnTo><a:close/>`;
  const geometry = open
    ? '<a:prstGeom prst="line"><a:avLst/></a:prstGeom>'
    : `<a:custGeom><a:pathLst><a:path w="1000" h="1000">${polygon(0, 1000)}${polygon(250, 750)}</a:path></a:pathLst></a:custGeom>`;
  return docx(`<w:p><w:r><w:drawing
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
    xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
    <wp:inline><wp:extent cx="1270000" cy="635000"/><wp:docPr id="1" name="Shape"/>
    <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
    <wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm>${geometry}
    ${open ? '<a:noFill/>' : '<a:solidFill><a:srgbClr val="FF0000"><a:alpha val="50000"/></a:srgbClr></a:solidFill>'}
    <a:ln w="12700"><a:solidFill><a:srgbClr val="0000FF"><a:alpha val="25000"/></a:srgbClr></a:solidFill>
    ${open ? `<a:tailEnd type="${unsupported ? 'spiral' : 'triangle'}" w="med" len="med"/>` : ''}
    </a:ln></wps:spPr></wps:wsp></a:graphicData></a:graphic></wp:inline>
    </w:drawing></w:r></w:p>`);
}

async function inspect(open: boolean) {
  const result = await exportPdf(input(open), { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const pdf = await PDFDocument.load(result.bytes);
  const commands = pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, value]) =>
      value instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(value).decode())]
        : []
    )
    .filter((text) => text.includes('ShapeAlpha'))
    .join('\n');
  const states = pdf.getPage(0).node.Resources()!.lookup(PDFName.of('ExtGState'), PDFDict);
  return { commands, states: states.keys().map((key) => states.lookup(key, PDFDict)) };
}

test('solid shape holes use even-odd fill with independent fill and stroke opacity', async () => {
  const { commands, states } = await inspect(false);
  expect(commands).toContain('0 0 m 100 0 l 100 50 l 0 50 l h');
  expect(commands).toContain('25 12.5 m 75 12.5 l 75 37.5 l 25 37.5 l h');
  expect(commands).toContain('\nB*\n');
  expect(commands).toContain('1 0 0 rg');
  expect(commands).toContain('0 0 1 RG 1 w');
  expect(states[0]!.get(PDFName.of('ca'))!.toString()).toBe('0.5');
  expect(states[0]!.get(PDFName.of('CA'))!.toString()).toBe('0.25');
});

test('open connectors remain open and arrowheads inherit stroke opacity', async () => {
  const { commands, states } = await inspect(true);
  // The line stops at the triangle's base, less half its width, and stays open.
  expect(commands).toMatch(/0 0 m 95\.08\d* 47\.54\d* l\nS/);
  expect(commands).not.toMatch(/0 0 m [\d.]+ [\d.]+ l h/);
  expect(commands).toContain('h f');
  expect(states.at(-1)!.get(PDFName.of('ca'))!.toString()).toBe('0.25');
});

test('an edge rule widens the clip by half its stroke on its own side only', async () => {
  // A 100pt x 50pt group whose only child is a 2pt vertical rule on its left edge.
  const bytes = docx(`<w:p><w:r><w:drawing
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
    xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"
    xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup">
    <wp:inline><wp:extent cx="1270000" cy="635000"/><wp:effectExtent l="0" t="0" r="0" b="0"/>
    <wp:docPr id="1" name="Rule"/>
    <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup">
    <wpg:wgp><wpg:grpSpPr><a:xfrm><a:chOff x="0" y="0"/><a:chExt cx="1270000" cy="635000"/></a:xfrm>
    </wpg:grpSpPr><wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="635000"/></a:xfrm>
    <a:prstGeom prst="line"><a:avLst/></a:prstGeom>
    <a:ln w="25400"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>
    </wps:spPr></wps:wsp></wpg:wgp></a:graphicData></a:graphic></wp:inline>
    </w:drawing></w:r></w:p>`);
  const result = await exportPdf(bytes, { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const pdf = await PDFDocument.load(result.bytes);
  const commands = pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, value]) =>
      value instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(value).decode())]
        : []
    )
    .find((text) => text.includes('ShapeAlpha'))!;
  const match = /q (\S+) (\S+) (\S+) (\S+) re W n\n\S+ 0 0 \S+ (\S+) \S+ cm/.exec(commands)!;
  const [clipX, , clipWidth, clipHeight, contentX] = match.slice(1, 6).map(Number);
  expect(clipX).toBeCloseTo(contentX! - 1, 3);
  expect(clipWidth).toBeCloseTo(101, 3);
  // Butt caps add nothing above or below a vertical rule.
  expect(clipHeight).toBeCloseTo(50, 3);
});

async function insetCommands(fill: string) {
  const bytes = docx(`<w:p><w:r><w:drawing
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
    xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
    <wp:inline><wp:extent cx="1270000" cy="635000"/><wp:docPr id="1" name="Box"/>
    <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
    <wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}
    <a:ln w="25400" algn="in"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>
    </wps:spPr></wps:wsp></a:graphicData></a:graphic></wp:inline>
    </w:drawing></w:r></w:p>`);
  const result = await exportPdf(bytes, { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const pdf = await PDFDocument.load(result.bytes);
  return pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, value]) =>
      value instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(value).decode())]
        : []
    )
    .find((text) => text.includes('ShapeAlpha'))!;
}

test('an inset outline strokes at twice its width inside a clip to its own path', async () => {
  const box = '0 0 m 100 0 l 100 50 l 0 50 l h';
  // The path is written once as the clip and once to paint, with or without a fill.
  const outline = await insetCommands('<a:noFill/>');
  expect(outline).toContain(`0 0 0 RG 4 w\nq ${box} W* n\n${box}\nS Q`);
  expect(outline.split(box)).toHaveLength(3);
  const filled = await insetCommands('<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>');
  expect(filled).toContain(`q ${box} W* n\n${box}\nB* Q`);
  expect(filled.split(box)).toHaveLength(3);
});

test('a standalone vertical line exports with a clip one stroke wide', async () => {
  const bytes = docx(`<w:p><w:r><w:drawing
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
    xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
    <wp:inline><wp:extent cx="0" cy="635000"/><wp:docPr id="1" name="Line"/>
    <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
    <wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="635000"/></a:xfrm>
    <a:prstGeom prst="line"><a:avLst/></a:prstGeom>
    <a:ln w="25400"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>
    </wps:spPr></wps:wsp></a:graphicData></a:graphic></wp:inline>
    </w:drawing></w:r></w:p>`);
  const result = await exportPdf(bytes, { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const pdf = await PDFDocument.load(result.bytes);
  const commands = pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, value]) =>
      value instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(value).decode())]
        : []
    )
    .find((text) => text.includes('ShapeAlpha'))!;
  const match = /q (\S+) (\S+) (\S+) (\S+) re W n\n(\S+) 0 0 (\S+) \S+ \S+ cm/.exec(commands)!;
  const [, , width, height, sx, sy] = match.slice(1, 7).map(Number);
  expect(width).toBeCloseTo(2, 3);
  expect(height).toBeCloseTo(50, 3);
  // The collapsed axis borrows the other axis's scale, so the stroke keeps its width.
  expect(sx).toBeCloseTo(1, 6);
  expect(sy).toBeCloseTo(-1, 6);
  expect(commands).toContain('0 0 m 0 50 l\nS');
});

test('a turned shape paints turned about its extent centre, unclipped by its extent', async () => {
  // A 100pt x 50pt rectangle turned a quarter turn: it paints 50pt wide and 100pt tall.
  const bytes = docx(`<w:p><w:r><w:drawing
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
    xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
    <wp:inline><wp:extent cx="1270000" cy="635000"/><wp:effectExtent l="0" t="0" r="0" b="0"/>
    <wp:docPr id="1" name="Turned"/>
    <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
    <wps:wsp><wps:spPr><a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>
    </wps:spPr></wps:wsp></a:graphicData></a:graphic></wp:inline>
    </w:drawing></w:r></w:p>`);
  const result = await exportPdf(bytes, { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const pdf = await PDFDocument.load(result.bytes);
  const commands = pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, value]) =>
      value instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(value).decode())]
        : []
    )
    .find((text) => text.includes('ShapeAlpha'))!;
  // Turned about (50, 25): x from 25 to 75, y from -25 to 75, above the extent's top.
  expect(commands).toContain('75 -25 m 75 75 l 25 75 l 25 -25 l h');
  // The clip spans the turned shape: 25pt above the 50pt extent and 25pt below it.
  const match = /q (\S+) (\S+) (\S+) (\S+) re W n\n\S+ 0 0 \S+ \S+ (\S+) cm/.exec(commands)!;
  const [, clipY, , clipHeight, top] = match.slice(1, 6).map(Number);
  expect(clipHeight).toBeCloseTo(100, 3);
  expect(clipY! + clipHeight!).toBeCloseTo(top! + 25, 3);
});

/** The PDF content stream of a one-drawing document whose inline shape is `graphic`. */
async function inlineShapeCommands(effect: string, xfrmExtent: string, body: string) {
  const bytes = docx(`<w:p><w:r><w:drawing
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
    xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
    <wp:inline><wp:extent ${xfrmExtent}/><wp:effectExtent ${effect}/>
    <wp:docPr id="1" name="Upright"/>
    <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
    <wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${xfrmExtent}/></a:xfrm>
    ${body}</wps:spPr></wps:wsp></a:graphicData></a:graphic></wp:inline>
    </w:drawing></w:r></w:p>`);
  const result = await exportPdf(bytes, { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const pdf = await PDFDocument.load(result.bytes);
  const commands = pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, value]) =>
      value instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(value).decode())]
        : []
    )
    .find((text) => text.includes('ShapeAlpha'))!;
  const match = /q (\S+) (\S+) (\S+) (\S+) re W n\n\S+ 0 0 \S+ \S+ (\S+) cm/.exec(commands)!;
  const [clipX, clipY, clipWidth, clipHeight, top] = match.slice(1, 6).map(Number);
  return {
    clipX: clipX!,
    clipY: clipY!,
    clipWidth: clipWidth!,
    clipHeight: clipHeight!,
    top: top!,
  };
}

test('an upright callout paints its tail below its extent', async () => {
  // A 100 x 40pt callout: its default tail reaches 45pt down, 5pt past the extent.
  const clip = await inlineShapeCommands(
    'l="0" t="0" r="0" b="0"',
    'cx="1270000" cy="508000"',
    '<a:prstGeom prst="wedgeRectCallout"><a:avLst/></a:prstGeom>' +
      '<a:solidFill><a:srgbClr val="0080FF"/></a:solidFill>'
  );
  expect(clip.clipHeight).toBeCloseTo(45, 3);
  expect(clip.clipWidth).toBeCloseTo(100, 3);
});

test('a negative effect extent does not cut an upright shape', async () => {
  // A 100 x 40pt rectangle with a 10pt negative effect extent on every side paints whole.
  const clip = await inlineShapeCommands(
    'l="-127000" t="-127000" r="-127000" b="-127000"',
    'cx="1270000" cy="508000"',
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
      '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>'
  );
  expect(clip.clipWidth).toBeCloseTo(100, 3);
  expect(clip.clipHeight).toBeCloseTo(40, 3);
});

test('a turned group paints its members turned about its extent centre, unclipped', async () => {
  // A 100pt x 50pt group, turned a quarter turn, holding one rectangle that fills it in 200 x
  // 100 child units: the member paints 50pt wide and 100pt tall, as a turned shape does.
  const bytes = docx(`<w:p><w:r><w:drawing
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
    xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"
    xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup">
    <wp:inline><wp:extent cx="1270000" cy="635000"/><wp:effectExtent l="0" t="0" r="0" b="0"/>
    <wp:docPr id="1" name="Turned group"/>
    <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup">
    <wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm rot="5400000"><a:off x="0" y="0"/>
    <a:ext cx="1270000" cy="635000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="1270000"/>
    </a:xfrm></wpg:grpSpPr><wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/>
    <a:ext cx="2540000" cy="1270000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
    <a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:ln><a:noFill/></a:ln></wps:spPr>
    <wps:bodyPr/></wps:wsp></wpg:wgp></a:graphicData></a:graphic></wp:inline>
    </w:drawing></w:r></w:p>`);
  const result = await exportPdf(bytes, { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const pdf = await PDFDocument.load(result.bytes);
  const commands = pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, value]) =>
      value instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(value).decode())]
        : []
    )
    .find((text) => text.includes('ShapeAlpha'))!;
  // Turned about (50, 25): x from 25 to 75, y from -25 to 75, above the extent's top.
  expect(commands).toContain('75 -25 m 75 75 l 25 75 l 25 -25 l h');
  // The clip spans the turned member: 25pt above the 50pt extent and 25pt below it.
  const match = /q (\S+) (\S+) (\S+) (\S+) re W n\n\S+ 0 0 \S+ \S+ (\S+) cm/.exec(commands)!;
  const [, clipY, , clipHeight, top] = match.slice(1, 6).map(Number);
  expect(clipHeight).toBeCloseTo(100, 3);
  expect(clipY! + clipHeight!).toBeCloseTo(top! + 25, 3);
});

test('geometry outside Core admission still refuses strict export', async () => {
  await expect(exportPdf(input(true, true), { fidelityPolicy: 'strict' })).rejects.toMatchObject({
    diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'drawing' })]),
  });
});
