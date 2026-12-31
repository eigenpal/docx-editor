// A document can hold thousands of links, and layout, painting, and export resolve each one:
// `w:hyperlink/@r:id` (CT_Hyperlink, ECMA-376 Part 1, 17.16.22; ST_RelationshipId, 22.8.2.1)
// names a `Relationship` (CT_Relationship, Part 2, 6.5.3.4) of the part that holds the link.
// These tests compare each read with a full scan and count the entries that the reads inspect.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlExternalTarget,
  type OoxmlPackage,
} from '../package/ooxml-package.ts';
import { ensureHyperlinkRelationship, relationshipTargetIn } from '../package/hyperlink-part.ts';
import { HYPERLINK_RELATIONSHIP_TYPE } from '../package/hyperlink.ts';
import {
  externalTargetOf,
  internalRelationshipOf,
  relationshipOf,
} from '../package/relationship-reads.ts';
import {
  createDrawingRelationshipResolver,
  projectDrawingsInPackage,
} from '../package/drawing-projection.ts';
import { createImageResourceCache } from '../package/image-resources.ts';
import { readOoxmlPart } from '../package/ooxml-tree.ts';
import {
  IMAGE_RELATIONSHIP_TYPE,
  type RelationshipRecord,
  type TargetMode,
} from '../package/relationships.ts';

const BODY = '/word/document.xml';
const HEADER = '/word/header1.xml';
const NOTES = '/word/footnotes.xml';

/** The answer from a scan of both lists, with no index. */
function scanned(pkg: OoxmlPackage, owner: string, id: string) {
  for (const entry of pkg.externalTargets)
    if (entry.ownerPart === owner && entry.id === id)
      return { target: entry.rawTarget, external: true, sinkSafe: entry.sinkSafe };
  for (const record of pkg.relationships.get(owner) ?? [])
    if (record.id === id) return { target: record.rawTarget, external: false };
  return null;
}

const external = (
  ownerPart: string,
  id: string,
  rawTarget: string,
  sinkSafe = true
): OoxmlExternalTarget => ({
  ownerPart,
  id,
  type: HYPERLINK_RELATIONSHIP_TYPE,
  rawTarget,
  sinkSafe,
});

const record = (
  ownerPart: string,
  id: string,
  rawTarget: string,
  targetMode: TargetMode = 'Internal'
): RelationshipRecord => ({
  ownerPart,
  id,
  type: HYPERLINK_RELATIONSHIP_TYPE,
  rawTarget,
  targetMode,
  order: 0,
});

function packageWith(
  externalTargets: readonly OoxmlExternalTarget[],
  records: readonly RelationshipRecord[] = []
): OoxmlPackage {
  const relationships = new Map<string, RelationshipRecord[]>();
  for (const entry of records)
    relationships.set(entry.ownerPart, [...(relationships.get(entry.ownerPart) ?? []), entry]);
  return {
    parts: new Map(),
    partBytes: new Map(),
    relationships,
    externalTargets,
    contentTypes: { defaults: new Map(), overrides: new Map() },
    mainDocumentPart: BODY,
  };
}

/** The same entries, with a count of how often a read inspects an entry's id. */
function counted<T extends { readonly id: string }>(entries: readonly T[], work: { ids: number }) {
  return entries.map((entry) =>
    Object.defineProperty({ ...entry }, 'id', {
      enumerable: true,
      get() {
        work.ids += 1;
        return entry.id;
      },
    })
  );
}

describe('relationship reads give the answer of a full scan', () => {
  // The sizes surround the length below which a list is always scanned.
  for (const size of [0, 1, 15, 16, 17, 200]) {
    test(`${size} entries, with repeated ids, three owners, and missing ids`, () => {
      const owners = [BODY, HEADER, NOTES];
      const externals = Array.from({ length: size }, (_, i) =>
        // Ids repeat inside one owner and between owners. The first entry has to win.
        external(owners[i % 3]!, `rId${i % 41}`, i % 5 ? `https://a.test/${i}` : '/x', i % 5 > 0)
      );
      const records = Array.from({ length: size }, (_, i) =>
        record(
          owners[i % 3]!,
          `rId${(i * 7) % 23}`,
          `p${i}.xml`,
          i % 4 === 1 ? 'External' : 'Internal'
        )
      );
      const pkg = packageWith(externals, records);
      const asked = [...Array(70).keys()].flatMap((i) => [`rId${i}`, `missing${i}`]);
      for (let pass = 0; pass < 3; pass++)
        for (const owner of [...owners, '/word/absent.xml'])
          for (const id of [...asked, '', '__proto__', 'constructor']) {
            const own = pkg.relationships.get(owner) ?? [];
            expect(relationshipTargetIn(pkg, owner, id)).toEqual(scanned(pkg, owner, id));
            expect(externalTargetOf(pkg, owner, id)).toBe(
              externals.find((entry) => entry.ownerPart === owner && entry.id === id)
            );
            expect(relationshipOf(pkg, owner, id)).toBe(own.find((entry) => entry.id === id));
            expect(internalRelationshipOf(pkg, owner, id)).toBe(
              own.find((entry) => entry.id === id && entry.targetMode !== 'External')
            );
          }
    });
  }

  test('an unsafe target keeps its text and its verdict', () => {
    const filler = Array.from({ length: 40 }, (_, i) => external(BODY, `f${i}`, 'https://f.test/'));
    const pkg = packageWith([...filler, external(BODY, 'rIdBad', 'javascript:alert(1)', false)]);
    for (let read = 0; read < 3; read++)
      expect(relationshipTargetIn(pkg, BODY, 'rIdBad')).toEqual({
        target: 'javascript:alert(1)',
        external: true,
        sinkSafe: false,
      });
  });
});

describe('relationship reads inspect a bounded number of entries', () => {
  const links = (size: number, work: { ids: number }) =>
    packageWith(
      counted(
        Array.from({ length: size }, (_, i) => external(BODY, `rId${i}`, `https://a.test/${i}`)),
        work
      ),
      counted(
        Array.from({ length: size }, (_, i) =>
          record(BODY, `rId${i}`, `https://a.test/${i}`, 'External')
        ),
        work
      )
    );

  for (const size of [1000, 4000]) {
    test(`${size} links: distinct, repeated, and missing ids`, () => {
      const work = { ids: 0 };
      const pkg = links(size, work);
      for (let i = 0; i < size; i++)
        expect(relationshipTargetIn(pkg, BODY, `rId${i}`)?.target).toBe(`https://a.test/${i}`);
      // One entry for the first scan, then one pass that indexes the list. The pass reads each
      // id at most twice: to look for an earlier entry and to add this one.
      expect(work.ids).toBeLessThanOrEqual(2 * size + 1);

      work.ids = 0;
      for (let i = 0; i < size; i++) relationshipTargetIn(pkg, BODY, `rId${size - 1}`);
      expect(work.ids).toBe(0);

      // A missing id also reads the relationship list of the part: one scan and one pass.
      for (let i = 0; i < size; i++)
        expect(relationshipTargetIn(pkg, BODY, `missing${i}`)).toBeNull();
      expect(work.ids).toBeLessThanOrEqual(3 * size);
    });
  }

  test('one read of a new list stops at its match and indexes nothing', () => {
    const work = { ids: 0 };
    expect(relationshipTargetIn(links(1000, work), BODY, 'rId2')?.target).toBe('https://a.test/2');
    expect(work.ids).toBe(3);
  });

  test('a list of 16 entries is scanned on each read, and a list of 17 is indexed', () => {
    for (const [size, thirdRead] of [
      [16, 16],
      [17, 0],
    ] as const) {
      const work = { ids: 0 };
      const pkg = links(size, work);
      relationshipTargetIn(pkg, BODY, `rId${size - 1}`);
      relationshipTargetIn(pkg, BODY, `rId${size - 1}`);
      work.ids = 0;
      expect(relationshipTargetIn(pkg, BODY, `rId${size - 1}`)?.target).toBe(
        `https://a.test/${size - 1}`
      );
      expect(work.ids).toBe(thirdRead);
    }
  });

  test('many parts and many packages in rotation keep their indexes', () => {
    const OWNERS = 60;
    const RECORDS = 40;
    const work = { ids: 0 };
    const owner = (part: number) => `/word/header${part}.xml`;
    // Each part has its own record list. The readers go from part to part for every id.
    const parts = packageWith(
      [],
      counted(
        Array.from({ length: OWNERS * RECORDS }, (_, i) =>
          record(owner(i % OWNERS), `rId${Math.floor(i / OWNERS)}`, `p${i}.xml`)
        ),
        work
      )
    );
    work.ids = 0;
    for (let id = 0; id < RECORDS; id++)
      for (let part = 0; part < OWNERS; part++) {
        const target = `p${id * OWNERS + part}.xml`;
        expect(internalRelationshipOf(parts, owner(part), `rId${id}`)?.rawTarget).toBe(target);
        expect(relationshipOf(parts, owner(part), `rId${id}`)?.rawTarget).toBe(target);
      }
    // One entry for the first scan of each list, then one pass per list.
    expect(work.ids).toBeLessThanOrEqual(OWNERS * (2 * RECORDS + 1));

    const packages = Array.from({ length: 40 }, () => links(200, work));
    work.ids = 0;
    for (let id = 0; id < 200; id++)
      for (const pkg of packages)
        expect(relationshipTargetIn(pkg, BODY, `rId${id}`)?.target).toBe(`https://a.test/${id}`);
    expect(work.ids).toBeLessThanOrEqual(40 * (2 * 200 + 1));
  });

  // Each kind of list has its own indexes and its own limit. One repeated entry fills a list, so a
  // long list is quick to make. A read answers with the number of ids that it inspected.
  const KINDS = {
    'external targets': (size: number) => {
      const work = { ids: 0 };
      const [filler, end] = counted(
        [external(BODY, 'filler', 'https://a.test/'), external(BODY, 'end', 'https://a.test/end')],
        work
      );
      const pkg = packageWith([...Array<OoxmlExternalTarget>(size - 1).fill(filler!), end!]);
      return () => {
        work.ids = 0;
        expect(externalTargetOf(pkg, BODY, 'end')?.rawTarget).toBe('https://a.test/end');
        return work.ids;
      };
    },
    'relationship records': (size: number) => {
      const work = { ids: 0 };
      const [filler, end] = counted(
        [record(BODY, 'filler', 'filler.xml'), record(BODY, 'end', 'end.xml')],
        work
      );
      const list = [...Array<RelationshipRecord>(size - 1).fill(filler!), end!];
      const pkg = { ...packageWith([]), relationships: new Map([[BODY, list]]) };
      return () => {
        work.ids = 0;
        expect(relationshipOf(pkg, BODY, 'end')?.rawTarget).toBe('end.xml');
        return work.ids;
      };
    },
  };

  for (const [kind, listOf] of Object.entries(KINDS)) {
    /** A list whose index is held: the first read scans it and the second read builds the index. */
    const indexed = (size: number) => {
      const read = listOf(size);
      expect(read()).toBe(size);
      read();
      return read;
    };

    test(`${kind}: a read moves an index to the newer of two generations`, () => {
      const SIZE = 20_000;
      // This list fills a generation alone, so the next read starts a generation.
      indexed(50_000);
      // Two lists fit in a generation. The third list starts the next one.
      const [first, second, third] = [SIZE, SIZE, SIZE, SIZE].map(indexed);
      // The older generation still answers. This read moves its list forward, which starts another
      // generation and drops the first list.
      expect(second!()).toBe(0);
      expect(third!()).toBe(0);
      expect(first!()).toBe(SIZE);
      // Only the move keeps this index: its former generation is gone.
      expect(second!()).toBe(0);
      // Moved indexes count toward the limit, so two more generations drop them.
      indexed(SIZE);
      indexed(50_000);
      expect(third!()).toBe(SIZE);
    });

    test(`${kind}: a generation holds exactly 50,000 entries`, () => {
      indexed(50_000);
      // The first read of a list holds one entry and its index holds one for each entry of the
      // list. These two lists hold 2 * (1 + 24,999) entries, so they fill one generation.
      const [first, second] = [24_999, 24_999].map(indexed);
      // One more entry starts the next generation, and this long list starts the one after it. So
      // both earlier indexes are gone. A smaller limit parts the two lists and keeps the second. A
      // larger limit starts the next generation late and keeps both.
      listOf(17)();
      indexed(50_000);
      expect(second!()).toBe(24_999);
      expect(first!()).toBe(24_999);
    });
  }
});

describe('pictures resolve their relationships within the same bound', () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
  const PNG = Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    ),
    (char) => char.charCodeAt(0)
  );

  /**
   * An inline picture with its own a:hlinkClick (CT_Hyperlink, Part 1, 21.1.2.3.5) on wp:docPr
   * (20.4.2.5) and its own a:blip/@r:embed (CT_Blip, 20.1.8.13).
   */
  const picture = (i: number) =>
    `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="9525" cy="9525"/><wp:docPr id="${i + 1}" name="p${i}"><a:hlinkClick r:id="rLink${i}"/></wp:docPr>` +
    `<a:graphic><a:graphicData uri="${DML}/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="p"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="rImage${i}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9525" cy="9525"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';

  /** `size` pictures in the body and in a header. Both use the same ids for other targets. */
  function pictures(size: number, work: { ids: number }) {
    const indexes = [...Array(size).keys()];
    const names = `xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${DML}/wordprocessingDrawing" xmlns:a="${DML}/main" xmlns:pic="${DML}/picture"`;
    const content = indexes.map(picture).join('');
    const part = (name: string, xml: string, kind: string) => {
      const read = readOoxmlPart(xml, {
        name,
        contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`,
      });
      if (!read.ok) throw new Error(read.reason);
      return read.part;
    };
    const parts = [
      part(BODY, `<w:document ${names}><w:body>${content}</w:body></w:document>`, 'document.main'),
      part(HEADER, `<w:hdr ${names}>${content}</w:hdr>`, 'header'),
    ];
    const links = [BODY, HEADER].flatMap((owner) =>
      indexes.map((i) => external(owner, `rLink${i}`, `https://a.test${owner}/${i}`))
    );
    const records = [BODY, HEADER].flatMap((owner) => [
      ...indexes.map((i) => record(owner, `rLink${i}`, `https://a.test${owner}/${i}`, 'External')),
      ...indexes.map((i) => ({
        ...record(owner, `rImage${i}`, owner === BODY ? `media/b${i}.png` : `media/h${i}.png`),
        type: IMAGE_RELATIONSHIP_TYPE,
      })),
    ]);
    const base = packageWith(counted(links, work), counted(records, work));
    const pkg: OoxmlPackage = {
      ...base,
      parts: new Map(parts.map((entry) => [entry.name, entry])),
      partBytes: new Map(
        indexes.flatMap((i): [string, Uint8Array][] => [
          [`/word/media/b${i}.png`, PNG],
          [`/word/media/h${i}.png`, PNG],
        ])
      ),
      contentTypes: { defaults: new Map([['png', 'image/png']]), overrides: new Map() },
    };
    work.ids = 0;
    return pkg;
  }

  for (const size of [100, 400]) {
    test(`${size} linked pictures in the body and in a header`, async () => {
      const work = { ids: 0 };
      const pkg = pictures(size, work);
      const projections = projectDrawingsInPackage(pkg);
      expect(projections).toHaveLength(2 * size);
      for (const [at, projection] of projections.entries()) {
        const i = at % size;
        const owner = at < size ? BODY : HEADER;
        expect(projection.ownerPartName).toBe(owner);
        expect(projection.hyperlinkHref).toBe(`https://a.test${owner}/${i}`);
        expect(projection.picture?.embeddedRelationshipId).toBe(`rImage${i}`);
      }
      const images = createImageResourceCache(pkg, {
        decodePort: { decode: async () => ({ width: 1, height: 1 }) as never },
      });
      for (const owner of [BODY, HEADER])
        for (let i = 0; i < size; i++) {
          // Projection asks for an embedded picture only when it chooses between alternates.
          expect(createDrawingRelationshipResolver(pkg, owner)(`rImage${i}`)).toEqual({
            target: `media/${owner === BODY ? 'b' : 'h'}${i}.png`,
            external: false,
          });
          const state = await images.resolveEmbedded(owner, `rImage${i}`);
          expect('partName' in state && state.partName).toBe(
            `/word/media/${owner === BODY ? 'b' : 'h'}${i}.png`
          );
        }
      // Each picture has three entries: an external target and two records. A pass reads each
      // id at most twice, and the byte read checks the record it was given two times. The rest
      // is one scan per list.
      const entries = 6 * size;
      expect(work.ids).toBeLessThanOrEqual(3 * entries + 3);
    });
  }

  test('a picture keeps the first target, its type check, and its safety check', () => {
    const filler = Array.from({ length: 40 }, (_, i) => external(BODY, `f${i}`, 'https://f.test/'));
    const image = { type: IMAGE_RELATIONSHIP_TYPE };
    const pkg: OoxmlPackage = {
      ...packageWith(
        [
          ...filler,
          external(BODY, 'rTwice', 'https://first.test/'),
          external(BODY, 'rTwice', 'https://second.test/'),
          external(BODY, 'rUnsafe', 'javascript:alert(1)', false),
          { ...external(BODY, 'rLinkedImage', 'https://image.test/a.png'), ...image },
          external(BODY, 'rBoth', 'https://external.test/'),
        ],
        [
          ...filler.map((entry) => record(BODY, entry.id, entry.rawTarget, 'External')),
          { ...record(BODY, 'rBoth', 'media/a.png'), ...image },
          { ...record(BODY, 'rImage', 'media/a.png'), ...image },
          { ...record(BODY, 'rDangling', 'media/none.png'), ...image },
          record(BODY, 'rWrongType', 'media/a.png'),
          record(BODY, 'rParked', 'https://parked.test/', 'External'),
          record(BODY, 'rParkedUnsafe', '/admin/delete', 'External'),
        ]
      ),
      partBytes: new Map([['/word/media/a.png', PNG]]),
      contentTypes: { defaults: new Map([['png', 'image/png']]), overrides: new Map() },
    };
    const resolve = createDrawingRelationshipResolver(pkg, BODY);
    for (let read = 0; read < 3; read++) {
      const link = (target: string, sinkSafe = true) => ({ target, external: true, sinkSafe });
      expect(resolve('rTwice')).toEqual(link('https://first.test/'));
      expect(resolve('rUnsafe')).toEqual(link('javascript:alert(1)', false));
      expect(resolve('rLinkedImage')).toBeNull();
      expect(resolve('rBoth')).toEqual(link('https://external.test/'));
      expect(resolve('rImage')).toEqual({ target: 'media/a.png', external: false });
      expect(resolve('rDangling')).toBeNull();
      expect(resolve('rWrongType')).toBeNull();
      expect(resolve('rParked')).toEqual(link('https://parked.test/'));
      expect(resolve('rParkedUnsafe')).toEqual(link('/admin/delete', false));
      expect(resolve('missing')).toBeNull();
      expect(createDrawingRelationshipResolver(pkg, HEADER)('rTwice')).toBeNull();
    }
  });
});

describe('relationship reads follow the package they are given', () => {
  const LINKS = 40;
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
  const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

  /** The body, a header, and the footnotes use the same ids for different targets. */
  function threeStories(): OoxmlPackage {
    const targets = (story: string) =>
      Array.from(
        { length: LINKS },
        (_, i) =>
          `<Relationship Id="rId${i}" Type="${R}/hyperlink" Target="https://${story}.test/${i}" TargetMode="External"/>`
      ).join('');
    const rels = (content: string) =>
      strToU8(`<Relationships xmlns="${PACKAGE}/relationships">${content}</Relationships>`);
    const part = (name: string, kind: string) =>
      `<Override PartName="/word/${name}.xml" ContentType="${WML}.${kind}+xml"/>`;
    const names = `xmlns:w="${W}" xmlns:r="${R}"`;
    const read = readOoxmlPackage(
      zipSync({
        '[Content_Types].xml': strToU8(
          `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
            `${part('document', 'document.main')}${part('header1', 'header')}${part('footnotes', 'footnotes')}</Types>`
        ),
        '_rels/.rels': rels(
          `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/>`
        ),
        'word/_rels/document.xml.rels': rels(
          `<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>` +
            `<Relationship Id="rIdN" Type="${R}/footnotes" Target="footnotes.xml"/>${targets('body')}`
        ),
        'word/_rels/header1.xml.rels': rels(targets('header')),
        'word/_rels/footnotes.xml.rels': rels(targets('notes')),
        'word/document.xml': strToU8(
          `<w:document ${names}><w:body><w:p><w:hyperlink r:id="rId3"><w:r><w:t>link</w:t></w:r></w:hyperlink></w:p></w:body></w:document>`
        ),
        'word/header1.xml': strToU8(`<w:hdr ${names}><w:p/></w:hdr>`),
        'word/footnotes.xml': strToU8(`<w:footnotes ${names}/>`),
      })
    );
    if (!read.ok) throw new Error(read.reason);
    return read.package;
  }

  const answers = (pkg: OoxmlPackage) =>
    [BODY, HEADER, NOTES].flatMap((owner) =>
      [...Array(LINKS + 3).keys()].map(
        (i) => relationshipTargetIn(pkg, owner, `rId${i}`)?.target ?? null
      )
    );

  test('the same id in the body, a header, and the notes, after a save and reopen', () => {
    const pkg = threeStories();
    const expected = ['body', 'header', 'notes'].flatMap((story) =>
      [...Array(LINKS + 3).keys()].map((i) => (i < LINKS ? `https://${story}.test/${i}` : null))
    );
    expect(answers(pkg)).toEqual(expected);
    // An internal relationship answers after the external targets, with its own mode.
    expect(relationshipTargetIn(pkg, BODY, 'rIdH')).toEqual({
      target: 'header1.xml',
      external: false,
    });
    const reopened = readOoxmlPackage(writeOoxmlPackage(pkg));
    if (!reopened.ok) throw new Error(reopened.reason);
    expect(answers(reopened.package)).toEqual(expected);
  });

  test('an added or removed link changes only the edited package', () => {
    const before = threeStories();
    const original = answers(before);
    const added = ensureHyperlinkRelationship(before, 'https://new.test/', HEADER)!;
    const id = added.relationshipId;
    for (let read = 0; read < 3; read++) {
      expect(relationshipTargetIn(before, HEADER, id)).toBeNull();
      expect(relationshipTargetIn(added.pkg, HEADER, id)?.target).toBe('https://new.test/');
      expect(relationshipTargetIn(added.pkg, BODY, id)).toBeNull();
    }
    const removed: OoxmlPackage = Object.freeze({
      ...added.pkg,
      externalTargets: added.pkg.externalTargets.filter(
        (entry) => entry.ownerPart !== NOTES || entry.id !== 'rId3'
      ),
    });
    for (let read = 0; read < 3; read++) {
      expect(externalTargetOf(removed, NOTES, 'rId3')).toBeUndefined();
      expect(relationshipTargetIn(removed, BODY, 'rId3')?.target).toBe('https://body.test/3');
      expect(relationshipTargetIn(added.pkg, NOTES, 'rId3')?.target).toBe('https://notes.test/3');
    }
    expect(answers(before)).toEqual(original);
  });
});
