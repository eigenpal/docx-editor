// Several content controls bound to one store node (`w:dataBinding`, CT_DataBinding, ECMA-376
// Part 1, §17.5.2.6). A new value rebuilds every other copy. Run-level content holds runs
// (CT_SdtContentRun, §17.5.2.36), and block-level content holds paragraphs (CT_SdtContentBlock,
// §17.5.2.34), so each copy needs to know where it sits. Reading that must not walk the part again.

import { describe, expect, test } from 'bun:test';
import { contentControlPropertiesOf } from '../package/content-control-nodes.ts';
import { bindingStores } from '../package/custom-xml-binding.ts';
import {
  cachedUniqueNode,
  collectNodeIds,
  findNode,
  nodeIndexTestRecorder,
} from '../package/ooxml-edit.ts';
import {
  readOoxmlPackage,
  withPart,
  writeOoxmlPackage,
  type OoxmlPackage,
} from '../package/ooxml-package.ts';
import { serializeOoxmlPart } from '../package/ooxml-serialize.ts';
import { carryReadFacts } from '../package/ooxml-read-metadata.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { validateOoxmlPart } from '../package/ooxml-validate.ts';
import {
  refreshBoundContent,
  refreshBoundContentControls,
} from '../store/bound-content-refresh.ts';
import { TreePackageStore } from '../store/tree-package-store.ts';
import { TreeDocumentStore } from '../store/tree-store.ts';
import { W, zipDoc } from './canonical-primitive-journal-coverage-support.ts';

const STORE_ID = '{4E5C8A11-2B3D-4F60-9A7B-1C2D3E4F5A6B}';
const BODY_PART = '/word/document.xml';
const HEADER_PART = '/word/header1.xml';
const SECOND_HEADER = '/word/header2.xml';
const STORE_PART = '/customXml/item1.xml';
const STORIES = [BODY_PART, HEADER_PART, SECOND_HEADER];
const NS = 'urn:example:form';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';

const TEXT = '<w:text/>';
const COMBO =
  '<w:comboBox><w:listItem w:displayText="North" w:value="n"/>' +
  '<w:listItem w:displayText="South" w:value="s"/></w:comboBox>';
const DROP_DOWN = COMBO.replaceAll('comboBox', 'dropDownList');
const DATE =
  '<w:date><w:dateFormat w:val="yyyy-MM-dd"/><w:lid w:val="en-US"/>' +
  '<w:storeMappedDataAs w:val="date"/><w:calendar w:val="gregorian"/></w:date>';
const CHECKBOX =
  '<w14:checkbox><w14:checked w14:val="0"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/>' +
  '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox>';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (inner: string) => `<w:p>${inner}</w:p>`;

function control(field: string, content: string, type = TEXT): string {
  return (
    `<w:sdt><w:sdtPr><w:tag w:val="${field}"/>` +
    `<w:dataBinding w:prefixMappings="xmlns:n='${NS}'" w:xpath="/n:form/n:${field}" w:storeItemID="${STORE_ID}"/>` +
    `${type}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`
  );
}

const inline = (field: string, text: string, type = TEXT) =>
  paragraph(control(field, run(text), type));
const block = (field: string, text: string, type = TEXT) =>
  control(field, paragraph(run(text)), type);

/** A package read without the open pass. Each of `headers` is the content of a header part. */
function packageOf(
  body: string,
  fields: Record<string, string>,
  ...headers: string[]
): OoxmlPackage {
  const values = Object.entries(fields).map(([name, value]) => `<n:${name}>${value}</n:${name}>`);
  let rels = `<Relationship Id="rIdX" Type="${OFFICE}/customXml" Target="../customXml/item1.xml"/>`;
  let overrides =
    '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>';
  const headerParts: Record<string, string> = {};
  headers.forEach((content, index) => {
    if (!content) return;
    const file = `header${index + 1}.xml`;
    rels += `<Relationship Id="rIdH${index + 1}" Type="${OFFICE}/header" Target="${file}"/>`;
    overrides += `<Override PartName="/word/${file}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>`;
    headerParts[`word/${file}`] = `<w:hdr xmlns:w="${W}" xmlns:w14="${W14}">${content}</w:hdr>`;
  });
  const read = readOoxmlPackage(
    zipDoc({
      body: `${body}<w:sectPr/>`,
      rels,
      overrides,
      extraXml: {
        ...headerParts,
        'customXml/item1.xml': `<n:form xmlns:n="${NS}">${values.join('')}</n:form>`,
        'customXml/_rels/item1.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/customXmlProps" Target="itemProps1.xml"/></Relationships>`,
        'customXml/itemProps1.xml': `<ds:datastoreItem ds:itemID="${STORE_ID}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs/></ds:datastoreItem>`,
      },
    })
  );
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

function* walk(node: OoxmlNode): Generator<OoxmlNode> {
  yield node;
  if (node.kind !== 'textValue') for (const child of node.children) yield* walk(child);
}

const mainPart = (pkg: OoxmlPackage): OoxmlPart => pkg.parts.get(pkg.mainDocumentPart)!;
const nodesOf = (part: OoxmlPart) => [...walk(part.root)];

/** The text a node shows. A check box shows a `w:sym`, read here by its code point. */
function textOf(node: OoxmlNode): string {
  if (node.kind === 'textValue') return node.value;
  if (node.localName !== 'sym') return node.children.map(textOf).join('');
  const code = node.attributes.find((attribute) => attribute.localName === 'char')?.value ?? '';
  return String.fromCodePoint(Number.parseInt(code, 16));
}

/** What each control shows, and the kinds its `w:sdtContent` holds. */
function copiesIn(part: OoxmlPart): { text: string; holds: string[] }[] {
  return nodesOf(part)
    .filter((node): node is OoxmlElement => node.kind === 'contentControl')
    .map((node) => {
      const inside: readonly OoxmlNode[] = node.children;
      const content = inside.find((child) => child.kind === 'contentControlContent');
      const children: readonly OoxmlNode[] = content ? content.children : [];
      return { text: children.map(textOf).join(''), holds: children.map((child) => child.kind) };
    });
}

const lines = (count: number) =>
  Array.from({ length: count }, (_, i) => paragraph(run(`Line ${i}`))).join('');

const recorder = nodeIndexTestRecorder();

/** Complete index builds and node visits that `act` causes. */
function indexWork(act: () => void): { builds: number; visits: number } {
  recorder.reset();
  act();
  return { builds: recorder.completeBuilds, visits: recorder.completeVisits };
}

// Whole-part work. A few plain lines in each story stand for the part: no edit here reaches them,
// and a walk of the whole part reads each of them once. Every walk reads a node's children. Of the
// walks below, only validation also reads its namespace bindings.

interface PartWork {
  /** Validations of the whole part. Each replaced control costs one, and that is a known cost. */
  readonly validations: number;
  /** All other walks: building a node index, looking for controls, copying every id. */
  readonly walks: number;
}
interface Work {
  /** Complete index builds in all parts, the custom XML part included. */
  readonly indexBuilds: number;
  readonly parts: Readonly<Record<string, PartWork>>;
}

const OWNERS = {
  indexBuilds: 'node index builds (store.node, ooxml-edit.ts#findNode)',
  validations: 'whole-part validations (ooxml-validate.ts#validateOoxmlPart)',
  walks: 'other whole-part walks (an index build, a control search, or a copy of all ids)',
};

/** `pkg` with its lines observed, and a reader for the whole-part work that `act` causes. */
function observe(pkg: OoxmlPackage) {
  type Read = 'children' | 'namespaceBindings';
  const stories = STORIES.filter((name) => pkg.parts.has(name));
  const visits = new Map<string, Map<OoxmlNode, number>>();
  const latest = new Map<string, OoxmlNode>();
  const watch = (line: OoxmlElement, story: string): OoxmlElement => {
    const observed = { ...line };
    const read = (key: Read) => {
      const group = `${story} ${key}`;
      // One walk can read a node several times in a row.
      if (latest.get(group) === line) return;
      latest.set(group, line);
      const counts = visits.get(group) ?? new Map<OoxmlNode, number>();
      visits.set(group, counts.set(line, (counts.get(line) ?? 0) + 1));
    };
    for (const key of ['children', 'namespaceBindings'] as const) {
      const value = line[key];
      Object.defineProperty(observed, key, { enumerable: true, get: () => (read(key), value) });
    }
    return Object.freeze(observed);
  };
  const rebuild = (element: OoxmlElement, story: string): OoxmlElement => {
    const plain = element.children.filter((child) => /^Line \d+$/.test(textOf(child)));
    const chosen = new Set([plain[0], plain[plain.length >> 1], plain.at(-1)]);
    const children = element.children.map((child) => {
      if (child.kind === 'body') return rebuild(child, story);
      return chosen.has(child) ? watch(child as OoxmlElement, story) : child;
    });
    return Object.freeze({ ...element, children }) as OoxmlElement;
  };
  const parts = new Map(pkg.parts);
  for (const story of stories) {
    const part = pkg.parts.get(story)!;
    const root = rebuild(part.root, story);
    // The same nodes under the same ids: what the reader recorded about the part still holds.
    carryReadFacts(part.root, root);
    parts.set(story, Object.freeze({ ...part, root }));
  }
  const walksReading = (story: string, key: Read) =>
    Math.max(0, ...(visits.get(`${story} ${key}`)?.values() ?? []));
  const workOf = (act: () => void): Work => {
    visits.clear();
    latest.clear();
    const indexBuilds = indexWork(act).builds;
    const work = stories.map((story): [string, PartWork] => {
      const validations = walksReading(story, 'namespaceBindings');
      return [story, { validations, walks: walksReading(story, 'children') - validations }];
    });
    return { indexBuilds, parts: Object.fromEntries(work) };
  };
  /**
   * The stories of `live` where a planted walk of the current part is not counted as one walk.
   * An edit that copies the observed lines hides all later work in that story.
   */
  const blindTo = (live: OoxmlPackage) =>
    stories.filter((story) => {
      const part = live.parts.get(story)!;
      const planted = workOf(() => collectNodeIds(part));
      return stories.some((name) => planted.parts[name]!.walks !== (name === story ? 1 : 0));
    });
  return { pkg: { ...pkg, parts } as OoxmlPackage, workOf, blindTo };
}

/** One line for each limit that `action` exceeds. Less work than the limit is never a finding. */
function overLimit(action: string, work: Work, limit: Work): string[] {
  const found: string[] = [];
  const check = (where: string, owner: keyof typeof OWNERS, count: number, most: number) => {
    if (count > most) found.push(`${action}${where}: ${count} ${OWNERS[owner]}, limit ${most}`);
  };
  check('', 'indexBuilds', work.indexBuilds, limit.indexBuilds);
  for (const [name, part] of Object.entries(work.parts)) {
    const most = limit.parts[name] ?? { validations: 0, walks: 0 };
    check(` in ${name}`, 'validations', part.validations, most.validations);
    check(` in ${name}`, 'walks', part.walks, most.walks);
  }
  return found;
}

/** The limit of one action. A part that is not named here gets no walk at all. */
type PartLimit = [validations: number, walks: number];
const limitOf = (indexBuilds: number, ...parts: PartLimit[]): Work => ({
  indexBuilds,
  parts: Object.fromEntries(
    parts.map(([validations, walks], index) => [STORIES[index]!, { validations, walks }])
  ),
});

const table = (content: string) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid><w:tr><w:tc><w:tcPr/>' +
  `${content}</w:tc></w:tr></w:tbl>`;
/**
 * `content` between plain lines, so a walk meets observed lines before and after it. Each line has
 * a valid `w14:paraId`. The first edit of a header copies every paragraph without one, and that
 * copy would no longer be observed.
 */
function among(count: number, content: string): string {
  if (!content) return '';
  let id = 0;
  const identified = () =>
    lines(count).replaceAll(
      '<w:p>',
      () => `<w:p w14:paraId="${(++id).toString(16).padStart(8, '0').toUpperCase()}">`
    );
  return identified() + content + identified();
}
const storyCopies = (pkg: OoxmlPackage) =>
  STORIES.flatMap((name) =>
    pkg.parts.has(name) ? copiesIn(pkg.parts.get(name)!).map(({ text }) => text) : []
  );

/** Insert text at the start of the first control's paragraph, in one transaction. */
function typeInFirst(store: TreeDocumentStore, text = 'x'): void {
  const first = nodesOf(store.part).find((node) => node.kind === 'contentControl')!;
  const inside = [...walk(first)].find((node) => node.kind === 'paragraph');
  const target =
    inside ??
    nodesOf(store.part).find(
      (node) => node.kind === 'paragraph' && [...walk(node)].includes(first)
    )!;
  const result = store.transact((transaction) =>
    transaction.apply({ op: 'insertText', paragraphId: target.id, offset: 1, text })
  );
  expect(result.ok).toBe(true);
}

describe('index work for controls bound to one node', () => {
  const shapes = {
    inline: () => inline('a', 'old'),
    block: () => block('a', 'old'),
    mixed: (index: number) => (index % 2 === 0 ? inline('a', 'old') : block('a', 'old')),
  };

  for (const [name, shape] of Object.entries(shapes)) {
    for (const count of [1, 2, 3, 21]) {
      test(`${count} stale ${name} controls refresh through the index the part already has`, () => {
        const copies = Array.from({ length: count }, (_, index) => shape(index)).join('');
        const pkg = packageOf(lines(200) + copies, { a: 'new' });
        const part = mainPart(pkg);
        findNode(part, part.root.id);
        let refreshed = part;
        const work = indexWork(() => {
          refreshed = refreshBoundContentControls(part, bindingStores(pkg));
        });
        expect(work).toEqual({ builds: 0, visits: 0 });
        expect(copiesIn(refreshed).map(({ text }) => text)).toEqual(Array(count).fill('new'));
      });
    }

    test(`a key in one of many ${name} controls costs the same index work as in one of two`, () => {
      const workWith = (count: number) => {
        const copies = Array.from({ length: count }, (_, index) => shape(index)).join('');
        // The larger case also has more nodes, so this compares index builds and not node visits.
        const pkg = packageOf(copies + lines(200), { a: 'old' });
        const store = new TreeDocumentStore(pkg);
        findNode(store.part, store.part.root.id);
        typeInFirst(store);
        const work = indexWork(() => typeInFirst(store));
        expect(copiesIn(store.part).map(({ text }) => text)).toEqual(Array(count).fill('oxxld'));
        return work.builds;
      };
      const two = workWith(2);
      expect(workWith(21)).toBe(two);
      // An equal count can hide work that both cases do. The part keeps its index, so neither builds.
      expect(two).toBe(0);
    });
  }

  test('an open with stale controls builds no complete index', () => {
    const pkg = packageOf(lines(200) + inline('a', 'old').repeat(5) + block('a', 'old'), {
      a: 'new',
    });
    let opened = pkg;
    const work = indexWork(() => {
      opened = refreshBoundContent(pkg);
    });
    // The reader's ids name their parents, so the lookups need no walk of the part.
    expect(work).toEqual({ builds: 0, visits: 0 });
    // The refreshed part keeps those facts, so the first edit after the open builds none.
    const part = mainPart(opened);
    expect(indexWork(() => findNode(part, part.root.id)).builds).toBe(0);
  });

  test('an open with two stale controls on different nodes builds no complete index', () => {
    const body = lines(200) + inline('a', 'old') + block('b', 'old');
    const pkg = packageOf(body, { a: 'new', b: 'other' });
    let opened = pkg;
    const work = indexWork(() => {
      opened = refreshBoundContent(pkg);
    });
    expect(work).toEqual({ builds: 0, visits: 0 });
    expect(copiesIn(mainPart(opened)).map(({ text }) => text)).toEqual(['new', 'other']);
  });

  test('controls that already show the value keep the part and its index', () => {
    const pkg = packageOf(lines(200) + inline('a', 'same').repeat(3) + block('a', 'same'), {
      a: 'same',
    });
    const part = mainPart(pkg);
    findNode(part, part.root.id);
    const work = indexWork(() => {
      expect(refreshBoundContentControls(part, bindingStores(pkg))).toBe(part);
      findNode(part, part.root.id);
    });
    expect(work.builds).toBe(0);
  });

  test('controls that name a node the store does not hold need no index', () => {
    const pkg = packageOf(lines(200) + inline('gone', 'old') + block('gone', 'old'), { a: 'new' });
    const part = mainPart(pkg);
    const work = indexWork(() => {
      expect(refreshBoundContentControls(part, bindingStores(pkg))).toBe(part);
      expect(refreshBoundContent(pkg)).toBe(pkg);
    });
    expect(work).toEqual({ builds: 0, visits: 0 });
  });

  test('one stale control among settled ones builds no complete index', () => {
    const body = lines(200) + inline('a', 'same') + block('b', 'old') + inline('a', 'same');
    const pkg = packageOf(body, { a: 'same', b: 'new' });
    const part = mainPart(pkg);
    let refreshed = part;
    const work = indexWork(() => {
      refreshed = refreshBoundContentControls(part, bindingStores(pkg));
    });
    expect(work).toEqual({ builds: 0, visits: 0 });
    expect(copiesIn(refreshed).map(({ text }) => text)).toEqual(['same', 'new', 'same']);
  });
});

describe('whole-part work has a fixed limit', () => {
  const copy = {
    inline: (text: string) => inline('a', text),
    block: (text: string) => block('a', text),
    cell: (text: string) => table(inline('a', text)),
  };
  const repeat = (shape: keyof typeof copy, count: number, text: string) =>
    copy[shape](text).repeat(count);

  test('the counters see a planted walk of each kind', () => {
    const { pkg, workOf } = observe(packageOf(among(20, inline('a', 'x')), { a: 'x' }));
    const part = mainPart(pkg);
    const none = limitOf(0, [0, 0]);
    const seen = (act: () => void) => overLimit('plant', workOf(act), none);
    expect(seen(() => collectNodeIds(part))).toEqual([
      `plant in ${BODY_PART}: 1 ${OWNERS.walks}, limit 0`,
    ]);
    expect(seen(() => validateOoxmlPart(part))).toEqual([
      `plant in ${BODY_PART}: 1 ${OWNERS.validations}, limit 0`,
    ]);
    // A part from the reader needs no complete index. A copy of it has no read facts.
    expect(seen(() => findNode(part, part.root.id))).toEqual([]);
    const copied = { ...part, root: { ...part.root } };
    expect(seen(() => findNode(copied, copied.root.id))).toEqual([
      `plant: 1 ${OWNERS.indexBuilds}, limit 0`,
      `plant in ${BODY_PART}: 1 ${OWNERS.walks}, limit 0`,
    ]);
    // The index is there now, so the same question costs nothing.
    expect(seen(() => findNode(copied, copied.root.id))).toEqual([]);
  });

  // Every part with a bound control is searched once and indexed once, whatever its length.
  const opens: [name: string, body: string, header: string, shown: string[], limit: Work][] = [
    ['no bound control', paragraph(run('x')), '', [], limitOf(0, [0, 1])],
    ['1 stale copy', repeat('inline', 1, 'old'), '', ['new'], limitOf(1, [1, 2])],
    ['3 current copies', repeat('inline', 3, 'new'), '', Array(3).fill('new'), limitOf(1, [0, 2])],
    ...(['inline', 'block', 'cell'] as const).flatMap((shape): typeof opens =>
      [2, 6].map((count) => [
        `${count} stale ${shape} copies`,
        repeat(shape, count, 'old'),
        '',
        Array(count).fill('new'),
        limitOf(1, [count, 2]),
      ])
    ),
    [
      '1 stale copy in the body and 1 in the header',
      copy.inline('old'),
      copy.inline('old'),
      ['new', 'new'],
      limitOf(2, [1, 2], [1, 2]),
    ],
    [
      '2 stale copies in the body and 3 in the header',
      copy.cell('old') + copy.block('old'),
      repeat('inline', 3, 'old'),
      Array(5).fill('new'),
      limitOf(2, [2, 2], [3, 2]),
    ],
    [
      'a first control that cannot show the value, then 2 stale copies',
      inline('a', '☐', CHECKBOX) + repeat('inline', 2, 'old'),
      '',
      ['☐', 'new', 'new'],
      limitOf(1, [2, 2]),
    ],
    [
      'a first control without content, then 2 stale copies',
      paragraph(control('a', '').replace('<w:sdtContent></w:sdtContent>', '')) +
        repeat('block', 2, 'old'),
      '',
      ['', 'new', 'new'],
      limitOf(1, [2, 2]),
    ],
  ];
  for (const size of [20, 400]) {
    test.each(opens)(`opening %s among ${2 * size} lines`, (name, body, header, shown, limit) => {
      const { pkg, workOf, blindTo } = observe(
        packageOf(among(size, body), { a: 'new' }, among(size, header))
      );
      let opened = pkg;
      const work = workOf(() => {
        opened = refreshBoundContent(pkg);
      });
      expect(storyCopies(opened)).toEqual(shown);
      expect(blindTo(opened)).toEqual([]);
      expect(overLimit(`Opening ${name}, ${2 * size} lines`, work, limit)).toEqual([]);
    });
  }

  function openStore(pkg: OoxmlPackage) {
    const opened = refreshBoundContent(pkg);
    const store = new TreePackageStore(opened, mainPart(opened));
    /** Type one character into control `at` of a story, or into a line with no control. */
    const type = (where: 'body' | 'header' | 'outside', at = 0) => {
      const story = where === 'header' ? HEADER_PART : BODY_PART;
      const nodes = nodesOf(store.currentPackage().parts.get(story)!);
      const paragraphs = nodes.filter((node) => node.kind === 'paragraph');
      const control = nodes.filter((node) => node.kind === 'contentControl')[at]!;
      const target =
        where === 'outside'
          ? paragraphs[1]!
          : // The paragraph in the control, or else the one around it.
            (paragraphs.find((node) => [...walk(control)].includes(node)) ??
            paragraphs.find((node) => [...walk(node)].includes(control))!);
      const scope =
        where === 'header'
          ? ({ kind: 'headerFooter', rId: 'rIdH1' } as const)
          : ({ kind: 'body' } as const);
      const op = { op: 'insertText', paragraphId: target.id, offset: 1, text: 'x' } as const;
      return () => {
        const result = store.transact(scope, (transaction) => {
          transaction.apply(op);
        });
        if (!result.ok) throw new Error(result.reason);
      };
    };
    return { store, type };
  }

  // The first key can still build what the open left out. Each later key keeps those indexes, so
  // the one cost that is left is the validation for each copy it rewrites.
  const keys: [name: string, 'body' | 'header' | 'outside', string, string, limit: Work][] = [
    ['outside 3 copies', 'outside', repeat('inline', 3, 'ab'), '', limitOf(0, [0, 0])],
    ['in the only copy', 'body', repeat('inline', 1, 'ab'), '', limitOf(0, [0, 0])],
    ...(['inline', 'block', 'cell'] as const).flatMap((shape): typeof keys =>
      [2, 3, 7].map((count) => [
        `in 1 of ${count} ${shape} copies`,
        'body',
        repeat(shape, count, 'ab'),
        '',
        limitOf(0, [count - 1, 0]),
      ])
    ),
    [
      'in 1 of 2 body copies, 1 in the header',
      'body',
      repeat('inline', 2, 'ab'),
      copy.inline('ab'),
      limitOf(0, [1, 0], [1, 0]),
    ],
    [
      'in the body copy, 3 in the header',
      'body',
      copy.cell('ab'),
      repeat('inline', 3, 'ab'),
      limitOf(0, [0, 0], [3, 0]),
    ],
    [
      'in the header copy, 3 in the body',
      'header',
      repeat('block', 3, 'ab'),
      copy.inline('ab'),
      limitOf(0, [3, 0], [0, 0]),
    ],
  ];
  for (const size of [20, 400]) {
    test.each(keys)(`a key %s among ${2 * size} lines`, (name, where, body, header, limit) => {
      const { pkg, workOf, blindTo } = observe(
        packageOf(among(size, body), { a: 'ab' }, among(size, header))
      );
      const { store, type } = openStore(pkg);
      type(where)();
      expect(blindTo(store.currentPackage())).toEqual([]);
      for (const value of where === 'outside' ? ['ab', 'ab'] : ['axxb', 'axxxb']) {
        const work = workOf(type(where));
        const shown = storyCopies(store.currentPackage());
        expect(shown).toEqual(Array(shown.length).fill(value));
        expect(overLimit(`A key ${name}, ${2 * size} lines`, work, limit)).toEqual([]);
      }
    });
  }

  // Undo brings back the parts from before the edit. Their indexes moved on with that edit, so the
  // next key can build one for each part that it changes.
  type Step = 'body' | 'header' | 'undo' | 'redo';
  const oneInBody = [copy.inline('ab'), repeat('inline', 2, 'ab')] as const;
  const oneInHeader = [repeat('inline', 2, 'ab'), copy.inline('ab')] as const;
  const none = limitOf(0, [0, 0]);
  const histories: [string, readonly [string, string], Step[], string[], limits: Work[]][] = [
    [
      'a body key, Undo, a body key',
      oneInBody,
      ['body', 'undo', 'body'],
      ['axb', 'ab', 'axb'],
      [limitOf(1, [0, 1], [2, 1]), none, limitOf(2, [0, 0], [2, 1])],
    ],
    [
      'a body key, Undo, a header key',
      oneInBody,
      ['body', 'undo', 'header'],
      ['axb', 'ab', 'axb'],
      [limitOf(1, [0, 1], [2, 1]), none, limitOf(2, [1, 0], [2, 1])],
    ],
    [
      'a header key, Undo, a body key',
      oneInBody,
      ['header', 'undo', 'body'],
      ['axb', 'ab', 'axb'],
      [limitOf(1, [1, 1], [2, 1]), none, limitOf(1, [0, 0], [2, 0])],
    ],
    [
      'two header keys, two Undos, a body key',
      oneInBody,
      ['header', 'header', 'undo', 'undo', 'body'],
      ['axb', 'axxb', 'axb', 'ab', 'axb'],
      [
        limitOf(1, [1, 1], [2, 1]),
        limitOf(0, [1, 0], [1, 0]),
        none,
        none,
        limitOf(1, [0, 0], [2, 0]),
      ],
    ],
    [
      'a body key, Undo, Redo, a body key',
      oneInBody,
      ['body', 'undo', 'redo', 'body'],
      ['axb', 'ab', 'axb', 'axxb'],
      [limitOf(1, [0, 1], [2, 1]), none, none, limitOf(0, [0, 0], [2, 0])],
    ],
    [
      'a header key, Undo, a header key',
      oneInHeader,
      ['header', 'undo', 'header'],
      ['axb', 'ab', 'axb'],
      [limitOf(1, [2, 1], [1, 1]), none, limitOf(1, [2, 0], [0, 0])],
    ],
  ];
  for (const size of [20, 400]) {
    test.each(histories)(
      `%s among ${2 * size} lines`,
      (name, [body, header], steps, shown, limits) => {
        const { pkg, workOf, blindTo } = observe(
          packageOf(among(size, body), { a: 'ab' }, among(size, header))
        );
        const { store, type } = openStore(pkg);
        steps.forEach((step, index) => {
          const act =
            step === 'undo'
              ? () => store.undo()
              : step === 'redo'
                ? () => store.redo()
                : type(step);
          const work = workOf(act);
          expect(storyCopies(store.currentPackage())).toEqual(Array(3).fill(shown[index]));
          expect(overLimit(`Step ${index + 1} of ${name}`, work, limits[index]!)).toEqual([]);
          expect(blindTo(store.currentPackage())).toEqual([]);
        });
      }
    );
  }

  test.each([20, 400])('two values in two headers, Undo between keys, %p lines twice', (size) => {
    const b = inline('b', 'cd');
    const header = among(size, copy.inline('ab') + copy.block('ab') + b);
    const { pkg, workOf, blindTo } = observe(
      packageOf(among(size, copy.inline('ab') + b), { a: 'ab', b: 'cd' }, header, header)
    );
    const { store, type } = openStore(pkg);
    // The first key moves the index of each header to the new header. Undo brings back the old
    // headers without one. The key in `b` then builds three: two for them, one for the custom XML.
    const steps: [name: string, act: () => unknown, a: string, b: string, limit: Work][] = [
      ['A key in a', type('body', 0), 'axb', 'cd', limitOf(1, [0, 1], [2, 1], [2, 1])],
      ['Undo', () => store.undo(), 'ab', 'cd', limitOf(0)],
      ['A key in b', type('body', 1), 'ab', 'cxd', limitOf(3, [0, 0], [1, 1], [1, 1])],
    ];
    for (const [name, act, first, second, limit] of steps) {
      const before = store.currentPackage().parts;
      const work = workOf(act);
      const after = store.currentPackage();
      const inHeader = [first, first, second];
      expect(storyCopies(after)).toEqual([first, second, ...inHeader, ...inHeader]);
      expect(textOf(after.parts.get(STORE_PART)!.root)).toBe(first + second);
      for (const part of [...STORIES, STORE_PART])
        expect(after.parts.get(part)).not.toBe(before.get(part));
      expect(blindTo(after)).toEqual([]);
      expect(overLimit(`${name}, ${2 * size} lines`, work, limit)).toEqual([]);
    }
  });

  test.each([20, 400])('a key next to a copy that holds another copy, %p lines twice', (size) => {
    const outer = paragraph(control('a', control('a', run('abcd'))));
    const { pkg, workOf, blindTo } = observe(
      packageOf(
        among(size, outer + copy.inline('abcd')),
        { a: 'abcd' },
        among(size, repeat('inline', 2, 'abcd'))
      )
    );
    const { store, type } = openStore(pkg);
    expect(storyCopies(store.currentPackage())).toEqual(Array(5).fill('abcd'));
    const work = workOf(type('body', 2));
    // The outer copy is rebuilt whole, so the inner one is gone and costs nothing.
    expect(storyCopies(store.currentPackage())).toEqual(Array(4).fill('axbcd'));
    expect(textOf(store.currentPackage().parts.get(STORE_PART)!.root)).toBe('axbcd');
    expect(blindTo(store.currentPackage())).toEqual([]);
    expect(overLimit(`A key, ${2 * size} lines`, work, limitOf(1, [1, 1], [2, 1]))).toEqual([]);
  });

  test.each([20, 400])('a key after an update from another participant, %p lines twice', (size) => {
    const file = () =>
      packageOf(among(size, repeat('inline', 3, 'ab')), { a: 'ab' }, among(size, copy.block('ab')));
    const author = openStore(file());
    author.type('body')();
    // Another participant builds its own nodes, so it has no index for them yet.
    const own = (node: OoxmlNode): OoxmlNode =>
      Object.freeze(
        node.kind === 'textValue'
          ? { ...node }
          : ({ ...node, children: Object.freeze(node.children.map(own)) } as OoxmlNode)
      );
    const sent = author.store.currentPackage();
    const parts = new Map(sent.parts);
    for (const [name, part] of parts)
      parts.set(name, Object.freeze({ ...part, root: own(part.root) as OoxmlElement }));
    const { pkg: update, workOf, blindTo } = observe({ ...sent, parts });

    const peer = openStore(file());
    // The two participants share no node, before the update or after it.
    const nodesIn = (pkg: OoxmlPackage) => [...pkg.parts.values()].flatMap(nodesOf);
    const authored = new Set(nodesIn(sent));
    const shared = () => nodesIn(peer.store.currentPackage()).filter((node) => authored.has(node));
    expect(shared()).toEqual([]);
    expect(peer.store.publishRemotePackage(update, { origin: 'remote' }).ok).toBe(true);
    expect(shared()).toEqual([]);
    expect(storyCopies(peer.store.currentPackage())).toEqual(Array(4).fill('axb'));
    expect(blindTo(peer.store.currentPackage())).toEqual([]);

    const first = workOf(peer.type('body'));
    const second = workOf(peer.type('body'));
    expect(storyCopies(peer.store.currentPackage())).toEqual(Array(4).fill('axxxb'));
    expect(blindTo(peer.store.currentPackage())).toEqual([]);
    // The first key indexes the body, the header and the custom XML part, once each. It also looks
    // for the controls in each story, because all the nodes are new here.
    const cold = limitOf(3, [2, 2], [1, 2]);
    expect(overLimit(`The first key after an update, ${2 * size} lines`, first, cold)).toEqual([]);
    const warm = limitOf(0, [2, 0], [1, 0]);
    expect(overLimit(`The second key after an update, ${2 * size} lines`, second, warm)).toEqual(
      []
    );
  });
});

describe('a part whose node ids repeat', () => {
  /** `part` rebuilt by hand, with the node `target` under the id of another node. */
  function withRepeatedId(part: OoxmlPart, target: OoxmlNode, id: string): OoxmlPart {
    const copy = (node: OoxmlNode): OoxmlNode => {
      const own = node === target ? { ...node, id } : node;
      if (own.kind === 'textValue') return own;
      return { ...own, children: own.children.map(copy) } as OoxmlNode;
    };
    return { ...part, root: copy(part.root) as OoxmlElement };
  }
  const runs = (part: OoxmlPart) => nodesOf(part).filter((node) => node.kind === 'run');

  test('a repeat outside the controls refuses every refresh', () => {
    const body = lines(3) + inline('a', 'old') + block('a', 'old');
    const pkg = packageOf(body, { a: 'new' });
    const [first, second] = runs(mainPart(pkg));
    const part = withRepeatedId(mainPart(pkg), second!, first!.id);
    findNode(part, part.root.id);
    expect(cachedUniqueNode(part.root, part.root.id)).toBeUndefined();
    // Validation refuses each rebuilt part, so the part stays as it was.
    expect(refreshBoundContentControls(part, bindingStores(pkg))).toBe(part);
    expect(validateOoxmlPart(part).ok).toBe(false);
  });

  test.each([20, 400])(
    'a refused refresh costs one index for each control, %p lines twice',
    (size) => {
      const pkg = packageOf(among(size, inline('a', 'old').repeat(3)), { a: 'new' });
      const [first, second] = runs(mainPart(pkg));
      const repeated = withRepeatedId(mainPart(pkg), second!, first!.id);
      const { pkg: observed, workOf } = observe(withPart(pkg, repeated));
      let opened = observed;
      const work = workOf(() => {
        opened = refreshBoundContent(observed);
      });
      expect(opened).toBe(observed);
      // The refused part takes the index with it, so the next control has to build another one.
      const limit = limitOf(3, [3, 4]);
      expect(overLimit(`Opening 3 refused copies, ${2 * size} lines`, work, limit)).toEqual([]);
    }
  );

  test('a repeat that the first refresh replaces leaves every control refreshed', () => {
    const body = lines(3) + inline('a', 'old') + block('a', 'old') + inline('a', 'old');
    const pkg = packageOf(body, { a: 'new' });
    const all = runs(mainPart(pkg));
    const part = withRepeatedId(mainPart(pkg), all[3]!, all[0]!.id);
    findNode(part, part.root.id);
    expect(cachedUniqueNode(part.root, part.root.id)).toBeUndefined();
    const refreshed = refreshBoundContentControls(part, bindingStores(pkg));
    expect(validateOoxmlPart(refreshed).ok).toBe(true);
    expect(copiesIn(refreshed)).toEqual([
      { text: 'new', holds: ['run'] },
      { text: 'new', holds: ['paragraph'] },
      { text: 'new', holds: ['run'] },
    ]);

    // The ids are unique now, but the index keeps its mark. The next refresh still reads it.
    expect(cachedUniqueNode(refreshed.root, refreshed.root.id)).toBeUndefined();
    const stores = bindingStores(packageOf('', { a: 'next' }));
    let again = refreshed;
    const work = indexWork(() => {
      again = refreshBoundContentControls(refreshed, stores);
    });
    expect(work.builds).toBe(0);
    expect(copiesIn(again).map(({ text }) => text)).toEqual(['next', 'next', 'next']);
  });
});

describe('a cell merge that moves content to an earlier row', () => {
  // This part has unique ids, unlike the parts above. The merge can still mark some of them as
  // repeated in the index that it leaves. The refresh reads that index and builds no other.
  test('refreshes every control without building another index', () => {
    const cell = (text: string) => `<w:tc><w:tcPr/>${paragraph(run(text))}</w:tc>`;
    const table =
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>' +
      `<w:tr>${cell('a1')}${cell('b1')}</w:tr><w:tr>${cell('a2')}${cell('b2')}</w:tr></w:tbl>`;
    const pkg = packageOf(inline('a', 'old').repeat(2) + block('a', 'old') + table, { a: 'old' });
    const store = new TreeDocumentStore(pkg);
    findNode(store.part, store.part.root.id);
    const nodes = nodesOf(store.part);
    const cells = nodes.filter((node) => node.kind === 'tableCell').map((node) => node.id);
    const merged = store.transact((transaction) =>
      transaction.apply({
        op: 'mergeTableCells',
        tableId: nodes.find((node) => node.kind === 'table')!.id,
        cellIds: [cells[0]!, cells[2]!],
      })
    );
    expect(merged.ok).toBe(true);
    const { part } = store;
    expect(validateOoxmlPart(part).ok).toBe(true);
    const stores = bindingStores(packageOf('', { a: 'new' }));
    let refreshed = part;
    const work = indexWork(() => {
      refreshed = refreshBoundContentControls(part, stores);
    });
    expect(work.builds).toBe(0);
    expect(copiesIn(refreshed)).toEqual([
      { text: 'new', holds: ['run'] },
      { text: 'new', holds: ['run'] },
      { text: 'new', holds: ['paragraph'] },
    ]);
  });
});

describe('each control keeps the content its position allows', () => {
  test('empty controls get a run at run level and a paragraph at block level, in any order', () => {
    const table =
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid><w:tr><w:tc>' +
      `${control('a', '')}${paragraph('')}</w:tc></w:tr></w:tbl>`;
    const parts = [
      paragraph(control('a', '')),
      control('a', ''),
      paragraph(`<w:hyperlink w:anchor="x">${control('a', '')}</w:hyperlink>`),
      table,
      paragraph(control('a', '', CHECKBOX)),
      control('a', '', CHECKBOX),
    ];
    const expected = [['run'], ['paragraph'], ['run'], ['paragraph'], ['run'], ['paragraph']];
    for (const reverse of [false, true]) {
      const order = reverse ? [...parts].reverse() : parts;
      const pkg = refreshBoundContent(packageOf(order.join(''), { a: 'true' }));
      const holds = copiesIn(mainPart(pkg)).map((copy) => copy.holds);
      expect(holds).toEqual(reverse ? [...expected].reverse() : expected);
    }
  });

  test('controls are rebuilt in document order, so each gets the same new node ids', () => {
    // Two participants that open the same file, or replay the same history from the same state,
    // create equal ids. After different local edits, the ids of rebuilt nodes can differ. The ids
    // are taken while a control is rebuilt, right before it is written: text value, `w:t`, `w:r`,
    // then `w:p` at block level.
    const body = paragraph(control('a', '')) + control('b', '') + paragraph(control('a', ''));
    const pkg = packageOf(body, { a: 'one', b: 'two' });
    const refreshed = refreshBoundContentControls(mainPart(pkg), bindingStores(pkg));
    const created = nodesOf(refreshed)
      .filter((node) => node.kind === 'contentControl')
      .map((node) =>
        [...walk(node)].flatMap(({ id }) => {
          const counter = /#paste:(\d+)$/.exec(id)?.[1];
          return counter === undefined ? [] : [Number(counter)];
        })
      );
    // Each list reads from the outermost new node to the text value.
    expect(created).toEqual([
      [2, 1, 0],
      [6, 5, 4, 3],
      [9, 8, 7],
    ]);
  });

  test('one pass creates the ids that a separate pass for each control creates', () => {
    // Separate passes read each position after the earlier replacements. With unique ids, that is
    // an independent answer for the order, the placement, and every new id.
    const nested = `<w:sdt><w:sdtPr><w:richText/></w:sdtPr><w:sdtContent>${block('a', 'old')}</w:sdtContent></w:sdt>`;
    const body =
      inline('a', 'old') +
      control('b', '') +
      inline('b', 'North', COMBO) +
      nested +
      block('a', 'old');
    const pkg = packageOf(body, { a: 'one', b: 's' });
    const stores = bindingStores(pkg);
    const together = refreshBoundContentControls(mainPart(pkg), stores);
    let separate = mainPart(packageOf(body, { a: 'one', b: 's' }));
    const bound = nodesOf(separate).filter(
      (node): node is OoxmlElement => node.kind === 'contentControl'
    );
    for (const { id } of bound) {
      const live = findNode(separate, id) as OoxmlElement;
      if (contentControlPropertiesOf(live).dataBinding)
        separate = refreshBoundContentControls(separate, stores, [live]);
    }
    const nodes = (part: OoxmlPart) =>
      nodesOf(part).map((node) => [
        node.id,
        node.kind,
        node.kind === 'textValue' ? node.value : node.localName,
      ]);
    expect(nodes(together)).toEqual(nodes(separate));
  });

  test('each supported type shows one stored value by its own rules', () => {
    const body =
      inline('region', 'old') +
      inline('region', 'North', COMBO) +
      block('region', 'North', DROP_DOWN) +
      inline('day', '2020-01-01', DATE) +
      block('day', 'old') +
      inline('done', '☐', CHECKBOX) +
      block('done', 'old');
    const pkg = refreshBoundContent(
      packageOf(body, { region: 's', day: '2026-03-04', done: 'true' })
    );
    const texts = copiesIn(mainPart(pkg)).map(({ text }) => text);
    expect(texts).toEqual(['s', 'South', 'South', '2026-03-04', '2026-03-04', '☒', 'true']);
  });

  test('a control that cannot place the value keeps its content between two that can', () => {
    const body = inline('a', 'old') + inline('a', '☐', CHECKBOX) + block('a', 'old');
    const pkg = refreshBoundContent(packageOf(body, { a: 'neither' }));
    const copies = copiesIn(mainPart(pkg));
    expect(copies.map(({ text }) => text)).toEqual(['neither', '☐', 'neither']);
    expect(copies.map(({ holds }) => holds)).toEqual([['run'], ['run'], ['paragraph']]);
  });

  test('controls inside an unbound control, a cell and another bound control', () => {
    const unbound =
      `<w:sdt><w:sdtPr><w:richText/></w:sdtPr><w:sdtContent>${block('a', 'old')}` +
      `${inline('a', 'old')}</w:sdtContent></w:sdt>`;
    const nested = paragraph(control('a', run('old') + control('a', run('inner'))));
    const pkg = packageOf(unbound + nested + block('b', 'old'), { a: 'new', b: 'other' });
    const texts = copiesIn(mainPart(refreshBoundContent(pkg))).map(({ text }) => text);
    // The outer bound control's content is rebuilt whole, so the inner control is gone.
    expect(texts).toEqual(['newnew', 'new', 'new', 'new', 'other']);
  });
});

describe('edits, history and saved files', () => {
  const body =
    inline('a', 'one') + lines(3) + block('a', 'one') + inline('b', 'two') + inline('a', 'one');

  test('undo and redo move every copy and the store together', () => {
    const store = new TreeDocumentStore(packageOf(body, { a: 'one', b: 'two' }));
    const state = () => ({
      copies: copiesIn(store.part).map(({ text }) => text),
      store: textOf(store.package.parts.get(STORE_PART)!.root),
    });
    const before = state();
    const saved = serializeOoxmlPart(store.part);
    typeInFirst(store, 'X');
    const after = { copies: ['oXne', 'oXne', 'two', 'oXne'], store: 'oXnetwo' };
    expect(state()).toEqual(after);
    const holds = copiesIn(store.part).map((copy) => copy.holds);
    expect(holds).toEqual([['run'], ['paragraph'], ['run'], ['run']]);
    store.undo();
    expect(state()).toEqual(before);
    expect(serializeOoxmlPart(store.part)).toBe(saved);
    store.redo();
    expect(state()).toEqual(after);
    typeInFirst(store, 'Y');
    expect(state().copies).toEqual(['oYXne', 'oYXne', 'two', 'oYXne']);
  });

  test('an edited file reopens with every copy in step', () => {
    const store = new TreeDocumentStore(packageOf(body, { a: 'one', b: 'two' }));
    typeInFirst(store, 'X');
    const reopened = readOoxmlPackage(writeOoxmlPackage(store.package));
    if (!reopened.ok) throw new Error(reopened.reason);
    // The saved copies agree with the saved store, so the open has nothing to refresh.
    expect(refreshBoundContent(reopened.package)).toBe(reopened.package);
    expect(copiesIn(mainPart(reopened.package))).toEqual(copiesIn(store.part));
  });
});
