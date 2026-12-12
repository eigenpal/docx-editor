// A package that a replica materializes from shared state has the bytes of an unread part and
// no `unreadParts` list. `withRemoteUnreadParts` gives it the list the reader would give: a
// custom XML data part (ECMA-376 Part 1, 15.2.5) that an optional relationship alone targets
// and that cannot be read.
import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage, type OoxmlPackage } from '../ooxml-package.ts';
import { withRemoteUnreadParts } from '../unread-parts-remote.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const BROKEN = '<root><a>Alpha & Omega</a></root>';
const ITEM = '/customXml/item1.xml';

function opened(item: string, type = 'customXml'): OoxmlPackage {
  const loaded = readOoxmlPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Default Extension="png" ContentType="image/png"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${PKG}"><Relationship Id="rIdX" Type="${R}/${type}" Target="../customXml/item1.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body><w:p/><w:sectPr/></w:body></w:document>`
      ),
      'word/media/image1.png': new Uint8Array([1, 2, 3]),
      'customXml/item1.xml': strToU8(item),
    })
  );
  if (!loaded.ok) throw new Error(`${loaded.reason} ${loaded.detail ?? ''}`);
  return loaded.package;
}

/** The package as shared state gives it back: the same content, new byte arrays, no list. */
function materialized(pkg: OoxmlPackage, item?: string): OoxmlPackage {
  const partBytes = new Map<string, Uint8Array>();
  for (const [name, bytes] of pkg.partBytes) {
    if (!pkg.parts.has(name)) partBytes.set(name, bytes.slice());
  }
  const parts = new Map(pkg.parts);
  if (item !== undefined) {
    parts.delete(ITEM);
    partBytes.set(ITEM, strToU8(item));
  }
  const { unreadParts: _unreadParts, ...rest } = pkg;
  return Object.freeze({ ...rest, parts, partBytes });
}

const ENTRY = { partName: ITEM, reason: 'parse-error', role: 'custom-xml' } as const;

describe('the unread parts of a remotely materialized package', () => {
  test('the list of the installed package is carried when the bytes are equal', () => {
    const installed = opened(BROKEN);
    expect(installed.unreadParts).toEqual([ENTRY]);
    const next = materialized(installed);
    expect(next.unreadParts).toBeUndefined();
    const result = withRemoteUnreadParts(next, installed);
    expect(result.unreadParts).toBe(installed.unreadParts!);
    expect(result.partBytes).toBe(next.partBytes);
    expect(result.parts).toBe(next.parts);
  });

  test('an update that changes no byte part keeps the installed list', () => {
    const installed = opened(BROKEN);
    const next = Object.freeze({ ...materialized(installed), partBytes: installed.partBytes });
    const result = withRemoteUnreadParts(next, installed);
    expect(result.unreadParts).toBe(installed.unreadParts!);
  });

  test('a replica that never read the file derives the list from the bytes', () => {
    const installed = opened('<root/>');
    expect(installed.unreadParts).toBeUndefined();
    const next = materialized(opened(BROKEN));
    expect(withRemoteUnreadParts(next, installed).unreadParts).toEqual([ENTRY]);
  });

  test('changed bytes are read again, and a part that now reads is not listed', () => {
    const installed = opened(BROKEN);
    const stillBroken = materialized(installed, '<root>&</root>');
    expect(withRemoteUnreadParts(stillBroken, installed).unreadParts).toEqual([ENTRY]);
    const readable = materialized(installed, '<root/>');
    expect(withRemoteUnreadParts(readable, installed)).toBe(readable);
  });

  test('a part that leaves the package leaves the list', () => {
    const installed = opened(BROKEN);
    const next = materialized(installed);
    const partBytes = new Map(next.partBytes);
    partBytes.delete(ITEM);
    const without = Object.freeze({ ...next, partBytes });
    expect(withRemoteUnreadParts(without, installed)).toBe(without);
  });

  test('a part that a required relationship targets is never listed', () => {
    // The reader refuses this package. A replica must not present the part as optional.
    const source = opened(BROKEN);
    const relationships = new Map(source.relationships);
    const owner = source.mainDocumentPart;
    relationships.set(
      owner,
      relationships.get(owner)!.map((record) => ({ ...record, type: `${R}/styles` }))
    );
    const next = materialized(Object.freeze({ ...source, relationships }));
    const result = withRemoteUnreadParts(next, opened('<root/>'));
    expect(result).toBe(next);
  });

  test('a package with a list, or with no part that is only bytes, is returned as it is', () => {
    const withList = opened(BROKEN);
    expect(withRemoteUnreadParts(withList, opened('<root/>'))).toBe(withList);
    const clean = opened('<root/>');
    const next = Object.freeze({ ...clean });
    expect(withRemoteUnreadParts(next, clean)).toBe(next);
  });
});
