// A synthetic DOCX package with one section and one default Header part per section
// (ECMA-376 Part 1, 11.3.9; `headerReference`, `CT_HdrFtrRef`, Part 1, 17.10.5). Documents
// with many sections reach the package part limit this way.

import { strToU8, zipSync } from 'fflate';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const HEADER_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';

/**
 * DOCX bytes with `headers` sections, each with its own default header part. `links` external
 * hyperlink relationships come first in the main document's relationships part.
 */
export function manyHeadersPackage(headers: number, links = 0): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const overrides: string[] = [];
  const relationships: string[] = [];
  for (let i = 1; i <= links; i += 1) {
    relationships.push(
      `<Relationship Id="rIdL${i}" Type="${R}/hyperlink" Target="https://example.com/${i}" TargetMode="External"/>`
    );
  }
  const paragraphs: string[] = [];
  for (let i = 1; i <= headers; i += 1) {
    files[`word/header${i}.xml`] = strToU8(
      `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>Header ${i}</w:t></w:r></w:p></w:hdr>`
    );
    overrides.push(`<Override PartName="/word/header${i}.xml" ContentType="${HEADER_TYPE}"/>`);
    relationships.push(`<Relationship Id="rIdH${i}" Type="${R}/header" Target="header${i}.xml"/>`);
    // The last section's properties sit on the body; the others end a paragraph.
    const sectPr = `<w:sectPr><w:headerReference w:type="default" r:id="rIdH${i}"/></w:sectPr>`;
    paragraphs.push(
      i === headers
        ? sectPr
        : `<w:p><w:pPr>${sectPr}</w:pPr><w:r><w:t>Section ${i}</w:t></w:r></w:p>`
    );
  }
  files['[Content_Types].xml'] = strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      `${overrides.join('')}</Types>`
  );
  files['_rels/.rels'] = strToU8(
    `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
  );
  files['word/_rels/document.xml.rels'] = strToU8(
    `<Relationships xmlns="${PR}">${relationships.join('')}</Relationships>`
  );
  files['word/document.xml'] = strToU8(
    `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${paragraphs.join('')}</w:body></w:document>`
  );
  return zipSync(files);
}
