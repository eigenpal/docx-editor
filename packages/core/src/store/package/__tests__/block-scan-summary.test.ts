// A save asks four questions of every paragraph and table row: rowless tables, shapes to repair,
// revision ids and text boxes. One walk answers them per block identity. A cell can hold most of
// a document (CT_Row, CT_Tc and CT_Tbl, ECMA-376 Part 1, 17.4.78, 17.4.65 and 17.4.37), and an
// edit in it makes a new outer row. These tests hold the walk to two rules there: its answer is
// that of one full walk, and it reuses the answers of nested blocks that the edit left in place.
// Before that, each new walk can read 1024 nodes and each `mc:Fallback` that it meets.
import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { TreePackageStore } from '../../store/tree-package-store.ts';
import type { TreeDocOp } from '../../store/tree-ops.ts';
import {
  PAIRED_RANGE_FAMILIES,
  blockScanSummary,
  visitRevisions,
  type BlockScanSummary,
} from '../block-scan-summary.ts';
import {
  readOoxmlPackage,
  singlePartPackage,
  writeOoxmlPackage,
  writeOoxmlPackageSteps,
  type OoxmlPackage,
} from '../ooxml-package.ts';
import { readOoxmlPart, type OoxmlElement, type OoxmlNode, type OoxmlPart } from '../ooxml-tree.ts';
import { serializeOoxmlPartSteps } from '../ooxml-serialize-steps.ts';
import { uniqueRevisionIdsExportPackage } from '../revision-id-export.ts';
import { withoutRowlessTables } from '../rowless-table-export.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const NS =
  `xmlns:w="${W}" xmlns:mc="${MC}" xmlns:v="urn:schemas-microsoft-com:vml" ` +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"';

const repeat = (count: number, item: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => item(index)).join('');
const run = (text: string): string => `<w:r><w:t>${text}</w:t></w:r>`;
const p = (content: string): string => `<w:p>${content}</w:p>`;
const row = (content: string, properties = ''): string =>
  `<w:tr>${properties}<w:tc><w:tcPr/>${content}</w:tc></w:tr>`;
const table = (rows: string): string =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
const by = 'w:author="A" w:date="2026-01-01T00:00:00Z"';
const ins = (id: number | string, content = run('new')): string =>
  `<w:ins w:id="${id}" ${by}>${content}</w:ins>`;
const move = (id: number): string =>
  `<w:moveFromRangeStart w:id="${id}" w:name="m${id}" ${by}/>${run('moved')}<w:moveFromRangeEnd w:id="${id}"/>`;
/** A text box in both copies. The story in the fallback is no story of its own. */
const box = (story: string, copy = story): string =>
  '<w:r><mc:AlternateContent><mc:Choice Requires="wps"><wps:wsp>' +
  '<wps:spPr><a:ln w="9525"/></wps:spPr>' +
  `<wps:txbx><w:txbxContent>${story}</w:txbxContent></wps:txbx></wps:wsp></mc:Choice>` +
  `<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>${copy}</w:txbxContent></v:textbox>` +
  '</v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>';
const legacyBox = (story: string): string =>
  `<w:r><w:pict><v:shape><v:textbox><w:txbxContent>${story}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;

let reads = 0;
/** The elements read, while a test collects them. */
let visits: OoxmlNode[] | null = null;
/** `node` with a counter on each read of an element's children. Ids stay as they are. */
function counted<T extends OoxmlNode>(node: T, children?: readonly OoxmlNode[]): T {
  if (node.kind === 'textValue') return node;
  const { children: own, ...rest } = node as OoxmlElement;
  const kids = children ?? own.map((child) => counted(child));
  const result = Object.defineProperty(rest, 'children', {
    enumerable: true,
    configurable: true,
    get() {
      reads += 1;
      visits?.push(result);
      return kids;
    },
  }) as unknown as T;
  return result;
}

function part(body: string): OoxmlPart {
  const read = readOoxmlPart(
    `<w:document ${NS}><w:body>${body}${p(run('after'))}<w:sectPr/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return { ...read.part, root: counted(read.part.root) };
}

function elements(root: OoxmlNode, match: (node: OoxmlElement) => boolean): OoxmlElement[] {
  const found: OoxmlElement[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (match(node)) found.push(node);
    node.children.forEach(visit);
  };
  visit(root);
  return found;
}
const textOf = (node: OoxmlNode): string =>
  node.kind === 'textValue' ? node.value : node.children.map(textOf).join('');
const blocksOf = (root: OoxmlNode) =>
  elements(root, (node) => node.kind === 'paragraph' || node.kind === 'tableRow');

/** `source` with the text of its `index`th `w:t` replaced, ids kept, all other nodes shared. */
function edited(source: OoxmlPart, index: number, value: string): OoxmlPart {
  let seen = 0;
  const visit = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue' || seen > index) return node;
    if (node.kind === 'text') {
      if (seen++ !== index) return node;
      return counted(node, [{ ...(node.children[0] as { id: string }), kind: 'textValue', value }]);
    }
    const children = node.children.map(visit);
    return children.some((child, at) => child !== node.children[at])
      ? counted(node, children)
      : node;
  };
  return { ...source, root: visit(source.root) as OoxmlElement };
}

interface Answer extends Omit<BlockScanSummary, 'revisionElements' | 'revisionValues'> {
  readonly revisions: readonly (readonly [OoxmlElement, string | undefined])[] | null;
}

function answerOf(summary: BlockScanSummary): Answer {
  const { revisionElements, revisionValues, ...rest } = summary;
  expect(revisionValues === null).toBe(revisionElements === null);
  const revisions: [OoxmlElement, string | undefined][] = [];
  visitRevisions(summary, (element, value) => revisions.push([element, value]));
  return { ...rest, revisions: revisionElements && revisions };
}

const RANGES = new Set(
  PAIRED_RANGE_FAMILIES.flatMap((name) => [`${name}RangeStart`, `${name}RangeEnd`])
);
/** The answer by definition: a plain recursion that knows of no other block and no cache. */
function fullWalk(block: OoxmlElement): Answer {
  let size = 0;
  let plain = 0;
  let special = false;
  let alternateContent = false;
  let textBoxes = 0;
  let fallback = false;
  const revisions: [OoxmlElement, string | undefined][] = [];
  let hidden = 0;
  const visit = (node: OoxmlNode, inFallback: boolean): void => {
    size += 1;
    if (node.kind === 'textValue') return;
    plain += 1;
    const wml = node.namespaceUri === W;
    if (['tbl', 'spPr', 'ln'].includes(node.localName)) special = true;
    if (node.namespaceUri === MC && node.localName === 'AlternateContent') alternateContent = true;
    if (
      wml &&
      ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange', ...RANGES].includes(node.localName)
    ) {
      const id = node.attributes.find((item) => item.localName === 'id' && item.namespaceUri === W);
      if (inFallback) hidden += 1;
      else revisions.push([node, id?.value]);
    }
    if (wml && node.localName === 'txbxContent' && !inFallback) textBoxes += 1;
    const inner = inFallback || (node.namespaceUri === MC && node.localName === 'Fallback');
    if (inner) fallback = true;
    for (const child of node.children) visit(child, inner);
  };
  visit(block, false);
  return {
    size,
    plainElements: special || alternateContent || fallback ? null : plain,
    alternateContent,
    revisionIds: revisions.length + hidden > 0,
    textBoxes,
    singleOnly: revisions.every(([element]) => !RANGES.has(element.localName)),
    revisions: textBoxes > 0 || fallback ? null : revisions,
  };
}

/** Every block answers as a full walk does, whichever block is asked first. */
function expectFullWalks(root: OoxmlNode): void {
  for (const block of blocksOf(root)) {
    const answer = answerOf(blockScanSummary(block));
    const full = fullWalk(block);
    expect(answer.revisions?.map(([element]) => element.id)).toEqual(
      full.revisions?.map(([element]) => element.id)
    );
    // By identity too: a revision of an earlier tree has the same id.
    expect(answer.revisions?.every(([item], at) => item === full.revisions![at]![0])).toBe(
      full.revisions ? true : undefined
    );
    expect({ ...answer, revisions: null }).toEqual({ ...full, revisions: null });
    expect(answer.revisions?.map(([, value]) => value)).toEqual(
      full.revisions?.map(([, value]) => value)
    );
  }
}

const COUNT = 600;
const special = (index: number): string =>
  [
    p(run(`${index}`)),
    p(ins(index) + run('x') + ins(`0${index}`)),
    p(move(index)),
    p(box(p(run('in') + ins(index)))),
    p(box(p(run('in')), p(ins(index) + box(p(run('deep')))))),
    p(legacyBox(p(ins(index)) + table(row(p(run('t')))))),
    p('<w:ins w:author="A"><w:r/></w:ins>'),
  ][index % 7]!;
const SHAPES: Readonly<Record<string, string>> = {
  'a nested table': table(row(table(repeat(COUNT, (at) => row(p(run(`${at}`))))) + p(''))),
  'paragraphs in a cell': table(row(repeat(COUNT, (at) => p(run(`${at}`))) + p(''))),
  'paragraphs in a content control in a cell': table(
    row(
      `<w:sdt><w:sdtPr/><w:sdtContent>${repeat(COUNT, (at) => p(run(`${at}`)))}</w:sdtContent></w:sdt>${p('')}`
    )
  ),
};
const MIXED: Readonly<Record<string, string>> = {
  'mixed content in a cell': table(row(repeat(COUNT, special))),
  'mixed content in nested rows': table(
    row(table(repeat(COUNT, (at) => row(special(at), `<w:trPr>${ins(at, '')}</w:trPr>`))) + p(''))
  ),
  'revisions in a cell': table(row(repeat(COUNT, (at) => p(at % 3 ? ins(at) : move(at))))),
  'a long text box story': p(box(repeat(COUNT, (at) => p(at % 2 ? ins(at) : run(`${at}`))))),
  'ordinary rows': table(repeat(20, (at) => row(special(at) + special(at + 1)))),
};

/** The first read, with the questions in the order a save asks them. */
function asked(source: OoxmlPart): number {
  const pkg = singlePartPackage(source);
  reads = 0;
  expect(withoutRowlessTables(pkg)).toBe(pkg);
  return reads;
}

describe('the scan summary of a block', () => {
  for (const [name, xml] of Object.entries({ ...SHAPES, ...MIXED })) {
    test(`${name}: equals a full walk, before and after edits`, () => {
      let current = part(xml);
      asked(current);
      expectFullWalks(current.root);
      const texts = elements(current.root, (node) => node.kind === 'text').length;
      const first = current;
      for (const index of [3, texts >> 1, texts - 3]) {
        const before = blocksOf(current.root);
        current = edited(current, index, 'changed');
        const after = blocksOf(current.root);
        expect(after.map((block) => block.id)).toEqual(before.map((block) => block.id));
        expect(after.some((block, at) => block !== before[at])).toBe(true);
        asked(current);
        expectFullWalks(current.root);
      }
      expectFullWalks(first.root);
    });
  }

  for (const [name, xml] of Object.entries(SHAPES)) {
    test(`${name}: a save reads each element about once, and after an edit only a bounded part`, () => {
      const source = part(xml);
      const total = elements(source.root, () => true).length;
      const cold = asked(source);
      expect(cold).toBeGreaterThanOrEqual(total);
      // Without reuse the rows of a nested table are read twice.
      expect(cold).toBeLessThan(total * 1.1);
      expect(asked(source)).toBe(0);
      // One walk reads 1024 nodes before it uses the summaries of nested paragraphs. In a
      // nested table it uses those of the rows at once.
      let current = source;
      for (const index of [10, 300, 590]) {
        current = edited(current, index, 'changed');
        const work = asked(current);
        expect(work).toBeGreaterThan(0);
        expect(work).toBeLessThan(name === 'a nested table' ? 40 : 1024);
        expect(asked(current)).toBe(0);
      }
      // Undo returns to nodes that already have their answers.
      expect(asked(source)).toBe(0);
    });
  }

  test('deep tables are read once per element, and hold no copied revision lists', () => {
    const depth = 30;
    const nest = (level: number): string =>
      row((level ? table(nest(level - 1)) : '') + p(ins(level)) + p(ins(1000 + level)));
    const source = part(table(nest(depth)));
    const total = elements(source.root, () => true).length;
    // The table pass itself looks again at each table and cell, about half of the elements.
    expect(asked(source)).toBeLessThan(total * 1.7);
    expectFullWalks(source.root);
    const lists = blocksOf(source.root).map(
      (block) => blockScanSummary(block).revisionElements!.length
    );
    // Two paragraphs with a revision each, and the nested row as one entry.
    expect(Math.max(...lists)).toBeLessThanOrEqual(3);
  });

  test('small plain blocks of one size share a frozen summary that holds no node', () => {
    const plain = part(p(run('a')) + p(run('b')) + p(run('c') + run('d')));
    const [first, second, longer] = blocksOf(plain.root).map(blockScanSummary);
    expect(second).toBe(first!);
    expect(longer).not.toBe(first!);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first!.revisionElements)).toBe(true);
    // Numbers, flags and one empty list: nothing that belongs to a document.
    expect(first!.revisionElements).toHaveLength(0);
    expect(Object.values(first!).filter((value) => typeof value === 'object')).toEqual([[], []]);

    // Blocks that look the same but hold a node, a story or a shape keep their own.
    for (const xml of [p(ins(7)), p(box(p(run('a')))), p(legacyBox(p(run('a'))))]) {
      const [body] = elements(part(xml + xml).root, (node) => node.localName === 'body');
      const [one, two] = (body!.children.slice(0, 2) as OoxmlElement[]).map(blockScanSummary);
      expect(two).not.toBe(one!);
      expect(two!.size).toBe(one!.size);
      // A revision in the list is the block's own, not the equal one of the other block.
      for (const revision of two!.revisionElements ?? [])
        expect(elements(body!.children[1]!, (node) => node === revision)).toHaveLength(1);
    }
    // The bound: a paragraph of 64 nodes or more keeps its own summary too.
    const long = p(repeat(21, () => run('a')));
    const [one, two] = blocksOf(part(long + long).root).map(blockScanSummary);
    expect(one!.size).toBe(64);
    expect(two).not.toBe(one!);
    expect(two).toEqual(one!);
  });

  test('a paragraph in an ordinary cell keeps no summary of its own', () => {
    const source = part(table(repeat(5, () => row(repeat(20, (at) => p(run(`${at}`)))))));
    asked(source);
    const paragraph = elements(source.root, (node) => node.kind === 'paragraph')[30]!;
    reads = 0;
    blockScanSummary(paragraph);
    expect(reads).toBeGreaterThan(0);
  });
});

/**
 * What the scan of the outer row reads after an edit. `kept` counts the elements in blocks that
 * the edit left in place, and `again` those of them that the scan reads.
 */
function scanAfterEdit(before: OoxmlPart, after: OoxmlPart) {
  const old = new Set(blocksOf(before.root));
  const blocks = blocksOf(after.root);
  const kept = new Set<OoxmlNode>(
    blocks.filter((block) => old.has(block)).flatMap((block) => elements(block, () => true))
  );
  const read: OoxmlNode[] = [];
  visits = read;
  try {
    blockScanSummary(blocks[0]!);
  } finally {
    visits = null;
  }
  // No element is read twice.
  expect(new Set(read).size).toBe(read.length);
  return {
    reads: read.length,
    kept: kept.size,
    again: read.filter((node) => kept.has(node)).length,
  };
}

describe('the scan after an edit', () => {
  test('31 levels: reads nothing in a branch or a paragraph that the edit left in place', () => {
    const nest = (level: number): string =>
      row((level ? table(nest(level - 1)) : '') + p(ins(level)) + p(ins(1000 + level)));
    const source = part(table(nest(30)));
    const total = elements(source.root, () => true).length;
    asked(source);
    // In the middle row. The 15 rows inside it, and the paragraphs of the 15 around it, stay.
    const next = edited(source, 31, 'changed');
    const scan = scanAfterEdit(source, next);
    expect(scan.kept).toBeGreaterThan(total / 2);
    expect(scan.again).toBe(0);
    // With the table pass, which looks at each rebuilt table and cell itself.
    expect(scan.reads + asked(next)).toBeLessThan(total / 2);
    expectFullWalks(next.root);
  });

  test('paragraphs before a nested table: each rebuilt row reads up to 1024 nodes', () => {
    const levels = 4;
    const nest = (level: number): string =>
      row(
        repeat(COUNT, (at) => p(run(`${at}`))) + (level > 1 ? table(nest(level - 1)) : '') + p('')
      );
    const source = part(table(nest(levels)));
    asked(source);
    const next = edited(source, levels * COUNT - 5, 'changed');
    const scan = scanAfterEdit(source, next);
    expect(scan.kept).toBeGreaterThan(levels * 1024);
    expect(scan.again).toBeLessThan(levels * 1024);
    expectFullWalks(next.root);
  });

  test('a large fallback: adds its own size, and no paragraph after it', () => {
    const copy = repeat(2000, (at) => p(run(`${at}`)));
    const source = part(
      table(row(p(box(p(run('in')), copy)) + repeat(COUNT, (at) => p(run(`${at}`)))))
    );
    asked(source);
    const next = edited(source, 2000 + COUNT - 5, 'changed');
    const [fallback] = elements(next.root, (node) => node.localName === 'Fallback');
    const scan = scanAfterEdit(source, next);
    expect(scan.again).toBeLessThan(elements(fallback!, () => true).length + 32);
    expectFullWalks(next.root);
  });
});

function docx(body: string): Uint8Array {
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/><Default Extension="bin" ContentType="application/octet-stream"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document ${NS}><w:body>${body}${p(run('after'))}<w:sectPr/></w:body></w:document>`
    ),
    'custom/data.bin': Uint8Array.from({ length: 300 }, (_, at) => at % 256),
  });
}

/** `pkg` with a copy of every tree, so no node has an answer from an earlier save. */
function cold(pkg: OoxmlPackage): OoxmlPackage {
  const parts = new Map(
    [...pkg.parts].map(([name, value]) => [
      name,
      { ...value, root: JSON.parse(JSON.stringify(value.root)) as OoxmlElement },
    ])
  );
  return { ...pkg, parts };
}

describe('a save after an edit inside a large cell', () => {
  // Ids that repeat, so the save gives new ones, in document order.
  const body = table(
    row(
      table(repeat(COUNT, (at) => row(p(run(`${at}`)) + (at % 5 ? '' : special(at % 35))))) + p('')
    )
  );

  function open(): { store: TreePackageStore; type(index: number, text: string): void } {
    const read = readOoxmlPackage(docx(body));
    if (!read.ok) throw new Error(read.reason);
    const main = read.package.parts.get(read.package.mainDocumentPart)!;
    const store = new TreePackageStore(read.package, main);
    return {
      store,
      type(index, text) {
        const target = elements(
          store.bodyStore().part.root,
          (node) => node.kind === 'paragraph' && textOf(node) === `${index}`
        )[0]!;
        const op: TreeDocOp = { op: 'insertText', paragraphId: target.id, offset: 0, text };
        const result = store.transact({ kind: 'body' }, (ctx) => void ctx.apply(op));
        if (!result.ok) throw new Error(result.reason);
      },
    };
  }

  function expectColdBytes(store: TreePackageStore, text?: string): Uint8Array {
    const pkg = store.currentPackage();
    const steps = writeOoxmlPackageSteps(pkg);
    let next = steps.next();
    while (!next.done) next = steps.next();
    expect(next.value).toEqual(writeOoxmlPackage(cold(pkg)));
    expect(writeOoxmlPackage(pkg)).toEqual(next.value);
    const files = unzipSync(next.value);
    expect(files['custom/data.bin']).toEqual(unzipSync(docx(body))['custom/data.bin']!);
    if (text) expect(strFromU8(files['word/document.xml']!)).toContain(text);
    return next.value;
  }

  test('writes what a cold save writes, through Undo, Redo and a new edit', () => {
    const { store, type } = open();
    const opened = expectColdBytes(store);
    type(20, 'one');
    const one = expectColdBytes(store, 'one');
    type(400, 'two');
    const two = expectColdBytes(store, 'two');
    store.undo();
    expect(expectColdBytes(store)).toEqual(one);
    store.undo();
    expect(expectColdBytes(store)).toEqual(opened);
    store.redo();
    store.redo();
    expect(expectColdBytes(store)).toEqual(two);
    store.undo();
    type(401, 'three');
    expectColdBytes(store, 'three');
    const saved = readOoxmlPackage(writeOoxmlPackage(store.currentPackage()));
    expect(saved.ok).toBe(true);
  });

  test('a save that stops early leaves later saves correct', () => {
    for (const stop of [0, 1, 2, 5]) {
      const { store, type } = open();
      type(20, 'one');
      const steps = writeOoxmlPackageSteps(store.currentPackage());
      for (let index = 0; index < stop; index += 1) expect(steps.next().done).toBe(false);
      steps.return(new Uint8Array());
      type(21, 'two');
      expectColdBytes(store, 'two');
      store.undo();
      expectColdBytes(store, 'one');
    }
  });

  test('a repeated id gets the same new id as in a cold save', () => {
    const { store, type } = open();
    const revisions = (pkg: OoxmlPackage) =>
      elements(uniqueRevisionIdsExportPackage(pkg).parts.get(pkg.mainDocumentPart)!.root, (node) =>
        /^(ins|moveFromRange(Start|End))$/.test(node.localName)
      ).map((node) => node.attributes.find((item) => item.localName === 'id')?.value);
    writeOoxmlPackage(store.currentPackage());
    type(100, 'one');
    const pkg = store.currentPackage();
    expect(revisions(pkg)).toEqual(revisions(cold(pkg)));
    expect(new Set(revisions(pkg)).size).toBeGreaterThan(10);
  });
});

describe('the reads of a stepped save', () => {
  const LARGE: Readonly<Record<string, (count: number) => string>> = {
    'a nested table': (count) =>
      table(row(table(repeat(count, (at) => row(p(run(`${at}`))))) + p(''))),
    'paragraphs in a cell': (count) => table(row(repeat(count, (at) => p(run(`${at}`))) + p(''))),
  };
  /** The reads up to the first pause, and the reads after it. */
  function readsOf<T>(steps: Generator<void, T>): { first: number; later: number } {
    reads = 0;
    let next = steps.next();
    const first = reads;
    while (!next.done) next = steps.next();
    return { first, later: reads - first };
  }

  for (const [name, xml] of Object.entries(LARGE)) {
    for (const count of [500, 2000]) {
      test(`${name}, ${count} blocks: no step scans again what an earlier scan read`, () => {
        const read = readOoxmlPackage(docx(xml(count)));
        if (!read.ok) throw new Error(read.reason);
        const path = read.package.mainDocumentPart;
        const main = read.package.parts.get(path)!;
        const save = (part: OoxmlPart) =>
          readsOf(
            writeOoxmlPackageSteps({
              ...read.package,
              parts: new Map(read.package.parts).set(path, part),
            })
          );
        // The part serializer reads the outer row too. It writes a second copy, which no save
        // scans, so its own reads are known. All other reads of the save are scans.
        const serialize = (part: OoxmlPart): number => {
          const own = readsOf(serializeOoxmlPartSteps(part));
          return own.first + own.later;
        };
        const saved = { ...main, root: counted(main.root) };
        const alone = { ...main, root: counted(main.root) };
        const total = elements(saved.root, () => true).length;

        // The first save reads each element once, and each row or cell once more.
        const opened = save(saved);
        expect(opened.first).toBeLessThan(total * 1.25);
        expect(opened.later - serialize(alone)).toBeLessThan(32);

        // Here the first step reads each nested row once at most, or the first 1024 nodes of the
        // cell.
        // The first step alone cannot show a scan that moved to a later step.
        const again = save(edited(saved, count >> 1, 'changed'));
        const own = serialize(edited(alone, count >> 1, 'changed'));
        const bound = name === 'a nested table' ? count + 128 : 1024;
        expect(again.first).toBeLessThan(bound);
        expect(again.later - own).toBeLessThan(32);
        expect(again.first + again.later - own).toBeLessThan(bound + 32);
      });
    }
  }
});
