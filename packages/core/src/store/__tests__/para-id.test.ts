// `w14:paraId` value rules, deterministic minting, and load-time normalization
// (para-id.ts): every paragraph of an opened main part carries a valid, part-unique
// identity; documents that already do are returned by reference, byte-stable.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPart,
  serializeOoxmlPart,
  validateOoxmlPart,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { readOoxmlPackage } from '../package/ooxml-package.ts';
import { TreeDocumentStore } from '../store/tree-store.ts';
import { applyTreeOp } from '../store/tree-ops.ts';
import { removeNode } from '../package/ooxml-edit.ts';
import {
  isValidParaId,
  mintParaId,
  normalizeParagraphIdentity,
  paraIdOf,
  usedParaIds,
  w14RootPrefix,
} from '../package/para-id.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

const FIXTURES = join(import.meta.dir, '../../../../../e2e/fixtures');

function loadDocument(xml: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function mainPartOf(fixture: string): OoxmlPart {
  const bytes = new Uint8Array(readFileSync(join(FIXTURES, fixture)));
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(loaded.reason);
  const main = loaded.package.parts.get(loaded.package.mainDocumentPart);
  if (!main) throw new Error('no main part');
  return main;
}

function wmlParagraphs(part: OoxmlPart): OoxmlElement[] {
  const paragraphs: OoxmlElement[] = [];
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.namespaceUri === W && node.localName === 'p') paragraphs.push(node);
    for (const child of node.children) walk(child);
  };
  walk(part.root);
  return paragraphs;
}

describe('isValidParaId', () => {
  test('accepts 8-hex values in (0, 0x80000000)', () => {
    expect(isValidParaId('00000001')).toBe(true);
    expect(isValidParaId('7FFFFFFF')).toBe(true);
    expect(isValidParaId('4c2a91e0')).toBe(true); // lowercase hex is legal
    expect(isValidParaId('19481808')).toBe(true);
  });

  test('rejects zero, the high-bit range, and malformed tokens', () => {
    expect(isValidParaId('00000000')).toBe(false); // treated as absent
    expect(isValidParaId('80000000')).toBe(false);
    expect(isValidParaId('FFFFFFFF')).toBe(false);
    expect(isValidParaId('1234567')).toBe(false); // 7 chars
    expect(isValidParaId('123456789')).toBe(false); // 9 chars
    expect(isValidParaId('1234567G')).toBe(false);
    expect(isValidParaId('')).toBe(false);
  });
});

describe('mintParaId', () => {
  test('deterministic, uppercase, in range', () => {
    const first = mintParaId('seed', new Set());
    expect(mintParaId('seed', new Set())).toBe(first);
    expect(first).toMatch(/^[0-9A-F]{8}$/);
    expect(isValidParaId(first)).toBe(true);
  });

  test('collision bump is deterministic too', () => {
    const first = mintParaId('seed', new Set());
    const bumped = mintParaId('seed', new Set([first]));
    expect(bumped).not.toBe(first);
    expect(isValidParaId(bumped)).toBe(true);
    expect(mintParaId('seed', new Set([first]))).toBe(bumped);
  });

  test('terminates with a valid id under a saturated used-set', () => {
    // Poison every value the 64 hash attempts could produce, forcing the linear probe.
    const used = new Set<string>();
    for (let attempt = 0; attempt < 64; attempt += 1) {
      used.add(mintParaId('x', used));
    }
    const minted = mintParaId('x', used);
    expect(isValidParaId(minted)).toBe(true);
    expect(used.has(minted)).toBe(false);
  });
});

describe('normalizeParagraphIdentity', () => {
  test('mints in document order across nested stories and preserves the untouched suffix', () => {
    const part = loadDocument(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>` +
        '<w:p><w:r><w:pict><w:txbxContent><w:p/><w:p w14:paraId="00000A12"/></w:txbxContent></w:pict></w:r></w:p>' +
        '<w:p w14:paraId="00000a12"/><w:p w14:paraId="00000001"/>' +
        '</w:body></w:document>'
    );
    const before = wmlParagraphs(part);
    expect(before).toHaveLength(5);
    const used = new Set(['00000A12', '00000001']);
    const take = (index: number) => {
      const id = mintParaId(before[index]!.id, used);
      used.add(id);
      return id;
    };
    const next = normalizeParagraphIdentity(part);
    const after = wmlParagraphs(next);
    expect(after.map(paraIdOf)).toEqual([take(0), take(1), '00000A12', take(3), '00000001']);
    expect(after[2]).toBe(before[2]);
    expect(after[4]).toBe(before[4]);
    expect(normalizeParagraphIdentity(next)).toBe(next);
  });

  test('mints for every paragraph shape: body, table cell, demoted-generic', () => {
    const part = loadDocument(
      `<w:document xmlns:w="${W}"><w:body>` +
        '<w:p><w:r><w:t>plain</w:t></w:r></w:p>' +
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
        // A w:p with a w:val attribute demotes to generic — still a paragraph in the saved file.
        '<w:p w:val="bogus"><w:r><w:t>demoted</w:t></w:r></w:p>' +
        '</w:body></w:document>'
    );
    const normalized = normalizeParagraphIdentity(part);
    expect(normalized).not.toBe(part);
    const paragraphs = wmlParagraphs(normalized);
    expect(paragraphs).toHaveLength(3);
    const ids = paragraphs.map((paragraph) => paraIdOf(paragraph));
    for (const id of ids) expect(isValidParaId(id!)).toBe(true);
    expect(new Set(ids).size).toBe(3);
    // The pair is written together, with textId mirroring paraId.
    const serialized = serializeOoxmlPart(normalized);
    for (const id of ids) expect(serialized).toContain(`w14:paraId="${id}" w14:textId="${id}"`);
    // Root binding added exactly once.
    expect(w14RootPrefix(normalized.root)).toBe('w14');
    expect(serialized.match(/xmlns:w14=/g)).toHaveLength(1);
  });

  test('deterministic across parses and idempotent', () => {
    const xml = `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>a</w:t></w:r></w:p><w:p/></w:body></w:document>`;
    const first = normalizeParagraphIdentity(loadDocument(xml));
    const second = normalizeParagraphIdentity(loadDocument(xml));
    expect(serializeOoxmlPart(first)).toBe(serializeOoxmlPart(second));
    expect(normalizeParagraphIdentity(first)).toBe(first);
  });

  test('a document whose paragraphs all carry valid unique ids returns BY REFERENCE', () => {
    const part = loadDocument(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>` +
        '<w:p w14:paraId="4C000001" w14:textId="4C000001"/>' +
        '<w:p w14:paraId="4C000002" w14:textId="4C000002"/>' +
        '</w:body></w:document>'
    );
    expect(normalizeParagraphIdentity(part)).toBe(part);
  });

  test('real DOCX fixtures with full identity normalize to the same reference', () => {
    for (const fixture of ['example-with-image.docx', 'issue-319-sections.docx']) {
      const main = mainPartOf(fixture);
      expect(normalizeParagraphIdentity(main)).toBe(main);
    }
  });

  test('keeps valid ids verbatim; re-mints duplicates, zero, out-of-range and malformed', () => {
    const part = loadDocument(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>` +
        '<w:p w14:paraId="4c00aa01" w14:textId="4c00aa01"/>' + // valid, lowercase — kept verbatim
        '<w:p w14:paraId="4C00AA01" w14:textId="4C00AA01"/>' + // duplicate (case-insensitive) — re-minted
        '<w:p w14:paraId="00000000" w14:textId="00000000"/>' + // zero = absent
        '<w:p w14:paraId="FFFFFFFF" w14:textId="FFFFFFFF"/>' + // out of range
        '<w:p w14:paraId="nothex!!" w14:textId="nothex!!"/>' + // malformed
        '</w:body></w:document>'
    );
    const normalized = normalizeParagraphIdentity(part);
    const ids = wmlParagraphs(normalized).map((paragraph) => paraIdOf(paragraph)!);
    expect(ids[0]).toBe('4c00aa01');
    for (const id of ids.slice(1)) {
      expect(isValidParaId(id)).toBe(true);
      expect(id.toUpperCase()).not.toBe('4C00AA01');
    }
    expect(new Set(ids.map((id) => id.toUpperCase())).size).toBe(5);
    // The stale textId of a re-minted paragraph is replaced along with its paraId.
    expect(serializeOoxmlPart(normalized)).not.toContain('FFFFFFFF');
  });

  test('a kept paraId without a root binding still gains the root binding', () => {
    // Legal-but-unseen: w14 declared per-paragraph only. Split minting needs the ROOT
    // binding, so normalization adds it even though no paragraph needed a mint.
    const part = loadDocument(
      `<w:document xmlns:w="${W}"><w:body>` +
        `<w:p xmlns:w14="${W14}" w14:paraId="4C000001" w14:textId="4C000001"/>` +
        '</w:body></w:document>'
    );
    const normalized = normalizeParagraphIdentity(part);
    expect(normalized).not.toBe(part);
    expect(w14RootPrefix(normalized.root)).toBe('w14');
    expect(paraIdOf(wmlParagraphs(normalized)[0]!)).toBe('4C000001');
  });

  test('reuses an existing root binding for the URI under another prefix', () => {
    const part = loadDocument(
      `<w:document xmlns:w="${W}" xmlns:wx="${W14}"><w:body><w:p/></w:body></w:document>`
    );
    const normalized = normalizeParagraphIdentity(part);
    expect(w14RootPrefix(normalized.root)).toBe('wx');
    expect(serializeOoxmlPart(normalized)).toContain('wx:paraId=');
  });

  test('an authored root w14 binding shadowed mid-tree falls back to a fresh alias', () => {
    // The root binds w14 correctly, but a hostile subtree rebinds it. Minting under
    // the authored prefix would fail validation for the shadowed paragraph and the
    // fail-open would strip identity from the WHOLE document — instead the pass mints
    // under an alias that is valid at every depth.
    const part = loadDocument(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>` +
        '<w:p/>' +
        '<w:sdt xmlns:w14="urn:evil"><w:sdtContent><w:p/></w:sdtContent></w:sdt>' +
        '</w:body></w:document>'
    );
    const normalized = normalizeParagraphIdentity(part);
    expect(normalized).not.toBe(part);
    const ids = wmlParagraphs(normalized).map((paragraph) => paraIdOf(paragraph)!);
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(isValidParaId(id)).toBe(true);
    expect(validateOoxmlPart(normalized).ok).toBe(true);
    expect(serializeOoxmlPart(normalized)).toContain('w14a:paraId=');
  });

  test('a hostile mid-tree xmlns:w14 pushes minting to a fallback prefix', () => {
    const part = loadDocument(
      `<w:document xmlns:w="${W}"><w:body>` +
        '<w:p><w:r><w:rPr><w:evil xmlns:w14="urn:evil"/></w:rPr></w:r></w:p>' +
        '</w:body></w:document>'
    );
    const normalized = normalizeParagraphIdentity(part);
    expect(normalized).not.toBe(part);
    expect(w14RootPrefix(normalized.root)).toBe('w14a');
    expect(validateOoxmlPart(normalized).ok).toBe(true);
    // Round-trips: serialize → reparse → fingerprint-identical.
    const reopened = loadDocument(serializeOoxmlPart(normalized));
    expect(canonicalOoxmlFingerprint(reopened)).toBe(canonicalOoxmlFingerprint(normalized));
  });

  test('mc:Ignorable gains the prefix token only when the attribute already exists', () => {
    const withIgnorable = normalizeParagraphIdentity(
      loadDocument(
        `<w:document xmlns:w="${W}" xmlns:mc="${MC}" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml" mc:Ignorable="w15"><w:body><w:p/></w:body></w:document>`
      )
    );
    const ignorable = withIgnorable.root.attributes.find(
      (attribute) => attribute.namespaceUri === MC && attribute.localName === 'Ignorable'
    );
    expect(ignorable?.value).toBe('w15 w14');

    const without = normalizeParagraphIdentity(
      loadDocument(`<w:document xmlns:w="${W}"><w:body><w:p/></w:body></w:document>`)
    );
    expect(
      without.root.attributes.some(
        (attribute) => attribute.namespaceUri === MC && attribute.localName === 'Ignorable'
      )
    ).toBe(false);
  });

  test('normalized output validates, serializes and round-trips the fingerprint', () => {
    const part = loadDocument(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>x</w:t></w:r></w:p><w:p/></w:body></w:document>`
    );
    const normalized = normalizeParagraphIdentity(part);
    expect(validateOoxmlPart(normalized).ok).toBe(true);
    const reopened = loadDocument(serializeOoxmlPart(normalized));
    expect(canonicalOoxmlFingerprint(reopened)).toBe(canonicalOoxmlFingerprint(normalized));
    expect(usedParaIds(reopened.root)).toEqual(usedParaIds(normalized.root));
  });
});

describe('usedParaIds', () => {
  test('repeated splits resolve collisions independently on each branch and preserve old ids', () => {
    const root = normalizeParagraphIdentity(
      loadDocument(
        `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>abc</w:t></w:r></w:p></w:body></w:document>`
      )
    );
    const first = wmlParagraphs(root)[0]!;
    const seed = `${paraIdOf(first)}:0`;
    const original = usedParaIds(root.root);
    const split = (part: OoxmlPart) => {
      const next = applyTreeOp(part, { op: 'splitParagraph', paragraphId: first.id, offset: 0 });
      if (!next.ok) throw new Error(next.reason);
      return next.part;
    };
    const fork = split(root);
    const forkIds = usedParaIds(fork.root);
    const expected = new Set(forkIds);
    let part = fork;
    for (let i = 0; i < 10; i++) {
      const id = mintParaId(seed, expected);
      part = split(part);
      expect(paraIdOf(wmlParagraphs(part)[1]!)).toBe(id);
      expected.add(id);
    }
    expect(usedParaIds(part.root)).toEqual(expected);
    expect(forkIds.size).toBe(2);
    expect(original.size).toBe(1);
    expect(paraIdOf(wmlParagraphs(split(fork))[1]!)).toBe(mintParaId(seed, forkIds));
    expect(usedParaIds(split(root).root)).toEqual(forkIds);
  });

  test('after a store split, the memoized set over the new root equals a full walk', () => {
    // `usedParaIds` composes from per-subtree memos, and a split shares the untouched
    // sibling paragraph by reference — so a stale entry would surface exactly here, as a
    // set that misses the id the split just minted against it.
    const part = loadDocument(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>` +
        '<w:p w14:paraId="4C000001" w14:textId="4C000001"><w:r><w:t>alphaomega</w:t></w:r></w:p>' +
        '<w:p w14:paraId="4C000002" w14:textId="4C000002"><w:r><w:t>second</w:t></w:r></w:p>' +
        '</w:body></w:document>'
    );
    const store = new TreeDocumentStore(part);
    // Warm the memo on the pre-split root, so the post-split read cannot pass by
    // recomputing from scratch.
    expect(usedParaIds(store.part.root)).toEqual(new Set(['4C000001', '4C000002']));
    const firstParagraphId = wmlParagraphs(store.part)[0]!.id;
    const result = store.transact((tx) => {
      tx.apply({ op: 'splitParagraph', paragraphId: firstParagraphId, offset: 5 });
    });
    expect(result.ok).toBe(true);

    // The oracle: an unmemoized full walk of the new root.
    const walked = new Set<string>();
    const visit = (node: OoxmlNode): void => {
      if (node.kind === 'textValue') return;
      const value = paraIdOf(node);
      if (value !== null && isValidParaId(value)) walked.add(value.toUpperCase());
      for (const child of node.children) visit(child);
    };
    visit(store.part.root);

    expect(usedParaIds(store.part.root)).toEqual(walked);
    expect(walked.size).toBe(3);
    const minted = [...walked].filter((id) => id !== '4C000001' && id !== '4C000002');
    expect(minted).toHaveLength(1);
    expect(isValidParaId(minted[0]!)).toBe(true);
  });

  test('a text edit keeps the set, and a new or removed block changes only its own ids', () => {
    const id = (index: number) => (index + 0x1000).toString(16).toUpperCase().padStart(8, '0');
    const block = (index: number) =>
      `<w:p w14:paraId="${id(index)}"><w:r><w:t>text</w:t></w:r></w:p>`;
    const cell = `<w:tc><w:p w14:paraId="4C000009"/></w:tc>`;
    const part = loadDocument(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>` +
        Array.from({ length: 600 }, (_, index) => block(index)).join('') +
        `<w:tbl><w:tr>${cell}</w:tr></w:tbl><w:p w14:paraId="4C00000A"/>` +
        '</w:body></w:document>'
    );
    const before = usedParaIds(part.root);
    const apply = (from: OoxmlPart, op: Parameters<typeof applyTreeOp>[1]) => {
      const next = applyTreeOp(from, op);
      if (!next.ok) throw new Error(next.reason);
      return next.part;
    };
    const paragraph = wmlParagraphs(part)[300]!.id;
    const typed = apply(part, { op: 'insertText', paragraphId: paragraph, offset: 2, text: 'x' });
    expect(usedParaIds(typed.root)).toBe(before);

    const split = apply(typed, { op: 'splitParagraph', paragraphId: paragraph, offset: 2 });
    const minted = paraIdOf(wmlParagraphs(split)[301]!)!;
    expect(usedParaIds(split.root)).toEqual(new Set([...before, minted]));

    const table = (split.root.children[0] as OoxmlElement).children[601]!;
    const removed = removeNode(split, table.id);
    if (!removed.ok) throw new Error(removed.reason);
    const left = usedParaIds(removed.part.root);
    expect(left.has('4C000009')).toBe(false);
    expect(left.size).toBe(before.size);
    // The earlier roots keep their own answers.
    expect(usedParaIds(part.root)).toEqual(before);
    expect(before.has(minted)).toBe(false);
  });

  test('an id that two paragraphs share stays when one of them goes', () => {
    const part = loadDocument(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>` +
        '<w:p w14:paraId="4C000001"/><w:p w14:paraId="4C000001"/><w:p w14:paraId="4C000002"/>' +
        '</w:body></w:document>'
    );
    expect(usedParaIds(part.root).size).toBe(2);
    const once = removeNode(part, wmlParagraphs(part)[0]!.id);
    if (!once.ok) throw new Error(once.reason);
    expect(usedParaIds(once.part.root)).toEqual(new Set(['4C000001', '4C000002']));
    const twice = removeNode(once.part, wmlParagraphs(once.part)[0]!.id);
    if (!twice.ok) throw new Error(twice.reason);
    expect(usedParaIds(twice.part.root)).toEqual(new Set(['4C000002']));
  });
});

describe('the ids that normalization leaves for the first split', () => {
  const walk = (part: OoxmlPart): Set<string> => {
    const walked = new Set<string>();
    const visit = (node: OoxmlNode): void => {
      if (node.kind === 'textValue') return;
      const value = paraIdOf(node);
      if (value !== null && isValidParaId(value)) walked.add(value.toUpperCase());
      for (const child of node.children) visit(child);
    };
    visit(part.root);
    return walked;
  };
  const row = (attributes: string, content: string) =>
    `<w:tbl><w:tr ${attributes}><w:tc>${content}</w:tc></w:tr></w:tbl>`;
  const nested =
    '<w:p w14:paraId="4C000020"><w:r><w:pict><w:txbxContent><w:p/><w:p w14:paraId="4C000021"/></w:txbxContent></w:pict></w:r></w:p>';

  // A w:tr (CT_Row, ECMA-376 Part 1 §17.4.78) can carry a w14:paraId too.
  for (const [name, body] of [
    ['complete paragraphs', '<w:p w14:paraId="4c00000a"/><w:p w14:paraId="4C00000B"/>'],
    ['an id on a row', row('w14:paraId="4C000001"', '<w:p w14:paraId="4C000002"/>')],
    ['an id on a row, and minted ids', row('w14:paraId="4C000001"', '<w:p/><w:p/>') + '<w:p/>'],
    [
      'a row that shares the id of a paragraph',
      row('w14:paraId="4C000002"', '<w:p w14:paraId="4C000002"/>'),
    ],
    [
      'duplicate and invalid ids',
      '<w:p w14:paraId="4C000003"/><w:p w14:paraId="4C000003"/><w:p w14:paraId="FFFFFFFF"/>',
    ],
    ['nested paragraphs', nested],
  ] as const) {
    test(name, () => {
      const normalized = normalizeParagraphIdentity(
        loadDocument(
          `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${body}</w:body></w:document>`
        )
      );
      expect([...usedParaIds(normalized.root)].sort()).toEqual([...walk(normalized)].sort());
      const first = wmlParagraphs(normalized)[0]!;
      const split = applyTreeOp(normalized, {
        op: 'splitParagraph',
        paragraphId: first.id,
        offset: 0,
      });
      if (!split.ok) throw new Error(split.reason);
      expect([...usedParaIds(split.part.root)].sort()).toEqual([...walk(split.part)].sort());
    });
  }
});
