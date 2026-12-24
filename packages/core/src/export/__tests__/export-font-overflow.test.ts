import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { defineFontResolver } from '../../layout/font-resolver.ts';
import { sha256FontBytes } from '../../layout/font-resource.ts';
import { openFontBackedDocumentForExport } from '../document-export-shaping.ts';

const bytes = new Uint8Array(
  readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
);
const hash = sha256FontBytes(bytes);
function manyFamilies(count: number, lastFamily?: string) {
  const runs = Array.from({ length: count }, (_, i) => {
    const name = i === count - 1 && lastFamily ? lastFamily : `Face ${i}`;
    return `<w:r><w:rPr><w:rFonts w:ascii="${name}"/></w:rPr><w:t>x</w:t></w:r>`;
  }).join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${runs}</w:p></w:body></w:document>`
    ),
  });
}

// Use all four variants of one font to cover every requested name.
const fonts = defineFontResolver(({ families }) => {
  expect(families.length).toBeLessThanOrEqual(64);
  const variants = [400, 700].flatMap((weight) =>
    (['normal', 'italic'] as const).map((style) => ({ weight, style }))
  );
  return {
    defaultFont: { family: 'Test', sizeHalfPoints: 22 },
    sources: variants.map((v) => ({
      request: { family: 'Test', ...v },
      id: 'test' + v.weight + v.style,
      bytes,
      hash,
      faceIndex: 0,
    })),
    substitutions: families.flatMap((family) =>
      variants.map((v) => ({ from: { family, ...v }, to: { family: 'Test', ...v } }))
    ),
  };
});

test('strict policy tests families beyond a full request', async () => {
  const complete = await openFontBackedDocumentForExport(manyFamilies(64), {
    fonts,
    fontPolicy: 'strict',
  });
  expect(complete.ok).toBe(true);
  if (complete.ok) complete.session.dispose();
  await expect(
    openFontBackedDocumentForExport(manyFamilies(65), { fonts, fontPolicy: 'strict' })
  ).rejects.toThrow(/incomplete families: Face 64/);
});

test('a full substitution table still admits overflow text without claiming coverage', async () => {
  const opened = await openFontBackedDocumentForExport(manyFamilies(270), { fonts });
  if (!opened.ok) throw new Error(opened.reason);
  const session = opened.session;
  try {
    expect(session.fontResolution.requestedFamilies.length).toBeLessThanOrEqual(256);
    expect(session.fontResolution.families.find((row) => row.family === 'Face 64')?.coverage).toBe(
      'none'
    );
    const request = { family: 'Face 269', weight: 700, style: 'italic' as const };
    expect(session.admittedFontFace(request)?.substitution?.requested).toEqual(request);
    expect(session.admittedFontFace({ ...request, family: 'Absent' })).toBeNull();
  } finally {
    session.dispose();
  }
});

test('strict policy refuses an incomplete report', async () => {
  await expect(
    openFontBackedDocumentForExport(manyFamilies(270), { fonts, fontPolicy: 'strict' })
  ).rejects.toThrow(/incomplete family report/);
});

test('overflow leaves symbol codes to glyph fallback', async () => {
  const opened = await openFontBackedDocumentForExport(manyFamilies(65, 'Wingdings'), { fonts });
  if (!opened.ok) throw new Error(opened.reason);
  try {
    const row = opened.session.fontResolution.families.find(
      (entry) => entry.family === 'Wingdings'
    );
    expect(row?.faces).toEqual([]);
  } finally {
    opened.session.dispose();
  }
});
