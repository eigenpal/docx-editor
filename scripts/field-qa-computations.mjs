// A second, independently checkable matrix. Each sheet exercises one family with
// a known source and a saved result. Labels are inert text, never instructions.
// ECMA-376 Part 1, §17.16.2, fldChar (CT_FldChar §17.16.18), instrText (CT_Text
// §17.16.23) and fldSimple (CT_SimpleField §17.16.19).
const sheets = [
  [
    'Arithmetic',
    [
      ['= 2+3*4', '14'],
      ['= (2+3)*4', '20'],
      ['= -2^2', '4'],
      ['= 7/2', '3.5'],
      ['= Price*2', '24'],
      ['= (Price+6)/3', '6'],
      ['= Price^2', '144'],
      ['= 2^8', '256'],
      ['= 0.1+0.2', '0.3'],
      ['= 100 * 12.5%', '12.5'],
      ['= 2 < 7', '1'],
      ['= 7 <> 7', '0'],
    ],
  ],
  [
    'Functions',
    [
      ['= SUM(3,5,7)', '15'],
      ['= PRODUCT(4,5,3)', '60'],
      ['= AVERAGE(10,6)', '8'],
      ['= COUNT(4,5,6,7)', '4'],
      ['= MIN(2,7,-4)', '-4'],
      ['= MAX(Price,9)', '12'],
      ['= ABS(-4)', '4'],
      ['= INT(-4.75)', '-4'],
      ['= MOD(-21,5)', '-1'],
      ['= SIGN(-12)', '-1'],
      ['= MAX(1, MIN(7,3), 2)', '3'],
      ['= SUM(2,ABS(-5),Price)', '19'],
    ],
  ],
  [
    'Rounding and formats',
    [
      ['= ROUND(2.675,2)', '2.68'],
      ['= ROUND(-1.25,1)', '-1.3'],
      ['= ROUND(159.7,-1)', '160'],
      ['= ROUND(4.56789,3)', '4.568'],
      ['= 4/3 \\# "0.000"', '1.333'],
      ['= 2/5 \\# "0.00"', '0.40'],
      ['= 31 \\# "0000"', '0031'],
      ['= 12500 \\# "#,##0.00"', '12,500.00'],
      ['= 12 \\* ROMAN', 'XII'],
      ['= 9 \\* roman', 'ix'],
      ['= 27 \\* ALPHABETIC', 'AA'],
      ['= 28 \\* alphabetic', 'bb'],
    ],
  ],
  [
    'Comparisons',
    [
      ['COMPARE Price = 12', '1'],
      ['COMPARE Price <> 12', '0'],
      ['COMPARE Price < 2', '0'],
      ['COMPARE Price <= 12', '1'],
      ['COMPARE Price > 11', '1'],
      ['COMPARE Price >= 13', '0'],
      ['COMPARE "nortH" = "NORTH"', '1'],
      ['COMPARE "?ast" = "East"', '1'],
      ['COMPARE "N*th" <> "North"', '0'],
      ['COMPARE "" = ""', '1'],
      ['COMPARE -3 < -1', '1'],
      ['COMPARE 3.2 >= 3.19', '1'],
    ],
  ],
  [
    'Decisions',
    [
      ['IF 1 = 1 "Yes" "No"', 'Yes'],
      ['IF 2 > 10 "More" "Less"', 'Less'],
      ['IF Price >= 12 "Full" "Part"', 'Full'],
      ['IF Price <> 12 "Error" "Ready"', 'Ready'],
      ['IF "a" = "A" "Same" "Other"', 'Same'],
      ['IF 1 < 0 "Bad" ""', ''],
      ['IF "No*" = "North" "N" "S"', 'N'],
      ['IF "?ea" = "Sea" "Sea" "Air"', 'Sea'],
      ['IF 1 >= 1 "sea air" "x" \\* Caps', 'Sea Air'],
      ['IF 1 <= 0 "No" "go" \\* Upper', 'GO'],
      ['IF 1 = 0 "Yes" "North & East"', 'North & East'],
      ['IF 2=2 42 17', '42'],
    ],
  ],
  [
    'Document details',
    [
      ['AUTHOR', 'Ava Reed'],
      ['TITLE', 'Harbor plan'],
      ['SUBJECT', 'Routes'],
      ['COMMENTS', 'Logbook'],
      ['KEYWORDS', 'port'],
      ['LASTSAVEDBY', 'Sid Gray'],
      ['REVNUM', '17'],
      ['EDITTIME', '90'],
      ['DOCPROPERTY Category', 'Travel'],
      ['DOCPROPERTY Company', 'Tide'],
      ['DOCPROPERTY Manager', 'Sam'],
      ['DOCPROPERTY "Project name"', 'Jetty'],
    ],
  ],
  [
    'Document counts',
    [
      ['NUMWORDS', '1281'],
      ['NUMCHARS', '6117'],
      ['DOCPROPERTY Words', '1281'],
      ['DOCPROPERTY Characters', '6117'],
      ['DOCPROPERTY CharactersWithSpaces', '7775'],
      ['DOCPROPERTY Lines', '281'],
      ['DOCPROPERTY Paragraphs', '281'],
      ['DOCPROPERTY Pages', '20'],
      ['DOCPROPERTY TotalEditingTime', '90'],
      ['DOCPROPERTY RevisionNumber', '17'],
      ['NUMWORDS \\# "#,##0"', '1,281'],
      ['NUMCHARS \\# "#,##0"', '6,117'],
    ],
  ],
  [
    'Variables and formats',
    [
      ['DOCVARIABLE Qty', '7'],
      ['DOCVARIABLE "Port Name"', 'Blue Bay'],
      ['DOCVARIABLE qty \\# "000"', '007'],
      ['DOCVARIABLE Qty \\* Roman', 'VII'],
      ['DOCVARIABLE "Port Name" \\* Upper', 'BLUE BAY'],
      ['DOCPROPERTY Batch', '4'],
      ['DOCPROPERTY Batch \\* Roman', 'IV'],
      ['DOCPROPERTY Checked', 'True'],
      ['AUTHOR \\* Upper', 'AVA REED'],
      ['TITLE \\* Lower', 'harbor plan'],
      ['SUBJECT \\* Upper', 'ROUTES'],
      ['DOCPROPERTY "Project name" \\* Lower', 'jetty'],
    ],
  ],
  [
    'Dates and times',
    [
      ['DATE', '@date'],
      ['TIME', '@time'],
      ['DATE \\@ "yyyy"', '@year'],
      ['TIME \\@ "HH:mm"', '@minute'],
      ['CREATEDATE \\@ "yyyy"', '2020'],
      ['SAVEDATE \\@ "yyyy"', '2025'],
      ['PRINTDATE \\@ "yyyy"', '2022'],
      ['CREATEDATE \\@ "MMMM yyyy"', 'March 2020'],
      ['SAVEDATE \\@ "MMMM yyyy"', 'avril 2025', 'fr-FR'],
      ['PRINTDATE \\@ "MMMM yyyy"', 'Mai 2022', 'de-DE'],
      ['DOCPROPERTY CreateTime \\@ "MM/yyyy"', '03/2020'],
      ['DOCPROPERTY LastSavedTime \\@ "MM/yyyy"', '04/2025'],
    ],
  ],
  [
    'Calculated totals',
    [
      ['= {DOCVARIABLE Qty} * Price', '84'],
      ['= {REF Price} + 1', '13'],
      ['= {DOCPROPERTY Batch} ^ 2', '16'],
      ['= {NUMWORDS} + 55', '1336'],
      ['= {REVNUM} - 2', '15'],
      ['= SUM({REF Price}, {DOCVARIABLE Qty})', '19'],
      ['= {EDITTIME} / 60 \\# "0.00"', '1.50'],
      ['= {DOCPROPERTY Lines} - 21', '260'],
      ['= MIN(4, {DOCVARIABLE Qty})', '4'],
      ['= {REF Price} * {DOCPROPERTY Batch}', '48'],
      ['= {DOCVARIABLE Qty} * 2 \\* Roman', 'XIV'],
      ['= {DOCPROPERTY Characters} + 5', '6122'],
    ],
  ],
  [
    'Decisions with fields',
    [
      ['IF {DOCVARIABLE Qty} >= 5 "Full" "Short"', 'Full'],
      ['IF "{AUTHOR}" = "Ava Reed" "Yes" "No"', 'Yes'],
      ['IF {REF Price} < 10 "Small" "Large"', 'Large'],
      ['IF {REVNUM} <> 17 "New" "Same"', 'Same'],
      ['IF {NUMWORDS} > 500 "Long" "Brief"', 'Long'],
      ['IF 1 = 1 "By {AUTHOR}" "Unknown"', 'By Ava Reed'],
      ['IF 1 = 0 "First" "{TITLE}"', 'Harbor plan'],
      ['COMPARE {DOCPROPERTY Batch} = 4', '1'],
      ['COMPARE "{TITLE}" = "harbor plan"', '1'],
      ['COMPARE "B*" = "{DOCVARIABLE Port}"', '1'],
      ['COMPARE {NUMCHARS} < {NUMWORDS}', '0'],
      ['IF {DOCVARIABLE Qty} = 7 {TITLE} {AUTHOR}', 'Harbor plan'],
    ],
  ],
  [
    'Nested values',
    [
      ['= {= 2+3} * 4', '20'],
      ['= {= {= 2+3} * 4} + 1', '21'],
      ['= {COMPARE 1 = 1} + {COMPARE 3 > 4}', '1'],
      ['IF {= Price * 3} > 30 "High" "Low"', 'High'],
      ['= OR({COMPARE 2 > 3}, {COMPARE 1 = 1})', '1'],
      ['= AND(TRUE,NOT(FALSE))', '1'],
      ['= SUM({= Price * 2},{= Price - 1})', '35'],
      ['IF {COMPARE {REF Price} = 12} = 1 "OK" "No"', 'OK'],
      ['= {IF 1 = 1 "7" "3"} * 2', '14'],
      ['IF 1 = 1 "Total {= Price*2}" "No"', 'Total 24'],
      ['= ROUND({= 1/3},1)', '0.3'],
      ['IF {= {DOCVARIABLE Qty} * 3} > 20 "Y" "N"', 'Y'],
    ],
  ],
  [
    'Running headings',
    [
      ['STYLEREF 1', 'Running headings'],
      ['STYLEREF "Heading 1"', 'Running headings'],
      ['STYLEREF Heading1 \\* Upper', 'RUNNING HEADINGS'],
      ['STYLEREF 1 \\* Lower', 'running headings'],
      ['STYLEREF 1 \\* Caps', 'Running Headings'],
      ['STYLEREF 1 \\l', 'First chapter'],
      ['STYLEREF 1 \\n', 'Chapter 13'],
      ['STYLEREF 1 \\t \\n', '13'],
      ['STYLEREF 1 \\s', '13'],
      ['STYLEREF 1 \\p', 'above'],
      ['STYLEREF 1 \\p \\l', 'below'],
      ['= {STYLEREF 1 \\s} + 1', '14'],
    ],
  ],
  [
    'First chapter',
    [
      ['SEQ Figure \\s 1', '1'],
      ['SEQ Figure \\s 1', '2'],
      ['SEQ Figure \\c', '2'],
      ['SEQ Map \\s 1', '1'],
      ['SEQ Map \\r 9', '9'],
      ['SEQ Map \\n', '10'],
      ['SEQ Table \\r 4', '4'],
      ['SEQ Table \\* roman', 'v'],
      ['SEQ Table \\* ROMAN', 'VI'],
      ['SEQ Figure \\h', ''],
      ['SEQ Figure \\c', '3'],
      ['SEQ Figure \\s 1 \\* ALPHABETIC', 'D'],
    ],
  ],
  [
    'Second chapter',
    [
      ['SEQ Figure \\s 1', '1'],
      ['SEQ Figure \\s 1', '2'],
      ['SEQ Figure \\c', '2'],
      ['SEQ Map \\s 1', '1'],
      ['SEQ Map \\r 0', '0'],
      ['SEQ Map \\n', '1'],
      ['SEQ Table \\s 1', '1'],
      ['SEQ Table \\* roman', 'ii'],
      ['SEQ Table \\* ROMAN', 'III'],
      ['SEQ Figure \\r 12', '12'],
      ['SEQ Figure \\c', '12'],
      ['SEQ Figure \\s 1 \\* ALPHABETIC', 'M'],
    ],
  ],
  [
    'Relative positions',
    [
      ['en-US', 'above', 'below'],
      ['fr-FR', 'ci-dessus', 'ci-dessous'],
      ['de-DE', 'oben', 'unten'],
      ['es-ES', 'arriba', 'abajo'],
      ['it-IT', 'sopra', 'sotto'],
      ['pl-PL', 'powyżej', 'poniżej'],
    ].flatMap(([lang, above, below]) => [
      ['REF Price \\p', above, lang],
      ['REF Finish \\p', below, lang],
    ]),
  ],
  [
    'Localized pages',
    [
      ['fr-FR', 'à la page 1'],
      ['de-DE', 'auf Seite 1'],
      ['es-ES', 'en la página 1'],
      ['it-IT', 'a pagina 1'],
      ['pl-PL', 'na stronie 1'],
      ['pt-BR', 'na página 1'],
      ['ja-JP', '1 ページ'],
      ['ar-SA', 'في الصفحة 1'],
      ['ru-RU', 'на странице 1'],
      ['id-ID', 'di halaman 1'],
      ['sk-SK', 'na strane 1'],
      ['sv-SE', 'på sidan 1'],
    ].map(([lang, result]) => ['PAGEREF Price \\p', result, lang]),
  ],
  [
    'Page calculations',
    [
      ['= {PAGE} + 1', '19'],
      ['= {NUMPAGES} - 1', '19'],
      ['= {SECTIONPAGES} + 10', '30'],
      ['= {PAGE} + {PAGEREF Price}', '19'],
      ['= {PAGEREF Finish} - {PAGE}', '2'],
      ['= {PAGE} * 2 \\# "000"', '036'],
      ['IF {PAGE} > 1 "Later" "First"', 'Later'],
      ['COMPARE {PAGE} < {NUMPAGES}', '1'],
      ['IF {PAGE} = {NUMPAGES} "End" "More"', 'More'],
      ['PAGEREF Finish \\* roman', 'xx'],
      ['PAGEREF Finish \\# "000"', '020'],
      ['PAGEREF Price \\* Alphabetic', 'A'],
    ],
  ],
  [
    'Unavailable inputs',
    [
      '= 1 / 0',
      '= MOD(3,0)',
      '= 10^99',
      '= BadName + 2',
      '= SUM(1)',
      '= AND(1,2,3)',
      'COMPARE 1 = 1 extra',
      'IF 1 = 1 "Yes"',
      'REF Absent',
      'DOCVARIABLE None',
      'DOCPROPERTY Absent',
      'STYLEREF "Absent"',
    ].map((code) => [code, null]),
  ],
  [
    'Preserved results',
    [
      'TITLE',
      'AUTHOR',
      'DATE',
      'TIME',
      'REF Price',
      'PAGEREF Price',
      'SEQ Hold',
      'DOCVARIABLE Qty',
      'STYLEREF 1',
      '= {REF Price} + 1',
      'IF 1 = 1 "a" "b"',
      'COMPARE 2 < 3',
    ].map((code) => [code, null, 'en-US', true]),
  ],
];

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const xml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const run = (s, props = '') =>
  '<w:r><w:rPr>' + props + '</w:rPr><w:t xml:space="preserve">' + xml(s) + '</w:t></w:r>';
const accent = '<w:b/><w:color w:val="006762"/>';
const marker = (kind, locked = false) =>
  '<w:r><w:fldChar w:fldCharType="' + kind + '"' + (locked ? ' w:fldLock="true"' : '') + '/></w:r>';
const instructions = (code, lang) =>
  '<w:r><w:rPr><w:lang w:val="' +
  lang +
  '"/></w:rPr><w:instrText xml:space="preserve">' +
  xml(code) +
  '</w:instrText></w:r>';
function field(code, saved, lang = 'en-US', locked = false, variant = 0) {
  const result = run(saved, accent + '<w:lang w:val="' + lang + '"/>');
  if (variant === 2 && !code.includes('{') && lang === 'en-US')
    return (
      '<w:fldSimple w:instr="' +
      xml(code) +
      '"' +
      (locked ? ' w:fldLock="true"' : '') +
      '>' +
      result +
      '</w:fldSimple>'
    );
  // Braces here are a shorthand in the generator. Each pair creates a real field.
  let start = 0,
    depth = 0,
    content = '';
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '{' && depth++ === 0) {
      content += instructions(code.slice(start, i), lang);
      start = i + 1;
    }
    if (code[i] === '}' && --depth === 0) {
      content += field(code.slice(start, i), 'inner', lang);
      start = i + 1;
    }
  }
  if (variant === 1 && !start) {
    content += instructions(code.slice(0, 2), lang);
    start = 2;
  }
  return (
    marker('begin', locked) +
    content +
    instructions(code.slice(start), lang) +
    marker('separate') +
    result +
    marker('end')
  );
}
const mark = (id, name, value) =>
  '<w:bookmarkStart w:id="' +
  id +
  '" w:name="' +
  name +
  '"/>' +
  run(value, accent) +
  '<w:bookmarkEnd w:id="' +
  id +
  '"/>';
const meta = [
  {
    file: 'core',
    type: 'application/vnd.openxmlformats-package.core-properties+xml',
    relationship:
      'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
    content:
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:title>Harbor plan</dc:title><dc:subject>Routes</dc:subject><dc:creator>Ava Reed</dc:creator><dc:description>Logbook</dc:description><cp:keywords>port</cp:keywords><cp:category>Travel</cp:category><cp:lastModifiedBy>Sid Gray</cp:lastModifiedBy><cp:revision>17</cp:revision>' +
      '<dcterms:created xsi:type="dcterms:W3CDTF">2020-03-16T12:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2025-04-15T12:00:00Z</dcterms:modified><cp:lastPrinted>2022-05-10T12:00:00Z</cp:lastPrinted></cp:coreProperties>',
  },
  {
    file: 'app',
    type: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
    relationship:
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties',
    content:
      '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><TotalTime>90</TotalTime><Pages>20</Pages><Words>2345</Words><Characters>12345</Characters><Lines>321</Lines><Paragraphs>260</Paragraphs><Manager>Sam</Manager><Company>Tide</Company><CharactersWithSpaces>14001</CharactersWithSpaces></Properties>',
  },
  {
    file: 'custom',
    type: 'application/vnd.openxmlformats-officedocument.custom-properties+xml',
    relationship:
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties',
    content:
      '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
      [
        ['Project name', 'lpwstr', 'Jetty'],
        ['Batch', 'i4', '4'],
        ['Checked', 'bool', 'true'],
      ]
        .map(
          ([name, type, value], i) =>
            '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="' +
            (i + 2) +
            '" name="' +
            name +
            '"><vt:' +
            type +
            '>' +
            value +
            '</vt:' +
            type +
            '></property>'
        )
        .join('') +
      '</Properties>',
  },
];

const styles =
  '<w:styles xmlns:w="' +
  w +
  '"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr><w:spacing w:before="160" w:after="140"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="102E45"/><w:sz w:val="36"/></w:rPr></w:style></w:styles>';
const numbering =
  '<w:numbering xmlns:w="' +
  w +
  '"><w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:suff w:val="space"/><w:lvlText w:val="Chapter %1."/></w:lvl></w:abstractNum><w:num w:numId="5"><w:abstractNumId w:val="2"/></w:num></w:numbering>';
const settings =
  '<w:settings xmlns:w="' +
  w +
  '"><w:docVars><w:docVar w:name="Qty" w:val="7"/><w:docVar w:name="Port Name" w:val="Blue Bay"/><w:docVar w:name="Port" w:val="Blue"/></w:docVars><w:listSeparator w:val=","/></w:settings>';
const header =
  '<w:hdr xmlns:w="' +
  w +
  '"><w:p>' +
  run('FIELD CHECKS     /     ', accent) +
  field('STYLEREF 1 \\* Upper', 'HEADING') +
  '</w:p></w:hdr>';
const footer =
  '<w:ftr xmlns:w="' +
  w +
  '"><w:p>' +
  run('Update all fields, save, and reopen.          ') +
  field('PAGE', '1') +
  run(' / ') +
  field('NUMPAGES', '20') +
  '</w:p></w:ftr>';
const section =
  '<w:sectPr><w:headerReference w:type="default" r:id="rheader"/><w:footerReference w:type="default" r:id="rfooter"/>' +
  '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1250" w:bottom="1150" w:left="1050" w:right="1050" w:header="540" w:footer="540" w:gutter="0"/></w:sectPr>';
export function computationDocument() {
  const rows = [];
  let body = '';
  for (const [index, [title, items]] of sheets.entries()) {
    body +=
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/>' +
      (index ? '<w:pageBreakBefore/>' : '') +
      '</w:pPr>' +
      run(title) +
      '</w:p>';
    const help =
      index === 0
        ? run('Price comes from this bookmark.   ') + mark(1, 'Price', '12')
        : index === 18
          ? run('These inputs have no definite result. Keep the saved text.')
          : index === 19
            ? run('Each field has a lock. Keep the saved text.')
            : run('Select a result and press F9, or update the full document.');
    body += '<w:p><w:pPr><w:spacing w:after="300"/></w:pPr>' + help + '</w:p>';
    for (const [code, expected, language = 'en-US', locked = false] of items) {
      const id = 'C' + String(rows.length + 1).padStart(3, '0');
      const saved = 'OLD ' + id;
      rows.push({
        id,
        page: index + 1,
        title,
        code,
        saved,
        language,
        locked,
        expected: expected ?? saved,
      });
      const fill = rows.length % 2 ? 'EFF5F7' : 'FFFFFF';
      body +=
        '<w:p><w:pPr><w:shd w:val="clear" w:fill="' +
        fill +
        '"/><w:tabs><w:tab w:val="left" w:pos="7650"/></w:tabs><w:spacing w:before="130" w:after="130"/></w:pPr>' +
        run(id + '   ', '<w:b/><w:color w:val="1F5373"/><w:sz w:val="18"/>') +
        run(
          code + (language === 'en-US' ? '' : '   [' + language + ']'),
          '<w:color w:val="18394B"/><w:sz w:val="19"/>'
        ) +
        '<w:r><w:tab/></w:r>' +
        field(code, saved, language, locked, rows.length % 3) +
        '</w:p>';
    }
    if (index === sheets.length - 1)
      body += '<w:p>' + mark(2, 'Finish', 'End of checks') + '</w:p>';
  }
  const parts = Object.entries({ styles, numbering, settings, header, footer }).map(
    ([file, content]) => ({ file, kind: file, content })
  );
  return { body, parts, section, meta, rows };
}
