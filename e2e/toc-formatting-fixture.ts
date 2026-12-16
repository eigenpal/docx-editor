import { strToU8, zipSync } from 'fflate';

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006';
const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const levels = ['I', '1.1 Detailed methods', '1.1.1 Results'];
const open =
  '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-3" \\h </w:instrText><w:fldChar w:fldCharType="separate"/></w:r>';
const close = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const paragraph = (id: string, runs: string) =>
  `<w:p><w:pPr><w:pStyle w:val="${id}"/></w:pPr>${runs}</w:p>`;
const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;

// TOC1 has only a numbering separator. TOC2 inherits it. TOC3 has no
// definition and the saved entry inherits its paragraph properties.
// A short first title ends before the separator, exposing misplaced page tabs.
export function numberedContents({ inheritThird = false } = {}) {
  const saved = levels
    .map((title, i) =>
      paragraph(
        'TOC' + (i + 1),
        (i === 0 ? open : '') +
          text(title) +
          '<w:r><w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/></w:r>' +
          text('1') +
          (i === levels.length - 1 ? close : '')
      )
    )
    .join('');
  const headings = levels.map((title, i) => paragraph('Heading' + (i + 1), text(title))).join('');
  const definitions = levels
    .map(
      (_, i) =>
        `<w:style w:type="paragraph" w:styleId="Heading${i + 1}"><w:name w:val="heading ${i + 1}"/>` +
        `<w:pPr><w:outlineLvl w:val="${i}"/></w:pPr></w:style>`
    )
    .join('');
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/>` +
          `<Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/>` +
          '<Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${pkg}/relationships"><Relationship Id="doc" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${pkg}/relationships"><Relationship Id="styles" Type="${rel}/styles" Target="styles.xml"/>` +
          `<Relationship Id="theme" Type="${rel}/theme" Target="theme/theme1.xml"/></Relationships>`
      ),
      'word/theme/theme1.xml': strToU8(
        '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Test"><a:themeElements>' +
          '<a:clrScheme name="Test"><a:accent1><a:srgbClr val="254F96"/></a:accent1></a:clrScheme>' +
          '<a:fontScheme name="Test"><a:majorFont><a:latin typeface="Cambria"/></a:majorFont>' +
          '<a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>'
      ),
      'word/styles.xml': strToU8(
        `<w:styles xmlns:w="${word}">` +
          '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/>' +
          '<w:pPr><w:spacing w:after="40"/><w:ind w:left="60"/></w:pPr>' +
          '<w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/><w:color w:val="254F96" w:themeColor="accent1"/></w:rPr></w:style>' +
          definitions +
          '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/>' +
          '<w:pPr><w:tabs><w:tab w:val="left" w:pos="440"/></w:tabs></w:pPr></w:style>' +
          '<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/><w:basedOn w:val="TOC1"/></w:style>' +
          (inheritThird
            ? '<w:style w:type="paragraph" w:styleId="TOC3"><w:name w:val="toc 3"/><w:basedOn w:val="TOC2"/></w:style>'
            : '') +
          '</w:styles>'
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${word}"><w:body>${saved}${headings}` +
          '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr>' +
          '</w:body></w:document>'
      ),
    })
  );
}
