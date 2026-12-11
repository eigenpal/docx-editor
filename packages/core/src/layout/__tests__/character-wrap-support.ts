// Shared fixtures for the `w:wordWrap` off tests (`CT_OnOff`, ECMA-376 §17.3.1.45).
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import {
  buildStyleCascadeTable,
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '@docx-editor.dev/core/layout';
import type { ParagraphFragmentRecord, SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// 11pt text: every character is 6pt wide, so a 60pt line holds ten characters.
export const measurer = createFixedMeasurer(6, 14);
export const geometry = {
  width: 80,
  height: 400,
  margin: { left: 10, right: 10, top: 10, bottom: 10 },
};
export const KO = '<w:lang w:eastAsia="ko-KR"/>';
export const OFF = '<w:wordWrap w:val="0"/>';

function part(xml: string, name: string) {
  const read = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

export const paragraph = (text: string, pPr = OFF) =>
  `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

export function layoutOf(
  body: string,
  defaultRunProperties = '',
  compatibilityMode?: number
): SemanticLayout {
  const styleCascade = buildStyleCascadeTable(
    part(
      `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/>${defaultRunProperties}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
      '/word/styles.xml'
    ).root,
    undefined,
    compatibilityMode === undefined
      ? undefined
      : part(
          `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${compatibilityMode}"/></w:compat></w:settings>`,
          '/word/settings.xml'
        ).root
  );
  const document = part(
    `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`,
    '/word/document.xml'
  );
  return layoutSemanticDocument(document, 0, {
    session: createLayoutSession(),
    measurer,
    geometry,
    styleCascade,
    ...(compatibilityMode === undefined ? {} : { compatibilityMode }),
  });
}

export function fragments(body: string, defaultRunProperties = '', compatibilityMode?: number) {
  return layoutOf(body, defaultRunProperties, compatibilityMode).pages[0]!
    .fragments as ParagraphFragmentRecord[];
}

/** Each paragraph's lines, as text. */
export const lines = (body: string, defaults = '') =>
  fragments(body, defaults).map((fragment) =>
    fragment.lines.map((line) => line.spans.map((span) => span.text).join(''))
  );

/** The left edge of the first span on each line, from the text area's left edge. */
export const lineStarts = (body: string, defaults = '') =>
  fragments(body, defaults)[0]!.lines.map((line) => line.spans[0]!.box.x);
