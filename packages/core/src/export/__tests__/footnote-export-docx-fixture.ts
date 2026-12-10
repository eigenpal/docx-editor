// Synthetic DOCX packages for the byte export tests: body paragraphs, footnotes, sections,
// and tables, built in memory from a seed. No document from outside the test is read.

import { strToU8, zipSync } from 'fflate';

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

export const SENTENCE = 'The parties agree to the terms of this section and its schedules. ';

const PAGE =
  '<w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/>';

/** A deterministic generator in [0, 1). */
export function seeded(seed: number): () => number {
  let x = seed;
  return () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
}

/** A `w:sectPr` with letter-size pages. */
export function sectPr(
  options: { type?: string; pageStart?: number; columns?: number } = {}
): string {
  return (
    '<w:sectPr>' +
    (options.type ? `<w:type w:val="${options.type}"/>` : '') +
    PAGE +
    (options.pageStart !== undefined ? `<w:pgNumType w:start="${options.pageStart}"/>` : '') +
    (options.columns ? `<w:cols w:num="${options.columns}" w:space="720"/>` : '') +
    '</w:sectPr>'
  );
}

/** Collects footnotes and builds the package around a body. */
export function createFootnoteDocx() {
  const notes: string[] = [];
  /** A run that cites a new footnote of `sentences` sentences. */
  const noteReference = (sentences = 1): string => {
    const id = notes.length + 2;
    notes.push(
      `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/></w:r>` +
        `<w:r><w:t xml:space="preserve"> Note ${id}. ${SENTENCE.repeat(sentences)}</w:t></w:r></w:p></w:footnote>`
    );
    return `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;
  };
  /** A paragraph of `text`, with `pPr` children and extra runs after the text. */
  const paragraph = (
    text: string,
    options: { pPr?: string; after?: string; attributes?: string } = {}
  ): string =>
    `<w:p${options.attributes ?? ''}>${options.pPr ? `<w:pPr>${options.pPr}</w:pPr>` : ''}` +
    `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>${options.after ?? ''}</w:p>`;
  const bytes = (body: string, finalSectPr = sectPr()): Uint8Array =>
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rDoc" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rNotes" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${body}${finalSectPr}</w:body></w:document>`
      ),
      'word/footnotes.xml': strToU8(
        `<w:footnotes xmlns:w="${W}">` +
          '<w:footnote w:type="separator" w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
          '<w:footnote w:type="continuationSeparator" w:id="1"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
          `${notes.join('')}</w:footnotes>`
      ),
    });
  return { noteReference, paragraph, bytes };
}

/**
 * One long section of `paragraphs` body paragraphs of mixed length. About one paragraph in
 * `every` cites a footnote of mixed length.
 */
export function longFootnoteDocx(paragraphs: number, every: number, seed: number): Uint8Array {
  const rnd = seeded(seed);
  const docx = createFootnoteDocx();
  const body: string[] = [];
  for (let index = 0; index < paragraphs; index += 1) {
    const after = rnd() < 1 / every ? docx.noteReference(1 + Math.floor(rnd() * 5)) : '';
    body.push(docx.paragraph(SENTENCE.repeat(1 + Math.floor(rnd() * 5)), { after }));
  }
  return docx.bytes(body.join(''));
}
