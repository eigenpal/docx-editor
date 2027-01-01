import { strToU8, zipSync } from 'fflate';
import { readXml, type XmlNode } from '../../store/package/xml-reader.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const MATH = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

export const pathParagraph =
  '<w:p><w:pPr><w:pStyle w:val="Path"/></w:pPr><w:r><w:t>Cross the bridge.</w:t></w:r></w:p>';
export const chunk = (property = '') =>
  '<w:altChunk r:id="steps"><w:altChunkPr>' + property + '</w:altChunkPr></w:altChunk>';
export const marker = '<w:contentPart r:id="sign"/>';
export const withMarker = '<w:p><w:r><w:t>Up</w:t>' + marker + '<w:t>hill</w:t></w:r></w:p>';
export const start = '<w:p><w:r><w:t>Begin</w:t></w:r></w:p>';

// Trace paragraph ends and the inline sign in saved directions, independent of run boundaries.
export function directionsOrder(xml: string): string {
  const part = readXml(xml);
  if (!part.ok) throw new Error(part.reason);
  function visit(node: XmlNode): string {
    if (node.type === 'text') return node.value;
    if (node.name === 'w:contentPart') return node.attributes['r:id'] === 'sign' ? '*' : '?';
    return node.children.map(visit).join('') + (node.name === 'w:p' ? '|' : '');
  }
  return part.nodes.map(visit).join('');
}

interface Source {
  readonly data: Uint8Array;
  readonly type?: string;
  readonly relationship?: string;
  readonly target?: string;
  readonly external?: boolean;
}

export function importPackage(
  body: string,
  source?: Source,
  styleId = 'Path',
  ink?: { traces: string; visibility?: string }
): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  const color = source ? '17517F' : 'B04A37';
  let rels = '<Relationship Id="styles" Type="' + R + '/styles" Target="styles.xml"/>';
  let types = '<Override PartName="/word/styles.xml" ContentType="' + TYPE + 'styles+xml"/>';
  if (source) {
    rels +=
      '<Relationship Id="steps" Type="' +
      R +
      '/' +
      (source.relationship ?? 'aFChunk') +
      '" Target="' +
      (source.target ?? 'steps.data') +
      '"' +
      (source.external ? ' TargetMode="External"' : '') +
      '/>';
    types +=
      '<Override PartName="/word/steps.data" ContentType="' +
      (source.type ?? TYPE + 'document') +
      '"/>';
    entries['word/steps.data'] = source.data;
  }
  if (body.includes('w:contentPart')) {
    rels += '<Relationship Id="sign" Type="' + R + '/customXml" Target="sign.xml"/>';
    types +=
      '<Override PartName="/word/sign.xml" ContentType="' +
      (ink ? 'application/inkml+xml' : 'image/svg+xml') +
      '"/>';
    entries['word/sign.xml'] = strToU8(
      ink
        ? '<ink xmlns="http://www.w3.org/2003/InkML">' + ink.traces + '</ink>'
        : '<svg xmlns="http://www.w3.org/2000/svg"><text>Map</text></svg>'
    );
    if (ink?.visibility !== undefined) {
      rels += '<Relationship Id="settings" Type="' + R + '/settings" Target="settings.xml"/>';
      types += '<Override PartName="/word/settings.xml" ContentType="' + TYPE + 'settings+xml"/>';
      entries['word/settings.xml'] = strToU8(
        '<w:settings xmlns:w="' +
          W +
          '"><w:revisionView w:inkAnnotations="' +
          ink.visibility +
          '"/></w:settings>'
      );
    }
  }
  entries['[Content_Types].xml'] = strToU8(
    '<Types xmlns="' +
      CT +
      '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="' +
      TYPE +
      'document.main+xml"/>' +
      types +
      '</Types>'
  );
  entries['_rels/.rels'] = strToU8(
    '<Relationships xmlns="' +
      REL +
      '"><Relationship Id="root" Type="' +
      R +
      '/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  entries['word/_rels/document.xml.rels'] = strToU8(
    '<Relationships xmlns="' + REL + '">' + rels + '</Relationships>'
  );
  entries['word/document.xml'] = strToU8(
    '<w:document xmlns:w="' +
      W +
      '" xmlns:r="' +
      R +
      '" xmlns:m="' +
      MATH +
      '"><w:body>' +
      body +
      '</w:body></w:document>'
  );
  entries['word/styles.xml'] = strToU8(
    '<w:styles xmlns:w="' +
      W +
      '"><w:style w:type="paragraph" w:styleId="' +
      styleId +
      '"><w:name w:val="Directions"/><w:rPr><w:color w:val="' +
      color +
      '"/></w:rPr></w:style></w:styles>'
  );
  return zipSync(entries);
}

export function directions() {
  return importPackage(start + chunk() + withMarker, { data: importPackage(pathParagraph) });
}
