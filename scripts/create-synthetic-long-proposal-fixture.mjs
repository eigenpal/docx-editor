/**
 * Build the deterministic, repository-owned long proposal benchmark fixture.
 *
 * All text and pictures are synthetic. The document combines what a long generated proposal
 * has and the long-edit fixture does not: a table of contents field, a header and a footer
 * with pictures, a full-page picture behind the header text, inline pictures in the body,
 * and 120 tables over about 240 pages. It measures load, reload, save, and an update applied as an
 * edit (`bun run bench:lifecycle:browser`).
 *
 * The same run also writes `synthetic-long-proposal-controls.docx`: the same content inside the
 * content controls a template-generated proposal carries. Each section is a block control with
 * `w:lock w:val="sdtLocked"`, the table of contents is a `w:docPartObj` control, and plain text
 * controls hold the insured name in body paragraphs and in table notes (`w:sdt`, §17.5.2.29 and
 * §17.5.2.31; `w:sdtPr`, `CT_SdtPr`, §17.5.2.38; `w:lock`, §17.5.2.23; `ST_Lock`, §17.18.49;
 * `w:text`, §17.5.2.44; `w:docPartObj`, §17.5.2.13). No control locks its content, so a
 * whole-document format change applies everywhere. Whole-document formatting is measured on it
 * (`bun run bench:format:browser`), and `scripts/bench/whole-document-format-gates.test.ts` gates it.
 *
 * Usage:
 *   bun scripts/create-synthetic-long-proposal-fixture.mjs
 *   bun scripts/create-synthetic-long-proposal-fixture.mjs --check
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import JSZip from 'jszip';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputs = [
  { file: resolve(root, 'e2e/fixtures/synthetic-long-proposal.docx'), controls: false },
  { file: resolve(root, 'e2e/fixtures/synthetic-long-proposal-controls.docx'), controls: true },
];
const fixedDate = new Date(Date.UTC(2020, 0, 1));
/** Sections in the committed fixtures. A test can build fewer with the same shape. */
const SECTIONS = 60;
const TABLES_PER_SECTION = 2;
const ROWS_PER_TABLE = 14;
const PARAGRAPHS_PER_SECTION = 20;
const words = [
  'scope',
  'coverage',
  'premium',
  'deductible',
  'schedule',
  'limit',
  'endorsement',
  'carrier',
  'exposure',
  'renewal',
  'retention',
  'liability',
  'property',
  'policy',
  'term',
  'insured',
  'benefit',
  'review',
  'option',
  'summary',
];

// CRC-32 for PNG chunks (ISO 3309), so the generator needs no image library.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** A deterministic RGB PNG: a two-color pattern, so it compresses but is not trivial. */
function png(width, height, seed) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let state = seed;
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      state = (state * 1103515245 + 12345) >>> 0;
      const band = ((x >> 5) + (y >> 5)) & 1;
      const noise = (state >>> 24) & 0x1f;
      raw[row + 1 + x * 3] = band ? 30 + noise : 200 - noise;
      raw[row + 2 + x * 3] = band ? 80 + noise : 210 - noise;
      raw[row + 3 + x * 3] = band ? 150 + noise : 230 - noise;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU_PER_INCH = 914400;

function graphic(rid, cx, cy, id) {
  return (
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
    `<pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>'
  );
}

function inlinePicture(rid, cx, cy, id) {
  return (
    `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:docPr id="${id}" name="Picture ${id}"/>${graphic(rid, cx, cy, id)}</wp:inline></w:drawing></w:r>`
  );
}

function pagePicture(rid, id) {
  const cx = Math.round(8.5 * EMU_PER_INCH);
  const cy = 11 * EMU_PER_INCH;
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
    'relativeHeight="1" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `<wp:extent cx="${cx}" cy="${cy}"/><wp:wrapNone/><wp:docPr id="${id}" name="Page art ${id}"/>` +
    `${graphic(rid, cx, cy, id)}</wp:anchor></w:drawing></w:r>`
  );
}

function text(value) {
  return `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
}

/** Ids for `w:id` (§17.5.2.18), unique within one document build. */
let nextControlId = 1000;

/** A block control around `content` (§17.5.2.29): the control cannot be deleted, its content can. */
function blockControl(alias, tag, content) {
  return (
    `<w:sdt><w:sdtPr><w:alias w:val="${alias}"/><w:tag w:val="${tag}"/><w:id w:val="${nextControlId++}"/>` +
    `<w:lock w:val="sdtLocked"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`
  );
}

/** An inline plain text control (§17.5.2.31, §17.5.2.44) that holds the insured name. */
function insuredControl(tag) {
  return (
    `<w:sdt><w:sdtPr><w:alias w:val="Insured name"/><w:tag w:val="${tag}"/><w:id w:val="${nextControlId++}"/>` +
    `<w:text/></w:sdtPr><w:sdtContent>${text('Example Insured LLC')}</w:sdtContent></w:sdt>`
  );
}

function sentence(seed, count) {
  return Array.from({ length: count }, (_, i) => words[(seed * 7 + i * 3) % words.length]).join(
    ' '
  );
}

function heading(section) {
  return (
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:pageBreakBefore/></w:pPr>` +
    `<w:bookmarkStart w:id="${section}" w:name="_Toc${String(section).padStart(6, '0')}"/>` +
    `${text(`Section ${section}: ${sentence(section, 3)}`)}<w:bookmarkEnd w:id="${section}"/></w:p>`
  );
}

function table(section, index, controls) {
  const cell = (row, column) =>
    `<w:tc><w:tcPr><w:tcW w:w="2340" w:type="dxa"/></w:tcPr><w:p>` +
    (row === 0
      ? `<w:r><w:rPr><w:b/></w:rPr><w:t>${sentence(column + index, 1)}</w:t></w:r>`
      : text(`${sentence(section + row + column, 2)} ${row * 100 + column}`)) +
    '</w:p></w:tc>';
  const rows = Array.from(
    { length: ROWS_PER_TABLE },
    (_, row) =>
      `<w:tr>${row === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${[0, 1, 2, 3].map((column) => cell(row, column)).join('')}</w:tr>`
  ).join('');
  return (
    '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="9360" w:type="dxa"/></w:tblPr>' +
    `<w:tblGrid>${'<w:gridCol w:w="2340"/>'.repeat(4)}</w:tblGrid>${rows}</w:tbl>` +
    `<w:p>${controls ? insuredControl(`table-${section}-${index + 1}`) : ''}` +
    `${text(`${controls ? ' ' : ''}Table ${section}.${index + 1} notes: ${sentence(section + index, 10)}.`)}</w:p>`
  );
}

function tableOfContents(controls, sections) {
  const entries = Array.from({ length: sections }, (_, i) => {
    const section = i + 1;
    const anchor = `_Toc${String(section).padStart(6, '0')}`;
    const first = i === 0;
    const last = i === sections - 1;
    const begin = first
      ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
      : '';
    const end = last ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : '';
    return (
      `<w:p><w:pPr><w:pStyle w:val="TOC1"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9350"/></w:tabs></w:pPr>${begin}` +
      `<w:hyperlink w:anchor="${anchor}" w:history="1">` +
      `${text(`Section ${section}: ${sentence(section, 3)}`)}<w:r><w:tab/></w:r>` +
      `${text(String(2 + i * 5))}</w:hyperlink>${end}</w:p>`
    );
  });
  const toc = `<w:p><w:pPr><w:pStyle w:val="TOCHeading"/></w:pPr>${text('Table of Contents')}</w:p>${entries.join('')}`;
  if (!controls) return toc;
  // A generated table of contents sits in a `w:docPartObj` control (§17.5.2.13).
  return (
    `<w:sdt><w:sdtPr><w:id w:val="${nextControlId++}"/><w:docPartObj>` +
    '<w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr>' +
    `<w:sdtContent>${toc}</w:sdtContent></w:sdt>`
  );
}

function documentXml(controls, sections) {
  nextControlId = 1000;
  const body = [
    `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${inlinePicture('rIdLogo', 3 * EMU_PER_INCH, EMU_PER_INCH, 100)}</w:p>`,
    `<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr>${text('Synthetic Proposal')}</w:p>`,
    tableOfContents(controls, sections),
  ];
  let pictureId = 200;
  for (let section = 1; section <= sections; section += 1) {
    const blocks = [heading(section)];
    for (let p = 0; p < PARAGRAPHS_PER_SECTION; p += 1) {
      const insured =
        controls && p % 2 === 0 ? `${insuredControl(`insured-${section}-${p}`)}${text(' ')}` : '';
      blocks.push(`<w:p>${insured}${text(`${sentence(section * 13 + p, 40)}.`)}</w:p>`);
      if (p === 2 && section % 3 === 0) {
        blocks.push(
          `<w:p>${inlinePicture('rIdChart', 4 * EMU_PER_INCH, 2 * EMU_PER_INCH, pictureId++)}</w:p>`
        );
      }
      if (p === 5 || p === 14) blocks.push(table(section, p === 5 ? 0 : 1, controls));
    }
    body.push(
      controls
        ? blockControl(`Section ${section}`, `section-${section}`, blocks.join(''))
        : blocks.join('')
    );
  }
  const sectPr =
    '<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/>' +
    '<w:footerReference w:type="default" r:id="rIdFooter"/>' +
    '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}><w:body>${body.join('')}${sectPr}</w:body></w:document>`;
}

const headerXml =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:hdr ${NS}><w:p><w:pPr><w:pStyle w:val="Header"/></w:pPr>` +
  `${pagePicture('rIdPage', 1)}${inlinePicture('rIdLogo', Math.round(1.5 * EMU_PER_INCH), EMU_PER_INCH / 2, 2)}` +
  `${text('  Synthetic Proposal')}</w:p></w:hdr>`;

const footerXml =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:ftr ${NS}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>` +
  `${inlinePicture('rIdLogo', EMU_PER_INCH, EMU_PER_INCH / 3, 3)}${text('  Page ')}` +
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>';

const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="56"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="TOCHeading"><w:name w:val="TOC Heading"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/></w:style>
  <w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>
    <w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/>
    <w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/>
    <w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/>
  </w:tblBorders></w:tblPr></w:style>
</w:styles>`;

const settings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:defaultTabStop w:val="720"/>
</w:settings>`;

const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>`;

const relationships = (entries) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries
    .map(
      ([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`
    )
    .join('')}</Relationships>`;

/**
 * The proposal package as bytes. `controls` adds the content controls of a template-generated
 * proposal; `sections` sets the length, about four pages each.
 */
export async function buildSyntheticProposal({ controls = false, sections = SECTIONS } = {}) {
  const zip = new JSZip();
  const add = (name, content) => zip.file(name, content, { date: fixedDate, createFolders: false });
  add('[Content_Types].xml', contentTypes);
  add('_rels/.rels', relationships([['rId1', 'officeDocument', 'word/document.xml']]));
  add(
    'word/_rels/document.xml.rels',
    relationships([
      ['rId1', 'styles', 'styles.xml'],
      ['rId2', 'settings', 'settings.xml'],
      ['rIdHeader', 'header', 'header1.xml'],
      ['rIdFooter', 'footer', 'footer1.xml'],
      ['rIdLogo', 'image', 'media/logo.png'],
      ['rIdChart', 'image', 'media/chart.png'],
    ])
  );
  add(
    'word/_rels/header1.xml.rels',
    relationships([
      ['rIdPage', 'image', 'media/page.png'],
      ['rIdLogo', 'image', 'media/logo.png'],
    ])
  );
  add('word/_rels/footer1.xml.rels', relationships([['rIdLogo', 'image', 'media/logo.png']]));
  add('word/styles.xml', styles);
  add('word/settings.xml', settings);
  add('word/document.xml', documentXml(controls, sections));
  add('word/header1.xml', headerXml);
  add('word/footer1.xml', footerXml);
  add('word/media/page.png', png(850, 1100, 1));
  add('word/media/logo.png', png(300, 100, 2));
  add('word/media/chart.png', png(400, 200, 3));
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

for (const { file, controls } of import.meta.main ? outputs : []) {
  const bytes = await buildSyntheticProposal({ controls });
  if (process.argv.includes('--check')) {
    const committed = readFileSync(file);
    if (Buffer.compare(committed, bytes) !== 0) {
      throw new Error(`${file} differs from deterministic regeneration`);
    }
    console.log(`fixture matches: ${file} (${bytes.length} bytes)`);
  } else {
    writeFileSync(file, bytes);
    console.log(`wrote ${file} (${bytes.length} bytes)`);
  }
}
