import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  openHeadlessDocument,
  serializeOoxmlPart,
  type HeadlessDocumentView,
} from '@docx-editor.dev/core/store';
import { documentWithImports } from '../document-imports.ts';
import { documentOrder } from '../document-order.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import type { PendingLine } from '../pending-line.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { componentRows } from '../unsupported-content-flow.ts';
import { lineSegments, lineSegmentsForExport } from '../line-segments.ts';
import { componentToken, createUnsupportedContentProjector } from '../unsupported-content.ts';
import {
  chunk,
  directions,
  importPackage,
  marker,
  pathParagraph,
  start,
  withMarker,
} from './document-import-fixtures.ts';

const source = { data: importPackage(pathParagraph) };
const measurer = createFixedMeasurer(6, 14);

function open(bytes: Uint8Array) {
  const result = openHeadlessDocument(bytes);
  if (!result.ok) throw new Error(result.reason);
  return result.view;
}
function render(
  view: HeadlessDocumentView,
  cache = createParagraphLayoutCache<readonly PendingLine[]>()
) {
  const styles = buildStyleCascadeTable(view.stylesRoot(), view.documentThemeFonts());
  const part = documentWithImports(view, styles);
  const layout = layoutSemanticDocument(part, 1, { measurer, styleCascade: styles, cache });
  const spans = linesOf(layout).flatMap((line) => line.spans);
  return { part, layout, spans, boxes: spans.filter((s) => s.unsupported) };
}

test('absent and off keep the destination definition, explicit on keeps the source', () => {
  const flags = [
    '',
    '<w:matchSrc w:val="false"/>',
    '<w:matchSrc w:val="0"/>',
    '<w:matchSrc w:val="off"/>',
    '<w:matchSrc/>',
    '<w:matchSrc w:val="true"/>',
    '<w:matchSrc w:val="1"/>',
    '<w:matchSrc w:val="on"/>',
  ];
  for (const styleId of ['Path', 'AlternateId']) {
    const view = open(importPackage(start + flags.map(chunk).join('') + start, source, styleId));
    const { boxes } = render(view);
    expect(boxes.map((s) => s.style.color)).toEqual([
      ...Array(4).fill('17517F'),
      ...Array(4).fill('B04A37'),
    ]);
    expect(
      boxes.every((s) => s.text === 'Cross the bridge.' && s.range.start === 0 && s.range.end === 0)
    ).toBe(true);
  }
});

test('direct properties survive destination style substitution, including when a second paragraph follows', () => {
  const first = pathParagraph.replace(
    '<w:r>',
    '<w:r><w:rPr><w:color w:val="008833"/><w:b/><w:i/><w:sz w:val="28"/></w:rPr>'
  );
  const view = open(importPackage(start + chunk() + start, { data: importPackage(first + start) }));
  const { boxes, part, layout } = render(view);
  expect(boxes.map((s) => s.text)).toEqual(['Cross the bridge.', 'Begin']);
  expect(boxes[0]!.style).toMatchObject({
    color: '008833',
    bold: true,
    italic: true,
    fontSizePt: 14,
  });
  expect(serializeOoxmlPart(part)).toEqual(serializeOoxmlPart(view.part()));
  expect(documentOrder(layout)).toHaveLength(2);
});

test('reuses the preview until a package target or the destination style input changes', () => {
  const view = open(directions());
  const styles = buildStyleCascadeTable(view.stylesRoot());
  const body = (v: HeadlessDocumentView) => {
    const node = documentWithImports(v, styles).root.children.find((n) => n.kind === 'body');
    if (node?.kind !== 'body') throw new Error('Missing document body');
    return node;
  };
  expect(body(view).children[1]).toBe(body(view).children[1]);
  const pkg = view.currentPackage();
  const partBytes = new Map(pkg.partBytes);
  partBytes.set('/word/steps.data', importPackage(start));
  const other: HeadlessDocumentView = { ...view, currentPackage: () => ({ ...pkg, partBytes }) };
  expect(body(view).children[1]).not.toBe(body(other).children[1]);
  const cache = createParagraphLayoutCache<readonly PendingLine[]>();
  expect(render(view, cache).boxes[0]!.text).toBe('Cross the bridge.');
  expect(render(other, cache).boxes[0]!.text).toBe('Begin');
  expect(render(view, cache).boxes[0]!.text).toBe('Cross the bridge.');
});

test('read-only XML notice leaves text positions, hidden runs, and foreign namesakes alone', () => {
  const hidden = withMarker.replace('<w:r>', '<w:r><w:rPr><w:vanish/></w:rPr>');
  const foreign = withMarker.replace(marker, '<x:contentPart xmlns:x="urn:elsewhere"/>');
  const view = open(importPackage(withMarker + hidden + foreign));
  const { part, boxes, spans } = render(view);
  expect(part).toBe(view.part());
  expect(boxes).toHaveLength(1);
  expect(boxes[0]!.text).toBe('[XML]');
  expect(spans.slice(0, 3).map((s) => [s.text, s.range.start, s.range.end])).toEqual([
    ['Up', 0, 2],
    ['[XML]', 2, 2],
    ['hill', 2, 6],
  ]);
});

test('an equation keeps the XML omission notice between its two text elements', () => {
  const body = '<w:p><m:oMath><m:r><m:t>x</m:t>' + marker + '<m:t>y</m:t></m:r></m:oMath></w:p>';
  const { spans } = render(open(importPackage(body)));
  expect(spans[0]!.equation?.fallbackText).toBe('x[XML]y');
  expect(spans[0]!.range.end).toBe(1);
});

test('an explicit renderer takes priority over both built-in presentations', () => {
  const view = open(directions());
  const host = createUnsupportedContentProjector(() => ({ width: 33, height: 17 })).view(view);
  const { boxes } = render(host);
  expect(boxes.map((s) => [s.text, s.box.width, s.box.height])).toEqual([
    ['\ufffc', 33, 17],
    ['\ufffc', 33, 17],
  ]);
});

test('only literal XHTML paragraphs and a six-digit color can enter the preview', () => {
  const xhtml = (inner: string) =>
    render(
      open(
        importPackage(start + chunk() + start, {
          type: 'application/xhtml+xml',
          data: strToU8(
            '<html xmlns="http://www.w3.org/1999/xhtml"><body>' + inner + '</body></html>'
          ),
        })
      )
    ).boxes[0]!;
  const safe = xhtml('<p style="color: #735741;">A &amp; B</p>');
  expect(safe.text).toBe('A & B');
  expect(safe.style.color).toBe('735741');
  for (const value of [
    '<p hidden="hidden">Hidden</p>',
    '<p onclick="example()">Button</p>',
    '<a href="https://example.org/">Link</a>',
    '<script>value</script>',
    '<img src="https://example.org"/>',
    '<p style="background:url(https://example.org)">Text</p>',
  ]) {
    expect(xhtml('<p>Before</p>' + value).text).toBe('[altChunk]');
  }
});

test('missing, misdirected, external, corrupt, nested, and over-budget content produces a single notice', () => {
  const cases = [
    undefined,
    { ...source, relationship: 'image' },
    { ...source, external: true, target: 'https://example.org/import.docx' },
    { ...source, target: 'absent.data' },
    { ...source, type: 'application/octet-stream' },
    { data: strToU8('not a package') },
    { data: importPackage(start + chunk(), source) },
    { data: importPackage(pathParagraph.replace('Cross the bridge.', 'a'.repeat(513))) },
    { data: importPackage(start.repeat(9)) },
    { data: importPackage(start + '<w:tbl/>') },
    { data: importPackage(start + '<w:p><w:r><w:instrText>DDE</w:instrText></w:r></w:p>') },
    { data: importPackage(pathParagraph.replace('<w:r>', '<w:r><w:rPr><w:vanish/></w:rPr>')) },
    { data: new Uint8Array(128 * 1024 + 1) },
  ];
  for (const input of cases) {
    const { spans } = render(open(importPackage(start + chunk() + start, input)));
    expect(spans.map((s) => s.text)).toEqual(['Begin', '[altChunk]', 'Begin']);
  }
  const { boxes } = render(open(importPackage(start + chunk().repeat(9) + start, source)));
  expect(boxes.at(-1)?.text).toBe('[altChunk]');
  expect(boxes.filter((b) => b.text === 'Cross the bridge.')).toHaveLength(8);
});

test('wraps imported text at grapheme boundaries with no addressable offsets', () => {
  const text = 'Take the footpath uphill. '.repeat(9).trim();
  const view = open(
    importPackage(start + chunk() + start, {
      data: importPackage(pathParagraph.replace('Cross the bridge.', text)),
    })
  );
  const { boxes } = render(view);
  expect(boxes.length).toBeGreaterThan(1);
  expect(boxes.map((b) => b.text).join('')).toBe(text);
  expect(boxes.every((b) => b.range.start === 0 && b.range.end === 0)).toBe(true);
});

function changeStyles(bytes: Uint8Array, replace: (xml: string) => string) {
  const zip = unzipSync(bytes);
  zip['word/styles.xml'] = strToU8(replace(strFromU8(zip['word/styles.xml']!)));
  return zipSync(zip);
}

test('match paragraph defaults by name and character styles by ID or name', () => {
  const flags = chunk() + chunk('<w:matchSrc/>');
  const defaults = (xml: string) => xml.replace('w:styleId=', 'w:default="true" w:styleId=');
  const local = changeStyles(importPackage(start), defaults);
  const destination = changeStyles(
    importPackage(start + flags + start, { data: local }, 'DifferentId'),
    defaults
  );
  expect(render(open(destination)).boxes.map((s) => s.style.color)).toEqual(['17517F', 'B04A37']);

  const body = start.replace('<w:r>', '<w:r><w:rPr><w:rStyle w:val="Accent"/></w:rPr>');
  const character = (xml: string) => xml.replace('w:type="paragraph"', 'w:type="character"');
  const data = changeStyles(importPackage(body, undefined, 'Accent'), character);
  for (const id of ['Accent', 'OtherAccent']) {
    const bytes = changeStyles(importPackage(start + flags + start, { data }, id), character);
    expect(render(open(bytes)).boxes.map((s) => s.style.color)).toEqual(['17517F', 'B04A37']);
  }
});

test('a default can match a nondefault style, including a parent shared across the two documents', () => {
  const path =
    '<w:style w:type="paragraph" w:styleId="Trail"><w:basedOn w:val="Path"/><w:rPr><w:i/></w:rPr></w:style>';
  const normal =
    '<w:style w:type="paragraph" w:styleId="Base" w:default="true"><w:name w:val="Main"/><w:rPr><w:color w:val="445566"/></w:rPr></w:style>';
  const flags = chunk() + chunk('<w:matchSrc w:val="0"/>') + chunk('<w:matchSrc/>');
  const body = start + pathParagraph.replace('w:val="Path"', 'w:val="Trail"');
  const data = changeStyles(importPackage(body), (xml) =>
    xml
      .replace('w:styleId=', 'w:default="true" w:styleId=')
      .replace('</w:styles>', path + '</w:styles>')
  );
  for (const id of ['Path', 'DifferentId']) {
    const doc = changeStyles(importPackage(start + flags + start, { data }, id), (xml) =>
      xml.replace('</w:styles>', normal + '</w:styles>')
    );
    const { boxes } = render(open(doc));
    expect(boxes.map((s) => s.style.color)).toEqual([
      '17517F',
      '17517F',
      '17517F',
      '17517F',
      'B04A37',
      'B04A37',
    ]);
    expect(boxes.filter((_, i) => i % 2 === 1).every((s) => s.style.italic)).toBe(true);
  }
});

test('a named character style inherits a shared parent and its destination-only base', () => {
  const body = start.replace('<w:r>', '<w:r><w:rPr><w:rStyle w:val="Child"/></w:rPr>');
  const character = (xml: string) => xml.replace('w:type="paragraph"', 'w:type="character"');
  const data = changeStyles(importPackage(body), (xml) =>
    character(xml).replace(
      '</w:styles>',
      '<w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Path"/><w:rPr><w:i/></w:rPr></w:style></w:styles>'
    )
  );
  const flags = chunk() + chunk('<w:matchSrc/>');
  const bytes = changeStyles(importPackage(start + flags + start, { data }, 'Other'), (xml) =>
    character(xml)
      .replace('<w:rPr>', '<w:basedOn w:val="Base"/><w:rPr>')
      .replace(
        '</w:styles>',
        '<w:style w:type="character" w:styleId="Base"><w:rPr><w:b/></w:rPr></w:style></w:styles>'
      )
  );
  const { boxes } = render(open(bytes));
  expect(boxes[0]!.style).toMatchObject({ color: '17517F', bold: true, italic: true });
  expect(boxes[1]!.style).toMatchObject({ color: 'B04A37', bold: false, italic: true });
});

test('reject hidden source styles and never use the glossary as the main document style table', () => {
  const hidden = changeStyles(source.data, (xml) => xml.replace('<w:rPr>', '<w:rPr><w:vanish/>'));
  const boxFor = (data: Uint8Array) =>
    render(open(importPackage(start + chunk() + start, { data }))).boxes[0]!;
  expect(boxFor(hidden).text).toBe('[altChunk]');
  const z = unzipSync(hidden);
  z['word/glossary/styles.xml'] = z['word/styles.xml']!;
  delete z['word/styles.xml'];
  z['[Content_Types].xml'] = strToU8(
    strFromU8(z['[Content_Types].xml']!).replace('/word/styles.xml', '/word/glossary/styles.xml')
  );
  z['word/_rels/document.xml.rels'] = strToU8(
    strFromU8(z['word/_rels/document.xml.rels']!).replace(/<Relationship Id="styles"[^>]+\/>/, '')
  );
  expect(boxFor(zipSync(z)).text).toBe('Cross the bridge.');
  expect(boxFor(changeStyles(source.data, () => '<styles xmlns="urn:other"/>')).text).toBe(
    '[altChunk]'
  );
});

test('an imported line is exportable but has no editable segment, including at a combining mark', () => {
  const data = importPackage(pathParagraph.replace('Cross the bridge.', 'A \u0301BC'));
  const { boxes, layout } = render(open(importPackage(start + chunk() + start, { data })));
  const line = linesOf(layout).find((l) => l.spans.some((span) => span.unsupported))!;
  expect(lineSegments(line)).toEqual([]);
  expect(lineSegmentsForExport(line)[0]!.spans[0]!.text).toBe('A \u0301BC');
  const span = boxes[0]!;
  const rows = componentRows(
    { ...span, start: 0, end: 0 },
    measurer,
    measurer.measure('A \u0301', span.style)
  );
  expect(rows.map((r) => r.text)).toEqual(['A \u0301', 'BC']);
});

test('a repeated long ink path contributes one digest and bounded keys', () => {
  const original = render(open(directions())).boxes[1]!.unsupported!;
  const ink = { width: 10, height: 20, path: 'M1 1' + ' L1 2'.repeat(255) };
  let calls = 0;
  const digest = (value: string) => {
    calls++;
    return value.endsWith('2') ? 'a' : 'b';
  };
  const key = componentToken({ ...original, ink }, digest);
  expect(componentToken({ ...original, ink }, digest)).toBe(key);
  expect(calls).toBe(1);
  expect(key.length).toBeLessThan(80);
  expect(componentToken({ ...original, ink: { ...ink, path: 'M1 1 L2 1' } }, digest)).not.toBe(key);
});

test('use the matching paragraph definition’s default font without changing independent source text', () => {
  const fonts = (name: string) => (xml: string) =>
    xml.replace(
      '<w:style ',
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="' +
        name +
        '"/></w:rPr></w:rPrDefault></w:docDefaults><w:style '
    );
  const flags = chunk() + chunk('<w:matchSrc/>');
  const direct = start.replace('<w:r>', '<w:r><w:rPr><w:rFonts w:ascii="Arimo"/></w:rPr>');
  const data = changeStyles(importPackage(pathParagraph + start + direct), fonts('Carlito'));
  const bytes = changeStyles(
    importPackage(start + flags + start, { data }),
    fonts('Liberation Sans')
  );
  const { boxes } = render(open(bytes));
  expect(boxes.map((s) => s.style.fontFamily)).toEqual([
    'Liberation Sans',
    'Carlito',
    'Arimo',
    'Carlito',
    'Carlito',
    'Arimo',
  ]);
});

test('reject font names with CSS expressions before passing a preview to the painter', () => {
  const data = importPackage(
    pathParagraph.replace(
      '<w:r>',
      '<w:r><w:rPr><w:rFonts w:ascii="@url(https://example.org/font)"/></w:rPr>'
    )
  );
  const { boxes } = render(open(importPackage(start + chunk() + start, { data })));
  expect(boxes[0]!.style.fontFamily ?? '').not.toContain('url(');
});

function withTheme(bytes: Uint8Array, major: string, minor: string) {
  const z = unzipSync(bytes);
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme';
  z['word/_rels/document.xml.rels'] = strToU8(
    strFromU8(z['word/_rels/document.xml.rels']!).replace(
      '</Relationships>',
      '<Relationship Id="theme" Type="' + rel + '" Target="theme/ink.xml"/></Relationships>'
    )
  );
  z['[Content_Types].xml'] = strToU8(
    strFromU8(z['[Content_Types].xml']!).replace(
      '</Types>',
      '<Override PartName="/word/theme/ink.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>'
    )
  );
  z['word/theme/ink.xml'] = strToU8(
    '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Print"><a:themeElements><a:fontScheme name="Print"><a:majorFont><a:latin typeface="' +
      major +
      '"/></a:majorFont><a:minorFont><a:latin typeface="' +
      minor +
      '"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>'
  );
  return zipSync(z);
}

test('resolve theme references in the document that defines the rule', () => {
  const flags = chunk() + chunk('<w:matchSrc/>');
  const themeDefault = (xml: string) =>
    xml.replace(
      '<w:style ',
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/></w:rPr></w:rPrDefault></w:docDefaults><w:style '
    );
  const direct = pathParagraph.replace(
    '<w:r>',
    '<w:r><w:rPr><w:rFonts w:asciiTheme="majorAscii"/></w:rPr>'
  );
  const local = (b: Uint8Array) => withTheme(b, 'Arimo', 'Carlito');
  const host = (b: Uint8Array) => withTheme(b, 'Liberation Serif', 'Liberation Sans');
  const data = local(changeStyles(importPackage(start + pathParagraph + direct), themeDefault));
  const bytes = host(changeStyles(importPackage(start + flags + start, { data }), themeDefault));
  expect(render(open(bytes)).boxes.map((s) => s.style.fontFamily)).toEqual([
    'Carlito',
    'Liberation Sans',
    'Arimo',
    'Carlito',
    'Carlito',
    'Arimo',
  ]);
  const character = (xml: string) =>
    themeDefault(
      xml
        .replace('w:type="paragraph"', 'w:type="character"')
        .replace('<w:color ', '<w:rFonts w:asciiTheme="majorHAnsi"/><w:color ')
    );
  const styled = start.replace('<w:r>', '<w:r><w:rPr><w:rStyle w:val="Path"/></w:rPr>');
  const child = local(changeStyles(importPackage(styled), character));
  const pair = host(changeStyles(importPackage(start + flags + start, { data: child }), character));
  expect(render(open(pair)).boxes.map((s) => s.style.fontFamily)).toEqual([
    'Liberation Serif',
    'Arimo',
  ]);
});

test('use the destination default even when only the source has a theme', () => {
  const data = withTheme(importPackage(pathParagraph), 'Arimo', 'Carlito');
  const { boxes, spans } = render(
    open(importPackage(pathParagraph + chunk() + chunk('<w:matchSrc/>'), { data }))
  );
  const main = spans.find((s) => !s.unsupported)!;
  expect(boxes[0]!.style.fontFamily).toBe(main.style.fontFamily);
  expect(boxes[1]!.style.fontFamily).toBe('Carlito');
});

test('the source language selects the supplemental theme font in a related settings part', () => {
  const run = start.replace('<w:r>', '<w:r><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/></w:rPr>');
  const z = unzipSync(withTheme(importPackage(run), 'Liberation Sans', 'Carlito'));
  z['word/theme/ink.xml'] = strToU8(
    strFromU8(z['word/theme/ink.xml']!).replace(
      '</a:minorFont>',
      '<a:font script="Cyrl" typeface="Arimo"/></a:minorFont>'
    )
  );
  z['word/_rels/document.xml.rels'] = strToU8(
    strFromU8(z['word/_rels/document.xml.rels']!).replace(
      '</Relationships>',
      '<Relationship Id="prefs" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="prefs.xml"/></Relationships>'
    )
  );
  z['[Content_Types].xml'] = strToU8(
    strFromU8(z['[Content_Types].xml']!).replace(
      '</Types>',
      '<Override PartName="/word/prefs.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'
    )
  );
  z['word/prefs.xml'] = strToU8(
    '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:themeFontLang w:val="ru-Cyrl-RU"/></w:settings>'
  );
  const data = zipSync(z);
  const { boxes } = render(open(importPackage(start + chunk('<w:matchSrc/>') + start, { data })));
  expect(boxes[0]!.style.fontFamily).toBe('Arimo');
});
