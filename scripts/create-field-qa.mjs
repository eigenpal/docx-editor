// Run with bun scripts/create-field-qa.mjs [output directory]. All content is synthetic.
// fields-all.docx holds 864 numbered cases. The focused files and sheets.zip
// reuse their IDs. fields-stories.docx and fields-navigation.docx add 36 cases.
// fields-tables.docx adds 60 table and empty-result cases in tables.json.
// fields-computed.docx adds 240 results with an answer key in computations.json.
// fldChar, instrText, and fldSimple (CT_FldChar, CT_Text, and CT_SimpleField,
// ECMA-376 Part 1, 17.16.18, 17.16.23, and 17.16.19). The paired bookmarkStart
// and bookmarkEnd use CT_Bookmark and CT_MarkupRange (Part 1, 17.13.6.2 and 17.13.6.1).
import JSZip from 'jszip';
import { tableDocument } from './field-qa-tables.mjs';
import { computationDocument } from './field-qa-computations.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const out = process.argv[2] ?? 'local/field-qa';
await mkdir(out, { recursive: true });
const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const run = (s, props = '') =>
  '<w:r><w:rPr>' + props + '</w:rPr><w:t xml:space="preserve">' + esc(s) + '</w:t></w:r>';
// Keep pPr (CT_PPr, Part 1, 17.3.1.26) in schema order. pageBreakBefore
// (CT_OnOff, 17.3.1.23) and shd (CT_Shd, 17.3.1.31, ST_Shd, 17.18.78)
// precede spacing (CT_Spacing, 17.3.1.33). sectPr (CT_SectPr, 17.6.18) follows it.
const p = (s, props = '', sectionEnd = '') =>
  '<w:p><w:pPr>' + props + '<w:spacing w:after="95"/>' + sectionEnd + '</w:pPr>' + s + '</w:p>';
const color = (hex) => '<w:color w:val="' + hex + '"/>';
const band = (s, fill) => p(run(s, '<w:b/>'), '<w:shd w:val="clear" w:fill="' + fill + '"/>');
const groups = [
  [
    'text',
    [
      'REF @',
      'REF @ \\* Upper',
      'REF @ \\* Lower',
      'REF @ \\* FirstCap',
      'REF @ \\* Caps',
      'REF @ \\h \\* Upper',
      'ref "@" \\* lower',
      'REF @ \\*Upper \\* MERGEFORMAT',
      'REF @ \\* Caps \\h',
      'REF @ \\* FirstCap \\* MERGEFORMAT',
      'REF @ \\h',
      'REF @ \\* MERGEFORMAT',
    ],
    'Check the case of each result. Keep the source text unchanged.',
  ],
  [
    'pages',
    [
      'PAGEREF @',
      'PAGEREF @ \\* ROMAN',
      'PAGEREF @ \\* roman',
      'PAGEREF @ \\* ALPHABETIC',
      'PAGEREF @ \\* alphabetic',
      'PAGEREF @ \\* Arabic',
      'PAGEREF @ \\# "000"',
      'PAGEREF @ \\h \\* Roman',
      'pageref "@" \\*roman',
      'PAGEREF @ \\* ArabicDash',
      'PAGEREF @ \\* ROMAN \\* MERGEFORMAT',
      'PAGEREF @ \\h',
    ],
    'Check the target page. On page 7, expect 7, VII, vii, G, g, 7, and 007.',
  ],
  [
    'links',
    [
      'REF @ \\h',
      'PAGEREF @ \\h',
      'REF @ \\p',
      'PAGEREF @ \\p',
      'REF @ \\h \\p',
      'PAGEREF @ \\h \\p',
      'REF @ \\n',
      'REF @ \\r',
      'REF @ \\w',
      'REF @ \\n \\t',
      'NOTEREF @',
      'NOTEREF @ \\h',
    ],
    'Follow each link. Check that unavailable numbers keep a readable result.',
  ],
  [
    'legacy',
    [
      'AUTONUM',
      'AUTONUMLGL',
      'AUTONUMOUT',
      'LISTNUM LegalDefault',
      'LISTNUM NumberDefault',
      'LISTNUM OutlineDefault',
      'SEQ Figure',
      'SEQ Figure \\c',
      'SEQ Figure \\r 5',
      'SEQ Figure \\* ROMAN',
      'STYLEREF "Heading 1"',
      'QUOTE "Harbor"',
    ],
    'Check counters and saved text. Edit the adjacent label and undo.',
  ],
  [
    'forms',
    [
      'FORMTEXT',
      'FORMCHECKBOX',
      'FORMDROPDOWN',
      'FORMTEXT',
      'FORMCHECKBOX',
      'FORMDROPDOWN',
      'FORMTEXT',
      'FORMCHECKBOX',
      'FORMDROPDOWN',
      'FORMTEXT',
      'FORMCHECKBOX',
      'FORMDROPDOWN',
    ],
    'Change a value. Undo and redo. Save and reopen. Check each value.',
  ],
  [
    'numbers',
    [
      'PAGE',
      'NUMPAGES',
      'SECTION',
      'SECTIONPAGES',
      'PAGE \\* roman',
      'PAGE \\* ALPHABETIC',
      'PAGE \\# "000"',
      'PAGE \\* ArabicDash',
      'NUMPAGES \\* ROMAN',
      'PAGE \\* MERGEFORMAT',
      'PAGE \\* Arabic',
      'PAGE \\* alphabetic',
    ],
    'Check the page, section, and total. Insert a page before this page and undo.',
  ],
  [
    'calculation',
    [
      '= 2 + 3',
      '= 6 * 7',
      '= 5 / 2 \\# "0.00"',
      '= 9 - 5',
      '= SUM(2,3)',
      '= 10 / 0',
      'IF 1 = 1 "yes" "no"',
      'IF 1 > 2 "yes" "no"',
      'COMPARE 1 = 1',
      'SYMBOL 169',
      'SYMBOL 174',
      'SYMBOL 167',
    ],
    'Check the results and symbols. Check that an error leaves the next row intact.',
  ],
  [
    'metadata',
    [
      'TITLE',
      'SUBJECT',
      'AUTHOR',
      'KEYWORDS',
      'COMMENTS',
      'DOCPROPERTY Title',
      'DOCPROPERTY Missing',
      'DOCVARIABLE Missing',
      'FILENAME',
      'NUMWORDS',
      'NUMCHARS',
      'REVNUM',
    ],
    'Check stored values before and after saving. Keep each field code.',
  ],
  [
    'dates',
    [
      'DATE',
      'TIME',
      'CREATEDATE',
      'SAVEDATE',
      'PRINTDATE',
      'DATE \\@ "yyyy-MM-dd"',
      'TIME \\@ "HH:mm"',
      'DATE \\@ "MMMM"',
      'CREATEDATE \\@ "yyyy"',
      'SAVEDATE \\@ "dd MMM yy"',
      'DATE \\* MERGEFORMAT',
      'TIME \\* MERGEFORMAT',
    ],
    'Check date formats. Verify that opening the document does not erase stored dates.',
  ],
  [
    'fallback',
    [
      'REF Missing',
      'PAGEREF Missing',
      'NOTEREF Missing',
      'REF @ \\* Unknown',
      'PAGEREF @ \\* Unknown',
      'REF @ \\f',
      'PAGEREF @ \\z',
      'REF @ \\*',
      'MERGEFIELD Client',
      'MERGEREC',
      'MERGESEQ',
      'QAUNKNOWN @',
    ],
    'Check that unavailable results stay readable. Check the update message.',
  ],
  [
    'forward',
    [
      'REF NEXT',
      'PAGEREF NEXT',
      'REF NEXT \\h',
      'PAGEREF NEXT \\h',
      'PAGEREF NEXT \\* roman',
      'REF NEXT \\* Caps',
      'REF NEXT \\p',
      'PAGEREF NEXT \\p',
      'REF NEXT \\* Upper',
      'REF NEXT \\* Lower',
      'PAGEREF NEXT \\# 000',
      'PAGEREF NEXT \\* ALPHABETIC',
    ],
    'Follow the link to the next page. Check its number and text.',
  ],
  [
    'nested',
    [
      'REF @',
      'PAGEREF @',
      'PAGE',
      'NUMPAGES',
      'REF @ \\h',
      'REF @ \\* Upper',
      'PAGEREF @ \\* roman',
      'REF Missing',
      'SEQ Figure',
      'DATE',
      'TITLE',
      'SYMBOL 169',
    ],
    'Toggle the outer IF code. Check both fields after you save and reopen.',
  ],
];
const variants = [
  'complex',
  'split code and result',
  'simple',
  'table',
  'content control',
  'locked',
];
// ffData (CT_FFData, ECMA-376 Part 1, 17.16.17) for FORMCHECKBOX, FORMDROPDOWN,
// and FORMTEXT (Part 1, 17.16.5.20, 17.16.5.21, and 17.16.5.22).
function form(code, id, i) {
  const n = Math.floor(i / 3);
  const data =
    code === 'FORMTEXT'
      ? '<w:textInput><w:default w:val="Bay"/><w:maxLength w:val="' +
        [0, 5, 12, 30][n] +
        '"/></w:textInput>'
      : code === 'FORMCHECKBOX'
        ? '<w:checkBox><w:sizeAuto/><w:checked w:val="' + (n % 2) + '"/></w:checkBox>'
        : '<w:ddList><w:result w:val="' +
          (n % 3) +
          '"/>' +
          ['Bay', 'Port', 'Pier'].map((s) => '<w:listEntry w:val="' + s + '"/>').join('') +
          '</w:ddList>';
  return (
    '<w:ffData><w:name w:val="Form' +
    id +
    '"/><w:enabled/><w:calcOnExit w:val="0"/>' +
    data +
    '</w:ffData>'
  );
}
function field(code, result, v, data = '') {
  if (v === 2 && !data)
    return '<w:fldSimple w:instr="' + esc(code) + '">' + result + '</w:fldSimple>';
  const marker = (kind, extra = '') =>
    '<w:r><w:fldChar w:fldCharType="' +
    kind +
    '"' +
    (kind === 'begin' && v === 5 ? ' w:fldLock="true"' : '') +
    '>' +
    extra +
    '</w:fldChar></w:r>';
  const parts = v === 1 ? [code.slice(0, 2), code.slice(2)] : [code];
  return (
    marker('begin', data) +
    parts
      .map((s) => '<w:r><w:instrText xml:space="preserve">' + esc(s) + '</w:instrText></w:r>')
      .join('') +
    marker('separate') +
    result +
    marker('end')
  );
}
const cases = [];
const bookmark = (id, name, s) =>
  '<w:bookmarkStart w:id="' +
  id +
  '" w:name="' +
  name +
  '"/>' +
  run(s, '<w:b/>') +
  '<w:bookmarkEnd w:id="' +
  id +
  '"/>';
function sheet([group, codes, check], g, v) {
  const k = g * 6 + v + 1,
    name = 'Bay' + k,
    next = 'Pier' + k;
  const variant = group === 'forms' && v === 2 ? 'bookmarked form' : variants[v];
  let body = p(
    run(
      'Field QA  /  ' + group + '  /  ' + variant,
      '<w:b/>' + color('174771') + '<w:sz w:val="32"/>'
    ),
    '<w:pageBreakBefore/>'
  );
  body += band('Select one result and press F9. Undo. Update all fields. Save a copy.', 'FFF0B8');
  body += p(
    run('Source  ·  ') +
      bookmark(
        k,
        name,
        ['harbor light', 'Blue PORT', 'école nord', 'quay seven', 'river bend', 'south pier'][v]
      )
  );
  for (const [i, raw] of codes.entries()) {
    const id = String((k - 1) * 12 + i + 1).padStart(3, '0'),
      // The \@ picture switch is literal. Only a separate bookmark token is a placeholder.
      code = raw.replace(/(^|[\s"])@(?=[\s"]|$)/, '$1' + name).replace('NEXT', next);
    const isForm = group === 'forms';
    const saved = isForm
      ? code === 'FORMCHECKBOX'
        ? ''
        : code === 'FORMTEXT'
          ? 'Bay'
          : ['Bay', 'Port', 'Pier'][Math.floor(i / 3) % 3]
      : 'OLD' + id;
    let result =
      v === 1
        ? run(saved.slice(0, 2), '<w:b/>') + run(saved.slice(2), '<w:i/>')
        : run(saved, color('9A4017'));
    let f = field(code, result, v, isForm ? form(code, id, i) : '');
    if (group === 'nested') f = field('IF 1 = 1 "yes" "no"', f, v === 2 ? 0 : v);
    if (isForm && v === 2)
      f =
        '<w:bookmarkStart w:id="' +
        (1000 + Number(id)) +
        '" w:name="Form' +
        id +
        '"/>' +
        f +
        '<w:bookmarkEnd w:id="' +
        (1000 + Number(id)) +
        '"/>';
    if (v === 4)
      f =
        '<w:sdt><w:sdtPr><w:id w:val="' +
        Number(id) +
        '"/></w:sdtPr><w:sdtContent>' +
        f +
        '</w:sdtContent></w:sdt>';
    const label = run(id + '   ' + code + '   →   ', color('345672') + '<w:sz w:val="19"/>');
    // tbl (CT_Tbl, Part 1, 17.4.37) requires tblPr (CT_TblPr, 17.4.59)
    // before tblGrid (CT_TblGrid, 17.4.48), even when the table uses the defaults.
    body +=
      v === 3
        ? '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5800"/><w:gridCol w:w="3400"/></w:tblGrid><w:tr><w:tc>' +
          p(label) +
          '</w:tc><w:tc>' +
          p(f) +
          '</w:tc></w:tr></w:tbl>'
        : p(label + f);
    cases.push({ id, group, variant, code, saved });
  }
  body +=
    band(v === 5 ? 'Check that updates preserve locked results.' : check, 'D6F1DF') +
    p(run('Result      ☐ Pass      ☐ Fail      Notes __________________________________'));
  if (group === 'forward')
    body += p(
      run('Destination  ·  ') + bookmark(100 + k, next, 'north jetty'),
      '<w:pageBreakBefore/>'
    );
  return body;
}
const pageSetup =
  '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="1080" w:header="540" w:footer="540" w:gutter="0"/><w:pgNumType w:start="7"/>';
const section = '<w:sectPr>' + pageSetup + '</w:sectPr>';
async function documentBytes(body, parts = [], finalSection = section, metadata = []) {
  const z = new JSZip();
  let metadataTypes = '',
    metadataLinks = '';
  for (const { file, content, type, relationship } of metadata) {
    const target = 'docProps/' + file + '.xml';
    z.file(target, xml + content);
    metadataTypes += '<Override PartName="/' + target + '" ContentType="' + type + '"/>';
    metadataLinks +=
      '<Relationship Id="r' + file + '" Type="' + relationship + '" Target="' + target + '"/>';
  }
  const partTypes = parts
    .map(
      ({ file, kind }) =>
        '<Override PartName="/word/' +
        file +
        '.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.' +
        kind +
        '+xml"/>'
    )
    .join('');
  if (parts.length) {
    const links = parts
      .map(
        ({ file, kind }) =>
          '<Relationship Id="r' +
          file +
          '" Type="' +
          rel +
          '/' +
          kind +
          '" Target="' +
          file +
          '.xml"/>'
      )
      .join('');
    z.file(
      'word/_rels/document.xml.rels',
      xml +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        links +
        '</Relationships>'
    );
    for (const { file, content } of parts) z.file('word/' + file + '.xml', xml + content);
  }
  z.file(
    '[Content_Types].xml',
    xml +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      metadataTypes +
      partTypes +
      '</Types>'
  );
  z.file(
    '_rels/.rels',
    xml +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' +
      rel +
      '/officeDocument" Target="word/document.xml"/>' +
      metadataLinks +
      '</Relationships>'
  );
  z.file(
    'word/document.xml',
    xml +
      '<w:document xmlns:w="' +
      w +
      '"' +
      (parts.length ? ' xmlns:r="' + rel + '"' : '') +
      '><w:body>' +
      body +
      finalSection +
      '</w:body></w:document>'
  );
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
async function save(name, body, parts, finalSection) {
  await writeFile(join(out, name + '.docx'), await documentBytes(body, parts, finalSection));
}
const sheets = new JSZip();
let all = '';
for (const [g, group] of groups.entries()) {
  let body = '';
  for (const v of variants.keys()) {
    const first = cases.length;
    const content = sheet(group, g, v);
    const range = cases[first].id + '-' + cases.at(-1).id;
    sheets.file(range + '-' + group[0] + '.docx', await documentBytes(content));
    body += content;
  }
  await save('fields-' + group[0], body);
  all += body;
}
await writeFile(join(out, 'sheets.zip'), await sheets.generateAsync({ type: 'nodebuffer' }));
await save('fields-all', all);
await writeFile(join(out, 'cases.json'), JSON.stringify(cases, null, 2) + '\n');

// A separate file keeps these page references out of the body's list of page markers.
// Each section starts at 7. Position labels must distinguish the two physical pages.
// ECMA-376 Part 1, 17.6.17 and 17.6.18 (sectPr, CT_SectPr), 17.6.12 (pgNumType, CT_PageNumber).
const stories = [];
function sample(id, code, location = 'body', variant = 'complex', saved = 'OLD' + id) {
  const locked = variant.startsWith('locked');
  const simple = variant.endsWith('simple');
  const value = run(saved, color('9A4017'));
  const markup = simple
    ? '<w:fldSimple w:instr="' +
      esc(code) +
      '"' +
      (locked ? ' w:fldLock="true"' : '') +
      '>' +
      value +
      '</w:fldSimple>'
    : field(code, value, locked ? 5 : 0);
  stories.push({ id, location, variant, code, saved });
  return run(id + '   ' + code + '   →   ', color('345672') + '<w:sz w:val="19"/>') + markup;
}

// DrawingML box. ECMA-376 Part 1, 17.3.3.9 (drawing, CT_Drawing),
// 20.4.2.8 (inline, CT_Inline) and 20.4.2.38 (txbxContent, CT_TxbxContent).
function box(paragraphs) {
  const wps = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
  const size = 'cx="5160000" cy="1110000"';
  return (
    '<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="' +
    wps +
    '">' +
    '<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ' +
    size +
    '/>' +
    '<wp:docPr id="1" name="Page reference box"/><a:graphic><a:graphicData uri="' +
    wps +
    '">' +
    '<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ' +
    size +
    '/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="EAF3FA"/></a:solidFill></wps:spPr>' +
    '<wps:txbx><w:txbxContent>' +
    paragraphs +
    '</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>' +
    '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
  );
}
const storyTitle = (label, nextPage = false) =>
  p(
    run('Field QA  /  ' + label, '<w:b/>' + color('174771') + '<w:sz w:val="32"/>'),
    nextPage ? '<w:pageBreakBefore/>' : ''
  );
// The footnote mark inside a bookmark supplies NOTEREF (ECMA-376 Part 1, 17.16.5.40).
// footnoteReference (CT_FtnEdnRef §17.11.14), footnoteRef (CT_Empty §17.11.13),
// footnotes (CT_Footnotes §17.11.15), footnote (CT_FtnEdn §17.11.10).
const mark =
  '<w:bookmarkStart w:id="2" w:name="Beacon"/><w:r><w:footnoteReference w:id="1"/></w:r><w:bookmarkEnd w:id="2"/>';
const first =
  storyTitle('Across the document') +
  band('Press F9 in the blue box. Undo. Use Update fields in the notice.', 'FFF0B8') +
  p(run('Source  ·  ') + bookmark(1, 'Port', 'open water') + run('   Read the footnote') + mark) +
  p(sample('S01', 'REF Port \\* Upper')) +
  p(sample('S02', 'REF ReturnPort \\p')) +
  p(sample('S03', 'PAGEREF ReturnPort \\p')) +
  p(sample('S04', 'PAGEREF ReturnPort \\* ROMAN')) +
  p(sample('S05', 'PAGEREF ReturnPort \\# "000"')) +
  p(sample('S06', 'NOTEREF Beacon \\h')) +
  p(
    box(
      p(sample('S07', 'PAGEREF BoxOnly \\* roman', 'text box')) +
        p(sample('S08', 'PAGEREF BoxOnly \\* ArabicDash', 'text box', 'simple'))
    )
  ) +
  band('Check the box for viii and - 8 -. The footnote should show Open Water.', 'D6F1DF') +
  p(run('The first and last pages both use page number 7. Check the position labels.'));
const note =
  '<w:footnotes xmlns:w="' +
  w +
  '"><w:footnote w:id="1">' +
  p('<w:r><w:footnoteRef/></w:r>' + run('   ') + sample('S09', 'REF Port \\* Caps', 'footnote')) +
  '</w:footnote></w:footnotes>';
// A shared footer (ftr CT_HdrFtr §17.10.3, footerReference CT_HdrFtrRef §17.10.2).
const storySection =
  '<w:sectPr><w:footerReference w:type="default" r:id="rfooter1"/>' + pageSetup + '</w:sectPr>';
const second =
  storyTitle('Captions and locks', true) +
  band('Edit the source on the first page. Update all fields. Undo once.', 'FFF0B8') +
  p(run('Destination for the text box  ·  ') + bookmark(3, 'BoxOnly', 'outer pier')) +
  p(sample('S10', 'REF Port \\p')) +
  p(sample('S11', 'PAGEREF Port \\p')) +
  p(sample('S12', 'SEQ Map \\r 27')) +
  p(sample('S13', 'SEQ Map \\c \\* ALPHABETIC', 'body', 'simple')) +
  p(sample('S14', 'SEQ Map \\n')) +
  p(sample('S15', 'PAGE', 'body', 'locked simple', 'Signed copy')) +
  p(sample('S16', 'REF Port \\* Lower', 'body', 'locked complex', 'Approved')) +
  p(sample('S17', 'REF Nothing')) +
  band('Check the caption sequence for 27, AA, and 28. Check both locked results.', 'D6F1DF') +
  p(run('The missing bookmark has no target. Try F9 and check the message.'), '', storySection);
const third =
  storyTitle('Restarted page numbers') +
  band('Check both positions in the same paragraph. Save a copy and reopen it.', 'FFF0B8') +
  p(run('Destination for page 7  ·  ') + bookmark(4, 'ReturnPort', 'south landing')) +
  p(sample('S18', 'PAGEREF Port')) +
  p(sample('S19', 'REF Port \\* Caps \\h')) +
  p(
    sample('S20', 'REF Local \\p') +
      run('    ') +
      bookmark(5, 'Local', 'dock') +
      run('    ') +
      sample('S21', 'REF Local \\p')
  ) +
  p(sample('S22', 'PAGEREF Port \\p')) +
  band('S20 points below. S21 points above. S22 points to a different page numbered 7.', 'D6F1DF') +
  p(run('Check S23 in the footer on all three pages. S24 should keep the same text.'));
const footer =
  '<w:ftr xmlns:w="' +
  w +
  '">' +
  p(
    sample('S23', 'PAGE', 'footer', 'complex', '7') +
      run('       ') +
      sample('S24', 'PAGE', 'footer', 'locked complex', 'Edition 7')
  ) +
  '</w:ftr>';
await save(
  'fields-stories',
  first + second + third,
  [
    { file: 'footer1', kind: 'footer', content: footer },
    { file: 'footnotes', kind: 'footnotes', content: note },
    // updateFields (CT_OnOff, ECMA-376 Part 1, 17.15.1.90) asks before the first update.
    {
      file: 'settings',
      kind: 'settings',
      content: '<w:settings xmlns:w="' + w + '"><w:updateFields w:val="true"/></w:settings>',
    },
  ],
  storySection
);
await writeFile(join(out, 'stories.json'), JSON.stringify(stories, null, 2) + '\n');

// ECMA-376 Part 1, 17.16.5.51 and 17.16.5.45. The \h switch links a
// REF or PAGEREF to a bookmarkStart (CT_Bookmark, Part 1, 17.13.6.2).
// Use a second page so a click gives an observable change in the viewport.
const navigation = [
  ['REF LightHouse \\h', 'complex'],
  ['REF LIGHTHOUSE \\h', 'simple'],
  ['PAGEREF lighthouse \\h', 'complex'],
  ['REF "lIgHtHoUsE" \\* Caps \\h', 'complex'],
  ['REF lighthouse \\p \\h', 'complex'],
  ['PAGEREF LIGHTHOUSE \\p \\h', 'simple'],
  ['PAGEREF "LightHouse" \\* ROMAN \\h', 'simple'],
  ['REF LightHouse \\h \\* FirstCap', 'split code and result'],
  ['REF LightHouse \\*Upper \\h', 'complex'],
  ['PAGEREF LightHouse \\*roman \\h', 'simple'],
  ['PAGEREF LightHouse \\#000 \\h', 'complex'],
  ['REF LightHouse \\*Lower \\h', 'locked'],
].map(([code, variant], i) => {
  const id = 'L' + String(i + 1).padStart(2, '0');
  return { id, code, variant, saved: variant === 'locked' ? 'Fixed link' : 'OLD' + id };
});
const linkRows = navigation.map(({ id, code, variant, saved }) => {
  const value =
    variant === 'split code and result'
      ? run(saved.slice(0, 2), '<w:b/>') + run(saved.slice(2))
      : run(saved, color('9A4017'));
  return p(
    run(id + '   ' + code + '   →   ', color('345672') + '<w:sz w:val="19"/>') +
      field(code, value, variants.indexOf(variant))
  );
});
await save(
  'fields-navigation',
  storyTitle('Links to a bookmark') +
    band('Update all fields. Follow each link. Return to this page after each click.', 'FFF0B8') +
    linkRows.join('') +
    band(
      'Each link leads to page 8. L12 keeps its text. Check the links after reopening.',
      'D6F1DF'
    ) +
    storyTitle('Bookmark destination', true) +
    p(run('Source  ·  ') + bookmark(1, 'LightHouse', 'outer harbor')) +
    p(run('Change the source text. Update all fields. Check the links again.'))
);
await writeFile(join(out, 'navigation.json'), JSON.stringify(navigation, null, 2) + '\n');
const computed = computationDocument();
await writeFile(
  join(out, 'fields-computed.docx'),
  await documentBytes(computed.body, computed.parts, computed.section, computed.meta)
);
await writeFile(join(out, 'computations.json'), JSON.stringify(computed.rows, null, 2) + '\n');
const tables = tableDocument({ run, p, field, band, bookmark });
await save('fields-tables', tables.body, [], section.replace('w:start="7"', 'w:start="1"'));
await writeFile(join(out, 'tables.json'), JSON.stringify(tables.cases, null, 2) + '\n');
