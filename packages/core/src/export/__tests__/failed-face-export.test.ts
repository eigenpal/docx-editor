// A face that a font source declares but fails to load is missing in export too.
//
// The source declares a family at 400 and 700, and only the 700 file loads. Bold
// (`w:b`, `CT_OnOff`, ECMA-376 Part 1, §17.3.2.1) selects the bold face, and a run without it
// uses the regular face. So regular text must not export in the bold face. A family with only
// one declared face that loads still draws its other faces from that face.

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { sha256FontBytes } from '../../layout/index.ts';
import { openFontBackedDocumentForExport } from '../document-export-shaping.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const fixture = (name: string): Uint8Array =>
  new Uint8Array(
    readFileSync(new URL(`../../layout/__tests__/fixtures/fonts/${name}`, import.meta.url))
  );
const regularBytes = fixture('DejaVuSans.ttf');
const boldBytes = fixture('DejaVuSans-Bold.ttf');

type Style = 'normal' | 'italic';
const face = (family: string, weight: number, style: Style) => ({ family, weight, style });
const source = (family: string, weight: number, style: Style, bytes: Uint8Array) => ({
  request: face(family, weight, style),
  id: `${family}-${weight}-${style}`,
  bytes,
  hash: sha256FontBytes(bytes),
  faceIndex: 0,
});
const FACES = [
  [400, 'normal'],
  [700, 'normal'],
  [400, 'italic'],
  [700, 'italic'],
] as const;

function brandDocument(): Uint8Array {
  const run = (text: string, bold: boolean) =>
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="Brand Sans" w:hAnsi="Brand Sans"/>${bold ? '<w:b/>' : ''}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="r" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="f" Type="${OD}/fontTable" Target="fontTable.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${run('Regular text', false)}${run('Bold text', true)}</w:body></w:document>`
    ),
    'word/fontTable.xml': strToU8(
      `<w:fonts xmlns:w="${W}"><w:font w:name="Brand Sans"><w:family w:val="swiss"/></w:font></w:fonts>`
    ),
  });
}

function brandFonts(failed: boolean) {
  return {
    sources: [
      source('Brand Sans', 700, 'normal', boldBytes),
      ...FACES.map(([weight, style]) =>
        source('Liberation Sans', weight, style, weight === 700 ? boldBytes : regularBytes)
      ),
    ],
    substitutions: FACES.flatMap(([weight, style]) =>
      ['Arial', 'Calibri'].map((family) => ({
        from: face(family, weight, style),
        to: face('Liberation Sans', weight, style),
      }))
    ),
    // The shape of a `loadFonts` failure: the regular file did not load.
    ...(failed
      ? {
          failures: [
            {
              url: 'https://fonts.example.test/brand-regular.ttf',
              request: face('Brand Sans', 400, 'normal'),
              reason: 'httpError',
              status: 404,
            },
          ],
        }
      : {}),
  };
}

async function drawnFrom(failed: boolean, weight: number) {
  const opened = await openFontBackedDocumentForExport(brandDocument(), {
    fonts: brandFonts(failed),
  });
  expect(opened.ok).toBe(true);
  if (!opened.ok) return undefined;
  try {
    return opened.session.admittedFontFace(face('Brand Sans', weight, 'normal'));
  } finally {
    opened.session.dispose();
  }
}

const BOLD = sha256FontBytes(boldBytes);

test('a failed regular face does not export regular text in the bold face', async () => {
  const regular = await drawnFrom(true, 400);
  expect(regular?.hash).not.toBe(BOLD);
  const bold = await drawnFrom(true, 700);
  expect(bold?.hash).toBe(BOLD);
});

test('a family that declares only its bold face still exports regular text from it', async () => {
  const regular = await drawnFrom(false, 400);
  expect(regular?.hash).toBe(BOLD);
});
