// One table row or paragraph can hold most of a document: a nested table (CT_Tbl inside CT_Tc,
// ECMA-376 Part 1 §17.4.37, §17.4.65) or thousands of paragraphs in a cell. These tests hold the
// stepped serializer to two rules there: no step reads the whole block, and the bytes are those
// of a cold synchronous serialization of a copy no memo has seen.
import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDrawingPreviewPackage } from '../drawing-preview-package.ts';
import {
  canonicalSerializeNodeVisits,
  controlledPrefixMap,
  ooxmlTreesEqual,
} from '../ooxml-serialize.ts';
import { SERIALIZE_STEP_NODES } from '../ooxml-serialize-cache.ts';
import { serializeOoxmlPartSteps } from '../ooxml-serialize-steps.ts';
import { singlePartPackage, writeOoxmlPackage, writeOoxmlPackageSteps } from '../ooxml-package.ts';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const XSI = 'http://www.w3.org/2001/XMLSchema-instance';
const ROWS = 600;
/** One step may finish the small block it is in, and reads a few elements more than once. */
const STEP_LIMIT = SERIALIZE_STEP_NODES * 1.25;

const repeat = (count: number, item: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => item(index)).join('');
const paragraph = (index: number): string => `<w:p><w:r><w:t>é ${index} 😀 &amp;</w:t></w:r></w:p>`;
const row = (index: number): string => `<w:tr><w:tc><w:tcPr/>${paragraph(index)}</w:tc></w:tr>`;
const formattedRow = (index: number): string =>
  `<w:tr><w:tc><w:tcPr><w:shd w:val="clear" w:fill="FFFF00"/><w:tcPrChange w:id="${index}" ` +
  `w:author="A"><w:tcPr/></w:tcPrChange></w:tcPr>${paragraph(index)}</w:tc></w:tr>`;
const table = (rows: string, attributes = ''): string =>
  `<w:tbl${attributes}><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
/** A document whose only table has one cell, with `content` in it. */
const inCell = (content: string, cell = '<w:tcPr/>', attributes = ''): string =>
  `<w:document xmlns:w="${W}"><w:body>${table(
    `<w:tr><w:tc${attributes}>${cell}${content}<w:p/></w:tc></w:tr>`
  )}${paragraph(1)}<w:sectPr/></w:body></w:document>`;

let reads = 0;

function countedNode<T extends OoxmlNode>(node: T, children?: readonly OoxmlNode[]): T {
  if (node.kind === 'textValue') return node;
  const { children: own, ...rest } = node as OoxmlElement;
  const kids = children ?? own.map((child) => countedNode(child));
  return Object.defineProperty(rest, 'children', {
    enumerable: true,
    configurable: true,
    get() {
      reads += 1;
      return kids;
    },
  }) as unknown as T;
}

/** A part whose elements count each read of their children. */
function counted(xml: string): OoxmlPart {
  const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!read.ok) throw new Error(read.reason);
  return { ...read.part, root: countedNode(read.part.root) };
}

/** The bytes of a synchronous serialization that starts with no memo. */
function fresh(part: OoxmlPart): string {
  return serializeOoxmlPart({
    ...part,
    root: structuredClone(JSON.parse(JSON.stringify(part.root))),
  });
}

interface Run {
  readonly text: string;
  readonly peak: number;
  readonly total: number;
  readonly steps: number;
}

function runSteps(part: OoxmlPart, between?: (step: number) => void): Run {
  const steps = serializeOoxmlPartSteps(part);
  let peak = 0;
  let total = 0;
  for (let count = 1; ; count += 1) {
    reads = 0;
    const next = steps.next();
    peak = Math.max(peak, reads);
    total += reads;
    if (next.done) return { text: new TextDecoder().decode(next.value), peak, total, steps: count };
    between?.(count);
  }
}

/** `part` with the text of its `index`th `w:t` replaced; every other subtree is shared. */
function edited(part: OoxmlPart, index: number, value: string): OoxmlPart {
  let seen = 0;
  const visit = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue' || seen > index) return node;
    if (node.kind === 'text') {
      if (seen++ !== index) return node;
      return countedNode(node, [{ kind: 'textValue', id: 'edited', value }]);
    }
    const children = node.children.map(visit);
    return children.some((child, at) => child !== node.children[at])
      ? countedNode(node, children)
      : node;
  };
  return { ...part, root: visit(part.root) as OoxmlElement };
}

const LARGE_BLOCKS: Readonly<Record<string, string>> = {
  'a table in a cell': inCell(table(repeat(ROWS, row))),
  'a table in a cell of a table in a cell': inCell(
    table(`<w:tr><w:tc>${table(repeat(ROWS, row))}<w:p/></w:tc></w:tr>`)
  ),
  'a table with a suggested cell format in each row': `<w:document xmlns:w="${W}"><w:body>${table(
    repeat(ROWS, formattedRow)
  )}<w:p/></w:body></w:document>`,
  'a table with a suggested cell format in each row in a cell': inCell(
    table(repeat(ROWS, formattedRow))
  ),
  'many paragraphs in a cell': inCell(repeat(ROWS, paragraph)),
  'many paragraphs in a content control in a cell': inCell(
    `<w:sdt><w:sdtPr/><w:sdtContent>${repeat(ROWS, paragraph)}</w:sdtContent></w:sdt>`
  ),
  'many runs in a paragraph': `<w:document xmlns:w="${W}"><w:body><w:p>${repeat(
    ROWS * 2,
    (index) => `<w:r><w:rPr><w:b/></w:rPr><w:t>${index}</w:t></w:r>`
  )}</w:p></w:body></w:document>`,
};

describe('serializing one large block in steps', () => {
  for (const [name, xml] of Object.entries(LARGE_BLOCKS)) {
    test(`${name}: every step is bounded, cold, warm and after an edit`, () => {
      const part = counted(xml);
      const cold = runSteps(part);
      expect(cold.text).toBe(fresh(part));
      expect(cold.peak).toBeGreaterThan(0);
      expect(cold.peak).toBeLessThan(STEP_LIMIT);

      const warm = runSteps(part);
      expect(warm.text).toBe(cold.text);
      expect(warm.total).toBeLessThan(80);

      const next = edited(part, 300, ' changed ');
      const after = runSteps(next);
      expect(after.text).toBe(fresh(next));
      expect(after.text).toContain('<w:t xml:space="preserve"> changed </w:t>');
      expect(after.peak).toBeLessThan(STEP_LIMIT);
      expect(after.total).toBeLessThanOrEqual(cold.total);
      // The edit already paid for its save; the next one is a lookup again.
      expect(runSteps(next).total).toBeLessThan(80);
      expect(runSteps(part).total).toBeLessThan(80);
    });
  }

  test('a suggested cell format in the last row records the grid of a long table', () => {
    // CT_TblGridChange (ECMA-376 Part 1 §17.13.5.33) comes before the rows it depends on.
    const record =
      '<w:tblGridChange w:id="7"><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid></w:tblGridChange>';
    const part = counted(inCell(table(repeat(ROWS, row) + formattedRow(7))));
    const run = runSteps(part);
    expect(run.text).toBe(fresh(part));
    expect(run.text.split(record)).toHaveLength(2);
    expect(run.peak).toBeLessThan(STEP_LIMIT);
  });

  test('ordinary blocks take one step each and read less than a synchronous save', () => {
    const xml = `<w:document xmlns:w="${W}"><w:body>${repeat(50, paragraph)}${table(
      repeat(50, row)
    )}</w:body></w:document>`;
    const stepped = runSteps(counted(xml));
    const other = counted(xml);
    reads = 0;
    expect(serializeOoxmlPart(other)).toBe(stepped.text);
    expect(stepped.total).toBeLessThan(reads);
    // Two passes over the 100 blocks and the closing paragraph the reader adds after the table,
    // then the prefix map, the markup and the result.
    expect(stepped.steps).toBe(2 * 101 + 3);
    expect(runSteps(other).text).toBe(stepped.text);
  });

  test('a save after a synchronous one stays correct and reuses it', () => {
    const part = counted(inCell(table(repeat(ROWS, row))));
    const text = serializeOoxmlPart(part);
    const warm = runSteps(part);
    expect(warm.text).toBe(text);
    expect(warm.total).toBeLessThan(80);
    const next = edited(part, 10, 'changed');
    expect(runSteps(next).text).toBe(fresh(next));
    expect(serializeOoxmlPart(next)).toBe(fresh(next));
  });

  // Fewer inner blocks than one step visits, so a walk has to add up what each block holds.
  const SYNCHRONOUS_WORK: Readonly<Record<string, (part: OoxmlPart) => void>> = {
    'a namespace scan': (part) => void controlledPrefixMap(part.root),
    'a synchronous save': (part) => void serializeOoxmlPart(part),
    'a drawing preview': (part) => {
      let nodeId = '';
      const find = (node: OoxmlNode): void => {
        if (node.kind === 'textValue') return;
        if (node.kind === 'drawing') nodeId = node.id;
        node.children.forEach(find);
      };
      find(part.root);
      const target = { ownerPartName: part.name, nodeId };
      expect(createDrawingPreviewPackage(singlePartPackage(part), target).ok).toBe(true);
    },
  };
  const DRAWING =
    '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
    '<wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="p"/>' +
    '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    '<a:graphicData uri="urn:none"/></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  for (const [name, work] of Object.entries(SYNCHRONOUS_WORK)) {
    test(`${name} first does not end the bounded steps, now or after three edits`, () => {
      const wide = (index: number): string =>
        `<w:tr>${repeat(4, () => row(index).slice(6, -7))}</w:tr>`;
      const part = counted(inCell(table(repeat(300, wide)) + DRAWING));
      work(part);
      const first = runSteps(part);
      expect(first.text).toBe(fresh(part));
      expect(first.peak).toBeLessThan(STEP_LIMIT);
      let current = part;
      for (const [round, index] of [5, 600, 1100].entries()) {
        current = edited(current, index, `changed ${round}`);
        if (round === 1) work(current);
        const run = runSteps(current);
        expect(run.text).toBe(fresh(current));
        expect(run.text).toContain(`changed ${round}`);
        expect(run.peak).toBeLessThan(STEP_LIMIT);
        expect(runSteps(current).total).toBeLessThan(120);
      }
    });
  }

  test('a step that still has room finishes one more subtree of at most its own size', () => {
    // Each row holds a little under one step of nodes, the worst case for the limit.
    const runs = repeat(320, () => '<w:r><w:t>a</w:t></w:r>');
    const heavy = `<w:tr><w:tc><w:p>${runs}</w:p></w:tc></w:tr>`;
    const part = counted(inCell(table(repeat(12, () => heavy))));
    const steps = serializeOoxmlPartSteps(part);
    let peak = 0;
    for (;;) {
      const before = canonicalSerializeNodeVisits();
      const next = steps.next();
      peak = Math.max(peak, canonicalSerializeNodeVisits() - before);
      if (!next.done) continue;
      expect(new TextDecoder().decode(next.value)).toBe(fresh(part));
      break;
    }
    expect(peak).toBeGreaterThan(SERIALIZE_STEP_NODES);
    expect(peak).toBeLessThan(2 * SERIALIZE_STEP_NODES + 16);
  });

  test('a large nested table reopens with the same content after a save in steps', () => {
    const part = counted(inCell(table(repeat(ROWS, row))));
    const changed = edited(part, 77, 'changed');
    const steps = writeOoxmlPackageSteps(singlePartPackage(changed));
    let next = steps.next();
    while (!next.done) next = steps.next();
    expect(next.value).toEqual(writeOoxmlPackage(singlePartPackage(changed)));
    const xml = strFromU8(unzipSync(next.value)['word/document.xml']!);
    expect(ooxmlTreesEqual(counted(xml), changed)).toBe(true);
  });

  test('prefixes rebound inside a large block resolve in their own scope', () => {
    const rebound =
      `<w:p xmlns:x="urn:example:inner" xmlns:mc="${MC}" xmlns:xsi="${XSI}" mc:Ignorable="x">` +
      `<x:item x:a="1" xsi:type="x:kind" xmlns:y="urn:example:y"/><w:r><w:t>in</w:t></w:r></w:p>`;
    // This paragraph resolves its name through the declaration on the large table around it.
    const outer = `<w:p xmlns:xsi="${XSI}" xsi:type="x:kind"/>`;
    const xml = inCell(
      table(
        repeat(ROWS, (index) =>
          index % 50 === 0 ? `<w:tr><w:tc>${rebound}${outer}</w:tc></w:tr>` : row(index)
        ),
        ` xmlns:x="urn:example:outer" xmlns:z="urn:example:inner"`
      ) + `<x:tail xmlns:x="urn:example:tail" x:b="2"/>`
    );
    const part = counted(xml);
    const cold = runSteps(part);
    expect(cold.peak).toBeLessThan(STEP_LIMIT);
    expect(cold.text).toBe(fresh(part));
    const next = edited(part, 77, 'changed');
    expect(runSteps(next).text).toBe(fresh(next));
    // The same block under a root that takes the `w` prefix away needs other markup.
    const taken = counted(
      `<w:document xmlns:w="${W}"><q:m xmlns:q="urn:q" xmlns:w="urn:taken"/></w:document>`
    );
    const moved: OoxmlPart = {
      ...taken,
      root: countedNode(taken.root, [...part.root.children, ...taken.root.children]),
    };
    const other = runSteps(moved);
    expect(other.text).toBe(fresh(moved));
    expect(other.text).not.toContain('<w:tr>');
    expect(other.peak).toBeLessThan(STEP_LIMIT);
  });

  test('attributes in a large block get a prefix when elements use the default namespace', () => {
    const cell = `<tr><tc>${repeat(ROWS, (index) => `<p w:rsidR="00AB${index}"><r><t>a</t></r></p>`)}</tc></tr>`;
    const part = counted(
      `<document xmlns="${W}"><body xmlns:w="${W}"><tbl><tblPr/><tblGrid/>${cell}</tbl><p/></body></document>`
    );
    const run = runSteps(part);
    expect(run.text).toBe(fresh(part));
    expect(run.text).toContain('<p w:rsidR="00AB7">');
    expect(run.peak).toBeLessThan(STEP_LIMIT);
  });

  test('xml:space inherited through a large block decides which whitespace stays', () => {
    const spaced = (index: number): string =>
      `<w:p${index % 2 ? '' : ' xml:space="default"'}><w:r><w:t>${index}</w:t></w:r>` +
      `<w:r><w:t xml:space="preserve"> b </w:t></w:r></w:p>`;
    const part = counted(inCell(repeat(ROWS, spaced), '<w:tcPr/>', ' xml:space="preserve"'));
    // The reader drops whitespace between runs, so put it in the tree here.
    const spaces = new Map<OoxmlNode, OoxmlNode>();
    const withSpace = (node: OoxmlElement): OoxmlNode => {
      const [first, ...rest] = node.children;
      if (!first) return node;
      const space: OoxmlNode = { kind: 'textValue', id: `${node.id}-space`, value: ' ' };
      return countedNode(node, [first, space, ...rest]);
    };
    const withCellSpace = (node: OoxmlNode, value: string | undefined): OoxmlNode => {
      if (node.kind === 'textValue') return node;
      if (node.kind === 'paragraph') {
        const spacedNode = spaces.get(node) ?? withSpace(node);
        spaces.set(node, spacedNode);
        return spacedNode;
      }
      const children = node.children.map((child) => withCellSpace(child, value));
      if (node.kind !== 'tableCell') return countedNode(node, children);
      // Whitespace between the cell's own blocks follows the cell's own attribute.
      const next = countedNode(node, [...children, { kind: 'textValue', id: 'gap', value: '\n' }]);
      const attributes = value ? node.attributes.map((space) => ({ ...space, value })) : [];
      return Object.assign(next, { attributes });
    };
    const kept = { preserve: ROWS / 2, default: 0, none: 0 };
    for (const [value, count] of Object.entries(kept)) {
      const root = withCellSpace(part.root, value === 'none' ? undefined : value) as OoxmlElement;
      const variant: OoxmlPart = { ...part, root };
      // The paragraphs are shared, so each case also has the previous case's memos to refuse.
      const run = runSteps(variant);
      expect(run.text).toBe(fresh(variant));
      expect(run.peak).toBeLessThan(STEP_LIMIT);
      expect(run.text.match(/<\/w:r> <w:r>/g) ?? []).toHaveLength(count);
      expect(run.text.includes('\n</w:tc>')).toBe(value === 'preserve');
      expect(run.text.match(/<w:t xml:space="preserve"> b <\/w:t>/g)).toHaveLength(ROWS);
    }
  });

  test('a large cell with repeated and unordered properties saves repaired', () => {
    const part = counted(
      inCell(
        repeat(ROWS, paragraph),
        '<w:tcPr><w:vAlign w:val="top"/><w:tcW w:w="5" w:type="dxa"/></w:tcPr>' +
          '<w:tcPr><w:vAlign w:val="center"/></w:tcPr>'
      )
    );
    // The reader repairs too, so put the repeat back as concurrent edits leave it.
    const repeated = (node: OoxmlNode): OoxmlNode => {
      if (node.kind === 'textValue' || node.kind === 'paragraph') return node;
      const children = node.children.map(repeated);
      if (node.kind !== 'tableCell') return countedNode(node, children);
      const properties = children[0] as OoxmlElement;
      const reversed = countedNode(properties, [...properties.children].reverse());
      return countedNode(node, [reversed, countedNode(properties), ...children.slice(1)]);
    };
    const shared: OoxmlPart = { ...part, root: repeated(part.root) as OoxmlElement };
    const run = runSteps(shared);
    expect(run.text).toBe(fresh(shared));
    expect(run.text.match(/<w:tcPr>/g)).toHaveLength(1);
    expect(run.peak).toBeLessThan(STEP_LIMIT);
  });

  test('stopping after any step leaves later saves correct', () => {
    const xml = inCell(table(repeat(ROWS, row)));
    const expected = fresh(counted(xml));
    const { steps: count } = runSteps(counted(xml));
    expect(count).toBeGreaterThan(8);
    // A full step ends once. It does not end again after each small subtree that follows.
    expect(count).toBeLessThan(40);
    for (let stop = 0; stop < count; stop += 1) {
      const part = counted(xml);
      const steps = serializeOoxmlPartSteps(part);
      for (let step = 0; step < stop; step += 1) expect(steps.next().done).toBe(false);
      steps.return(new Uint8Array());
      if (stop % 2) expect(serializeOoxmlPart(part)).toBe(expected);
      const again = runSteps(part);
      expect(again.text).toBe(expected);
      expect(again.peak).toBeLessThan(STEP_LIMIT);
    }
  });

  test('saves that interleave with the steps do not change either result', () => {
    const part = counted(inCell(table(repeat(ROWS, row))));
    const next = edited(part, 5, 'changed');
    const other = serializeOoxmlPartSteps(next);
    let otherResult: Uint8Array | undefined;
    const run = runSteps(part, (step) => {
      if (step === 6) expect(serializeOoxmlPart(next)).toBe(fresh(next));
      const advanced = other.next();
      if (advanced.done && advanced.value) otherResult ??= advanced.value;
    });
    expect(run.text).toBe(fresh(part));
    while (!otherResult) {
      const advanced = other.next();
      if (advanced.done) otherResult = advanced.value;
    }
    expect(new TextDecoder().decode(otherResult)).toBe(fresh(next));
  });

  test('content that cannot be saved fails as it does synchronously, each time', () => {
    const part = counted(inCell(table(repeat(ROWS, row))));
    runSteps(part);
    const broken = edited(part, ROWS - 20, 'bad \u0001');
    const message = 'OOXML text contains a character not valid in XML 1.0';
    expect(() => serializeOoxmlPart(edited(part, ROWS - 20, 'bad \u0001'))).toThrow(message);
    expect(() => runSteps(broken)).toThrow(message);
    expect(() => runSteps(broken)).toThrow(message);
    expect(() => serializeOoxmlPart(broken)).toThrow(message);
    // The failure does not leave the serializer in a state that skips later memos.
    const repaired = edited(broken, ROWS - 20, 'good');
    expect(runSteps(repaired).text).toBe(fresh(repaired));
    expect(runSteps(repaired).total).toBeLessThan(80);
  });

  test('a package saved in steps holds the same part bytes and text', () => {
    const part = counted(inCell(table(repeat(ROWS, row))));
    const steps = writeOoxmlPackageSteps(singlePartPackage(part));
    let next = steps.next();
    while (!next.done) next = steps.next();
    const saved = strFromU8(unzipSync(next.value)['word/document.xml']!);
    expect(saved).toBe(fresh(part));
    expect(saved.match(/é \d+ 😀 &amp;/g)).toHaveLength(ROWS + 1);
  });
});
