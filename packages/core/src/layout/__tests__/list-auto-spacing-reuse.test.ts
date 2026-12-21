// A typing pass reuses the prepared entries of every block the edit did not touch. The list
// spacing resolver must not read their w:spacing (CT_Spacing, ECMA-376 Part 1 §17.3.1.33)
// again, and its answer must still follow a changed neighbor, as w:numPr (CT_NumPr,
// §17.3.1.19) and w:contextualSpacing (CT_OnOff, §17.3.1.9) require.

import { expect, test } from 'bun:test';
import type { OoxmlProperty } from '../../store/store/tree-op-types.ts';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import type { TreeDocOp } from '../../store/store/tree-op-types.ts';
import type { OoxmlPart } from '../../store/package/ooxml-tree.ts';
import { resolveListAutoSpacing } from '../list-auto-spacing.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

let reads = 0;
/** Property lists that count each element read, as `paragraphSpacing` iterates them. */
function counted(props: OoxmlProperty[]): readonly OoxmlProperty[] {
  return new Proxy(props, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
      return Reflect.get(target, key, receiver);
    },
  });
}

const AUTO: OoxmlProperty = {
  localName: 'spacing',
  attributes: { before: '100', beforeAutospacing: '1', after: '100', afterAutospacing: '1' },
};

interface Entry {
  readonly kind: 'paragraph';
  readonly props: readonly OoxmlProperty[];
  readonly spacing: { readonly before: number; readonly after: number };
  readonly contextualSpacing: boolean;
  readonly styleId: string | null;
  readonly listItem?: { readonly numId: string };
}

const item = (numId?: string): Entry => ({
  kind: 'paragraph',
  props: counted([AUTO]),
  spacing: { before: 14, after: 14 },
  contextualSpacing: false,
  styleId: null,
  ...(numId ? { listItem: { numId } } : {}),
});

/** The same entries as new objects, so nothing can come from an earlier answer. */
const fresh = (blocks: readonly Entry[]) =>
  blocks.map((block) => ({ ...block, props: [...block.props] }));

test('a second pass over the same entries reads no paragraph properties', () => {
  const blocks = Array.from({ length: 64 }, () => item('1'));
  reads = 0;
  const first = resolveListAutoSpacing(blocks);
  expect(reads).toBeGreaterThan(0);
  reads = 0;
  const second = resolveListAutoSpacing(blocks);
  expect(reads).toBe(0);
  second.forEach((entry, index) => expect(entry).toBe(first[index]!));
  expect(second).toEqual(resolveListAutoSpacing(fresh(blocks)));
});

/** Two lists, a contextual style, and plain paragraphs below a contextual paragraph. */
function mixed(length: number): Entry[] {
  return Array.from({ length }, (_, index): Entry => {
    const shape = index % 9;
    if (shape === 4 || shape === 5)
      return { ...item(), contextualSpacing: true, styleId: 'Clause' };
    if (shape === 6) return item();
    return item(shape < 4 ? '1' : '2');
  });
}

// The caller keeps the results of each pass as the next pass's prepared entries. So the
// first edit after opening sees the opening results, not the entries that opening read.
test('the first pass after opening reads no paragraph properties', () => {
  for (const blocks of [Array.from({ length: 64 }, () => item('1')), mixed(90)]) {
    const opened = resolveListAutoSpacing(blocks);
    expect(opened.some((entry, index) => entry !== blocks[index])).toBe(true);
    reads = 0;
    const first = resolveListAutoSpacing(opened);
    expect(reads).toBe(0);
    first.forEach((entry, index) => expect(entry).toBe(opened[index]!));
    expect(first).toEqual(resolveListAutoSpacing(fresh(blocks)));
  }
});

test('the first edit after opening reads only the edited entry and its neighbors', () => {
  const blocks = mixed(90);
  const opened = resolveListAutoSpacing(blocks);
  const edited = [...opened];
  edited[37] = item('2');
  reads = 0;
  const first = resolveListAutoSpacing(edited);
  expect(reads).toBe(3 * 2);
  expect(first).toEqual(resolveListAutoSpacing(fresh(edited)));
  reads = 0;
  const next = [...first];
  next[37] = item('2');
  resolveListAutoSpacing(next);
  expect(reads).toBe(3 * 2);
});

test('multiple columns reuse the raw entries when the next pass starts before spacing', () => {
  // A section with multiple columns (w:cols, CT_Columns, ECMA-376 Part 1 §17.6.4)
  // starts with its original blocks, even when their neighbors gained spacing.
  let visits = 0;
  const clause = () => ({ ...item(), contextualSpacing: true, styleId: 'Clause' });
  const plain = {
    ...item(),
    spacing: {
      get before() {
        visits++;
        return 14;
      },
      after: 14,
    },
  };
  const raw = [clause(), clause(), plain];
  const first = resolveListAutoSpacing(raw, 12, undefined, false);
  expect(first[1]).not.toBe(raw[1]);
  expect(first[2]).toBe(plain);
  expect(visits).toBeGreaterThan(0);
  visits = 0;
  const next = resolveListAutoSpacing(raw, 12, undefined, false);
  expect(visits).toBe(0);
  expect(next).toEqual(resolveListAutoSpacing(fresh(raw)));
});

test('a replaced entry reads itself and its two neighbors again', () => {
  const blocks = Array.from({ length: 64 }, () => item('1'));
  resolveListAutoSpacing(blocks);
  const edited = [...blocks];
  edited[30] = item('1');
  reads = 0;
  const result = resolveListAutoSpacing(edited);
  // Each list paragraph reads its one property twice: outer and inner spacing.
  expect(reads).toBe(3 * 2);
  expect(result).toEqual(resolveListAutoSpacing(fresh(edited)));
});

test('a neighbor that joins the list changes the answer', () => {
  const blocks = [item(), item('1'), item('1')];
  const before = resolveListAutoSpacing(blocks);
  // Automatic spacing between items of one list collapses (§17.3.1.33 w:beforeAutospacing).
  expect(before[1]!.spacing.before).toBeGreaterThan(0);
  expect(before[1]!.spacing.after).toBe(0);
  const joined = [item('1'), blocks[1]!, blocks[2]!];
  const after = resolveListAutoSpacing(joined);
  expect(after[1]!.spacing.before).toBe(0);
  expect(after).toEqual(resolveListAutoSpacing(fresh(joined)));
  // The same holds below: the last item keeps its space after until a list item follows it.
  expect(after[2]!.spacing.after).toBeGreaterThan(0);
  const extended = [...joined, item('1')];
  expect(resolveListAutoSpacing(extended)[2]!.spacing.after).toBe(0);
  // The paragraph that opens the section suppresses its automatic space before.
  const opening = resolveListAutoSpacing(joined.slice(1));
  expect(opening[0]!.spacing.before).toBe(0);
  expect(opening).toEqual(resolveListAutoSpacing(fresh(joined.slice(1))));
});

test('a different line unit or style table reads the properties again', () => {
  const blocks = Array.from({ length: 8 }, () => item('1'));
  resolveListAutoSpacing(blocks, 12);
  reads = 0;
  resolveListAutoSpacing(blocks, 18);
  expect(reads).toBe(8 * 2);
  reads = 0;
  resolveListAutoSpacing(blocks, 18, buildStyleCascadeTable(null));
  expect(reads).toBe(8 * 2);
});

/** Resolves `kept` between two neighbors that nothing else holds after this returns. */
function resolveBetweenDropped(kept: Entry): WeakRef<object>[] {
  const above = item('2');
  const below = item('1');
  resolveListAutoSpacing([above, kept, below]);
  return [new WeakRef(above), new WeakRef(below)];
}

/** Crosses the job boundary that keeps WeakRef targets alive, then collects. */
async function collect(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    Bun.gc(true);
  }
}

// The memo keys each answer by its neighbors. A paragraph that stays in the document must
// not keep the earlier versions of its edited neighbors alive.
test('a remembered answer does not keep its neighbors alive', async () => {
  const kept = item('1');
  const neighbors = resolveBetweenDropped(kept);
  await collect();
  expect(neighbors.map((neighbor) => neighbor.deref())).toEqual([undefined, undefined]);
  expect(kept.kind).toBe('paragraph');
});

// A collected neighbor must not count as no neighbor: the paragraph that opens or closes
// the section has a different answer (§17.3.1.33 w:beforeAutospacing, w:afterAutospacing).
test('a collected neighbor does not match the start or end of the section', async () => {
  const kept = item('1');
  const between = resolveBetweenDropped(kept);
  await collect();
  expect(between.map((neighbor) => neighbor.deref())).toEqual([undefined, undefined]);
  const alone = resolveListAutoSpacing([kept]);
  expect(alone).toEqual(resolveListAutoSpacing(fresh([kept])));
  expect(alone[0]!.spacing.before).toBe(0);
  expect(alone[0]!.spacing.after).toBeGreaterThan(0);
});

function read(xml: string, name: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

let revision = 0;
const pages = (part: OoxmlPart, options: Parameters<typeof layoutSemanticDocument>[2]) =>
  layoutSemanticDocument(part, ++revision, options).pages.map((page) =>
    page.fragments.map((fragment) =>
      fragment.kind === 'paragraph'
        ? { id: fragment.paragraphId, box: fragment.box, spacing: fragment.spacing }
        : { kind: fragment.kind }
    )
  );

test('typing, splitting, and joining in a list match a fresh layout', () => {
  const styles = buildStyleCascadeTable(
    read(
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Clause">` +
        '<w:pPr><w:contextualSpacing/><w:spacing w:before="120" w:after="240"/></w:pPr></w:style></w:styles>',
      '/word/styles.xml'
    ).root
  );
  const numberingIndex = buildNumberingIndex(
    read(
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
        '<w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>' +
        '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
      '/word/numbering.xml'
    ).root
  );
  const listed = (text: string) =>
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' +
    `<w:spacing w:before="100" w:beforeAutospacing="1" w:after="100" w:afterAutospacing="1"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const clause = (text: string) =>
    `<w:p><w:pPr><w:pStyle w:val="Clause"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const body = Array.from({ length: 40 }, (_, index) =>
    index % 5 === 4 ? clause(`Clause ${index}`) : listed(`Item ${index} text`)
  ).join('');
  let part = read(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
    '/word/document.xml'
  );
  const measurer = createFixedMeasurer(5, 12);
  const session = createLayoutSession();
  const options = { measurer, session, numberingIndex, styleCascade: styles };
  layoutSemanticDocument(part, ++revision, options);
  const paragraphs = () => {
    const root = part.root.children[0]!;
    if (root.kind === 'textValue') throw new Error('Missing body');
    return root.children.filter((node) => node.kind === 'paragraph');
  };
  const edits: ((ids: string[]) => TreeDocOp)[] = [
    (ids) => ({ op: 'insertText', paragraphId: ids[12]!, offset: 0, text: 'word '.repeat(200) }),
    (ids) => ({ op: 'insertText', paragraphId: ids[12]!, offset: 1000, text: 'q' }),
    (ids) => ({ op: 'splitParagraph', paragraphId: ids[3]!, offset: 2 }),
    (ids) => ({ op: 'joinParagraphs', firstId: ids[8]!, secondId: ids[9]! }),
    (ids) => ({ op: 'joinParagraphs', firstId: ids[3]!, secondId: ids[4]! }),
  ];
  for (const edit of edits) {
    const result = applyTreeOp(part, edit(paragraphs().map((node) => node.id)));
    if (!result.ok) throw new Error(result.reason);
    part = result.part;
    expect(pages(part, options)).toEqual(
      pages(part, {
        measurer,
        numberingIndex,
        styleCascade: styles,
        session: createLayoutSession(),
      })
    );
  }
});

test('a generated mixed document matches a fresh layout from the first key on', () => {
  const styles = buildStyleCascadeTable(
    read(
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Clause">` +
        '<w:pPr><w:contextualSpacing/><w:spacing w:before="120" w:after="240"/></w:pPr></w:style></w:styles>',
      '/word/styles.xml'
    ).root
  );
  const level =
    '<w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
    '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>';
  const numberingIndex = buildNumberingIndex(
    read(
      `<w:numbering xmlns:w="${W}">` +
        `<w:abstractNum w:abstractNumId="0">${level}</w:abstractNum>` +
        `<w:abstractNum w:abstractNumId="1">${level}</w:abstractNum>` +
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
        '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
      '/word/numbering.xml'
    ).root
  );
  const auto =
    '<w:spacing w:before="100" w:beforeAutospacing="1" w:after="100" w:afterAutospacing="1"/>';
  const listed = (numId: string, text: string) =>
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>${auto}</w:pPr>` +
    `<w:r><w:t>${text}</w:t></w:r></w:p>`;
  const clause = (text: string) =>
    `<w:p><w:pPr><w:pStyle w:val="Clause"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const plain = (text: string) =>
    `<w:p><w:pPr><w:spacing w:before="80" w:after="80"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const table =
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
    '<w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const body = Array.from({ length: 120 }, (_, index) => {
    const shape = index % 12;
    if (shape === 4 || shape === 5) return clause(`Clause ${index}`);
    if (shape === 6) return plain(`Plain ${index}`);
    if (shape === 11) return table;
    return listed(shape < 4 ? '1' : '2', `Item ${index} text`);
  }).join('');
  let part = read(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
    '/word/document.xml'
  );
  const measurer = createFixedMeasurer(5, 12);
  const session = createLayoutSession();
  const options = { measurer, session, numberingIndex, styleCascade: styles };
  layoutSemanticDocument(part, ++revision, options);
  const children = () => {
    const root = part.root.children[0]!;
    if (root.kind === 'textValue') throw new Error('Missing body');
    return root.children;
  };
  const paragraphIds = () =>
    children()
      .filter((node) => node.kind === 'paragraph')
      .map((node) => node.id);
  const edits: (() => TreeDocOp)[] = [
    // The first key after opening, next to a contextual paragraph.
    () => ({ op: 'insertText', paragraphId: paragraphIds()[43]!, offset: 0, text: 'q' }),
    () => ({
      op: 'insertText',
      paragraphId: paragraphIds()[44]!,
      offset: 0,
      text: 'word '.repeat(80),
    }),
    () => ({ op: 'splitParagraph', paragraphId: paragraphIds()[30]!, offset: 3 }),
    () => ({ op: 'joinParagraphs', firstId: paragraphIds()[52]!, secondId: paragraphIds()[53]! }),
    () => ({ op: 'setListNumbering', paragraphId: paragraphIds()[60]!, numId: '1', level: 0 }),
    () => ({ op: 'setListNumbering', paragraphId: paragraphIds()[61]!, numId: null }),
    () => ({
      op: 'setParagraphProperties',
      paragraphId: paragraphIds()[70]!,
      properties: [{ localName: 'pStyle', attributes: { val: 'Clause' } }],
    }),
    () => ({ op: 'deleteBlock', blockId: paragraphIds()[80]! }),
    () => {
      const tableNode = children().find((node, index) => index > 40 && node.kind === 'table');
      if (!tableNode) throw new Error('Missing table');
      return { op: 'deleteBlock', blockId: tableNode.id };
    },
    () => ({ op: 'insertText', paragraphId: paragraphIds()[2]!, offset: 0, text: 'far ' }),
  ];
  for (const edit of edits) {
    const result = applyTreeOp(part, edit());
    if (!result.ok) throw new Error(result.reason);
    part = result.part;
    expect(pages(part, options)).toEqual(
      pages(part, {
        measurer,
        numberingIndex,
        styleCascade: styles,
        session: createLayoutSession(),
      })
    );
  }
});

test('style and list changes beside a contextual paragraph match a fresh layout', () => {
  const styles = buildStyleCascadeTable(
    read(
      `<w:styles xmlns:w="${W}">` +
        '<w:style w:type="paragraph" w:styleId="Clause"><w:pPr><w:contextualSpacing/>' +
        '<w:spacing w:before="120" w:after="240"/></w:pPr></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Note"><w:pPr><w:contextualSpacing/>' +
        '<w:spacing w:before="60" w:after="60"/></w:pPr></w:style></w:styles>',
      '/word/styles.xml'
    ).root
  );
  const numberingIndex = buildNumberingIndex(
    read(
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
        '<w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>' +
        '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
      '/word/numbering.xml'
    ).root
  );
  const listed = (text: string) =>
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' +
    '<w:spacing w:before="100" w:beforeAutospacing="1" w:after="100" w:afterAutospacing="1"/></w:pPr>' +
    `<w:r><w:t>${text}</w:t></w:r></w:p>`;
  const clause = (text: string) =>
    `<w:p><w:pPr><w:pStyle w:val="Clause"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const body = [
    clause('A'),
    clause('B'),
    '<w:p><w:r><w:t>C</w:t></w:r></w:p>',
    listed('D'),
    clause('E'),
    listed('F'),
  ]
    .join('')
    .repeat(30);
  let part = read(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
    '/word/document.xml'
  );
  const measurer = createFixedMeasurer(5, 12);
  const options = {
    measurer,
    session: createLayoutSession(),
    numberingIndex,
    styleCascade: styles,
  };
  layoutSemanticDocument(part, ++revision, options);
  const ids = () => {
    const root = part.root.children[0]!;
    if (root.kind === 'textValue') throw new Error('Missing body');
    return root.children.filter((node) => node.kind === 'paragraph').map((node) => node.id);
  };
  const style = (paragraphId: string, val: string): TreeDocOp => ({
    op: 'setParagraphProperties',
    paragraphId,
    properties: [{ localName: 'pStyle', attributes: { val } }],
  });
  const edits: ((paragraphs: string[]) => TreeDocOp)[] = [
    (paragraphs) => style(paragraphs[62]!, 'Clause'),
    (paragraphs) => style(paragraphs[67]!, 'Clause'),
    (paragraphs) => style(paragraphs[61]!, 'Note'),
    (paragraphs) => ({ op: 'setListNumbering', paragraphId: paragraphs[64]!, numId: null }),
    (paragraphs) => ({
      op: 'setListNumbering',
      paragraphId: paragraphs[64]!,
      numId: '1',
      level: 0,
    }),
    (paragraphs) => ({ op: 'deleteBlock', blockId: paragraphs[70]! }),
    (paragraphs) => ({ op: 'insertText', paragraphId: paragraphs[90]!, offset: 0, text: 'q' }),
  ];
  for (const edit of edits) {
    const result = applyTreeOp(part, edit(ids()));
    if (!result.ok) throw new Error(result.reason);
    part = result.part;
    expect(pages(part, options)).toEqual(
      pages(part, {
        measurer,
        numberingIndex,
        styleCascade: styles,
        session: createLayoutSession(),
      })
    );
  }
});
