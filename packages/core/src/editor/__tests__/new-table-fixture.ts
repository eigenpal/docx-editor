// Synthetic styles, settings and numbering all use relationship targets
// different from the default part names.
import { strToU8, zipSync } from 'fflate';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const para = (inner: string) => '<w:p>' + inner + '</w:p>';
export const text = (value: string) => '<w:r><w:t>' + value + '</w:t></w:r>';

const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const styles =
  '<w:style w:type="table" w:styleId="Ocean"><w:name w:val="Blue grid"/></w:style>' +
  '<w:style w:type="table" w:styleId="Plain"><w:name w:val="Plain grid"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="Caption"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
  '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr></w:style>';
const numbering =
  '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="3"/>' +
  '<w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>';
export const heading = para('<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + text('Survey'));
export const end = para(text('Summary'));
export const tableStyle = '<w:defaultTableStyle w:val="Ocean"/>';
export const tableRule = '<w:autoCaption w:name="wfwTable" w:caption="Table"/>';
export function captions(props = '', rules = tableRule) {
  return (
    '<w:captions><w:caption w:name="Table" ' +
    props +
    '/><w:autoCaptions>' +
    rules +
    '</w:autoCaptions></w:captions>'
  );
}

export function tableTemplate(
  settings = tableStyle + captions('w:chapNum="1"'),
  body = heading + end
): Uint8Array {
  const files = [
    ['settings', 'prefs', settings],
    ['styles', 'formats', styles],
    ['numbering', 'lists', numbering],
  ] as const;
  const rels = (rows: string) =>
    strToU8('<Relationships xmlns="' + REL + '">' + rows + '</Relationships>');
  const parts: Record<string, Uint8Array> = {};
  let overrides = '';
  let links = '';
  for (const [kind, id, xml] of files) {
    parts['word/' + id + '.xml'] = strToU8(
      '<w:' + kind + ' xmlns:w="' + W + '">' + xml + '</w:' + kind + '>'
    );
    overrides +=
      '<Override PartName="/word/' + id + '.xml" ContentType="' + type + kind + '+xml"/>';
    links +=
      '<Relationship Id="' + id + '" Type="' + R + '/' + kind + '" Target="' + id + '.xml"/>';
  }
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="' +
        type +
        'document.main+xml"/>' +
        overrides +
        '</Types>'
    ),
    '_rels/.rels': rels(
      '<Relationship Id="main" Type="' + R + '/officeDocument" Target="word/document.xml"/>'
    ),
    'word/_rels/document.xml.rels': rels(links),
    'word/document.xml': strToU8(
      '<w:document xmlns:w="' + W + '"><w:body>' + body + '</w:body></w:document>'
    ),
    ...parts,
  });
}
