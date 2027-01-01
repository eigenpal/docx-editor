import { strToU8, zipSync } from 'fflate';

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const relationships = (xml: string) =>
  strToU8('<Relationships xmlns="' + rel + '">' + xml + '</Relationships>');

export function formDocument(body: string, settings = '', entries = '', styles = ''): Uint8Array {
  const xml = (name: string, content: string) =>
    strToU8(
      '<w:' + name + ' xmlns:w="' + w + '" xmlns:x="urn:other">' + content + '</w:' + name + '>'
    );
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="' +
        type +
        'document.main+xml"/>' +
        '<Override PartName="/word/settings.xml" ContentType="' +
        type +
        'settings+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="' +
        type +
        'styles+xml"/>' +
        '<Override PartName="/word/entries.xml" ContentType="' +
        type +
        'document.glossary+xml"/></Types>'
    ),
    '_rels/.rels': relationships(
      '<Relationship Id="main" Type="' + r + '/officeDocument" Target="word/document.xml"/>'
    ),
    'word/_rels/document.xml.rels': relationships(
      '<Relationship Id="options" Type="' +
        r +
        '/settings" Target="settings.xml"/>' +
        '<Relationship Id="looks" Type="' +
        r +
        '/styles" Target="styles.xml"/>' +
        '<Relationship Id="gallery" Type="' +
        r +
        '/glossaryDocument" Target="entries.xml"/>'
    ),
    'word/document.xml': xml('document', '<w:body>' + body + '</w:body>'),
    'word/settings.xml': xml('settings', settings),
    'word/styles.xml': xml('styles', styles),
    'word/entries.xml': xml('glossaryDocument', '<w:docParts>' + entries + '</w:docParts>'),
  });
}

export const run = (text: string) => '<w:r><w:t>' + text + '</w:t></w:r>';
export const para = (content: string) => '<w:p>' + content + '</w:p>';
export const gallery =
  '<w:sdt><w:sdtPr><w:id w:val="3"/><w:docPartList><w:docPartGallery w:val="docParts"/></w:docPartList>' +
  '</w:sdtPr><w:sdtContent>' +
  para(run('Pick a section')) +
  '</w:sdtContent></w:sdt>';
export const prompt = (id: number, content: string, show = true) =>
  '<w:sdt><w:sdtPr><w:id w:val="' +
  id +
  '"/>' +
  '<w:placeholder><w:docPart w:val="Place"/></w:placeholder>' +
  (show ? '<w:showingPlcHdr/>' : '') +
  '<w:text/></w:sdtPr><w:sdtContent>' +
  content +
  '</w:sdtContent></w:sdt>';
export function entry(name: string, body: string, properties = '', attribute = '') {
  return (
    '<w:docPart><w:docPartPr><w:name w:val="' +
    name +
    '" ' +
    attribute +
    '/>' +
    '<w:category><w:name w:val="General"/><w:gallery w:val="docParts"/></w:category>' +
    properties +
    '</w:docPartPr><w:docPartBody>' +
    body +
    '</w:docPartBody></w:docPart>'
  );
}
export const page = '<w:behaviors><w:behavior w:val="pg"/></w:behaviors>';
export const placeholder = '<w:types><w:type w:val="bbPlcHdr"/></w:types>';
export const options =
  '<w:calcOnExit/><w:helpText w:val="Round to a whole unit."/>' +
  '<w:statusText w:type="text" w:val="Enter the volume."/>';
export const oldPrompt = entry('Place', para(run('Town')), placeholder, 'w:decorated="true"');
export function field(
  props = options,
  kind = 'FORMTEXT',
  payload = '<w:textInput/>',
  value = '24'
) {
  return (
    '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Liters"/><w:enabled/>' +
    props +
    payload +
    '</w:ffData></w:fldChar></w:r><w:r><w:instrText> ' +
    kind +
    ' </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    run(value) +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  );
}
export const sum = (instruction = '= 2 + 5', props = '') =>
  '<w:fldSimple w:instr="' + instruction + '" ' + props + '>' + run('31') + '</w:fldSimple>';
export const reference = (props = options) =>
  para('<w:bookmarkStart w:id="5" w:name="Liters"/>' + field(props) + '<w:bookmarkEnd w:id="5"/>');

export function formTable(content: string, row = '', cell = '', style = '') {
  return (
    '<w:tbl><w:tblPr>' +
    style +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="2700"/><w:gridCol w:w="2700"/></w:tblGrid><w:tr>' +
    '<w:trPr>' +
    row +
    '</w:trPr><w:tc>' +
    para(run('30')) +
    '</w:tc><w:tc><w:tcPr>' +
    cell +
    '</w:tcPr>' +
    content +
    '</w:tc></w:tr></w:tbl>'
  );
}
