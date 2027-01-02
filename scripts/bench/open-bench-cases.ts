// Generated documents for the opening benchmark. Each one stresses one cost of opening.
//
// The documents are deterministic: a case returns the same bytes on every machine, so two
// revisions measure the same input. They hold random words only.

import { strToU8, zipSync } from 'fflate';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006';
const NS =
  `xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${DRAWING}/wordprocessingDrawing" ` +
  `xmlns:a="${DRAWING}/main" xmlns:pic="${DRAWING}/picture"`;
const WORDS = (
  'availability baseline charges delivery engine failure grading holdback interval journal ' +
  'kickoff ledger measure notice output period quarter report schedule target uptime variance ' +
  'window agreement the of and to in for by with on shall any such other party'
).split(' ');

/** Mulberry32. Small, seeded, and the same in every runtime. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Kit {
  /** An integer in `[low, high)`. */
  between(low: number, high: number): number;
  words(count: number): string;
}

function kit(): Kit {
  const next = random(7);
  const between = (low: number, high: number) => low + Math.floor(next() * (high - low));
  return {
    between,
    words: (count) => times(count, () => WORDS[between(0, WORDS.length)]!).join(' '),
  };
}

const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index));
const each = (count: number, make: (index: number) => string) => times(count, make).join('');
const run = (text: string, properties = '') =>
  `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (content: string, properties = '') =>
  `<w:p>${properties && `<w:pPr>${properties}</w:pPr>`}${content}</w:p>`;
const fieldChar = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const instruction = (code: string) =>
  `<w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>`;
const field = (code: string, result: string) =>
  fieldChar('begin') + instruction(code) + fieldChar('separate') + run(result) + fieldChar('end');
const section = (references = '', extra = '') =>
  `<w:sectPr>${references}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" ` +
  `w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>${extra}</w:sectPr>`;
const numbered = (level: number, id: number) =>
  `<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`;

function cell(content: string, width: number, extra = ''): string {
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${extra}</w:tcPr>${content}</w:tc>`;
}

function table(
  rows: number,
  columns: number,
  make: (row: number, column: number) => string,
  { properties = '', width = Math.floor(9360 / columns) } = {}
): string {
  return (
    '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/>' +
    `${properties.includes('w:tblpPr') ? properties : ''}<w:tblW w:w="0" w:type="auto"/>` +
    `${properties.includes('w:tblpPr') ? '' : properties}<w:tblLook w:val="04A0" w:firstRow="1" ` +
    'w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>' +
    `<w:tblGrid>${each(columns, () => `<w:gridCol w:w="${width}"/>`)}</w:tblGrid>` +
    each(
      rows,
      (row) =>
        `<w:tr>${row === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}` +
        `${each(columns, (column) => make(row, column))}</w:tr>`
    ) +
    '</w:tbl>'
  );
}

function styles(): string {
  const heading = (level: number) =>
    `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/>` +
    '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:keepLines/>' +
    `<w:spacing w:before="240" w:after="60"/><w:outlineLvl w:val="${level - 1}"/></w:pPr>` +
    `<w:rPr><w:b/><w:sz w:val="${34 - 2 * level}"/></w:rPr></w:style>`;
  const edge = (name: string) => `<w:${name} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`;
  const shade = (fill: string) =>
    `<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${fill}"/></w:tcPr>`;
  return (
    `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" ` +
    'w:eastAsia="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/>' +
    '<w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>' +
    '<w:spacing w:after="120" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    each(6, (index) => heading(index + 1)) +
    '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/>' +
    '<w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/>' +
    '<w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="18"/></w:rPr></w:style>' +
    '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/>' +
    '<w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/>' +
    '<w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/>' +
    '<w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
    '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/>' +
    '<w:basedOn w:val="TableNormal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/>' +
    '</w:pPr><w:tblPr><w:tblStyleRowBandSize w:val="1"/><w:tblBorders>' +
    ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(edge).join('') +
    '</w:tblBorders></w:tblPr><w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr>' +
    `${shade('D9E2F3')}</w:tblStylePr><w:tblStylePr w:type="band1Horz">${shade('F2F2F2')}` +
    '</w:tblStylePr></w:style></w:styles>'
  );
}

function numbering(): string {
  const level = (index: number, format: string, text: string, hanging: number) =>
    `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>` +
    `<w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr>` +
    `<w:ind w:left="${720 * (index + 1)}" w:hanging="${hanging}"/></w:pPr></w:lvl>`;
  const formats = ['decimal', 'lowerLetter', 'lowerRoman'];
  const text = (index: number) =>
    index < 3 ? each(index + 1, (part) => `%${part + 1}.`) : `%${index + 1}.`;
  return (
    `<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>` +
    each(9, (index) => level(index, formats[index % 3]!, text(index), 360 + 180 * index)) +
    '</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>' +
    each(9, (index) => level(index, 'bullet', '•', 360)) +
    '</w:abstractNum>' +
    each(
      200,
      (index) => `<w:num w:numId="${index + 1}"><w:abstractNumId w:val="${index % 2}"/></w:num>`
    ) +
    '</w:numbering>'
  );
}

/** A 1x1 PNG. The declared extent sets the size on the page. */
const PIXEL = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaPhfDwADgQGA0HcEhgAAAABJRU5ErkJggg=='
  ),
  (character) => character.charCodeAt(0)
);

interface Extra {
  /** Parts beside the body, by name without digits, such as `header1`. */
  readonly parts?: Readonly<Record<string, string>>;
  readonly images?: number;
}

function pack(body: string, { parts = {}, images = 0 }: Extra = {}): Uint8Array {
  const all: Record<string, string> = {
    styles: styles(),
    numbering: numbering(),
    settings:
      `<w:settings ${NS}><w:compat><w:compatSetting w:name="compatibilityMode" ` +
      'w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>',
    ...parts,
  };
  const role = (name: string) => name.replace(/\d/g, '');
  const names = Object.keys(all);
  const relationship = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`;
  const files: Record<string, string> = {
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="png" ContentType="image/png"/>' +
      `<Override PartName="/word/document.xml" ContentType="${CONTENT_TYPE}document.main+xml"/>` +
      names
        .map(
          (name) =>
            `<Override PartName="/word/${name}.xml" ContentType="${CONTENT_TYPE}${role(name)}+xml"/>`
        )
        .join('') +
      '</Types>',
    '_rels/.rels':
      `<Relationships xmlns="${PACKAGE_RELS}">` +
      `${relationship('r1', 'officeDocument', 'word/document.xml')}</Relationships>`,
    'word/document.xml': `<w:document ${NS}><w:body>${body}</w:body></w:document>`,
    'word/_rels/document.xml.rels':
      `<Relationships xmlns="${PACKAGE_RELS}">` +
      names.map((name) => relationship(`r${name}`, role(name), `${name}.xml`)).join('') +
      each(images, (index) => relationship(`rimage${index}`, 'image', `media/image${index}.png`)) +
      `<Relationship Id="rlink" Type="${R}/hyperlink" Target="https://example.com/" TargetMode="External"/>` +
      '</Relationships>',
  };
  for (const name of names) files[`word/${name}.xml`] = all[name]!;
  const entries: Record<string, Uint8Array> = {};
  for (const [name, xml] of Object.entries(files)) entries[name] = strToU8(xml);
  for (let index = 0; index < images; index += 1) entries[`word/media/image${index}.png`] = PIXEL;
  return zipSync(entries, { mtime: new Date('2024-01-01T00:00:00Z') });
}

function picture(image: number, id: number, floating: boolean): string {
  const size = 'cx="1200000" cy="900000"';
  const graphic =
    `<a:graphic><a:graphicData uri="${DRAWING}/picture"><pic:pic><pic:nvPicPr>` +
    `<pic:cNvPr id="${id}" name="picture.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>` +
    `<a:blip r:embed="rimage${image}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr>` +
    `<a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/>` +
    '</a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>';
  const name = `<wp:docPr id="${id}" name="Picture ${id}"/>`;
  if (!floating)
    return (
      '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
      `<wp:extent ${size}/>${name}${graphic}</wp:inline></w:drawing></w:r>`
    );
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" ' +
    `relativeHeight="${id}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column">' +
    `<wp:align>${id % 4 === 0 ? 'left' : 'right'}</wp:align></wp:positionH>` +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `<wp:extent ${size}/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:wrapSquare wrapText="bothSides"/>${name}${graphic}</wp:anchor></w:drawing></w:r>`
  );
}

export interface OpenCase {
  /** What the document stresses. */
  readonly about: string;
  /** Build the document at `scale`; 1 is the measured size, and tests use a small part. */
  readonly build: (scale?: number) => Uint8Array;
}

const sized = (count: number, scale: number) => Math.max(2, Math.round(count * scale));

export const OPEN_CASES: Readonly<Record<string, OpenCase>> = {
  'table-huge': {
    about: '4,000 rows of 8 short cells with automatic column widths',
    build: (scale = 1) => {
      const { between, words } = kit();
      const text = (row: number, column: number) =>
        row === 0 ? `Column ${column}` : column === 1 ? words(3) : String(between(0, 99999));
      const rows = table(sized(4000, scale), 8, (row, column) =>
        cell(paragraph(run(text(row, column))), 1170)
      );
      return pack(paragraph(run('Measurements')) + rows + paragraph(run('End')) + section());
    },
  },
  'table-text': {
    about: '1,500 rows of 5 wrapped cells with fixed column widths',
    build: (scale = 1) => {
      const { words } = kit();
      const rows = table(
        sized(1500, scale),
        5,
        (_, column) =>
          cell(
            paragraph(run(words(column % 4 === 0 ? 4 : 22), '<w:sz w:val="20"/>')) +
              (column === 2 ? paragraph(run(words(9))) : ''),
            1872
          ),
        { properties: '<w:tblLayout w:type="fixed"/>' }
      );
      return pack(paragraph(run('Requirements')) + rows + paragraph(run('End')) + section());
    },
  },
  'table-merged': {
    about: '2,000 rows of 6 cells with vertical merges and shading',
    build: (scale = 1) => {
      const { words } = kit();
      const rows = table(sized(2000, scale), 6, (row, column) => {
        const starts = row % 6 === 1 || row === 0;
        if (column > 0)
          return cell(
            paragraph(run(words(6))),
            1500,
            (row + column) % 7 === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="FFF2CC"/>' : ''
          );
        return cell(
          paragraph(starts ? run(words(3)) : ''),
          1500,
          `<w:vMerge${starts ? ' w:val="restart"' : ''}/>`
        );
      });
      return pack(rows + paragraph(run('End')) + section());
    },
  },
  'table-nested': {
    about: '500 rows that each hold a 3 by 3 table in a cell',
    build: (scale = 1) => {
      const { words } = kit();
      const inner = () => table(3, 3, () => cell(paragraph(run(words(2))), 1000), { width: 1000 });
      const rows = table(sized(500, scale), 3, (row, column) =>
        cell((column === 1 && row > 0 ? inner() : '') + paragraph(run(words(5))), 3120)
      );
      return pack(rows + paragraph(run('End')) + section());
    },
  },
  'table-one-cell': {
    about: 'one cell that holds 3,000 paragraphs over many pages',
    build: (scale = 1) => {
      const { between, words } = kit();
      const content = each(sized(3000, scale), () => paragraph(run(words(between(8, 60)))));
      return pack(
        paragraph(run('Before')) +
          table(1, 1, () => cell(content, 9360)) +
          paragraph(run('End')) +
          section()
      );
    },
  },
  'tables-many': {
    about: '1,200 tables of 5 by 4 cells between paragraphs',
    build: (scale = 1) => {
      const { words } = kit();
      const block = () =>
        paragraph(run(words(12))) + table(5, 4, () => cell(paragraph(run(words(3))), 2340));
      return pack(each(sized(1200, scale), block) + section());
    },
  },
  'tables-formatted': {
    about: '900 tables of 12 by 5 formatted figures under headings, and a list with a number font of its own',
    build: (scale = 1) => {
      const { between, words } = kit();
      const look = (bold: boolean) =>
        '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/>' +
        `${bold ? '<w:b/><w:bCs/>' : ''}<w:color w:val="1F1F1F"/><w:sz w:val="18"/><w:szCs w:val="18"/>`;
      const spacing = '<w:spacing w:before="40" w:after="40"/>';
      const figure = (row: number, column: number) => {
        const bold = row === 0;
        if (bold || column === 0)
          return paragraph(run(words(bold ? 2 : 3), look(bold)), `<w:keepNext/>${spacing}`);
        const amount = `${between(1, 999)},${between(100, 999)}`;
        return paragraph(
          run(amount, look(false)) + run(`.${between(10, 99)}`, look(false)),
          `${spacing}<w:jc w:val="right"/>`
        );
      };
      const block = (index: number) =>
        paragraph(run(words(5)), `<w:pStyle w:val="Heading${(index % 3) + 1}"/>`) +
        table(12, 5, (row, column) =>
          cell(figure(row, column), 1872, '<w:vAlign w:val="center"/>')
        ) +
        paragraph('');
      const item = () => paragraph(run(words(between(5, 20))), numbered(0, 1));
      // Only the numbers of the list use this font, and no font has its name
      // (`w:rPr` of `w:lvl`, CT_RPr, ECMA-376 Part 1 §17.9.24).
      const face = '<w:rPr><w:rFonts w:ascii="Ledger Figures" w:hAnsi="Ledger Figures"/></w:rPr>';
      const body =
        each(sized(50, scale), block) +
        each(sized(400, scale), item) +
        each(sized(850, scale), block);
      return pack(body + section(), {
        parts: { numbering: numbering().replaceAll('</w:pPr></w:lvl>', `</w:pPr>${face}</w:lvl>`) },
      });
    },
  },
  'tables-floating': {
    about: '400 floating tables with text that wraps around them',
    build: (scale = 1) => {
      const { words } = kit();
      const floating = (index: number) =>
        table(3, 2, () => cell(paragraph(run(words(2))), 1200), {
          width: 1200,
          properties:
            '<w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" ' +
            `w:horzAnchor="margin" w:tblpXSpec="${index % 8 === 0 ? 'left' : 'right'}" w:tblpY="1"/>`,
        });
      return pack(
        each(
          sized(1600, scale),
          (index) => (index % 4 === 0 ? floating(index) : '') + paragraph(run(words(80)))
        ) + section()
      );
    },
  },
  'frames-floating': {
    about: '400 text frames with text that wraps around them',
    build: (scale = 1) => {
      const { words } = kit();
      // `w:framePr` is CT_FramePr, ECMA-376 Part 1 §17.3.1.11.
      const frame = (index: number) =>
        paragraph(
          run(words(8)),
          '<w:framePr w:w="2400" w:hSpace="180" w:wrap="around" w:vAnchor="text" ' +
            `w:hAnchor="margin" w:xAlign="${index % 8 === 0 ? 'left' : 'right'}" w:y="1"/>`
        );
      return pack(
        each(
          sized(1600, scale),
          (index) => (index % 4 === 0 ? frame(index) : '') + paragraph(run(words(80)))
        ) + section()
      );
    },
  },
  'list-huge': {
    about: '12,000 items of one multilevel list',
    build: (scale = 1) => {
      const { between, words } = kit();
      const level = [0, 1, 1, 2, 2, 2, 1, 0];
      return pack(
        each(sized(12000, scale), (index) =>
          paragraph(run(words(between(5, 40))), numbered(level[index % 8]!, 1))
        ) + section()
      );
    },
  },
  'list-many': {
    about: '8,000 items of 200 numbered and bulleted lists',
    build: (scale = 1) => {
      const { between, words } = kit();
      return pack(
        each(sized(8000, scale), (index) =>
          paragraph(
            run(words(between(3, 16))),
            numbered(index % 4, (Math.floor(index / 40) % 200) + 1)
          )
        ) + section()
      );
    },
  },
  'prose-long': {
    about: '6,000 paragraphs of formatted text with headings',
    build: (scale = 1) => {
      const { words } = kit();
      return pack(
        each(sized(6000, scale), (index) =>
          index % 12 === 0
            ? paragraph(run(words(5)), `<w:pStyle w:val="Heading${1 + ((index / 12) % 3)}"/>`)
            : paragraph(
                run(words(40)) +
                  run(words(6), '<w:b/>') +
                  run(words(30)) +
                  run(words(4), '<w:i/><w:color w:val="C00000"/>') +
                  run('.')
              )
        ) + section()
      );
    },
  },
  'prose-runs': {
    about: '2,500 justified paragraphs with every word in its own run',
    build: (scale = 1) => {
      const { between, words } = kit();
      const id = () => between(0, 0xffffff).toString(16).toUpperCase().padStart(8, '0');
      const properties = '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/>';
      const word = () =>
        run(`${words(1)} `, properties).replace('<w:r>', `<w:r w:rsidR="${id()}">`);
      return pack(
        each(sized(2500, scale), () => paragraph(each(60, word), '<w:jc w:val="both"/>')) +
          section()
      );
    },
  },
  'paragraph-giant': {
    about: 'one paragraph of 60,000 words',
    build: (scale = 1) => {
      const { words } = kit();
      return pack(
        paragraph(run('Before')) +
          paragraph(run(words(sized(60000, scale)))) +
          paragraph(run('End')) +
          section()
      );
    },
  },
  footnotes: {
    about: '1,200 footnotes',
    build: (scale = 1) => {
      const { words } = kit();
      const count = sized(1200, scale);
      const raised = '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>';
      const separator = (id: number, name: string) =>
        `<w:footnote w:type="${name}" w:id="${id}"><w:p><w:r><w:${name}/></w:r></w:p></w:footnote>`;
      const note = (index: number) =>
        `<w:footnote w:id="${index + 1}">${paragraph(
          `<w:r>${raised}<w:footnoteRef/></w:r>${run(` ${words(18)}`)}`,
          '<w:pStyle w:val="FootnoteText"/>'
        )}</w:footnote>`;
      const body = each(count * 2, (index) =>
        paragraph(
          run(words(70)) +
            (index % 2 === 0
              ? `<w:r>${raised}<w:footnoteReference w:id="${index / 2 + 1}"/></w:r>`
              : '') +
            run(words(20))
        )
      );
      const notes =
        separator(-1, 'separator') + separator(0, 'continuationSeparator') + each(count, note);
      return pack(body + section(), {
        parts: { footnotes: `<w:footnotes ${NS}>${notes}</w:footnotes>` },
      });
    },
  },
  sections: {
    about: '400 sections with page fields in headers and footers',
    build: (scale = 1) => {
      const { words } = kit();
      const references =
        '<w:headerReference w:type="default" r:id="rheader1"/>' +
        '<w:footerReference w:type="default" r:id="rfooter1"/>';
      const body = each(
        sized(400, scale),
        (index) =>
          each(12, () => paragraph(run(words(50)))) +
          paragraph(
            run(words(5)),
            section(references, index % 5 === 4 ? '<w:cols w:num="2" w:space="720"/>' : '')
          )
      );
      const header = run('Agreement ') + field('PAGE', '1') + run(' of ') + field('NUMPAGES', '1');
      const footer = run('Section ') + field('SECTION', '1');
      return pack(body + paragraph(run('End')) + section(references), {
        parts: {
          header1: `<w:hdr ${NS}>${paragraph(header)}</w:hdr>`,
          footer1: `<w:ftr ${NS}>${paragraph(footer)}</w:ftr>`,
        },
      });
    },
  },
  pictures: {
    about: '1,200 inline and floating pictures',
    build: (scale = 1) => {
      const { words } = kit();
      return pack(
        each(sized(1200, scale), (index) =>
          paragraph(picture(index % 60, index + 1, index % 2 === 1) + run(words(90)))
        ) + section(),
        { images: 60 }
      );
    },
  },
  review: {
    about: '1,500 comments and 3,000 tracked changes',
    build: (scale = 1) => {
      const { words } = kit();
      const count = sized(1500, scale);
      const by = 'w:date="2024-01-01T00:00:00Z"';
      const commented = (id: number) =>
        `<w:commentRangeStart w:id="${id}"/>${run(words(5))}<w:commentRangeEnd w:id="${id}"/>` +
        `<w:r><w:commentReference w:id="${id}"/></w:r>`;
      const changed = (id: number) =>
        `<w:ins w:id="${9000 + id}" w:author="First" ${by}>${run(words(4))}</w:ins>` +
        `<w:del w:id="${90000 + id}" w:author="Second" ${by}><w:r>` +
        `<w:delText xml:space="preserve">${words(4)}</w:delText></w:r></w:del>`;
      const comments = each(
        count,
        (id) =>
          `<w:comment w:id="${id}" w:author="Reviewer ${id % 5}" ${by} w:initials="R">` +
          `${paragraph(run(words(14)))}</w:comment>`
      );
      return pack(
        each(count * 2, (index) =>
          paragraph(
            run(words(20)) +
              (index < count ? commented(index) : '') +
              (index % 2 === 1 ? changed(index) : '') +
              run(words(20))
          )
        ) + section(),
        { parts: { comments: `<w:comments ${NS}>${comments}</w:comments>` } }
      );
    },
  },
  'controls-fields': {
    about: 'a table of contents, 3,000 content controls, and 2,400 cross-references',
    build: (scale = 1) => {
      const { words } = kit();
      const headings = sized(600, scale);
      const entry = (index: number) =>
        paragraph(
          (index === 0
            ? fieldChar('begin') + instruction('TOC \\o "1-3" \\h') + fieldChar('separate')
            : '') +
            `<w:hyperlink w:anchor="_Toc${index}">${run(words(5))}<w:r><w:tab/></w:r>` +
            `${field(`PAGEREF _Toc${index} \\h`, String(index))}</w:hyperlink>` +
            (index === headings - 1 ? fieldChar('end') : ''),
          '<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9350"/></w:tabs>'
        );
      const control = (id: number, extra: string, content: string) =>
        `<w:sdt><w:sdtPr><w:tag w:val="t${id}"/><w:id w:val="${id}"/>${extra}</w:sdtPr>` +
        `<w:sdtContent>${content}</w:sdtContent></w:sdt>`;
      const block = (index: number) => {
        const heading = Math.floor(index / 6);
        if (index % 6 === 0)
          return paragraph(
            `<w:bookmarkStart w:id="${index}" w:name="_Toc${heading}"/>${run(words(6))}` +
              `<w:bookmarkEnd w:id="${index}"/>`,
            '<w:pStyle w:val="Heading2"/>'
          );
        if (index % 6 === 3) return control(index + 1, '', paragraph(run(words(40))));
        return paragraph(
          run(words(20)) +
            control(index + 1, '<w:text/>', run(words(3))) +
            run(' see ') +
            field(`REF _Toc${index % headings} \\h`, words(4)) +
            `<w:hyperlink r:id="rlink">${run(' link')}</w:hyperlink>` +
            run(words(15))
        );
      };
      return pack(each(headings, entry) + each(headings * 6, block) + section());
    },
  },
  'scripts-mixed': {
    about: '3,000 paragraphs of Chinese, Arabic, and English text',
    build: (scale = 1) => {
      const { words } = kit();
      const chinese =
        '本协议由双方于签署之日起生效并对各方具有约束力根据适用法律解释服务提供者应当按照约定的标准履行义务，';
      const arabic = 'هذا الاتفاق ملزم للطرفين ويخضع للقانون المعمول به في تاريخ التوقيع ';
      return pack(
        each(sized(3000, scale), (index) => {
          if (index % 3 === 0) return paragraph(run(chinese.repeat(4)));
          if (index % 3 === 1) return paragraph(run(arabic.repeat(5), '<w:rtl/>'), '<w:bidi/>');
          return paragraph(run(`${words(30)} ${chinese}${words(20)}`));
        }) + section()
      );
    },
  },
};
