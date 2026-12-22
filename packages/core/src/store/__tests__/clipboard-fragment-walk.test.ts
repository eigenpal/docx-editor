// The deferred copy checks its time budget only when a step yields, so no step may read a whole
// selection. One `w:tbl` (CT_Tbl, ECMA-376 Part 1 §17.4.37), one block `w:sdt` (CT_SdtBlock,
// §17.5.2.29), or one `w:tc` (CT_Tc, §17.4.65) can hold every selected paragraph. These tests
// count the reads of element children, so they need no clock.

import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { cachedUniqueNode, nodeIndexSteps } from '../package/ooxml-edit.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import {
  extractFragmentPackage,
  finishFragmentSteps,
  prepareFragmentSteps,
  type FragmentCoverage,
} from '../store/clipboard-fragment-extract.ts';
import {
  CLIPBOARD_WALK_NODES,
  completeClipboardSteps,
  rewriteNodesSteps,
  walkNodesSteps,
} from '../store/clipboard-fragment-walk.ts';
import { applyTreeOp } from '../store/tree-op-apply.ts';
import { interopHtmlSteps } from '../../editor/clipboard-html-write.ts';
import {
  bodyOf,
  buildPackage,
  fullBodyCoverage,
  paragraphIdsUnder,
} from './clipboard-fragment-fixtures.ts';

const COUNT = 1500;
const p = (content: string) => `<w:p>${content}</w:p>`;
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const cell = (content: string) => `<w:tc><w:tcPr/>${content}</w:tc>`;
const row = (content: string) => `<w:tr>${cell(content)}</w:tr>`;
const table = (rows: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${rows}</w:tbl>`;
const control = (content: string) =>
  `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const fieldChar = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const repeat = (make: (index: number) => string) =>
  Array.from({ length: COUNT }, (_, i) => make(i)).join('');
const paragraphs = repeat((i) => p(run(`Line ${i}`)));
const rows = repeat((i) => row(p(run(`Row ${i}`))));

/** The range that starts inside its first paragraph, so no block is whole. */
function partial(pkg: OoxmlPackage): FragmentCoverage {
  const whole = fullBodyCoverage(pkg);
  return {
    ...whole,
    startOffset: 1,
    coveredParagraphIds: whole.paragraphIds.slice(1),
    fullyCoveredBlockIds: [],
  };
}

/** `pkg` with a body that reports each read of an element's children. */
function counting(pkg: OoxmlPackage, onRead: () => void) {
  let elements = 0;
  const counted = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue') return node;
    elements += 1;
    const { children, ...rest } = node;
    const copies = children.map(counted);
    return Object.defineProperty({ ...rest }, 'children', {
      enumerable: true,
      get() {
        onRead();
        return copies;
      },
    }) as OoxmlElement;
  };
  const part = pkg.parts.get(pkg.mainDocumentPart)!;
  const root = counted(part.root) as OoxmlElement;
  const parts = new Map(pkg.parts).set(part.name, { ...part, root } as OoxmlPart);
  return { pkg: { ...pkg, parts }, elements };
}

/** The reads of each step of a deferred copy, by phase, and the elements of the document. */
function readsPerStep(body: string, coverageOf: (pkg: OoxmlPackage) => FragmentCoverage) {
  const source = buildPackage(body);
  const coverage = coverageOf(source);
  let reads = 0;
  const { pkg, elements } = counting(source, () => (reads += 1));
  const phase = <T>(steps: Generator<void, T>): { value: T; reads: number[] } => {
    const counts: number[] = [];
    for (;;) {
      reads = 0;
      const next = steps.next();
      counts.push(reads);
      if (next.done) return { value: next.value, reads: counts };
    }
  };
  const prepare = phase(prepareFragmentSteps(pkg, coverage));
  if (!prepare.value.ok) throw new Error(prepare.value.reason);
  const finish = phase(finishFragmentSteps(prepare.value.fragment));
  if (!finish.value.ok) throw new Error(finish.value.reason);
  const html = phase(interopHtmlSteps(finish.value.package));
  return { prepare: prepare.reads, finish: finish.reads, html: html.reads, elements };
}

/** A visitor reads the children of a node a few times at most. */
const STEP_READS = CLIPBOARD_WALK_NODES * 3;
const sum = (counts: readonly number[]) => counts.reduce((total, count) => total + count, 0);

describe('each step of a deferred copy', () => {
  const shapes: Record<string, string> = {
    paragraphs,
    'a table': table(rows),
    'a block control of paragraphs': control(paragraphs),
    'a block control around a table': control(table(rows)),
    'one row control around the rows': table(control(rows)),
    'custom XML around paragraphs': `<w:customXml w:element="e">${paragraphs}</w:customXml>`,
    'a field that ends without its start': p(run('Result') + fieldChar('end')) + paragraphs,
  };
  for (const [name, body] of Object.entries(shapes)) {
    for (const [range, coverageOf] of [
      ['whole', fullBodyCoverage],
      ['partial', partial],
    ] as const) {
      test(`reads a bounded part of ${name}, ${range} range`, () => {
        const steps = readsPerStep(body + p(run('End')), coverageOf);
        const all = [...steps.prepare, ...steps.finish, ...steps.html];
        expect(all[0]!).toBeLessThanOrEqual(STEP_READS);
        expect(Math.max(...all)).toBeLessThanOrEqual(STEP_READS);
        // One walk of the selection for each question exceeds this. A cut field adds a rewrite
        // and a second scan.
        const limit = name.startsWith('a field') ? 18 : 16;
        expect(sum(all)).toBeLessThanOrEqual(steps.elements * limit);
      });
    }
  }

  // A row serializes as one block (`ooxml-serialize-steps.ts`), so a row that holds the whole
  // selection is one long step of the finish phase. The other phases yield inside the cell.
  for (const [name, content] of [
    ['a table', table(rows) + p('')],
    ['paragraphs', paragraphs],
    ['a block control', control(paragraphs)],
  ] as const) {
    test(`reads a bounded part of ${name} inside one cell`, () => {
      for (const coverageOf of [fullBodyCoverage, partial]) {
        const steps = readsPerStep(table(row(content)) + p(run('End')), coverageOf);
        expect(Math.max(...steps.prepare, ...steps.html)).toBeLessThanOrEqual(STEP_READS);
        expect(sum([...steps.prepare, ...steps.finish, ...steps.html])).toBeLessThanOrEqual(
          steps.elements * 16
        );
      }
    });
  }
});

describe('selection walks', () => {
  const nodesOf = (body: string) =>
    bodyOf(buildPackage(body).parts.get('/word/document.xml')!).children;

  test('visit every node once in document order with its depth, and yield by count', () => {
    const nodes = nodesOf(table(row(paragraphs)));
    const expected: [OoxmlNode, number][] = [];
    const visit = (node: OoxmlNode, depth: number): void => {
      expected.push([node, depth]);
      if (node.kind !== 'textValue') for (const child of node.children) visit(child, depth + 1);
    };
    for (const node of nodes) visit(node, 0);
    const seen: [OoxmlNode, number][] = [];
    const steps = walkNodesSteps(nodes, (node, depth) => void seen.push([node, depth]));
    let longest = 0;
    for (let before = 0; !steps.next().done; before = seen.length)
      longest = Math.max(longest, seen.length - before);
    expect(longest).toBe(CLIPBOARD_WALK_NODES);
    expect(seen.length).toBe(expected.length);
    expect(
      seen.every(([node, depth], at) => node === expected[at]![0] && depth === expected[at]![1])
    ).toBe(true);
  });

  test('skip the content of a node, stop at a node, and share a budget', () => {
    const nodes = nodesOf(p(run('a')) + p(run('b')) + p(run('c')));
    const kinds: string[] = [];
    completeClipboardSteps(
      walkNodesSteps(nodes, (node) => {
        kinds.push(node.kind);
        return kinds.length === 2 ? 'stop' : 'skip';
      })
    );
    expect(kinds).toEqual(['paragraph', 'paragraph']);
    const budget = { visited: CLIPBOARD_WALK_NODES - 2 };
    const steps = walkNodesSteps(nodes, () => 'skip', budget);
    expect(steps.next().done).toBe(false);
    expect(steps.next().done).toBe(true);
    expect(budget.visited).toBe(1);
  });

  test('a rewrite drops, keeps, and changes nodes, and shares what did not change', () => {
    const nodes = nodesOf(table(row(p(run('keep'))) + row(p(run('drop')))) + p(run('also keep')));
    expect(completeClipboardSteps(rewriteNodesSteps(nodes, (node) => node))).toBe(nodes);
    const dropped = (nodes[0] as OoxmlElement).children.at(-1)!;
    const [changed, same] = completeClipboardSteps(
      rewriteNodesSteps(nodes, (node) => (node === dropped ? null : node))
    ) as OoxmlElement[];
    expect(same).toBe(nodes[1] as OoxmlElement);
    expect(changed).toEqual({
      ...nodes[0],
      children: (nodes[0] as OoxmlElement).children.slice(0, -1),
    } as OoxmlElement);
    expect(changed!.children.at(-1)).toBe((nodes[0] as OoxmlElement).children.at(-2)!);
    // A dropped root keeps its place, and `undefined` keeps a node without reading inside it.
    let visited = 0;
    expect(
      completeClipboardSteps(
        rewriteNodesSteps(nodes, (node) => {
          visited += 1;
          return node === nodes[0] ? null : undefined;
        })
      )
    ).toEqual([null, nodes[1]!]);
    expect(visited).toBe(2);
  });
});

describe('the copied content', () => {
  test('keeps the text of nested tables and controls, and drops markers without a partner', () => {
    const pkg = buildPackage(
      table(
        control(
          row(
            table(
              row(
                p(`<w:bookmarkStart w:id="1" w:name="Whole"/>${run('A')}<w:bookmarkEnd w:id="1"/>`)
              ) + row(p(`<w:bookmarkStart w:id="2" w:name="Cut"/>${run('B')}`))
            ) + p(fieldChar('begin') + '<w:r><w:instrText>PAGE</w:instrText></w:r>')
          )
        ) + row(control(p(fieldChar('separate') + run('C'))))
      ) + p(run('D'))
    );
    const result = extractFragmentPackage(pkg, fullBodyCoverage(pkg));
    if (!result.ok) throw new Error(result.reason);
    const xml = strFromU8(unzipSync(result.bytes)['word/document.xml']!);
    expect([...xml.matchAll(/<w:t>([^<]*)<\/w:t>/g)].map((match) => match[1]).join('')).toBe(
      'ABCD'
    );
    expect(xml.match(/<w:tr[ >]/g)).toHaveLength(4);
    expect(xml.match(/<w:sdt>/g)).toHaveLength(2);
    expect(xml).toContain('w:name="Whole"');
    for (const gone of ['w:name="Cut"', 'fldChar', 'instrText']) expect(xml).not.toContain(gone);
  });

  test('a field that spans a row control and a nested cell stays whole, and hides its code', () => {
    const pkg = buildPackage(
      table(
        control(row(p(fieldChar('begin') + '<w:r><w:instrText>SECRET</w:instrText></w:r>'))) +
          row(table(row(p(fieldChar('separate') + run('shown') + fieldChar('end')))) + p(''))
      ) + p(run('after'))
    );
    const result = extractFragmentPackage(pkg, fullBodyCoverage(pkg));
    if (!result.ok) throw new Error(result.reason);
    expect(
      strFromU8(unzipSync(result.bytes)['word/document.xml']!).match(/fldChar /g)
    ).toHaveLength(3);
    const html = completeClipboardSteps(interopHtmlSteps(result.package));
    expect(html).toContain('shown');
    expect(html).toContain('after');
    expect(html).not.toContain('SECRET');
  });

  test('an edit between two steps changes neither the copy nor the id index of the document', () => {
    const pkg = buildPackage(paragraphs + table(rows) + p(run('End')));
    const coverage = { ...partial(pkg), endOffset: 2, lastMarkCovered: false };
    const expected = extractFragmentPackage(pkg, coverage);
    if (!expected.ok) throw new Error(expected.reason);

    const source = buildPackage(paragraphs + table(rows) + p(run('End')));
    let live = source.parts.get(source.mainDocumentPart)!;
    nodeIndexSteps(live.root)(() => false);
    const first = paragraphIdsUnder(live.root)[0]!;
    const edit = () => {
      const applied = applyTreeOp(live, {
        op: 'insertText',
        paragraphId: first,
        offset: 0,
        text: 'x',
      });
      if (!applied.ok) throw new Error(applied.reason);
      live = applied.part;
      expect(cachedUniqueNode(live.root, first)).toBeTruthy();
    };
    // The first edit lands before the copy starts, so the captured root has no index of its own.
    edit();
    const steps = prepareFragmentSteps(source, coverage);
    let edits = 0;
    for (;;) {
      const next = steps.next();
      if (next.done) {
        if (!next.value.ok) throw new Error(next.value.reason);
        const full = completeClipboardSteps(finishFragmentSteps(next.value.fragment));
        if (!full.ok) throw new Error(full.reason);
        expect(full.bytes).toEqual(expected.bytes);
        break;
      }
      if (edits++ < 15) edit();
    }
    expect(edits).toBeGreaterThan(10);
  });
});
