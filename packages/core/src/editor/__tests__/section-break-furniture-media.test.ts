// Removing a section break removes the pictures that only its removed header used.
//
// The header is a Header part (`hdr`, ECMA-376 §17.10.4) that the removed `w:sectPr`
// (§17.6.18) named through `w:headerReference` (§17.10.5, `CT_HdrFtrRef`). Its pictures are
// image parts reached through the header's own relationships. When the header goes, a picture
// that nothing else reaches goes with it. A picture that the body or another header still shows
// stays, and one undo step puts every part back.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const NS = `xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}"`;
const WML_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const PAGE = '<w:pgSz w:w="12240" w:h="15840"/>';

// A 1x1 PNG. Each media part gets its own copy, so the parts are distinct files.
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  ),
  (c) => c.charCodeAt(0)
);

let pictureId = 0;
function picture(rId: string): string {
  pictureId += 1;
  const id = pictureId;
  return (
    '<w:r><w:drawing><wp:inline><wp:extent cx="381000" cy="381000"/>' +
    `<wp:docPr id="${id}" name="Picture ${id}"/><a:graphic><a:graphicData uri="${PIC}">` +
    `<pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="p${id}.png"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="381000" cy="381000"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>' +
    '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
  );
}

const rels = (items: readonly (readonly [string, string, string])[]) =>
  `<Relationships xmlns="${REL}">` +
  items
    .map(
      ([id, type, target]) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`
    )
    .join('') +
  '</Relationships>';

const header = (text: string, pictures: string) =>
  `<w:hdr ${NS}><w:p><w:r><w:t>${text}</w:t></w:r>${pictures}</w:p></w:hdr>`;

/**
 * Two sections. The first section's header shows three pictures: one only it uses, one the
 * body also shows, and one the second section's header also shows.
 */
function twoSections(): Uint8Array {
  const s1 = `<w:sectPr><w:headerReference w:type="default" r:id="rH1"/>${PAGE}</w:sectPr>`;
  const s2 = `<w:sectPr><w:headerReference w:type="default" r:id="rH2"/>${PAGE}</w:sectPr>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="png" ContentType="image/png"/>' +
        `<Override PartName="/word/document.xml" ContentType="${WML_CT}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${WML_CT}.header+xml"/>` +
        `<Override PartName="/word/header2.xml" ContentType="${WML_CT}.header+xml"/>` +
        '</Types>'
    ),
    '_rels/.rels': strToU8(rels([['rId1', 'officeDocument', 'word/document.xml']])),
    'word/document.xml': strToU8(
      `<w:document ${NS}><w:body>` +
        `<w:p><w:pPr>${s1}</w:pPr><w:r><w:t>One</w:t></w:r></w:p>` +
        `<w:p><w:r><w:t>Two</w:t></w:r>${picture('rBody')}</w:p>` +
        `${s2}</w:body></w:document>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      rels([
        ['rH1', 'header', 'header1.xml'],
        ['rH2', 'header', 'header2.xml'],
        ['rBody', 'image', 'media/shared-body.png'],
      ])
    ),
    'word/header1.xml': strToU8(
      header('First header', picture('rOnly') + picture('rBody') + picture('rShared'))
    ),
    'word/_rels/header1.xml.rels': strToU8(
      rels([
        ['rOnly', 'image', 'media/only-first-header.png'],
        ['rBody', 'image', 'media/shared-body.png'],
        ['rShared', 'image', 'media/shared-header.png'],
      ])
    ),
    'word/header2.xml': strToU8(header('Second header', picture('rShared'))),
    'word/_rels/header2.xml.rels': strToU8(rels([['rShared', 'image', 'media/shared-header.png']])),
    'word/media/only-first-header.png': PNG.slice(),
    'word/media/shared-body.png': PNG.slice(),
    'word/media/shared-header.png': PNG.slice(),
  });
}

function mount(): DocxEditorInstance {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: twoSections(),
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  return editor;
}

function caretAtEndOfFirst(editor: DocxEditorInstance): void {
  const id = editor.surface!.session.paragraphIds()[0]!;
  const at = { paragraphId: id, offset: 'One'.length };
  editor.surface!.setSelection({ anchor: at, head: at });
}

/** The media and header parts of the saved file. */
async function savedParts(editor: DocxEditorInstance): Promise<string[]> {
  const files = unzipSync(new Uint8Array(await editor.save()));
  return Object.keys(files)
    .filter((name) => /^word\/(media\/|header\d+\.xml$)/.test(name))
    .sort();
}

const ALL = [
  'word/header1.xml',
  'word/header2.xml',
  'word/media/only-first-header.png',
  'word/media/shared-body.png',
  'word/media/shared-header.png',
];
const AFTER = ['word/header2.xml', 'word/media/shared-body.png', 'word/media/shared-header.png'];

describe('removing a section break with pictures in its header', () => {
  test('removes the picture only the removed header used, and keeps shared pictures', async () => {
    const editor = mount();
    expect(await savedParts(editor)).toEqual(ALL);
    caretAtEndOfFirst(editor);
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(await savedParts(editor)).toEqual(AFTER);
    editor.destroy();
  });

  test('one undo step restores the header and its picture, and redo removes them again', async () => {
    const editor = mount();
    caretAtEndOfFirst(editor);
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await savedParts(editor)).toEqual(ALL);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(await savedParts(editor)).toEqual(AFTER);
    editor.destroy();
  });
});
