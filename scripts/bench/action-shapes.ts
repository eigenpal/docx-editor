// Fixed search result and paragraph count. Each scan variant changes one property
// of the plain document. The header jump cases change the header paragraphs or the runs in each
// one. All values come from this generator.
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export const scanShapes = [
  'plain',
  'pages',
  'rows',
  'nesting',
  'scripts',
  'fields',
  'stories',
  'revisions',
] as const;
export type ScanShape = (typeof scanShapes)[number];
export const scanSize = 16;
export const scanActions = scanShapes.flatMap((shape) => [
  'cold Find ' + shape,
  'warm Find ' + shape,
]);

// ECMA-376 Part 1: w:p (CT_P, §17.3.1.22), w:r (CT_R, §17.3.2.25),
// and w:t (CT_Text, §17.3.3.31).
export function scanDocument(shape: ScanShape) {
  const contents = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const rels = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const run = (text: string) => '<w:r><w:t>' + text + '</w:t></w:r>';
  const fillers = Array.from({ length: scanSize - 2 }, (_, i) => {
    let runs = run(shape === 'scripts' ? '漢字سЯ' : 'abcd');
    // w:fldSimple (CT_SimpleField, §17.16.19) holds a cached MERGEFIELD (§17.16.5.35) result.
    if (shape === 'fields')
      runs = '<w:fldSimple w:instr=" MERGEFIELD Sample ">' + runs + '</w:fldSimple>';
    // w:ins (CT_RunTrackChange, §17.13.5.18) preserves the same visible text.
    if (shape === 'revisions')
      runs = '<w:ins w:id="' + i + '" w:author="Generated">' + runs + '</w:ins>';
    // w:pageBreakBefore (CT_OnOff, §17.3.1.23).
    const props = shape === 'pages' ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : '';
    return '<w:p>' + props + runs + '</w:p>';
  });
  const start = '<w:p>' + run('lead') + '</w:p>';
  const end = '<w:p>' + run('needle') + '</w:p>';
  let middle = fillers.join('');
  // w:tbl (CT_Tbl, §17.4.37), w:tr (CT_Row, §17.4.78), and w:tc (CT_Tc, §17.4.65).
  // w:tblPr (CT_TblPr, §17.4.59), w:tblGrid (CT_TblGrid, §17.4.48), w:gridCol (CT_TblGridCol, §17.4.16).
  if (shape === 'rows')
    middle =
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
      fillers.map((p) => '<w:tr><w:tc>' + p + '</w:tc></w:tr>').join('') +
      '</w:tbl>';
  // w:sdt (CT_SdtBlock, §17.5.2.29) and w:sdtContent (CT_SdtContentBlock, §17.5.2.34).
  if (shape === 'nesting')
    for (let i = 0; i < 6; i++)
      middle = '<w:sdt><w:sdtContent>' + middle + '</w:sdtContent></w:sdt>';
  // Move the final paragraph to w:hdr (CT_HdrFtr, §17.10.4), linked by
  // w:headerReference (CT_HdrFtrRef, §17.10.5). The story owns the match.
  const header = shape === 'stories';
  const body =
    start +
    middle +
    (header ? '<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>' : end);
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${contents}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${mime}.document.main+xml"/>` +
        (header
          ? `<Override PartName="/word/header1.xml" ContentType="${mime}.header+xml"/>`
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${rels}"><Relationship Id="main" Type="${office}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${word}" xmlns:r="${office}"><w:body>${body}</w:body></w:document>`
    ),
    ...(header
      ? {
          'word/_rels/document.xml.rels': strToU8(
            `<Relationships xmlns="${rels}"><Relationship Id="header" Type="${office}/header" Target="header1.xml"/></Relationships>`
          ),
          'word/header1.xml': strToU8(`<w:hdr xmlns:w="${word}">${end}</w:hdr>`),
        }
      : {}),
  });
}

// Change one factor of the first case at a time: the runs in each header paragraph, then the
// paragraphs. A header holds at most half the sheet height, so a taller one would hide the match.
export const jumpSizes = [
  [8, 1],
  [8, 8],
  [16, 1],
] as const;
export const jumpActions = [
  'header Find',
  'first header jump',
  'repeated header jump',
  'edit after header jump',
];
/** The name of the test for one case. A failure repeats it in its command. */
export const jumpTitle = (size: number, runs: number) =>
  `header jump read limits with ${size} paragraphs and ${runs} runs in each`;

// A complete walk reads w:hdr, and each w:p, w:r, w:t, and text value in it. The first jump can
// make one walk, and the edit after it none. `target` is the advisory for the first jump: only
// the root and its w:p children are necessary to find a paragraph.
export function jumpWork(size: number, runs: number) {
  const walk = 1 + size * (1 + 3 * runs);
  return { walk, jump: walk, edit: 0, target: 1 + size };
}

/** The offset of the match in the middle header paragraph. */
export const jumpMatchStart = (runs: number) => runs - 1 + 'a '.length;

// One match in w:body (CT_Body, ECMA-376 Part 1 §17.2.2), then one in w:hdr (CT_HdrFtr, §17.10.4).
export function jumpDocument(size: number, runs: number) {
  const run = (text: string) => '<w:r><w:t>' + text + '</w:t></w:r>';
  const parts = unzipSync(scanDocument('stories'));
  const replace = (name: string, pattern: RegExp, value: string) => {
    const xml = strFromU8(parts[name]!);
    if (!pattern.test(xml)) throw new Error('Unexpected part ' + name);
    parts[name] = strToU8(xml.replace(pattern, value));
  };
  const story = Array.from(
    { length: size },
    (_, i) =>
      '<w:p>' + run('x').repeat(runs - 1) + run(i === size / 2 ? 'a needle' : 'line') + '</w:p>'
  );
  replace('word/header1.xml', /<w:p>.*<\/w:p>/, story.join(''));
  replace('word/document.xml', /<w:p>.*<\/w:p>/, '<w:p>' + run('body needle') + '</w:p>');
  return zipSync(parts);
}
