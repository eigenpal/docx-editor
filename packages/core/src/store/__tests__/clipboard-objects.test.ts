// Everything that a document shows survives a copy and paste. An object travels with the parts
// it names. What cannot travel gives way to what the reader sees of it, and never leaves a
// relationship id that names nothing, or names another part of the target.

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { binaryPartBytes } from '../package/chart-edit/data.ts';
import type { FragmentTrust } from '../store/clipboard-travel-parts.ts';
import { classicBarChartSpace } from './chartex-fixture.ts';
import { DGM, diagramDocx, diagramPackage, simpleTextBody } from './diagram-fixture.ts';
import { loadPackage, R } from './clipboard-fragment-fixtures.ts';
import {
  NS,
  OLE,
  PNG,
  all,
  attr,
  blank,
  copyBody,
  dangling,
  doc,
  para,
  pasteInto,
  relationshipsXml,
  roundTrip,
  targetOf,
  text,
  type Doc,
  type Pasted,
  type Rel,
} from './clipboard-round-trip-fixture.ts';

const TRUST: readonly FragmentTrust[] = ['own', 'foreign'];
const CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const XLSM = 'application/vnd.ms-excel.sheet.macroEnabled.12';
const TYPES = strToU8(
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'
);
const ZIP = zipSync({ '[Content_Types].xml': TYPES, 'xl/workbook.xml': strToU8('<workbook/>') });
const MACROS = zipSync({
  '[Content_Types].xml': TYPES,
  'xl/workbook.xml': strToU8('<workbook/>'),
  'xl/vbaProject.bin': OLE,
});
const RENAMED_MACROS = zipSync({
  '[Content_Types].xml': strToU8(
    '<Types><Override PartName="/xl/a.bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>'
  ),
  'xl/a.bin': OLE,
});

const inline = (graphic: string, properties = '<wp:docPr id="1" name="Object"/>') =>
  '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
  `<wp:extent cx="914400" cy="914400"/>${properties}<wp:cNvGraphicFramePr/>` +
  `<a:graphic>${graphic}</a:graphic></wp:inline></w:drawing></w:r>`;
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const pic = (blip: string) =>
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="P"/><pic:cNvPicPr/></pic:nvPicPr>' +
  `<pic:blipFill>${blip}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
  '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm>' +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>';
const picture = (blip: string, properties?: string) =>
  inline(`<a:graphicData uri="${PIC}">${pic(blip)}</a:graphicData>`, properties);
const png = (id = 'rPng'): Rel => [id, 'image', 'media/image1.png'];
const pngFile = { 'word/media/image1.png': PNG };

describe('a diagram', () => {
  const PARTS = ['dm', 'lo', 'qs', 'cs'] as const;
  const shown = (label: string) =>
    diagramDocx({ shapes: [{ off: [0, 0], ext: [9, 9], txBody: simpleTextBody(label) }] });

  /** The part each reference of a diagram names, and the label in its saved drawing. */
  function diagrams({ pkg, blocks }: Pasted) {
    return all(blocks, 'relIds').map((node) => {
      const parts = PARTS.map((name) => targetOf(pkg, attr(node, name)!));
      const data = pkg.parts.get(parts[0]!)!;
      const saved = targetOf(pkg, attr(all([data.root], 'dataModelExt')[0]!, 'relId')!);
      const label = JSON.stringify(pkg.parts.get(saved!)!.root).match(/Label \w+/)?.[0];
      return { parts: [...parts, saved], label };
    });
  }

  for (const trust of TRUST)
    test(`${trust}: travels with its data, layout, style, colors, and saved drawing`, () => {
      // The package fixture gives every part a generic type; a real file names each one.
      const files = unzipSync(shown('Label A'));
      const base = 'application/vnd.openxmlformats-officedocument.drawingml.diagram';
      const types = [
        ['data1', `${base}Data+xml`],
        ['layout1', `${base}Layout+xml`],
        ['quickStyle1', `${base}Style+xml`],
        ['colors1', `${base}Colors+xml`],
        ['drawing1', 'application/vnd.ms-office.drawingml.diagramDrawing+xml'],
      ].map(
        ([name, type]) =>
          `<Override PartName="/word/diagrams/${name}.xml" ContentType="${type}"/></Types>`
      );
      files['[Content_Types].xml'] = strToU8(
        types.reduce(
          (xml, type) => xml.replace('</Types>', type),
          strFromU8(files['[Content_Types].xml']!)
        )
      );
      const pasted = pasteInto(blank(), copyBody(loadPackage(zipSync(files))), trust);
      const [diagram, ...rest] = diagrams(pasted);
      expect(rest).toEqual([]);
      expect(diagram!.label).toBe('Label A');
      expect(new Set(diagram!.parts).size).toBe(5);
      expect(dangling(pasted.pkg, pasted.blocks)).toEqual([]);
    });

  test('keeps its own saved drawing beside a diagram with the same ids', () => {
    const first = pasteInto(blank(), copyBody(loadPackage(shown('Label A'))), 'own');
    const second = pasteInto(first.pkg, copyBody(loadPackage(shown('Label B'))), 'own');
    const both = [...diagrams({ pkg: second.pkg, blocks: first.blocks }), ...diagrams(second)];
    expect(both.map(({ label }) => label)).toEqual(['Label A', 'Label B']);
    expect(new Set(both.flatMap(({ parts }) => parts)).size).toBe(10);
  });

  test('without a saved drawing it still travels', () => {
    const source = diagramPackage({ drawingRelationship: 'none' });
    const pasted = pasteInto(blank(), copyBody(source), 'own');
    expect(all(pasted.blocks, 'relIds')[0]!.namespaceUri).toBe(DGM);
    expect(dangling(pasted.pkg, pasted.blocks)).toEqual([]);
  });
});

test('a picture in the document cannot redirect a diagram drawing owned by its data part', () => {
  const files = unzipSync(
    diagramDocx({
      drawingRelationship: 'data',
      shapes: [{ off: [0, 0], ext: [9, 9], txBody: simpleTextBody('Label A') }],
    })
  );
  const rels = 'word/_rels/document.xml.rels';
  const link = '<Relationship Id="rId20" Type="' + R + '/image" Target="media/image1.png"/>';
  files[rels] = strToU8(
    strFromU8(files[rels]!).replace('</Relationships>', link + '</Relationships>')
  );
  files['word/media/image1.png'] = PNG;
  files['[Content_Types].xml'] = strToU8(
    strFromU8(files['[Content_Types].xml']!).replace(
      '</Types>',
      '<Default Extension="png" ContentType="image/png"/></Types>'
    )
  );
  const image = '<w:p ' + NS + '>' + picture('<a:blip r:embed="rId20"/>') + '</w:p>';
  files['word/document.xml'] = strToU8(
    strFromU8(files['word/document.xml']!).replace('<w:body>', '<w:body>' + image)
  );
  const target = doc({
    body: para(''),
    rels: [['rId1', 'image', 'media/first.png']],
    files: { 'word/media/first.png': new Uint8Array([1]) },
  });
  const { pkg, blocks } = pasteInto(target, copyBody(loadPackage(zipSync(files))), 'own');
  expect(all(blocks, 'blip')).toHaveLength(1);
  const id = attr(all(blocks, 'relIds')[0]!, 'dm')!;
  const data = pkg.parts.get(targetOf(pkg, id)!)!;
  const saved = attr(all([data.root], 'dataModelExt')[0]!, 'relId')!;
  const drawing = targetOf(pkg, saved, data.name);
  expect(drawing).toBeTruthy();
  expect(JSON.stringify(pkg.parts.get(drawing!)!.root)).toContain('Label A');
});

test('diagrams that name one saved drawing by different ids all keep it', () => {
  const files = unzipSync(
    diagramDocx({ shapes: [{ off: [0, 0], ext: [9, 9], txBody: simpleTextBody('Label A') }] })
  );
  const relsName = 'word/_rels/document.xml.rels';
  const rels = strFromU8(files[relsName]!);
  const bodyXml = strFromU8(files['word/document.xml']!);
  const dataXml = strFromU8(files['word/diagrams/data1.xml']!);
  const dataRow = rels.match(/<Relationship [^>]*data1\.xml[^>]*>/)![0];
  const drawingRow = rels.match(/<Relationship [^>]*drawing1\.xml[^>]*>/)![0];
  const idOf = (row: string): string => row.match(/ Id="([^"]+)"/)![1]!;
  const again = (row: string): string => row.replace(/ Id="[^"]+"/, ` Id="${idOf(row)}b"`);
  const paragraph = bodyXml.match(/<w:p[ >].*?<\/w:p>/s)![0];
  files['word/document.xml'] = strToU8(
    bodyXml.replace(
      paragraph,
      () => paragraph + paragraph.replace(`r:dm="${idOf(dataRow)}"`, `r:dm="${idOf(dataRow)}b"`)
    )
  );
  files['word/diagrams/data2.xml'] = strToU8(
    dataXml.replace(`relId="${idOf(drawingRow)}"`, `relId="${idOf(drawingRow)}b"`)
  );
  files[relsName] = strToU8(
    rels.replace(
      '</Relationships>',
      () =>
        `${again(dataRow).replace('data1.xml', 'data2.xml')}${again(drawingRow)}</Relationships>`
    )
  );
  const types = '[Content_Types].xml';
  files[types] = strToU8(
    strFromU8(files[types]!).replace(
      /<Override [^>]*data1\.xml[^>]*>/,
      (row) => row + row.replace('data1.xml', 'data2.xml')
    )
  );
  const { pkg, blocks } = pasteInto(blank(), copyBody(loadPackage(zipSync(files))), 'own');
  const drawings = all(blocks, 'relIds').map((node) => {
    const data = pkg.parts.get(targetOf(pkg, attr(node, 'dm')!)!)!;
    return targetOf(pkg, attr(all([data.root], 'dataModelExt')[0]!, 'relId') ?? '');
  });
  expect(drawings).toHaveLength(2);
  expect(drawings).not.toContain(null);
});

describe('a chart whose workbook is not a plain workbook', () => {
  const chart = (book: { type: string; bytes: Uint8Array } | null): Doc => ({
    body: para(
      inline(
        '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
          '<c:chart r:id="rChart"/></a:graphicData>'
      )
    ),
    rels: [['rChart', 'chart', 'charts/chart1.xml']],
    files: {
      'word/charts/chart1.xml': classicBarChartSpace().replace(
        '</c:chartSpace>',
        '<c:externalData r:id="rBook"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>'
      ),
      'word/charts/_rels/chart1.xml.rels': relationshipsXml([
        ['rBook', 'package', '../embeddings/book.bin'],
      ]),
      ...(book ? { 'word/embeddings/book.bin': book.bytes } : {}),
    },
    types: {
      '/word/charts/chart1.xml': CHART,
      ...(book ? { '/word/embeddings/book.bin': book.type } : {}),
    },
  });

  function pastedChart({ pkg, blocks }: Pasted) {
    const part = targetOf(pkg, attr(all(blocks, 'chart')[0]!, 'id')!)!;
    const { root } = pkg.parts.get(part)!;
    const [data] = all([root], 'externalData');
    const book = data ? targetOf(pkg, attr(data, 'id')!, part) : null;
    return { cached: all([root], 'v').length, bytes: book && binaryPartBytes(pkg, book) };
  }
  const cached = all([doc(chart(null)).parts.get('/word/charts/chart1.xml')!.root], 'v').length;

  const CASES = [
    ['a plain workbook', { type: XLSX, bytes: ZIP }, true, true],
    ['a workbook with macros', { type: XLSM, bytes: ZIP }, true, false],
    ['macros in a workbook that claims none', { type: XLSX, bytes: MACROS }, true, false],
    ['macros under another name', { type: XLSX, bytes: RENAMED_MACROS }, true, false],
    [
      'a package with an unsafe path',
      { type: XLSX, bytes: zipSync({ '[Content_Types].xml': TYPES, '../bad': OLE }) },
      true,
      false,
    ],
    [
      'a package with no media types',
      { type: XLSX, bytes: zipSync({ 'xl/workbook.xml': strToU8('<workbook/>') }) },
      true,
      false,
    ],
    [
      'a macro type with a character reference',
      {
        type: XLSX,
        bytes: zipSync({
          '[Content_Types].xml': strToU8(
            '<Types><Override PartName="/xl/a.bin" ContentType="application/vnd.ms-office.vba&#80;roject"/></Types>'
          ),
          'xl/a.bin': OLE,
        }),
      },
      true,
      false,
    ],
    ['OLE data named as a workbook', { type: XLSX, bytes: OLE }, true, false],
    ['no workbook', null, false, false],
  ] as const;
  for (const [name, book, own, foreign] of CASES)
    test(`${name}: the chart keeps its cached values`, () => {
      expect(cached).toBeGreaterThan(0);
      for (const [trust, kept] of [
        ['own', own],
        ['foreign', foreign],
      ] as const) {
        const result = pastedChart(roundTrip(chart(book), trust));
        expect(result.cached).toBe(cached);
        expect(result.bytes ?? null).toEqual(kept ? book!.bytes : null);
      }
    });
});

describe('a picture', () => {
  const LINKED = 'https://pictures.example.invalid/a.png';

  test('linked to another server stays for the page’s own copy only', () => {
    const source: Doc = {
      body: para(text('Text') + picture('<a:blip r:link="rLink"/>')),
      rels: [['rLink', 'image', LINKED, true]],
    };
    const own = roundTrip(source, 'own');
    expect(targetOf(own.pkg, attr(all(own.blocks, 'blip')[0]!, 'link')!)).toBe(LINKED);
    const foreign = roundTrip(source, 'foreign');
    expect(all(foreign.blocks, 'drawing')).toEqual([]);
    expect(all(foreign.blocks, 't')).toHaveLength(1);
    expect(JSON.stringify([...foreign.pkg.relationships])).not.toContain('pictures.example');
  });

  test('both embedded and linked keeps the embedded picture', () => {
    const { pkg, blocks } = roundTrip(
      {
        body: para(picture('<a:blip r:embed="rPng" r:link="rLink"/>')),
        rels: [png(), ['rLink', 'image', LINKED, true]],
        files: pngFile,
      },
      'foreign'
    );
    const [blip] = all(blocks, 'blip');
    expect(binaryPartBytes(pkg, targetOf(pkg, attr(blip!, 'embed')!)!)).toEqual(PNG);
    expect(attr(blip!, 'link')).toBeUndefined();
  });

  test('keeps itself when only an extra cannot come along', () => {
    const svg = 'http://schemas.microsoft.com/office/drawing/2016/SVG/main';
    const { pkg, blocks } = roundTrip(
      {
        body: para(
          picture(
            '<a:blip r:embed="rPng"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">' +
              `<asvg:svgBlip xmlns:asvg="${svg}" r:embed="rGone"/></a:ext></a:extLst></a:blip>`,
            '<wp:docPr id="1" name="P"><a:hlinkClick r:id="rNoLink"/></wp:docPr>'
          )
        ),
        rels: [png()],
        files: pngFile,
      },
      'foreign'
    );
    expect(all(blocks, 'blip')).toHaveLength(1);
    expect(all(blocks, 'svgBlip')).toEqual([]);
    expect(all(blocks, 'hlinkClick')).toEqual([]);
    expect(dangling(pkg, blocks)).toEqual([]);
  });

  test('in a group goes alone when it is missing', () => {
    const group = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
    const { pkg, blocks } = roundTrip(
      {
        body: para(
          inline(
            `<a:graphicData uri="${group}"><wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr/>` +
              `${pic('<a:blip r:embed="rPng"/>')}${pic('<a:blip r:embed="rGone"/>')}` +
              '</wpg:wgp></a:graphicData>'
          )
        ),
        rels: [png()],
        files: pngFile,
      },
      'foreign'
    );
    expect(all(blocks, 'pic')).toHaveLength(1);
    expect(dangling(pkg, blocks)).toEqual([]);
  });

  test('that is missing never shows a picture of the target', () => {
    const target = doc({
      body: para(picture('<a:blip r:embed="rGone"/>')),
      rels: [png('rGone')],
      files: pngFile,
    });
    const source: Doc = { body: para(text('A') + picture('<a:blip r:embed="rGone"/>')) };
    for (const trust of TRUST) {
      // It stays as the empty picture that it shows, with its size.
      const { blocks } = roundTrip(source, trust, target);
      expect(all(blocks, 'blip').map(({ attributes }) => attributes)).toEqual([[]]);
      expect(attr(all(blocks, 'extent')[0]!, 'cx')).toBe('914400');
    }
  });
});

describe('compatibility markup (`mc:AlternateContent`)', () => {
  test('keeps the empty picture when every branch lost its image', () => {
    const lost = picture('<a:blip r:embed="rGone"/>').slice('<w:r>'.length, -'</w:r>'.length);
    const { pkg, blocks } = roundTrip(
      {
        body: para(
          `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${lost}</mc:Choice><mc:Fallback>` +
            '<w:pict><v:shape id="s"><v:imagedata r:id="rGone"/></v:shape></w:pict>' +
            '</mc:Fallback></mc:AlternateContent></w:r>'
        ),
      },
      'foreign'
    );
    expect(all(blocks, 'drawing')).toHaveLength(1);
    expect(attr(all(blocks, 'extent')[0]!, 'cx')).toBe('914400');
    expect(dangling(pkg, blocks)).toEqual([]);
  });

  const vml = '<w:pict><v:shape id="s"><v:imagedata r:id="rPng"/></v:shape></w:pict>';
  const drawing = picture('<a:blip r:embed="rGone"/>').slice('<w:r>'.length, -'</w:r>'.length);

  test('falls back when the choice lost its drawing', () => {
    const { pkg, blocks } = roundTrip(
      {
        body: para(
          `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${drawing}</mc:Choice>` +
            `<mc:Fallback>${vml}</mc:Fallback></mc:AlternateContent></w:r>`
        ),
        rels: [png()],
        files: pngFile,
      },
      'foreign'
    );
    expect(all(blocks, 'drawing')).toEqual([]);
    const [image] = all(blocks, 'imagedata');
    expect(binaryPartBytes(pkg, targetOf(pkg, attr(image!, 'id')!)!)).toEqual(PNG);
  });
});

describe('an embedded object', () => {
  const source: Doc = {
    body: para(
      '<w:r><w:object w:dxaOrig="2000" w:dyaOrig="570">' +
        '<v:shape id="_x0000_i1025" style="width:100pt;height:28pt" o:ole="">' +
        '<v:imagedata r:id="rPng"/></v:shape>' +
        '<o:OLEObject Type="Embed" ProgID="Package" ShapeID="_x0000_i1025" ' +
        'DrawAspect="Content" ObjectID="_1" r:id="rOle"/></w:object></w:r>'
    ),
    rels: [png(), ['rOle', 'oleObject', 'embeddings/ole.bin']],
    files: { ...pngFile, 'word/embeddings/ole.bin': OLE },
  };

  test('keeps its data, also when the file names no type for it', () => {
    for (const types of [undefined, { '/word/embeddings/ole.bin': `${R}.oleObject` }]) {
      const { pkg, blocks } = roundTrip({ ...source, ...(types ? { types } : {}) }, 'own');
      const [object] = all(blocks, 'OLEObject');
      expect(binaryPartBytes(pkg, targetOf(pkg, attr(object!, 'id')!)!)).toEqual(OLE);
      expect(attr(object!, 'ShapeID')).toBe(attr(all(blocks, 'shape')[0]!, 'id'));
    }
  });

  test('from another page becomes its preview picture', () => {
    const { pkg, blocks } = roundTrip(source, 'foreign');
    expect(all(blocks, 'object')).toEqual([]);
    expect(all(blocks, 'OLEObject')).toEqual([]);
    const [image] = all(all(blocks, 'pict'), 'imagedata');
    expect(binaryPartBytes(pkg, targetOf(pkg, attr(image!, 'id')!)!)).toEqual(PNG);
    expect([...pkg.partBytes.values()].some((bytes) => bytes[0] === 0xd0)).toBe(false);
  });
});

describe('linked text boxes', () => {
  const box = (inner: string, id: number) =>
    inline(
      '<a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
        `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr/>${inner}<wps:bodyPr/></wps:wsp></a:graphicData>`,
      `<wp:docPr id="${id}" name="Box"/>`
    );
  const head = box(
    `<wps:txbx id="3"><w:txbxContent>${para(text('Boxed'))}</w:txbxContent></wps:txbx>`,
    1
  );
  const tail = box('<wps:linkedTxbx id="3" seq="1"/>', 2);

  test('stay one chain, with a number that the target does not use', () => {
    const chain: Doc = { body: para(head) + para(tail) };
    const { blocks } = roundTrip(chain, 'own', doc(chain));
    const id = attr(all(blocks, 'txbx')[0]!, 'id');
    expect(id).not.toBe('3');
    expect(attr(all(blocks, 'linkedTxbx')[0]!, 'id')).toBe(id);
  });

  test('a body paste reserves numeric story IDs in the header', () => {
    const header =
      para(head.replace('txbx id="3"', 'txbx id="01"')) +
      para(tail.replace('linkedTxbx id="3"', 'linkedTxbx id="1"'));
    const target = doc({
      body:
        para(text('Body')) +
        '<w:sectPr><w:headerReference w:type="default" r:id="rHead"/></w:sectPr>',
      rels: [['rHead', 'header', 'header1.xml']],
      types: {
        '/word/header1.xml':
          'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
      },
      files: { 'word/header1.xml': `<w:hdr ${NS}>${header}</w:hdr>` },
    });
    const { blocks } = roundTrip({ body: para(head) + para(tail) }, 'own', target);
    const id = attr(all(blocks, 'txbx')[0]!, 'id');
    expect(Number(id)).toBeGreaterThan(1);
    expect(attr(all(blocks, 'linkedTxbx')[0]!, 'id')).toBe(id);
  });

  test('a continuation accepts another spelling of the same unsigned short', () => {
    const body = para(head) + para(tail.replace('linkedTxbx id="3"', 'linkedTxbx id="03"'));
    for (const trust of TRUST) {
      const { blocks } = roundTrip({ body }, trust);
      const id = attr(all(blocks, 'txbx')[0]!, 'id');
      expect(all(blocks, 'linkedTxbx').map((link) => attr(link, 'id'))).toEqual([id]);
    }
  });

  test('a box whose story stayed behind is an empty box', () => {
    const { blocks } = roundTrip({ body: para(tail) }, 'own', doc({ body: para(head) }));
    expect(all(blocks, 'linkedTxbx')).toEqual([]);
    expect(all(all(blocks, 'txbx'), 'p')).toHaveLength(1);
  });
});

describe('a field', () => {
  const field = (instruction: string) =>
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    `<w:r><w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r>` +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    `${text('Result')}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

  test('that reads outside content stays a field in the page’s own copy only', () => {
    for (const instruction of ['ADDIN EN.CITE x', 'INCLUDETEXT "a.docx"', 'PAGE']) {
      const source: Doc = { body: para(field(instruction)) };
      const own = roundTrip(source, 'own').blocks;
      expect(all(own, 'instrText')).toHaveLength(1);
      const foreign = roundTrip(source, 'foreign').blocks;
      expect(all(foreign, 'instrText')).toHaveLength(instruction === 'PAGE' ? 1 : 0);
      expect(JSON.stringify(foreign)).toContain('Result');
    }
  });
});
