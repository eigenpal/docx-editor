// A document can hold a relationship whose internal target part is not in the package: a picture,
// a header, or a comments part that another tool removed. `Relationship/@Target` names a part
// (`CT_Relationship`, ECMA-376 Part 2, 6.5.3.4), so the file is damaged, but the damage is not an
// edit. The document opens, and it must stay editable. An edit that adds such a relationship is
// still refused.

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { withEmbeddedObjectData } from '../package/embedded-object-package.ts';
import { withCustomXmlDataPart } from '../package/custom-xml-part.ts';
import { freePartName } from '../package/chart-edit/package.ts';
import { ORIGIN_IDS } from '../registry/frozen-ids.ts';
import { paragraphTextOf } from '../store/tree-ops.ts';
import { TreePackageStore, type StoryScope } from '../store/tree-package-store.ts';
import {
  readOoxmlPackage,
  relationshipsOf,
  withPart,
  withRelationship,
  writeOoxmlPackage,
  type OoxmlNode,
  type OoxmlPackage,
  type OoxmlPart,
} from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const MAIN = '/word/document.xml';
const HEADER = '/word/header1.xml';
const BODY: StoryScope = { kind: 'body' };
const REMOTE = { origin: ORIGIN_IDS.mutationRemote, actorId: 'bob', operationId: 'bob-1' };

const relationships = (...entries: readonly (readonly [string, string, string])[]) =>
  `<Relationships xmlns="${REL}">` +
  entries
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`)
    .join('') +
  '</Relationships>';
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

/** A document with one missing picture in the body, one in the header, and one missing part. */
function damagedBytes(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="${MAIN}" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="${HEADER}" ContentType="${WML}.header+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(relationships(['rId1', `${R}/officeDocument`, 'word/document.xml'])),
    'word/_rels/document.xml.rels': strToU8(
      relationships(
        ['rId1', `${R}/header`, 'header1.xml'],
        ['rId2', `${R}/image`, 'media/missing.png'],
        ['rId3', `${R}/footnotes`, 'footnotes.xml'],
        ['rId4', `${R}/customXml`, '../customXml/item1.xml']
      )
    ),
    'word/_rels/header1.xml.rels': strToU8(relationships(['rId1', `${R}/image`, 'NULL'])),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${paragraph('Header')}</w:hdr>`),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}"><w:footnote w:id="1">${paragraph('Note')}</w:footnote></w:footnotes>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${paragraph('Hello')}` +
        '<w:p><w:r><w:footnoteReference w:id="1"/></w:r></w:p>' +
        '<w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr></w:body></w:document>'
    ),
  });
}

function read(bytes: Uint8Array): OoxmlPackage {
  const result = readOoxmlPackage(bytes);
  if (!result.ok) throw new Error(result.reason);
  return result.package;
}

function open(bytes = damagedBytes()): TreePackageStore {
  const pkg = read(bytes);
  return new TreePackageStore(pkg, pkg.parts.get(pkg.mainDocumentPart)!);
}

function firstParagraph(part: OoxmlPart): string {
  const visit = (node: OoxmlNode): string | null => {
    if (node.kind === 'paragraph') return node.id;
    if (node.kind === 'textValue') return null;
    for (const child of node.children) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };
  return visit(part.root)!;
}

function type(store: TreePackageStore, scope: StoryScope, text: string) {
  const paragraphId = firstParagraph(store.partFor(scope)!);
  return store.transact(scope, (context) => {
    context.apply({ op: 'insertText', paragraphId, offset: 0, text });
  });
}

const textOf = (store: TreePackageStore, scope: StoryScope) => {
  const part = store.partFor(scope)!;
  return paragraphTextOf(part, firstParagraph(part));
};
const targets = (pkg: OoxmlPackage, owner = MAIN) =>
  relationshipsOf(pkg, owner).map((record) => `${record.id} ${record.rawTarget}`);
const withoutRelationship = (pkg: OoxmlPackage, owner: string, id: string): OoxmlPackage =>
  Object.freeze({
    ...pkg,
    relationships: new Map([
      ...pkg.relationships,
      [owner, relationshipsOf(pkg, owner).filter((record) => record.id !== id)],
    ]),
  });
const addRelationship = (store: TreePackageStore, target: string, relationshipType = 'image') =>
  store.transact(BODY, (context) => {
    context.applyPackage(
      (pkg) => withRelationship(pkg, MAIN, `${R}/${relationshipType}`, target).pkg
    );
  });

describe('a document whose relationships name parts that are not in the package', () => {
  test('stays editable in the body, the header, and the notes, with undo and redo', () => {
    for (const scope of [
      BODY,
      { kind: 'headerFooter', rId: 'rId1' },
      { kind: 'notesPart', noteKind: 'footnote' },
    ] satisfies StoryScope[]) {
      const store = open();
      const before = textOf(store, scope);
      expect(type(store, scope, 'New ')).toMatchObject({ ok: true });
      expect(textOf(store, scope)).toBe(`New ${before}`);
      expect(store.undo()).not.toBeNull();
      expect(textOf(store, scope)).toBe(before);
      expect(store.redo()).not.toBeNull();
      expect(textOf(store, scope)).toBe(`New ${before}`);
      expect(type(store, scope, 'Again ')).toMatchObject({ ok: true });
    }
  });

  test('editing does not remove a relationships part whose owner was missing on open', () => {
    const files = unzipSync(damagedBytes());
    delete files['word/header1.xml'];
    const store = open(zipSync(files));
    const check = () => {
      expect(targets(store.currentPackage(), HEADER)).toEqual(['rId1 NULL']);
      const saved = writeOoxmlPackage(store.currentPackage());
      expect(targets(read(saved), HEADER)).toEqual(['rId1 NULL']);
    };
    check();
    expect(type(store, BODY, 'New ').ok).toBe(true);
    check();
    store.undo();
    check();
    store.redo();
    check();
  });

  test('keeps every relationship through an edit, a save, and a reopen', () => {
    const store = open();
    expect(type(store, BODY, 'New ').ok).toBe(true);
    const saved = writeOoxmlPackage(store.currentPackage());
    const rels = strFromU8(unzipSync(saved)['word/_rels/document.xml.rels']!);
    for (const target of ['media/missing.png', '../customXml/item1.xml']) {
      expect(rels).toContain(`Target="${target}"`);
    }
    const reopened = open(saved);
    expect(targets(reopened.currentPackage())).toEqual(targets(read(damagedBytes())));
    expect(targets(reopened.currentPackage(), HEADER)).toEqual(['rId1 NULL']);
    expect(type(reopened, BODY, 'More ').ok).toBe(true);
    expect(textOf(reopened, BODY)).toBe('More New Hello');
  });

  test('new headers and embedded objects skip missing targets named by another part', () => {
    const files = unzipSync(damagedBytes());
    files['word/HEADER3.XML'] = strToU8(`<w:hdr xmlns:w="${W}"><w:p/></w:hdr>`);
    files['word/_rels/header1.xml.rels'] = strToU8(
      relationships(
        ['rId1', `${R}/header`, 'header2.xml'],
        ['rId2', `${R}/package`, 'embeddings/embeddedPackage1.bin']
      )
    );
    const store = open(zipSync(files));
    const pkg = store.currentPackage();
    expect(
      withEmbeddedObjectData(pkg, MAIN, zipSync({ 'sample.txt': strToU8('one') }), {
        data: null,
        dataKind: 'package',
      })
    ).toMatchObject({ ok: true, partName: '/word/embeddings/embeddedPackage2.bin' });
    expect(
      store.applyLifecycleOp({
        op: 'createHeaderFooter',
        sectionIndex: 0,
        kind: 'header',
        variant: 'first',
      }).ok
    ).toBe(true);
    expect(store.currentPackage().parts.has('/word/header2.xml')).toBe(false);
    expect(store.currentPackage().parts.has('/word/header4.xml')).toBe(true);
    expect(() => writeOoxmlPackage(store.currentPackage())).not.toThrow();
  });

  test('a new custom XML store reserves both missing data and missing properties', () => {
    const files = unzipSync(damagedBytes());
    files['word/_rels/header1.xml.rels'] = strToU8(
      relationships(['rId1', `${R}/customXmlProps`, '../customXml/itemProps2.xml'])
    );
    const pkg = read(zipSync(files));
    const result = withCustomXmlDataPart(pkg, MAIN, 'urn:sample', 'data');
    expect(result.part?.partName).toBe('/customXml/item3.xml');
    const reopened = read(writeOoxmlPackage(result.pkg));
    expect(reopened.parts.has('/customXml/itemProps2.xml')).toBe(false);
  });

  test('a new chart and workbook skip missing parts named by existing relationships', () => {
    const files = unzipSync(damagedBytes());
    files['word/_rels/header1.xml.rels'] = strToU8(
      relationships(
        ['rId1', `${R}/chart`, 'charts/CHART1.xml'],
        ['rId2', `${R}/package`, 'embeddings/Workbook1.xlsx']
      )
    );
    const pkg = read(zipSync(files));
    expect(freePartName(pkg, '/word/charts/chart', '.xml')).toBe('/word/charts/chart2.xml');
    expect(freePartName(pkg, '/word/embeddings/Workbook', '.xlsx')).toBe(
      '/word/embeddings/Workbook2.xlsx'
    );
  });

  test('gives a section its own copy of a header with a missing picture', () => {
    const split =
      '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr></w:pPr></w:p>';
    const files = unzipSync(damagedBytes());
    files['word/document.xml'] = strToU8(
      strFromU8(files['word/document.xml']!)
        .replace('<w:body>', `<w:body>${split}`)
        .replace(
          /<w:sectPr>(<w:headerReference[^>]*>)<\/w:sectPr><\/w:body>/,
          '<w:sectPr/></w:body>'
        )
    );
    // An empty relationship part has no records to reserve its owner.
    files['word/_rels/HEADER2.XML.rels'] = strToU8(relationships());
    const store = open(zipSync(files));
    const unlinked = store.applyLifecycleOp({
      op: 'unlinkFromPrevious',
      sectionIndex: 1,
      kind: 'header',
      variant: 'default',
    });
    expect(unlinked).toMatchObject({ ok: true });
    const pkg = store.currentPackage();
    const copy = [...pkg.parts.keys()].find((name) => /header(?!1)\d+\.xml$/.test(name))!;
    expect(copy).toBe('/word/header3.xml');
    expect(targets(read(writeOoxmlPackage(pkg)), copy)).toEqual(['rId1 NULL']);
  });

  test('refuses a relationship to another missing part and changes nothing', () => {
    const store = open();
    const before = store.currentPackage();
    const result = addRelationship(store, 'media/other.png');
    expect(result).toMatchObject({ ok: false, reason: 'package-invariant' });
    if (!result.ok) {
      // Only the added violation is reported, not the ones the file came with.
      expect(JSON.parse(result.detail!)).toEqual([
        { code: 'dangling-relationship', partName: '/word/media/other.png', ownerPart: MAIN },
      ]);
    }
    expect(store.currentPackage()).toBe(before);
  });

  test('refuses an edit that removes a part a relationship still names', () => {
    const store = open();
    const result = store.transact(BODY, (context) => {
      context.applyPackage((pkg) => {
        const parts = new Map(pkg.parts);
        parts.delete(HEADER);
        const partBytes = new Map(pkg.partBytes);
        partBytes.delete(HEADER);
        return Object.freeze({ ...pkg, parts, partBytes });
      });
    });
    expect(result).toMatchObject({ ok: false, reason: 'package-invariant' });
  });

  test('an image with another spelling still has a reference after the first relationship leaves', () => {
    const files = unzipSync(damagedBytes());
    files['word/media/a.png'] = new Uint8Array([42]);
    files['[Content_Types].xml'] = strToU8(
      strFromU8(files['[Content_Types].xml']!).replace(
        '</Types>',
        '<Default Extension="png" ContentType="image/png"/></Types>'
      )
    );
    files['word/_rels/header1.xml.rels'] = strToU8(
      relationships(['rId1', R + '/image', 'media/a.png'], ['rId2', R + '/image', 'media/a.PNG'])
    );
    const store = open(zipSync(files));
    // A target present under a different spelling is not a missing part.
    // Keep the original refusal while consumers still use exact lookups.
    expect(type(store, BODY, 'Edit ')).toMatchObject({ ok: false, reason: 'package-invariant' });
    const before = store.currentPackage();
    const partBytes = new Map(before.partBytes);
    expect(partBytes.delete('/word/media/a.png')).toBe(true);
    const after = { ...withoutRelationship(before, HEADER, 'rId1'), partBytes };
    expect(
      store.transact(BODY, (context) => {
        context.applyPackage(() => after);
      })
    ).toMatchObject({ ok: false, reason: 'package-invariant' });
    expect(store.publishRemotePackage(after, REMOTE)).toMatchObject({
      ok: false,
      reason: 'package-invariant',
    });
    expect(store.currentPackage()).toBe(before);
  });

  for (const [ns, contentType] of [
    ['urn:other', WML + '.header+xml'],
    [W, 'application/xml'],
  ] as const) {
    test('unrelated hdr elements cannot inherit missing references: ' + ns, () => {
      const files = unzipSync(damagedBytes());
      const add = (i: number) => {
        files['word/other' + i + '.xml'] = strToU8('<x:hdr xmlns:x="' + ns + '"/>');
        files['word/_rels/other' + i + '.xml.rels'] = strToU8(
          relationships(['rId7', R + '/image', 'absent.png'])
        );
        files['[Content_Types].xml'] = strToU8(
          strFromU8(files['[Content_Types].xml']!).replace(
            '</Types>',
            '<Override PartName="/word/other' +
              i +
              '.xml" ContentType="' +
              contentType +
              '"/></Types>'
          )
        );
      };
      add(1);
      const store = open(zipSync(files));
      add(2);
      expect(store.publishRemotePackage(read(zipSync(files)), REMOTE)).toMatchObject({
        ok: false,
        reason: 'package-invariant',
        detail: 'dangling-relationship',
      });
    });
  }

  test('a remote header cannot combine broken references from two different source headers', () => {
    const files = unzipSync(damagedBytes());
    const extra = (i: number, rels: string) => {
      files['word/header' + i + '.xml'] = strToU8(
        '<w:hdr xmlns:w="' + W + '">' + paragraph('Header ' + i) + '</w:hdr>'
      );
      files['word/_rels/header' + i + '.xml.rels'] = strToU8(rels);
      files['[Content_Types].xml'] = strToU8(
        strFromU8(files['[Content_Types].xml']!).replace(
          '</Types>',
          '<Override PartName="/word/header' +
            i +
            '.xml" ContentType="' +
            WML +
            '.header+xml"/></Types>'
        )
      );
    };
    extra(2, relationships(['rId2', R + '/image', 'media/b.png']));
    const store = open(zipSync(files));
    extra(3, relationships(['rId1', R + '/image', 'NULL'], ['rId2', R + '/image', 'media/b.png']));
    expect(store.publishRemotePackage(read(zipSync(files)), REMOTE)).toMatchObject({
      ok: false,
      reason: 'package-invariant',
      detail: 'dangling-relationship',
    });
  });

  test('refuses the relationship again after an edit removed it', () => {
    const store = open();
    const removed = store.transact(BODY, (context) => {
      context.applyPackage((pkg) => withoutRelationship(pkg, MAIN, 'rId2'));
    });
    expect(removed).toMatchObject({ ok: true });
    expect(addRelationship(store, 'media/missing.png')).toMatchObject({
      ok: false,
      reason: 'package-invariant',
    });
    // Undo restores the relationship, and the document stays editable.
    expect(store.undo()).not.toBeNull();
    expect(targets(store.currentPackage())).toContain('rId2 media/missing.png');
    expect(type(store, BODY, 'New ').ok).toBe(true);
  });

  test('refuses the violations that a save cannot write, on a damaged document too', () => {
    const store = open();
    const typed = open();
    for (const name of ['/word/embedded.custom', '/word/HEADER1.xml', '/[Content_Types].xml']) {
      const add = (pkg: OoxmlPackage) =>
        withPart(pkg, { ...pkg.parts.get(HEADER)!, id: name, name });
      const local = store.transact(BODY, (context) => {
        context.applyPackage(add);
      });
      expect(local).toMatchObject({ ok: false, reason: 'package-invariant' });
      const remote = typed.publishRemotePackage(add(typed.currentPackage()), REMOTE);
      expect(remote).toMatchObject({ ok: false, reason: 'package-invariant' });
    }
  });
});

describe('a remote package whose relationships name missing parts', () => {
  const edited = (text = 'New ') => {
    const store = open();
    if (!type(store, BODY, text).ok) throw new Error('refused');
    return store.currentPackage();
  };

  test('installs when this replica already holds the same violations', () => {
    const store = open();
    expect(store.publishRemotePackage(edited(), REMOTE)).toMatchObject({ ok: true });
    expect(textOf(store, BODY)).toBe('New Hello');
    expect(type(store, BODY, 'Local ')).toMatchObject({ ok: true });
  });

  test('is refused when it adds another one', () => {
    const store = open();
    const before = store.currentPackage();
    const { pkg } = withRelationship(before, MAIN, `${R}/image`, 'media/other.png');
    expect(store.publishRemotePackage(pkg, REMOTE)).toMatchObject({
      ok: false,
      reason: 'package-invariant',
      detail: 'dangling-relationship',
    });
    expect(store.currentPackage()).toBe(before);
  });

  test('refuses a new relationship to a known missing target, locally and remotely', () => {
    const store = open();
    const before = store.currentPackage();
    expect(addRelationship(store, 'media/missing.png', 'header')).toMatchObject({
      ok: false,
      reason: 'package-invariant',
    });
    const { pkg } = withRelationship(before, MAIN, `${R}/header`, 'media/missing.png');
    expect(store.publishRemotePackage(pkg, REMOTE)).toMatchObject({
      ok: false,
      reason: 'package-invariant',
      detail: 'dangling-relationship',
    });
    expect(store.currentPackage()).toBe(before);
  });

  test('a repaired relationship cannot lose its target in a remote edit', () => {
    const store = open();
    const damaged = store.currentPackage();
    const repaired = {
      ...damaged,
      partBytes: new Map(damaged.partBytes).set('/word/media/missing.png', new Uint8Array([1])),
    };
    expect(store.publishRemotePackage(repaired, REMOTE)).toMatchObject({ ok: true });
    expect(store.publishRemotePackage(damaged, REMOTE)).toMatchObject({
      ok: false,
      reason: 'package-invariant',
      detail: 'dangling-relationship',
    });
  });
});

test('local undo restores the unresolved relationship of a removed header', () => {
  const store = open();
  expect(
    store.applyLifecycleOp({
      op: 'deleteHeaderFooter',
      sectionIndex: 0,
      kind: 'header',
      variant: 'default',
    }).ok
  ).toBe(true);
  expect(store.currentPackage().parts.has(HEADER)).toBe(false);
  expect(store.undo()).not.toBeNull();
  expect(targets(store.currentPackage(), HEADER)).toEqual(['rId1 NULL']);
});
