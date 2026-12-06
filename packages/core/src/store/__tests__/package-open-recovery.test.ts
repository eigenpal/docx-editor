// Packages the reader used to refuse or misread at open:
//   - one unreadable custom XML or file-properties part (ECMA-376 Part 1, 15.2.5, 15.2.6,
//     15.2.12.2, 15.2.12.3; Part 2, 8.2) refused the whole document;
//   - part names that differ from their references only in letter case (Part 2, 6.2.2.3);
//   - a package whose main part is not a WordprocessingML document (Part 1, 11.3.10) opened as
//     an empty page.
// Each case is checked together with the refusal it must keep.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { readOoxmlPackage, writeOoxmlPackage } from '../package/ooxml-package.ts';
import { resolveRelationship } from '../package/relationships.ts';
import { resolveContentTypeOf } from '../package/package-edit.ts';
import { openDiagnosticCode } from '../../automation/diagnostics.ts';
import { documentOpenFailure } from '../../editor/document-open-failure.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CORE_REL = `${REL_NS}/metadata/core-properties`;
const MAIN_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const STYLES_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml';
const PROPS_TYPE = 'application/vnd.openxmlformats-officedocument.customXmlProperties+xml';
const ITEM_ID = '{0B6E2C4A-1F3D-4E5A-8B7C-9D0E1F2A3B4C}';
const DOCUMENT = `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>body</w:t></w:r></w:p></w:body></w:document>`;

function contentTypes(...overrides: string[]): string {
  return (
    `<Types xmlns="${CT_NS}">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/>' +
    `<Override PartName="/word/document.xml" ContentType="${MAIN_TYPE}"/>` +
    `${overrides.join('')}</Types>`
  );
}

function rels(...records: string[]): string {
  return `<Relationships xmlns="${REL_NS}">${records.join('')}</Relationships>`;
}

const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;

const ROOT_RELS = rels(rel('rId1', `${R}/officeDocument`, 'word/document.xml'));

function zip(entries: Record<string, string | Uint8Array>): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const [name, value] of Object.entries(entries)) {
    files[name] = typeof value === 'string' ? strToU8(value) : value;
  }
  return zipSync(files);
}

/** A document with one custom XML data part, its properties, and a binding to it. */
function withCustomXml(item: string | Uint8Array, props?: string): Uint8Array {
  return zip({
    '[Content_Types].xml': contentTypes(
      `<Override PartName="/customXml/itemProps1.xml" ContentType="${PROPS_TYPE}"/>`
    ),
    '_rels/.rels': ROOT_RELS,
    'word/document.xml':
      `<w:document xmlns:w="${W}"><w:body><w:p><w:sdt><w:sdtPr>` +
      `<w:dataBinding w:xpath="/root[1]/a[1]" w:storeItemID="${ITEM_ID}"/><w:text/></w:sdtPr>` +
      '<w:sdtContent><w:r><w:t>Cached value</w:t></w:r></w:sdtContent></w:sdt></w:p></w:body></w:document>',
    'word/_rels/document.xml.rels': rels(rel('rId9', `${R}/customXml`, '../customXml/item1.xml')),
    'customXml/item1.xml': item,
    'customXml/_rels/item1.xml.rels': rels(rel('rId1', `${R}/customXmlProps`, 'itemProps1.xml')),
    'customXml/itemProps1.xml':
      props ??
      `<ds:datastoreItem ds:itemID="${ITEM_ID}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"/>`,
  });
}

function opened(bytes: Uint8Array) {
  const result = readOoxmlPackage(bytes);
  if (!result.ok) throw new Error(`unexpected rejection: ${result.reason} ${result.detail ?? ''}`);
  return result.package;
}

/** The stored entry names and bytes of a saved package. */
function savedEntries(bytes: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(bytes);
}

const MALFORMED_ITEMS: readonly (readonly [string, string])[] = [
  ['parse-error', '<root><a>1 & 2</a></root>'],
  ['parse-error', ''],
  ['parse-error', '{"json": true}'],
  ['parse-error', '<root><a>truncated'],
  ['multiple-roots', '<root/><root/>'],
  ['undeclared-prefix', '<x:root><a/></x:root>'],
  ['dtd-forbidden', '<!DOCTYPE root [<!ENTITY e "expanded">]><root><a>&e;</a></root>'],
  ['entity-forbidden', '<root><a>&nbsp;</a></root>'],
];

describe('an unreadable optional part stays bytes', () => {
  for (const [reason, item] of MALFORMED_ITEMS) {
    test(`a custom XML data part with ${reason} (${JSON.stringify(item.slice(0, 16))})`, () => {
      const bytes = withCustomXml(item);
      const pkg = opened(bytes);
      expect(pkg.unreadParts).toEqual([
        { partName: '/customXml/item1.xml', reason, role: 'custom-xml' },
      ]);
      expect(pkg.parts.has('/customXml/item1.xml')).toBe(false);
      expect(strFromU8(pkg.partBytes.get('/customXml/item1.xml')!)).toBe(item);
      // The properties part and the document still read.
      expect(pkg.parts.get('/customXml/itemProps1.xml')?.root.localName).toBe('datastoreItem');
      expect(pkg.parts.get('/word/document.xml')?.root.localName).toBe('document');

      const saved = savedEntries(writeOoxmlPackage(pkg));
      expect(strFromU8(saved['customXml/item1.xml']!)).toBe(item);
      // The saved file opens the same way again.
      expect(opened(writeOoxmlPackage(pkg)).unreadParts).toEqual(pkg.unreadParts);
    });
  }

  test('a DTD in a kept part is never expanded, even when it nests entities', () => {
    const laughs =
      '<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;">' +
      '<!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;">]><lolz>&lol3;</lolz>';
    const pkg = opened(withCustomXml(laughs));
    expect(pkg.unreadParts?.[0]?.reason).toBe('dtd-forbidden');
    const saved = strFromU8(savedEntries(writeOoxmlPackage(pkg))['customXml/item1.xml']!);
    expect(saved).toBe(laughs);
    expect(saved).not.toContain('lollol');
  });

  test('a UTF-16 part that does not decode stays bytes', () => {
    const item = Uint8Array.from([0xff, 0xfe, 0x3c, 0x00, 0x00, 0xd8]);
    const pkg = opened(withCustomXml(item));
    expect(pkg.unreadParts).toEqual([
      { partName: '/customXml/item1.xml', reason: 'parse-error', role: 'custom-xml' },
    ]);
    expect(savedEntries(writeOoxmlPackage(pkg))['customXml/item1.xml']).toEqual(item);
  });

  test('an unreadable properties part stays bytes, and its store is not found', () => {
    const pkg = opened(withCustomXml('<root><a>stored</a></root>', '<ds:datastoreItem'));
    expect(pkg.unreadParts).toEqual([
      { partName: '/customXml/itemProps1.xml', reason: 'parse-error', role: 'custom-xml' },
    ]);
    expect(pkg.parts.get('/customXml/item1.xml')?.root.localName).toBe('root');
  });

  test('unreadable core, extended and custom file properties stay bytes', () => {
    const bytes = zip({
      '[Content_Types].xml': contentTypes(
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
        '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
        '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>'
      ),
      '_rels/.rels': rels(
        rel('rId1', `${R}/officeDocument`, 'word/document.xml'),
        rel('rId2', CORE_REL, 'docProps/core.xml'),
        rel('rId3', `${R}/extended-properties`, 'docProps/app.xml'),
        rel('rId4', `${R}/custom-properties`, 'docProps/custom.xml')
      ),
      'word/document.xml': DOCUMENT,
      'docProps/core.xml': '<cp:coreProperties><dc:title>x</dc:title></cp:coreProperties>',
      'docProps/app.xml': '<Properties><Company>A & B</Company></Properties>',
      'docProps/custom.xml': '<!DOCTYPE Properties><Properties/>',
    });
    const pkg = opened(bytes);
    expect(pkg.unreadParts?.map((part) => [part.partName, part.reason, part.role])).toEqual([
      ['/docProps/core.xml', 'undeclared-prefix', 'document-properties'],
      ['/docProps/app.xml', 'parse-error', 'document-properties'],
      ['/docProps/custom.xml', 'dtd-forbidden', 'document-properties'],
    ]);
  });

  test('a readable package reports no unread parts', () => {
    const pkg = opened(withCustomXml('<root><a>stored</a></root>'));
    expect(pkg.unreadParts).toBeUndefined();
    expect(pkg.storedPartNames).toBeUndefined();
  });
});

describe('every other unreadable part still refuses the package', () => {
  test('an unreadable styles part', () => {
    const result = readOoxmlPackage(
      zip({
        '[Content_Types].xml': contentTypes(
          `<Override PartName="/word/styles.xml" ContentType="${STYLES_TYPE}"/>`
        ),
        '_rels/.rels': ROOT_RELS,
        'word/document.xml': DOCUMENT,
        'word/_rels/document.xml.rels': rels(rel('rId1', `${R}/styles`, 'styles.xml')),
        'word/styles.xml': `<w:styles xmlns:w="${W}"><w:style>&</w:style></w:styles>`,
      })
    );
    expect(result).toMatchObject({ ok: false, reason: 'parse-error', detail: '/word/styles.xml' });
  });

  test('a part that a custom XML relationship and a styles relationship both target', () => {
    const result = readOoxmlPackage(
      zip({
        '[Content_Types].xml': contentTypes(),
        '_rels/.rels': ROOT_RELS,
        'word/document.xml': DOCUMENT,
        'word/_rels/document.xml.rels': rels(
          rel('rId1', `${R}/customXml`, '../customXml/item1.xml'),
          rel('rId2', `${R}/styles`, '../CUSTOMXML/ITEM1.XML')
        ),
        'customXml/item1.xml': '<root>&</root>',
      })
    );
    expect(result).toMatchObject({ ok: false, reason: 'parse-error' });
  });

  test('an unreadable XML part that nothing relates to', () => {
    const result = readOoxmlPackage(
      zip({
        '[Content_Types].xml': contentTypes(),
        '_rels/.rels': ROOT_RELS,
        'word/document.xml': DOCUMENT,
        'customXml/item1.xml': '<root>&</root>',
      })
    );
    expect(result).toMatchObject({ ok: false, reason: 'parse-error' });
  });

  test('an unreadable main document part', () => {
    const result = readOoxmlPackage(
      zip({
        '[Content_Types].xml': contentTypes(),
        '_rels/.rels': ROOT_RELS,
        'word/document.xml': `<w:document xmlns:w="${W}">&</w:document>`,
      })
    );
    expect(result).toMatchObject({ ok: false, reason: 'parse-error' });
  });

  test('an unreadable relationships part of a custom XML data part', () => {
    const result = readOoxmlPackage(
      zip({
        '[Content_Types].xml': contentTypes(),
        '_rels/.rels': ROOT_RELS,
        'word/document.xml': DOCUMENT,
        'word/_rels/document.xml.rels': rels(
          rel('rId1', `${R}/customXml`, '../customXml/item1.xml')
        ),
        'customXml/item1.xml': '<root/>',
        'customXml/_rels/item1.xml.rels': '<Relationships>&</Relationships>',
      })
    );
    expect(result).toMatchObject({ ok: false, reason: 'parse-error' });
  });
});

describe('part names match references in any letter case', () => {
  test('a main document part stored as Word/Document.xml', () => {
    const bytes = zip({
      '[Content_Types].xml': contentTypes().replace('/word/document.xml', '/WORD/document.XML'),
      '_rels/.rels': ROOT_RELS,
      'Word/Document.xml': DOCUMENT,
    });
    const pkg = opened(bytes);
    expect(pkg.mainDocumentPart).toBe('/word/document.xml');
    expect(pkg.parts.get('/word/document.xml')?.contentType).toBe(MAIN_TYPE);
    expect(pkg.storedPartNames).toEqual(new Map([['/word/document.xml', '/Word/Document.xml']]));

    const saved = writeOoxmlPackage(pkg);
    expect(Object.keys(savedEntries(saved))).toContain('Word/Document.xml');
    expect(Object.keys(savedEntries(saved))).not.toContain('word/document.xml');
    expect(opened(saved).mainDocumentPart).toBe('/word/document.xml');
  });

  test('a package relationships part and media types stream in upper case', () => {
    const pkg = opened(
      zip({
        '[CONTENT_TYPES].XML': contentTypes(),
        '_RELS/.RELS': ROOT_RELS,
        'word/document.xml': DOCUMENT,
      })
    );
    expect(pkg.relationships.get('/')?.map((record) => record.id)).toEqual(['rId1']);
    expect(pkg.parts.has('/_rels/.rels')).toBe(true);
    const names = Object.keys(savedEntries(writeOoxmlPackage(pkg)));
    expect(names).toContain('_RELS/.RELS');
    expect(names).toContain('[CONTENT_TYPES].XML');
  });

  test('relative targets of a renamed folder, and their relationships part', () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pkg = opened(
      zip({
        '[Content_Types].xml': contentTypes(),
        '_rels/.rels': ROOT_RELS,
        'WORD/DOCUMENT.XML': DOCUMENT,
        'WORD/_RELS/DOCUMENT.XML.RELS': rels(rel('rIdImg', `${R}/image`, 'media/image1.png')),
        'Word/Media/Image1.PNG': png,
      })
    );
    const records = pkg.relationships.get('/word/document.xml') ?? [];
    expect(records.map((record) => record.id)).toEqual(['rIdImg']);
    const target = resolveRelationship(records[0]!);
    expect(target.mode === 'Internal' && target.target.ok && target.target.partName).toBe(
      '/word/media/image1.png'
    );
    expect(pkg.partBytes.get('/word/media/image1.png')).toEqual(png);
    expect(resolveContentTypeOf(pkg, '/word/media/image1.png')).toBe('image/png');
    expect(pkg.parts.has('/word/_rels/document.xml.rels')).toBe(true);
    const names = Object.keys(savedEntries(writeOoxmlPackage(pkg))).sort();
    expect(names).toEqual(
      [
        '[Content_Types].xml',
        '_rels/.rels',
        'WORD/DOCUMENT.XML',
        'WORD/_RELS/DOCUMENT.XML.RELS',
        'Word/Media/Image1.PNG',
      ].sort()
    );
  });

  test('a part keeps its stored spelling when one of two references uses it', () => {
    // The first reference has another letter case. It must not rename the part away from the
    // second reference, which names the part exactly.
    const pkg = opened(
      zip({
        '[Content_Types].xml': contentTypes(),
        '_rels/.rels': ROOT_RELS,
        'word/document.xml': DOCUMENT,
        'word/_rels/document.xml.rels': rels(
          rel('rIdA', `${R}/image`, 'Media/Image1.png') +
            rel('rIdB', `${R}/image`, 'media/image1.png')
        ),
        'word/media/image1.png': Uint8Array.from([0x89, 0x50, 0x4e, 0x47]),
      })
    );
    expect(pkg.partBytes.has('/word/media/image1.png')).toBe(true);
    expect(pkg.storedPartNames).toBeUndefined();
  });

  test('two stored names that differ only in case still refuse the package', () => {
    const result = readOoxmlPackage(
      zip({
        '[Content_Types].xml': contentTypes(),
        '_rels/.rels': ROOT_RELS,
        'word/document.xml': DOCUMENT,
        'Word/Document.xml': DOCUMENT,
      })
    );
    expect(result).toMatchObject({ ok: false, reason: 'bad-name' });
  });

  test('a relationships part in a folder of its own is not the package relationships part', () => {
    const result = readOoxmlPackage(
      zip({
        '[Content_Types].xml': contentTypes(),
        'word/_rels/.rels': ROOT_RELS,
        'word/document.xml': DOCUMENT,
      })
    );
    expect(result).toMatchObject({ ok: false, reason: 'no-main-document' });
  });
});

describe('the main part must be a WordprocessingML document', () => {
  function withMain(type: string | null, root = DOCUMENT): Uint8Array {
    const types = `<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>${
      type === null ? '' : `<Override PartName="/word/document.xml" ContentType="${type}"/>`
    }</Types>`;
    return zip({
      '[Content_Types].xml': types,
      '_rels/.rels': ROOT_RELS,
      'word/document.xml': root,
    });
  }

  test('a workbook renamed to .docx is refused', () => {
    const bytes = zip({
      '[Content_Types].xml':
        `<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
      '_rels/.rels': rels(rel('rId1', `${R}/officeDocument`, 'xl/workbook.xml')),
      'xl/workbook.xml':
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
    });
    const result = readOoxmlPackage(bytes);
    expect(result).toMatchObject({ ok: false, reason: 'not-wordprocessingml' });
    if (!result.ok) {
      expect(documentOpenFailure(openDiagnosticCode(result.reason, result.limit))).toEqual({
        code: 'open.missing-main-document',
        reason: 'not-docx',
      });
    }
  });

  test('a main part with no content type is refused', () => {
    expect(readOoxmlPackage(withMain(null))).toMatchObject({
      ok: false,
      reason: 'not-wordprocessingml',
    });
  });

  test('a generic XML main part must have a document root', () => {
    expect(readOoxmlPackage(withMain('application/xml')).ok).toBe(true);
    expect(
      readOoxmlPackage(
        withMain('application/xml', '<workbook xmlns="urn:example:not-wordprocessingml"/>')
      )
    ).toMatchObject({ ok: false, reason: 'not-wordprocessingml' });
  });

  test('another XML main type opens when its root is a WordprocessingML document', () => {
    // A nonstandard type that a producer wrote: the root decides, as for generic XML.
    const nonstandard =
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document+xml';
    expect(readOoxmlPackage(withMain(nonstandard)).ok).toBe(true);
    // A `document` root in another namespace is not one.
    expect(
      readOoxmlPackage(withMain(nonstandard, '<document xmlns="urn:example:other"/>'))
    ).toMatchObject({ ok: false, reason: 'not-wordprocessingml' });
    // A non-XML type never is.
    expect(readOoxmlPackage(withMain('application/octet-stream'))).toMatchObject({
      ok: false,
      reason: 'not-wordprocessingml',
    });
  });

  for (const type of [
    MAIN_TYPE,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml',
    'application/vnd.ms-word.document.macroEnabled.main+xml',
    'application/vnd.ms-word.template.macroEnabledTemplate.main+xml',
    'Application/VND.openxmlformats-officedocument.wordprocessingml.document.main+XML',
  ]) {
    test(`opens a main part of type ${type}`, () => {
      expect(readOoxmlPackage(withMain(type)).ok).toBe(true);
    });
  }
});

describe('repository fixtures declare every mc:Ignorable prefix', () => {
  // ECMA-376 Part 3, 7.2: each prefix an Ignorable attribute lists shall be bound to an in-scope
  // namespace. The reader keeps that rule, so the fixtures declare the namespaces.
  const root = join(import.meta.dir, '..', '..', '..', '..', '..');
  for (const fixture of [
    'e2e/fixtures/textbox-test.docx',
    'examples/vue/public/e2e-fixture.docx',
  ]) {
    test(fixture, () => {
      const pkg = opened(new Uint8Array(readFileSync(join(root, fixture))));
      expect(pkg.parts.get(pkg.mainDocumentPart)?.root.localName).toBe('document');
      expect(pkg.unreadParts).toBeUndefined();
    });
  }

  test('an undeclared Ignorable prefix in the main document still refuses the package', () => {
    const result = readOoxmlPackage(
      zip({
        '[Content_Types].xml': contentTypes(),
        '_rels/.rels': ROOT_RELS,
        'word/document.xml': DOCUMENT.replace(
          '<w:document ',
          '<w:document xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14" '
        ),
      })
    );
    expect(result).toMatchObject({ ok: false, reason: 'undeclared-prefix' });
  });
});
