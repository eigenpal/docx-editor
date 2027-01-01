import { describe, expect, test } from 'bun:test';
import { bodyBlockWeight } from '../../editor/surface-progressive-open.ts';
import { collectDocumentFonts, collectSymbolFontFamilies } from '../../binding/document-catalog.ts';
import { documentFontSubstitutionPlan } from '../../layout/document-font-substitution.ts';
import { knownFontDeclarations, knownTextLength } from '../package/block-facts.ts';
import {
  budgetedNoteScanMemoStats,
  collectNoteReferences,
  createNoteReferenceScanBudget,
} from '../package/note-references.ts';
import { W14_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';
import { normalizeParagraphIdentity, paraIdOf, usedParaIds } from '../package/para-id.ts';
import {
  BREAK,
  CONTROL,
  DRAWING,
  elementFlags,
  EVERY_FLAG,
  FIELD,
  kindFlags,
  knownNodeFacts,
  knownToOmit,
  MARK_CHANGE,
  NESTED_PARAGRAPH,
  NOTE_REFERENCE,
  PARAGRAPH_FLAG_NODE_LIMIT,
  PARAGRAPH_ID,
  PROPERTIES,
  SYMBOL,
  TAB,
} from '../package/paragraph-content-flags.ts';
import { TreeDocumentStore } from '../store/tree-store.ts';
import { bodyOf, buildPackage } from './clipboard-fragment-fixtures.ts';

const run = (name: string, text: string) =>
  `<w:r><w:rPr><w:rFonts w:ascii="${name}"/></w:rPr><w:t>${text}</w:t></w:r>`;
const cell = (content: string) => `<w:tc><w:p>${content}</w:p></w:tc>`;
const table = (cells: string) =>
  `<w:tbl xmlns:w14="${W14_NAMESPACE_URI}"><w:tr>${cells}</w:tr></w:tbl>`;
const sdt = (content: string) =>
  `<w:sdt><w:sdtPr><w:alias w:val="Field"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;

function partOf(body: string) {
  const pkg = buildPackage(body);
  return pkg.parts.get(pkg.mainDocumentPart)!;
}

/** A body the reader did not build, so nothing is known about it. */
function unread(root: OoxmlElement): OoxmlElement {
  return structuredClone(root);
}

const isElement = (node: OoxmlNode): node is OoxmlElement => node.kind !== 'textValue';

/** Every element under `root`, in document order. */
function under(root: OoxmlNode): OoxmlElement[] {
  return isElement(root)
    ? root.children.filter(isElement).flatMap((child) => [child, ...under(child)])
    : [];
}

const textUnder = (node: OoxmlNode): number =>
  node.kind === 'textValue'
    ? node.value.length
    : node.children.reduce((sum, child) => sum + textUnder(child), 0);

const samples: Record<string, string> = {
  plain: `<w:p>${run('One', 'text')}</w:p>`,
  'table with every kind of cell':
    table(
      cell(`${run('One', 'A😀')}<w:r><w:tab/><w:br/></w:r>`) +
        cell('<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>') +
        `<w:tc>${table(cell('<w:r><w:footnoteReference w:id="7"/></w:r>'))}<w:p/></w:tc>`
    ) + `<w:p>${run('one', 'after')}</w:p>`,
  'nested controls': sdt(sdt(`<w:p>${sdt(run('Two', 'held'))}</w:p>`)) + '<w:p/>',
  'fields and changes':
    '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:rPr><w:ins w:id="1" w:author="A"/></w:rPr>' +
    '<w:pPrChange w:id="2" w:author="A"><w:pPr/></w:pPrChange></w:pPr>' +
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p><w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
  'drawing with a story':
    '<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent>' +
    `<w:p>${run('Three', 'inside')}</w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`,
  'property order that the reader repairs':
    '<w:p><w:pPr><w:jc w:val="center"/><w:pStyle w:val="A"/></w:pPr><w:r><w:t>x</w:t></w:r></w:p>',
  'text that the reader trims': `<w:p>${run('Five', ' spaced ')}</w:p>`,
  'a cell that needs a paragraph': table(`<w:tc><w:tcPr/></w:tc>${cell(run('Four', 'x'))}`),
};

describe('what the reader learns about each block', () => {
  for (const [name, body] of Object.entries(samples)) {
    test(`agrees with a walk: ${name}`, () => {
      const part = partOf(body);
      let checked = 0;
      for (const block of [part.root, ...under(part.root)]) {
        const known = knownNodeFacts(block);
        if (!known) continue;
        checked++;
        let flags = 0;
        for (const node of under(block))
          flags |= elementFlags(node.localName, node.attributes) | kindFlags(node.kind);
        // A w:pPr deeper than a direct child adds a nested paragraph, which the walk below
        // cannot see. Everything else must match exactly.
        const ignored = NESTED_PARAGRAPH | PROPERTIES;
        expect(known.flags & ~ignored).toBe(flags & ~ignored);
        if (flags & NESTED_PARAGRAPH) expect(knownToOmit(block, NESTED_PARAGRAPH)).toBe(false);
        const fonts = new Set(
          under(block)
            .filter((node) => node.localName === 'rFonts')
            .map((node) => node.attributes)
        );
        expect(knownFontDeclarations(block)?.map((font) => font.attributes)).toEqual([...fonts]);
        const length = knownTextLength(block);
        if (length !== undefined) expect(length).toBe(textUnder(block));
      }
      expect(checked).toBeGreaterThan(1);
      expect(knownNodeFacts(part.root)).toBeDefined();
    });
  }

  test('names each kind of content', () => {
    const flagsOf = (name: string) => knownNodeFacts(partOf(samples[name]!).root)!.flags;
    expect(flagsOf('table with every kind of cell')).toBe(
      flagsOf('table with every kind of cell') |
        TAB |
        BREAK |
        SYMBOL |
        NOTE_REFERENCE |
        NESTED_PARAGRAPH
    );
    expect(flagsOf('nested controls') & CONTROL).toBe(CONTROL);
    expect(flagsOf('fields and changes') & (FIELD | MARK_CHANGE | TAB)).toBe(FIELD | MARK_CHANGE);
    expect(flagsOf('drawing with a story') & DRAWING).toBe(DRAWING);
    expect(flagsOf('plain') & (CONTROL | DRAWING | FIELD | SYMBOL | NOTE_REFERENCE | TAB)).toBe(0);
  });

  test('covers what a repair rebuilds', () => {
    for (const body of [
      `<w:p>${run('One', 'late')}<w:pPr><w:rPr><w:rFonts w:ascii="Two"/></w:rPr></w:pPr></w:p>`,
      `<w:p>${run('One', ' a ')}<w:p>${run('Two', 'b')}</w:p></w:p>`,
      `<w:p><w:r><w:t>a<w:tab/>b</w:t></w:r>${run('One', 'c')}</w:p>`,
      `<w:tbl><w:tr><w:p>${run('One', 'loose')}</w:p>${cell(run('Two', 'x'))}</w:tr></w:tbl>`,
    ]) {
      const { root } = partOf(body);
      for (const block of [root, ...under(root)]) {
        const known = knownNodeFacts(block);
        if (!known) continue;
        for (const node of under(block))
          for (const flag of [CONTROL, DRAWING, FIELD, SYMBOL, TAB, BREAK, NOTE_REFERENCE])
            if (elementFlags(node.localName, node.attributes) & flag)
              expect(known.flags & flag).toBe(flag);
        const length = knownTextLength(block);
        if (length !== undefined) expect(length).toBe(textUnder(block));
      }
      expect(collectDocumentFonts([root])).toEqual(collectDocumentFonts([unread(root)]));
    }
  });

  test('leaves a very large repair to the scans', () => {
    const runs = '<w:r/>'.repeat(2000);
    const { root } = partOf(`<w:p><w:hyperlink>${runs}</w:hyperlink><w:p/></w:p>`);
    expect(knownNodeFacts(root)!.flags).toBe(EVERY_FLAG);
    expect(knownFontDeclarations(root)).toBeUndefined();
  });

  test('has no node limit', () => {
    const late = `${'<w:r/>'.repeat(PARAGRAPH_FLAG_NODE_LIMIT + 1)}<w:r><w:tab/></w:r>`;
    const [paragraph] = bodyOf(partOf(`<w:p>${late}</w:p>`)).children;
    expect(knownNodeFacts(paragraph!)!.flags & EVERY_FLAG & ~PARAGRAPH_ID).toBe(TAB);
  });

  test('gives up on more fonts than it lists', () => {
    const many = Array.from({ length: 70 }, (_, index) => run(`Face ${index}`, 'x')).join('');
    const part = partOf(`<w:p>${many}</w:p><w:p>${run('Last', 'x')}</w:p>`);
    const [first, last] = bodyOf(part).children;
    expect(knownFontDeclarations(first!)).toBeUndefined();
    expect(knownFontDeclarations(last!)).toHaveLength(1);
    expect(collectDocumentFonts([part.root])).toEqual(collectDocumentFonts([unread(part.root)]));
    expect(collectDocumentFonts([part.root])).toHaveLength(71);
  });

  test('does not list a declaration with content or inside text', () => {
    for (const odd of [
      '<w:rFonts w:ascii="Odd"><w:x/></w:rFonts>',
      '<w:t><w:rFonts w:ascii="Odd"/></w:t>',
    ]) {
      const part = partOf(`<w:p><w:r>${odd}</w:r></w:p>`);
      expect(knownFontDeclarations(bodyOf(part).children[0]!)).toBeUndefined();
      expect(collectDocumentFonts([part.root])).toEqual(collectDocumentFonts([unread(part.root)]));
    }
  });
});

test('paragraph identity keeps the facts and adds the ids it mints', () => {
  const part = partOf(
    `<w:p w14:paraId="0000000A" xmlns:w14="${W14_NAMESPACE_URI}">${run('One', 'x')}</w:p>` +
      table(cell(run('Two', 'x')))
  );
  const normalized = normalizeParagraphIdentity(part);
  expect(normalized).not.toBe(part);
  const [paragraph, grid] = bodyOf(normalized).children;
  expect(knownNodeFacts(paragraph!)).toBe(knownNodeFacts(bodyOf(part).children[0]!)!);
  expect(knownToOmit(paragraph!, PARAGRAPH_ID)).toBe(true);
  expect(knownToOmit(bodyOf(part).children[1]!, PARAGRAPH_ID)).toBe(true);
  expect(knownToOmit(grid!, PARAGRAPH_ID)).toBe(false);
  expect(knownFontDeclarations(normalized.root)).toHaveLength(2);
  expect(knownTextLength(grid!)).toBe(1);
  const ids = under(normalized.root).filter((node) => node.kind === 'paragraph');
  expect([...usedParaIds(normalized.root)]).toEqual(ids.map((node) => paraIdOf(node)!));
});

test('identity still sees a foreign w14 prefix and a paragraph inside a paragraph', () => {
  const story =
    '<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent>' +
    '<w:p/></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>' +
    '<w:p><w:r xmlns:w14="urn:other"/></w:p>';
  const part = partOf(story);
  const copy = Object.freeze({ ...part, root: unread(part.root) });
  const read = normalizeParagraphIdentity(part);
  expect([...usedParaIds(read.root)]).toHaveLength(3);
  expect(JSON.stringify(read.root)).toBe(JSON.stringify(normalizeParagraphIdentity(copy).root));
});

test('an edit drops the facts above it and keeps the others', () => {
  const part = partOf(
    `<w:p>${run('One', 'x')}</w:p>${table(cell(run('Two', 'x')))}<w:p>${run('One', 'y')}</w:p>`
  );
  const store = new TreeDocumentStore(part);
  const before = bodyOf(store.part);
  const target = under(before.children[1]!).find((node) => node.kind === 'paragraph')!;
  expect(
    store.transact((tx) => {
      tx.apply({ op: 'insertText', paragraphId: target.id, offset: 1, text: 'XY' });
    }).ok
  ).toBe(true);
  const after = bodyOf(store.part);
  expect(knownNodeFacts(store.part.root)).toBeUndefined();
  expect(knownNodeFacts(after)).toBeUndefined();
  expect(knownNodeFacts(after.children[1]!)).toBeUndefined();
  expect(knownTextLength(after.children[1]!)).toBeUndefined();
  expect(after.children[0]).toBe(before.children[0]!);
  expect(knownNodeFacts(after.children[0]!)).toBeDefined();
  expect(bodyBlockWeight(after.children[1]!)).toBe(4);
  expect(collectDocumentFonts([store.part.root])).toEqual(['One', 'Two']);
});

describe('the scans that use the facts', () => {
  test('answer as they do for a part without facts', () => {
    for (const body of Object.values(samples)) {
      const { root } = partOf(body);
      const plain = unread(root);
      expect(collectDocumentFonts([root])).toEqual(collectDocumentFonts([plain]));
      expect(collectSymbolFontFamilies([root])).toEqual(collectSymbolFontFamilies([plain]));
      expect([...usedParaIds(root)]).toEqual([...usedParaIds(plain)]);
      const [first] = root.children;
      const [second] = plain.children;
      expect(bodyBlockWeight(first)).toBe(bodyBlockWeight(second));
    }
  });

  test('font defaults see every declaration', () => {
    const pkg = buildPackage(table(cell(run('Sample Face', 'x') + run('sample face', 'y'))));
    const view = {
      currentPackage: () => pkg,
      stylesRoot: () => null,
      documentThemeFonts: () => ({ major: null, minor: null }),
    };
    expect(documentFontSubstitutionPlan(view, ['Sample Face']).fallbacks.has('sample face')).toBe(
      true
    );
  });

  test('a note scan with a budget charges as if nothing were known', () => {
    const plain = table(cell(run('Sample', 'Body')));
    const reference = '<w:r><w:footnoteReference w:id="7"/></w:r>';
    for (const tail of ['', `<w:p>${reference}</w:p>`]) {
      const part = partOf(plain + tail);
      expect(collectNoteReferences(part).map((hit) => hit.noteId)).toEqual(tail ? [7] : []);
      expect(collectNoteReferences(part)).toBe(collectNoteReferences(part));
      for (const limit of [1, 5, 8, 20]) {
        const warm = createNoteReferenceScanBudget(limit);
        const cold = createNoteReferenceScanBudget(limit);
        expect(collectNoteReferences(part, { budget: warm })).toEqual(
          collectNoteReferences(partOf(plain + tail), { budget: cold })
        );
        expect(warm).toEqual(cold);
      }
    }
  });

  test('ordinary typing keeps the note answer inside and after a table', () => {
    const part = partOf(
      table(cell(run('Body', 'Cell'))) +
        '<w:p><w:r><w:t>After</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>Note</w:t><w:footnoteReference w:id="9"/></w:r></w:p>'
    );
    const store = new TreeDocumentStore(part);
    const body = bodyOf(part);
    const first = collectNoteReferences(store.part);
    expect(first.map((hit) => hit.noteId)).toEqual([9]);
    const insert = (paragraphId: string) =>
      expect(
        store.transact((tx) => {
          tx.apply({ op: 'insertText', paragraphId, offset: 1, text: 'XY' });
        }).ok
      ).toBe(true);
    const inCell = under(body.children[0]!).find((node) => node.kind === 'paragraph')!;
    for (const paragraph of [body.children[1]!, inCell]) {
      insert(paragraph.id);
      const before = budgetedNoteScanMemoStats.budgetFreeRootReuses;
      expect(collectNoteReferences(store.part)).toEqual(first);
      expect(budgetedNoteScanMemoStats.budgetFreeRootReuses).toBe(before + 1);
    }
    insert(body.children[2]!.id);
    expect(collectNoteReferences(store.part)[0]!.atomOffset).toBe(first[0]!.atomOffset + 2);
    const warm = createNoteReferenceScanBudget();
    const cold = createNoteReferenceScanBudget();
    expect(collectNoteReferences(store.part, { budget: warm })).toEqual(
      collectNoteReferences(structuredClone(store.part), { budget: cold })
    );
    expect(warm).toEqual(cold);
  });
});
