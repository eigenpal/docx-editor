// A transaction asks which two-way bound controls (`w:dataBinding`, CT_DataBinding, ECMA-376
// Part 1, §17.5.2.6) it changed. The part before the edit answers that, and its node index has
// moved to the part after the edit. Building another index for the old part read every node of
// the document once per keystroke.
//
// The counts below do not depend on the document's length. The results are checked against a
// plain walk of both trees that shares no code with the pass.
//
// Two cases still read the whole document, and the tests only bound them at one read per edit:
// showing a new value in two or more other controls, and any edit after a cell move that left
// the node index marked as holding repeated ids.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPackage, writeOoxmlPackage, type OoxmlPackage } from '../index.ts';
import { withPart } from '../package/ooxml-package.ts';
import { carryIndexToRebuiltRoot, findNode, nodeIndexTestRecorder } from '../package/ooxml-edit.ts';
import {
  contentControlsIn,
  countContentControlScansForTest,
} from '../package/content-control-nodes.ts';
import { mintStates } from '../package/ooxml-index-storage.ts';
import { MAX_CONTENT_CONTROL_NESTING } from '../package/content-control-walk.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { TreeDocumentStore } from '../store/tree-store.ts';
import type { TreeDocOp } from '../store/tree-op-types.ts';
import { writeBackBoundValues } from '../store/bound-value-write-back.ts';
import { zipDoc } from './canonical-primitive-journal-coverage-support.ts';

const DOCUMENT = '/word/document.xml';
const STORE_PART = '/customXml/item1.xml';
const STORE_ID = '{4E5C8A11-2B3D-4F60-9A7B-1C2D3E4F5A6B}';
const NS = 'urn:example:form';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (inner: string) => `<w:p>${inner}</w:p>`;

const unbound = (text: string) =>
  `<w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;

function control(name: string, text: string, type = '<w:text/>'): string {
  return (
    `<w:sdt><w:sdtPr><w:tag w:val="${name}"/>` +
    `<w:dataBinding w:prefixMappings="xmlns:n='${NS}'" w:xpath="/n:form/n:${name}" w:storeItemID="${STORE_ID}"/>` +
    `${type}</w:sdtPr><w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`
  );
}

/** A package read without the open pass, so a control can disagree with its store value. */
function packageOf(body: string, values: Record<string, string>): OoxmlPackage {
  const fields = Object.entries(values).map(([name, value]) => `<n:${name}>${value}</n:${name}>`);
  const read = readOoxmlPackage(
    zipDoc({
      body: `${body}<w:sectPr/>`,
      rels: `<Relationship Id="rIdX" Type="${OFFICE}/customXml" Target="../customXml/item1.xml"/>`,
      overrides:
        '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>',
      extraXml: {
        'customXml/item1.xml': `<n:form xmlns:n="${NS}">${fields.join('')}</n:form>`,
        'customXml/_rels/item1.xml.rels':
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId1" Type="${OFFICE}/customXmlProps" Target="itemProps1.xml"/></Relationships>`,
        'customXml/itemProps1.xml': `<ds:datastoreItem ds:itemID="${STORE_ID}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs/></ds:datastoreItem>`,
      },
    })
  );
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

const partOf = (pkg: OoxmlPackage) => pkg.parts.get(DOCUMENT)!;
const childrenOf = (node: OoxmlNode): readonly OoxmlNode[] =>
  node.kind === 'textValue' ? [] : node.children;

/** Every node, parents before children, in document order. */
function walk(root: OoxmlNode): OoxmlNode[] {
  return [root, ...childrenOf(root).flatMap(walk)];
}

const textOf = (node: OoxmlNode): string =>
  node.kind === 'textValue' ? node.value : childrenOf(node).map(textOf).join('');

const named = (node: OoxmlNode, name: string) =>
  childrenOf(node).find((child) => child.kind !== 'textValue' && child.localName === name);

const attribute = (node: OoxmlNode | undefined, name: string): string | undefined =>
  node && node.kind !== 'textValue'
    ? node.attributes.find((candidate) => candidate.localName === name)?.value
    : undefined;

/** The bound controls of a part as [name, node], in document order. */
function boundControls(part: OoxmlPart): [string, OoxmlNode][] {
  return walk(part.root).flatMap((node): [string, OoxmlNode][] => {
    const properties = node.kind === 'contentControl' ? named(node, 'sdtPr') : undefined;
    if (!properties || !named(properties, 'dataBinding')) return [];
    return [[attribute(named(properties, 'tag'), 'val')!, node]];
  });
}

/** The value of each store field. */
function storeValues(pkg: OoxmlPackage): Record<string, string> {
  const fields = childrenOf(pkg.parts.get(STORE_PART)!.root);
  return Object.fromEntries(
    fields.flatMap((node) => (node.kind === 'textValue' ? [] : [[node.localName, textOf(node)]]))
  );
}

/** What a plain text control stores: its text, or nothing while it shows its placeholder. */
const valueOf = (node: OoxmlNode): string =>
  named(named(node, 'sdtPr')!, 'showingPlcHdr') ? '' : textOf(named(node, 'sdtContent')!);

/** The store values `after` must hold: each control that differs from `before` writes its text. */
function expectedValues(before: OoxmlPackage, after: OoxmlPackage): Record<string, string> {
  const earlier = new Map<string, OoxmlNode>();
  for (const node of walk(partOf(before).root)) {
    if (!earlier.has(node.id)) earlier.set(node.id, node);
  }
  const values = storeValues(before);
  for (const [name, node] of boundControls(partOf(after))) {
    if (earlier.get(node.id) !== node) values[name] = valueOf(node);
  }
  return values;
}

function paragraphsOf(part: OoxmlPart): OoxmlNode[] {
  return walk(part.root).filter((node) => node.kind === 'paragraph');
}

function apply(store: TreeDocumentStore, ...ops: TreeDocOp[]) {
  const result = store.transact((tx) => {
    for (const op of ops) tx.apply(op);
  });
  if (!result.ok) throw new Error(`${ops.map((op) => op.op)}: ${result.reason}`);
}

const recorder = nodeIndexTestRecorder();

/** Types one character in the paragraph at `at`, read when this is called. */
function insert(store: TreeDocumentStore, at: number, offset = 1): () => void {
  const paragraphId = paragraphsOf(store.part).at(at)!.id;
  return () => apply(store, { op: 'insertText', paragraphId, offset, text: 'x' });
}

/** The nodes `act` reads to build complete node indexes. */
function visits(act: () => void): number {
  recorder.reset();
  act();
  return recorder.completeVisits;
}

/** `size` paragraphs with `body` in the middle. */
function long(size: number, body: readonly string[]): string {
  const lines = Array.from({ length: size }, (_, at) => paragraph(run(`Line ${at}`)));
  lines.splice(size >> 1, body.length, ...body);
  return lines.join('');
}

/** A store with the index and control list that opening a document leaves behind. */
function openStore(pkg: OoxmlPackage): TreeDocumentStore {
  const store = new TreeDocumentStore(pkg);
  findNode(store.part, store.part.root.id);
  findNode(store.package.parts.get(STORE_PART)!, 'absent');
  contentControlsIn(store.part.root);
  return store;
}

/** The entries every Map takes while the pass reads the transaction `act` just made. */
function lookupEntries(store: TreeDocumentStore, act: () => void): number {
  const before = store.package;
  act();
  const after = store.package;
  const Native = globalThis.Map;
  let entries = 0;
  globalThis.Map = class<K, V> extends Native<K, V> {
    override set(key: K, value: V): this {
      entries += 1;
      return super.set(key, value);
    }
  } as MapConstructor;
  try {
    writeBackBoundValues(before, after, new Set([DOCUMENT]));
  } finally {
    globalThis.Map = Native;
  }
  return entries;
}

describe('finding the bound controls an edit changed', () => {
  for (const size of [64, 1024]) {
    test(`reads no old index for edits in ${size} paragraphs`, () => {
      const pkg = packageOf(
        long(size, [paragraph(control('name', 'Ann')), paragraph(control('city', 'Leeds'))]),
        { name: 'Ann', city: 'Leeds' }
      );
      const store = new TreeDocumentStore(pkg);
      const id = (at: number) => paragraphsOf(store.part).at(at)!.id;
      // The store reads its first index here. An opened document already has one.
      findNode(store.part, store.part.root.id);
      const type = (at: number, offset = 1) => {
        const paragraphId = id(at);
        return visits(() => apply(store, { op: 'insertText', paragraphId, offset, text: 'x' }));
      };
      expect([type(0), type(0), type(-1), type(-1)]).toEqual([0, 0, 0, 0]);
      const target = id(1);
      expect(
        visits(() => apply(store, { op: 'splitParagraph', paragraphId: target, offset: 2 }))
      ).toBe(0);
      expect(type(2)).toBe(0);
      expect(visits(() => store.undo())).toBe(0);
      expect(visits(() => store.undo())).toBe(0);
      expect(type(1)).toBe(0);
      expect(visits(() => store.undo())).toBe(0);
      expect(visits(() => store.redo())).toBe(0);
      expect(type(1)).toBe(0);

      // Typing in a control indexes the small store part once, whatever the body's length.
      const storeNodes = walk(store.package.parts.get(STORE_PART)!.root).length;
      expect(type(size >> 1, 1)).toBe(storeNodes);
      expect(type(size >> 1, 2)).toBe(0);
      expect(storeValues(store.package)).toEqual({ name: 'Axxnn', city: 'Leeds' });

      const [, city] = boundControls(store.part)[1]!;
      expect(
        visits(() =>
          apply(store, { op: 'removeContentControl', controlId: city.id, keepContent: true })
        )
      ).toBe(0);
      expect(type(size >> 1, 3)).toBe(0);
      expect(storeValues(store.package)).toEqual({ name: 'Axxxnn', city: 'Leeds' });
    });
  }

  test('a date keeps the zone offset of the value before the edit, with no old index', () => {
    const date =
      '<w:date w:fullDate="2026-03-15T00:00:00Z"><w:dateFormat w:val="dd/MM/yyyy"/><w:lid w:val="en-GB"/>' +
      '<w:storeMappedDataAs w:val="dateTime"/><w:calendar w:val="gregorian"/></w:date>';
    const store = new TreeDocumentStore(
      packageOf(long(64, [paragraph(control('day', '15/03/2026', date))]), {
        day: '2026-03-14T23:00:00Z',
      })
    );
    findNode(store.part, store.part.root.id);
    findNode(store.package.parts.get(STORE_PART)!, 'absent');
    const controlId = boundControls(store.part)[0]![1].id;
    const set = (iso: string) =>
      visits(() =>
        apply(store, { op: 'setContentControlValue', controlId, value: { kind: 'date', iso } })
      );
    expect(set('2026-03-20')).toBe(0);
    expect(storeValues(store.package)).toEqual({ day: '2026-03-19T23:00:00Z' });
    expect(set('2026-04-01')).toBe(0);
    expect(storeValues(store.package)).toEqual({ day: '2026-03-31T23:00:00Z' });
  });
});

describe('the lookup of earlier controls', () => {
  const bold = [{ localName: 'b', attributes: {} }];
  test.each([1, 40])(
    'is skipped for text edits and splits away from %p bound controls',
    (count) => {
      const names = Array.from({ length: count }, (_, at) => `f${at}`);
      const store = openStore(
        packageOf(
          long(
            100,
            names.map((name) => paragraph(control(name, name)))
          ),
          Object.fromEntries(names.map((name) => [name, name]))
        )
      );
      // The skip answers from one shared list, so no control is looked up at all.
      expect(lookupEntries(store, insert(store, 0))).toBe(0);
      expect(lookupEntries(store, insert(store, -1))).toBe(0);
      const paragraphId = paragraphsOf(store.part)[0]!.id;
      const split = () => apply(store, { op: 'splitParagraph', paragraphId, offset: 2 });
      expect(lookupEntries(store, split)).toBe(0);
      store.undo();
      expect(lookupEntries(store, insert(store, 0))).toBe(0);
      store.undo();
      store.redo();
      expect(lookupEntries(store, insert(store, 1))).toBe(0);
    }
  );

  test.each([0, 2])('holds only the bound controls, %p among 400 others', (count) => {
    const names = ['a', 'b'].slice(0, count);
    const store = openStore(
      packageOf(
        paragraph(run('First')) +
          paragraph(run('Second')) +
          Array.from({ length: 400 }, () => paragraph(unbound('value'))).join('') +
          names.map((name) => paragraph(control(name, name))).join(''),
        { a: 'a', b: 'b' }
      )
    );
    const [first, second] = paragraphsOf(store.part).map((node) => node.id);
    const edits: (() => void)[] = [
      insert(store, 2),
      () =>
        apply(store, {
          op: 'setRunProperties',
          paragraphId: first!,
          start: 0,
          end: 5,
          properties: bold,
        }),
      () => apply(store, { op: 'joinParagraphs', firstId: first!, secondId: second! }),
    ];
    for (const edit of edits) {
      // One entry per bound control, and one write of the node found for it.
      expect(lookupEntries(store, edit)).toBeLessThanOrEqual(2 * count);
    }
    expect(storeValues(store.package)).toEqual({ a: 'a', b: 'b' });
  });

  test('does not list the old controls when no control is bound', () => {
    const pkg = packageOf(paragraph(run('Plain')) + paragraph(unbound('value')), { a: 'a' });
    // Roots that no transaction has listed yet, as after another participant's edit.
    const before = withPart(pkg, { ...partOf(pkg), root: { ...partOf(pkg).root } });
    const after = withPart(pkg, { ...partOf(pkg), root: { ...partOf(pkg).root } });
    contentControlsIn(partOf(after).root);
    const pass = () => writeBackBoundValues(before, after, new Set([DOCUMENT]));
    expect(countContentControlScansForTest(pass)).toBe(0);
  });

  test('scans no more control lists than the same document without bindings', () => {
    const scans = (bind: boolean) => {
      const field = bind ? control('a', 'one') : unbound('one');
      const store = openStore(packageOf(long(200, [paragraph(field)]), { a: 'one' }));
      const counts: number[] = [];
      const count = (act: () => void) => counts.push(countContentControlScansForTest(act));
      const paragraphId = paragraphsOf(store.part)[0]!.id;
      count(insert(store, 0));
      count(() =>
        apply(store, { op: 'setRunProperties', paragraphId, start: 0, end: 3, properties: bold })
      );
      count(insert(store, 0));
      count(() => apply(store, { op: 'splitParagraph', paragraphId, offset: 2 }));
      count(insert(store, 1));
      for (let step = 0; step < 3; step += 1) {
        count(() => store.undo());
        count(insert(store, 0));
        count(() => store.undo());
      }
      count(() => store.redo());
      count(insert(store, 0));
      return counts;
    };
    expect(scans(true)).toEqual(scans(false));
  });
});

describe('edits that can still read the whole document', () => {
  test.each([1, 2, 3, 21])('%p controls bound to one node all show the typed value', (count) => {
    const store = openStore(
      packageOf(
        long(
          200,
          Array.from({ length: count }, () => paragraph(control('a', 'one')))
        ),
        { a: 'one' }
      )
    );
    const nodes = walk(store.part.root).length;
    const at = 100;
    const paragraphId = paragraphsOf(store.part)[at]!.id;
    for (const [offset, value] of [
      [1, 'oxne'],
      [2, 'oxxne'],
    ] as const) {
      const read = visits(() => apply(store, { op: 'insertText', paragraphId, offset, text: 'x' }));
      // Finding the edited control reads nothing. Refreshing two or more other controls can
      // still index the document once, so this is a limit and not the count to keep.
      expect(read).toBeLessThanOrEqual(count > 2 ? nodes + 10 * count : 0);
      expect(storeValues(store.package)).toEqual({ a: value });
      const shown = boundControls(store.part).map(([, node]) => valueOf(node));
      expect(shown).toEqual(Array.from({ length: count }, () => value));
    }
  });

  test('typing after a vertical cell merge keeps every value, and undo ends the extra read', () => {
    const cell = (text: string) => `<w:tc>${paragraph(run(text))}</w:tc>`;
    const table =
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr>${cell('A1')}${cell('B1')}</w:tr><w:tr>${cell('A2')}${cell('B2')}</w:tr></w:tbl>`;
    const store = openStore(
      packageOf(long(200, [table, paragraph(control('a', 'one'))]), { a: 'stale' })
    );
    const nodes = walk(store.part.root).length;
    const find = (kind: string) => walk(store.part.root).filter((node) => node.kind === kind);
    const cells = find('tableCell');
    apply(store, {
      op: 'mergeTableCells',
      tableId: find('table')[0]!.id,
      cellIds: [cells[0]!.id, cells[2]!.id],
    });
    for (let key = 0; key < 2; key += 1) {
      const before = store.package;
      expect(visits(insert(store, 0))).toBeLessThanOrEqual(nodes + 10);
      expect(storeValues(store.package)).toEqual(expectedValues(before, store.package));
    }
    expect(storeValues(store.package)).toEqual({ a: 'stale' });
    for (let step = 0; step < 3; step += 1) store.undo();
    visits(insert(store, 0));
    expect(visits(insert(store, 0))).toBe(0);
    expect(storeValues(store.package)).toEqual({ a: 'stale' });
  });
});

describe('the controls an edit changed match a full walk of both trees', () => {
  /** A small deterministic generator, so a failure repeats. */
  function random(seed: number): (below: number) => number {
    let state = seed;
    return (below) => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
      return (state >>> 8) % below;
    };
  }

  for (const seed of [1, 2, 3, 4, 5, 6]) {
    test(`mixed edits with stale stores, seed ${seed}`, () => {
      const next = random(seed);
      const names = ['a', 'b', 'c', 'd', 'e'];
      // Every store value starts stale. Only an edit of the control may replace it.
      const store = new TreeDocumentStore(
        packageOf(
          names
            .map((name) => paragraph(run('Plain')) + paragraph(run('In ') + control(name, name)))
            .join('') +
            // A second control bound to the same node as the first.
            paragraph(control('a', 'a')) +
            paragraph(run('End')),
          Object.fromEntries(names.map((name) => [name, `stale ${name}`]))
        )
      );
      let edits = 0;
      for (let step = 0; step < 60; step += 1) {
        const before = store.package;
        const paragraphs = paragraphsOf(store.part);
        const at = next(paragraphs.length);
        const target = paragraphs[at]!;
        const length = textOf(target).length;
        const offset = next(length + 1);
        const ops: TreeDocOp[] = [
          { op: 'insertText', paragraphId: target.id, offset, text: `${step % 10}` },
          { op: 'splitParagraph', paragraphId: target.id, offset },
          {
            op: 'deleteText',
            paragraphId: target.id,
            start: Math.max(0, offset - 1),
            end: Math.max(1, offset),
          },
          {
            op: 'setRunProperties',
            paragraphId: target.id,
            start: 0,
            end: Math.max(1, length),
            properties: [{ localName: 'b', attributes: {} }],
          },
          ...(paragraphs[at + 1]
            ? [
                {
                  op: 'joinParagraphs',
                  firstId: target.id,
                  secondId: paragraphs[at + 1]!.id,
                } as const,
              ]
            : []),
        ];
        const choice = next(ops.length + 2);
        if (choice === ops.length) store.undo();
        else if (choice > ops.length) store.redo();
        else {
          const result = store.transact((tx) => tx.apply(ops[choice]!));
          // A refused edit publishes nothing.
          if (!result.ok || !result.change) {
            expect(store.package).toBe(before);
            continue;
          }
          edits += 1;
          expect(storeValues(store.package)).toEqual(expectedValues(before, store.package));
        }
      }
      expect(edits).toBeGreaterThan(15);
      const reopened = readOoxmlPackage(writeOoxmlPackage(store.package));
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(storeValues(reopened.package)).toEqual(storeValues(store.package));
      const shown = (part: OoxmlPart) =>
        boundControls(part).map(([name, node]) => [name, textOf(named(node, 'sdtContent')!)]);
      expect(shown(partOf(reopened.package))).toEqual(shown(store.part));
    });
  }

  /** `pkg` with its body blocks replaced, sharing every block that stays. */
  function withBlocks(pkg: OoxmlPackage, edit: (blocks: OoxmlNode[]) => OoxmlNode[]): OoxmlPackage {
    const part = partOf(pkg);
    const children = part.root.children.map((child) =>
      child.kind === 'body'
        ? ({ ...child, children: edit([...child.children]) } as OoxmlNode)
        : child
    );
    return withPart(pkg, { ...part, root: { ...part.root, children } as OoxmlElement });
  }

  /** Move the node index from `before` to `after`, as every edit of the store does. */
  function moveIndex(before: OoxmlPackage, after: OoxmlPackage): void {
    findNode(partOf(before), 'absent');
    carryIndexToRebuiltRoot(partOf(before).root, partOf(after).root);
  }

  // Where the index of the old part is. Parts of one lineage share their id allocations, and can
  // still have separate indexes.
  const INDEXES = ['moved', 'moved elsewhere', 'separate', 'separate in one lineage', 'none'];
  for (const index of INDEXES) {
    for (const holder of ['control', 'paragraph'] as const) {
      for (const repaired of [false, true]) {
        test(`a ${holder} repeats a control's id, index ${index}, repaired: ${repaired}`, () => {
          const unique = packageOf(
            paragraph(run('Plain')) +
              paragraph(control('a', 'one')) +
              paragraph(control('b', 'two')),
            { a: 'stale a', b: 'stale b' }
          );
          // An earlier paragraph or control takes the id of the second control.
          const { id } = boundControls(partOf(unique))[1]![1];
          const before = withBlocks(unique, ([plain, a, ...rest]) => {
            if (holder === 'paragraph') return [{ ...plain, id } as OoxmlNode, a!, ...rest];
            const children = childrenOf(a!).map((child) => ({ ...child, id }) as OoxmlNode);
            return [plain!, { ...a, children } as OoxmlNode, ...rest];
          });
          const after = repaired
            ? withBlocks(unique, (blocks) => blocks)
            : withBlocks(before, ([plain, ...rest]) => [{ ...plain } as OoxmlNode, ...rest]);
          if (index === 'moved') moveIndex(before, after);
          if (index === 'moved elsewhere') {
            moveIndex(
              before,
              withBlocks(before, (blocks) => blocks)
            );
            findNode(partOf(after), 'absent');
          }
          if (index.startsWith('separate')) {
            findNode(partOf(before), 'absent');
            if (index !== 'separate') {
              mintStates.set(partOf(after).root, mintStates.get(partOf(before).root)!);
            }
            findNode(partOf(after), 'absent');
          }
          const written = writeBackBoundValues(before, after, new Set([DOCUMENT]));
          expect(storeValues(written)).toEqual(expectedValues(before, after));
        });
      }
    }
  }

  test('a control past the nesting limit is not an edit when its wrapper goes', () => {
    const wrapped = '<w:sdt><w:sdtPr/><w:sdtContent>'.repeat(MAX_CONTENT_CONTROL_NESTING);
    const closed = '</w:sdtContent></w:sdt>'.repeat(MAX_CONTENT_CONTROL_NESTING);
    const before = packageOf(paragraph(wrapped + control('a', 'one') + closed), { a: 'stale a' });
    const after = withBlocks(before, ([holder, ...rest]) => {
      const outer = childrenOf(holder!)[0]!;
      const content = named(outer, 'sdtContent')!;
      return [{ ...holder, children: childrenOf(content) } as OoxmlNode, ...rest];
    });
    moveIndex(before, after);
    const written = writeBackBoundValues(before, after, new Set([DOCUMENT]));
    expect(expectedValues(before, after)).toEqual({ a: 'stale a' });
    expect(storeValues(written)).toEqual({ a: 'stale a' });
  });

  test('a control the edit created writes its value', () => {
    const before = packageOf(paragraph(run('Plain')) + paragraph(control('a', 'one')), {
      a: 'stale a',
      b: 'stale b',
    });
    const source = packageOf(paragraph(control('b', 'two')), { b: '' });
    const created = { ...boundControls(partOf(source))[0]![1], id: 'created' } as OoxmlNode;
    const after = withBlocks(before, ([plain, ...rest]) => [
      { ...plain, children: [created] } as OoxmlNode,
      ...rest,
    ]);
    moveIndex(before, after);
    const written = writeBackBoundValues(before, after, new Set([DOCUMENT]));
    expect(storeValues(written)).toEqual({ a: 'stale a', b: 'two' });
  });
});
