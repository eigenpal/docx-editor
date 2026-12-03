// The review cards of a tracked table row move in the form other DOCX applications write
// (moved paragraph marks, `CT_TrackChange`, 17.13.5.21 and 17.13.5.26). One card's decision
// decides the whole move and removes the source row (accept) or the destination row (reject).
// Undo brings every card back, and the saved document holds no empty row.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { collectReviewItems, readOoxmlPackage, serializeOoxmlPart } from '../../store/index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
let nextId = 1;
const stamp = () => `w:id="${nextId++}" w:author="Ada" w:date="2026-10-01T10:00:00Z"`;
const tc = (body: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${body}</w:tc>`;
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const plainRow = (a: string, b: string) =>
  `<w:tr>${tc(`<w:p>${run(a)}</w:p>`)}${tc(`<w:p>${run(b)}</w:p>`)}</w:tr>`;
const movedRow = (half: 'moveFrom' | 'moveTo') => {
  const range = nextId++;
  const start = `<w:${half}RangeStart w:id="${range}" w:author="Ada" w:date="2026-10-01T10:00:00Z" w:name="move1"/>`;
  const cell = (text: string, marker: string) =>
    tc(
      `<w:p><w:pPr><w:rPr><w:${half} ${stamp()}/></w:rPr></w:pPr>${marker}<w:${half} ${stamp()}>${run(text)}</w:${half}></w:p>`
    );
  return `<w:tr>${cell('R2a', start)}${cell('R2b', '')}</w:tr><w:${half}RangeEnd w:id="${range}"/>`;
};
const body =
  '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  movedRow('moveTo') +
  plainRow('R1a', 'R1b') +
  movedRow('moveFrom') +
  '</w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p>';

const docx = (xml: string) =>
  zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    ),
    'word/document.xml': strToU8(`<w:document xmlns:w="${W}"><w:body>${xml}</w:body></w:document>`),
  });

function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    author: 'Reviewer',
    document: bytes,
    modules: [
      {
        id: 'review',
        review: {
          displayModes: ['all-markup', 'proposed', 'original'],
          collectReviewItems,
          revisionItemsOfParagraph: () => [],
        },
      },
    ],
  });
  return { editor, done: () => (editor.destroy(), container.remove()) };
}

/** Rows of the saved table as cell texts joined by `,`. */
async function savedRows(save: () => Promise<ArrayBuffer | Uint8Array>): Promise<string[]> {
  const loaded = readOoxmlPackage(new Uint8Array(await save()));
  if (!loaded.ok) throw Error(loaded.reason);
  const xml = serializeOoxmlPart(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
  expect(xml).not.toMatch(/moveFrom|moveTo/);
  return [...xml.matchAll(/<w:tr[ >].*?<\/w:tr>/g)].map((row) =>
    [...row[0].matchAll(/<w:tc>.*?<\/w:tc>/g)]
      .map((cell) => [...cell[0].matchAll(/<w:t>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(''))
      .join(',')
  );
}

for (const [action, expected] of [
  ['accept', ['R2a,R2b', 'R1a,R1b']],
  ['reject', ['R1a,R1b', 'R2a,R2b']],
] as const)
  test(`one card's ${action} decides the row move, undoes, redoes, and saves without an empty row`, async () => {
    const { editor, done } = mount(docx(body));
    try {
      const cards = editor.getReviewItems({ placement: false });
      expect(cards).toHaveLength(8);
      // The last card is a paragraph mark of the other half: it still decides the whole move.
      const key = cards.at(-1)!.key;
      const decided =
        action === 'accept' ? editor.acceptReviewItem(key) : editor.rejectReviewItem(key);
      expect(decided).toMatchObject({ ok: true });
      expect(editor.getReviewItems({ placement: false })).toEqual([]);
      expect(await savedRows(() => editor.save())).toEqual(expected);

      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(editor.getReviewItems({ placement: false })).toHaveLength(8);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(editor.getReviewItems({ placement: false })).toEqual([]);

      const reopened = mount(new Uint8Array(await editor.save()));
      try {
        expect(reopened.editor.getReviewItems({ placement: false })).toEqual([]);
        expect(await savedRows(() => reopened.editor.save())).toEqual(expected);
      } finally {
        reopened.done();
      }
    } finally {
      done();
    }
  });
