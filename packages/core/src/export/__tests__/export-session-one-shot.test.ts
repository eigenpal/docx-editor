import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { openDocumentForExport } from '../export-session.ts';
import { measuredParagraphTestRecorder } from '../../layout/paragraph-break-request.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const SENTENCE = 'The parties agree to the terms of this section and its schedules. ';

/** One section of `paragraphs` body paragraphs, with a footnote on every `every`th one. */
function docxWithFootnotes(paragraphs: number, every: number): Uint8Array {
  const body: string[] = [];
  const notes: string[] = [];
  for (let index = 0; index < paragraphs; index += 1) {
    let reference = '';
    if (index % every === every - 1) {
      const id = notes.length + 2;
      reference = `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;
      notes.push(
        `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/></w:r>` +
          `<w:r><w:t xml:space="preserve"> Note ${id}. ${SENTENCE}</w:t></w:r></w:p></w:footnote>`
      );
    }
    body.push(
      `<w:p><w:r><w:t xml:space="preserve">${SENTENCE.repeat(4)}</w:t></w:r>${reference}</w:p>`
    );
  }
  return zipSync({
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
      `<w:document xmlns:w="${W}"><w:body>${body.join('')}` +
        '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
        '</w:body></w:document>'
    ),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">` +
        '<w:footnote w:type="separator" w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
        '<w:footnote w:type="continuationSeparator" w:id="1"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
        `${notes.join('')}</w:footnotes>`
    ),
  });
}

test('a byte export breaks each body paragraph one time while it searches footnote reserves', async () => {
  // Each `w:footnoteReference` (CT_FtnEdnRef, ECMA-376 Part 1, 17.11.14) starts more rounds of
  // the reserve search. A round lays out pages again with the same break keys.
  const paragraphs = 240;
  const opened = openDocumentForExport(docxWithFootnotes(paragraphs, 6));
  if (!opened.ok) throw new Error(String(opened.reason));
  const recorder = measuredParagraphTestRecorder();
  try {
    const layout = await opened.session.layout();
    expect(layout.pages.length).toBeGreaterThan(8);
  } finally {
    recorder.dispose();
    opened.session.dispose();
  }
  const breaks = new Map<string, number>();
  for (const id of recorder.paragraphIds) breaks.set(id, (breaks.get(id) ?? 0) + 1);
  const repeated = [...breaks.values()].filter((count) => count > 1).length;
  expect(breaks.size).toBeGreaterThanOrEqual(paragraphs);
  expect(repeated).toBe(0);
});

test('a single-reader layout is the same layout without the recursive freeze', async () => {
  const bytes = docxWithFootnotes(12, 4);
  const shared = openDocumentForExport(bytes);
  const single = openDocumentForExport(bytes, { singleReaderLayout: true });
  if (!shared.ok || !single.ok) throw new Error('The document did not open');
  try {
    const sharedLayout = await shared.session.layout();
    const singleLayout = await single.session.layout();
    expect(Object.isFrozen(sharedLayout)).toBe(true);
    expect(Object.isFrozen(sharedLayout.pages)).toBe(true);
    expect(Object.isFrozen(singleLayout.pages)).toBe(false);
    expect(JSON.stringify(singleLayout.pages)).toBe(JSON.stringify(sharedLayout.pages));
    // The session gives the same object again, as for a frozen layout.
    expect(await single.session.layout()).toBe(singleLayout);
  } finally {
    shared.session.dispose();
    single.session.dispose();
  }
});

test('a session that reuses layouts across revisions refuses a single-reader layout', () => {
  expect(() =>
    openDocumentForExport(docxWithFootnotes(2, 2), {
      singleReaderLayout: true,
      reuseAcrossRevisions: true,
    })
  ).toThrow(TypeError);
});
