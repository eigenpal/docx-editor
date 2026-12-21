// Text frame and floating table admission after edits and during a sliced open.
//
// A paragraph is part of a text frame when its `w:pPr` holds `w:framePr` (CT_FramePr, ECMA-376
// Part 1 §17.3.1.11). A table floats when its `w:tblPr` holds `w:tblpPr` (CT_TblPPr, §17.4.57).
// The admission check reads only the blocks that a recent block list does not share, and the
// anchor walk skips the paragraphs of a body without a positioned table. Each layout here must
// equal a complete layout of the same tree.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  TreeDocumentStore,
  type OoxmlElement,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { createLayoutSession, type LayoutSession } from '../layout-session.ts';
import {
  hasParagraphFrames,
  withoutRecentBlockListsForTest,
} from '../paragraph-frame-exclusion.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { PageRecord } from '../semantic-records.ts';
import { buildStyleCascadeTable, type StyleCascadeTable } from '../style-cascade.ts';
import { positionedTableAnchors } from '../table-float-position.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);

function read(xml: string, name: string, contentType: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function load(body: string): OoxmlPart {
  return read(
    `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`,
    '/word/document.xml',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
  );
}

const STYLES: StyleCascadeTable = buildStyleCascadeTable(
  read(
    `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Boxed">` +
      '<w:name w:val="Boxed"/><w:pPr><w:framePr w:w="2400" w:hSpace="120" w:wrap="around" ' +
      'w:vAnchor="text" w:hAnchor="margin" w:x="0" w:y="0"/></w:pPr></w:style></w:styles>',
    '/word/styles.xml',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml'
  ).root
);
const PLAIN_STYLES: StyleCascadeTable = buildStyleCascadeTable(null);

const FRAME =
  '<w:framePr w:w="2400" w:hSpace="120" w:wrap="around" w:vAnchor="text" w:hAnchor="margin" ' +
  'w:x="0" w:y="0"/>';
const words = (name: string, count = 40) => `${name} `.repeat(count).trim();
const paragraph = (text: string, pPr = '') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const table = (position = '', text = 'cell') =>
  `<w:tbl><w:tblPr>${position}<w:tblW w:w="2000" w:type="dxa"/></w:tblPr>` +
  '<w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr><w:tc>${paragraph(text)}</w:tc></w:tr></w:tbl>`;
const FLOATING =
  '<w:tblpPr w:leftFromText="120" w:rightFromText="120" w:vertAnchor="text" ' +
  'w:horzAnchor="margin" w:tblpXSpec="right" w:tblpY="1"/>';

function bodyOf(part: OoxmlPart): OoxmlElement {
  const body = part.root.children.find((child) => child.kind === 'body');
  if (!body || body.kind === 'textValue') throw new Error('no body');
  return body;
}

function blocksOf(part: OoxmlPart): readonly OoxmlElement[] {
  return bodyOf(part).children.filter(
    (child): child is OoxmlElement => child.kind === 'paragraph' || child.kind === 'table'
  );
}

/** The plain answer: a paragraph whose typed `w:pPr` holds `w:framePr`. */
const framedByScan = (blocks: readonly OoxmlElement[]) =>
  blocks.some(
    (block) =>
      block.kind === 'paragraph' &&
      block.children.some(
        (child) =>
          child.kind === 'paragraphProperties' &&
          child.children.some((property) => property.localName === 'framePr')
      )
  );

describe('frame admission reads only the blocks a recent list does not share', () => {
  const pool = blocksOf(
    load(
      Array.from({ length: 24 }, (_, index) => paragraph(`p${index}`)).join('') +
        paragraph('framed a', FRAME) +
        paragraph('framed b', FRAME) +
        table()
    )
  );
  const plain = pool.slice(0, 24);
  const framed = pool.slice(24, 26);
  const other = pool[26]!;

  test('appending, changing and removing one paragraph do not recheck its neighbors', () => {
    let reads = 0;
    const counted = (block: OoxmlElement) =>
      new Proxy(block, {
        get(target, key) {
          if (key === 'children') reads++;
          return Reflect.get(target, key);
        },
      });
    const blocks = plain.map(counted);
    expect(hasParagraphFrames(blocks, undefined)).toBe(false);
    expect(reads).toBe(blocks.length);
    reads = 0;
    const longer = [...blocks, counted(plain[0]!)];
    expect(hasParagraphFrames(longer, undefined)).toBe(false);
    expect(reads).toBe(1);
    const changed = [...longer];
    changed[12] = counted(plain[0]!);
    expect(hasParagraphFrames(changed, undefined)).toBe(false);
    expect(reads).toBe(2);
    expect(
      hasParagraphFrames(
        changed.filter((_, i) => i !== 12),
        undefined
      )
    ).toBe(false);
    expect(reads).toBe(2);
    const withFrame = [...changed];
    withFrame[12] = counted(framed[0]!);
    expect(hasParagraphFrames(withFrame, undefined)).toBe(true);
    expect(reads).toBe(3);
  });

  test('growing prefixes, edits and other stories give the plain answer', () => {
    let seed = 7;
    const random = (bound: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % bound;
    };
    const pick = () => {
      const roll = random(10);
      if (roll === 0) return framed[random(framed.length)]!;
      if (roll === 1) return other;
      return plain[random(plain.length)]!;
    };
    let list: OoxmlElement[] = Array.from({ length: 30 }, () => plain[random(plain.length)]!);
    const headerStory = [plain[0]!, framed[0]!];
    let checked = 0;
    for (let step = 0; step < 2_000; step += 1) {
      const action = random(7);
      const next = [...list];
      if (action === 0) next[random(next.length)] = pick();
      else if (action === 1) next.splice(random(next.length + 1), 0, pick());
      else if (action === 2 && next.length > 1) next.splice(random(next.length), 1);
      else if (action === 3) next.length = Math.max(1, random(next.length + 1));
      else if (action === 4) next.push(...Array.from({ length: random(6) }, pick));
      else if (action === 5) {
        // A header story between two body passes.
        expect(hasParagraphFrames([...headerStory], undefined)).toBe(true);
        expect(hasParagraphFrames([plain[1]!], undefined)).toBe(false);
      } else {
        // Remove every frame, as an edit that clears `w:framePr`.
        for (const [index, block] of next.entries())
          if (framed.includes(block)) next[index] = plain[index % plain.length]!;
      }
      list = next;
      // A sliced open reads growing prefixes of one list.
      const prefix = list.slice(0, Math.ceil(list.length / 2));
      expect(hasParagraphFrames(prefix, undefined)).toBe(framedByScan(prefix));
      expect(hasParagraphFrames(list, undefined)).toBe(framedByScan(list));
      checked += 1;
    }
    expect(checked).toBe(2_000);
  });

  test('a frame in a shared head or tail, or only in the changed blocks', () => {
    const base = [...plain.slice(0, 10)];
    expect(hasParagraphFrames(base, undefined)).toBe(false);
    const middle = [...base];
    middle[5] = framed[0]!;
    expect(hasParagraphFrames(middle, undefined)).toBe(true);
    const tail = [...middle];
    tail[0] = plain[20]!;
    expect(hasParagraphFrames(tail, undefined)).toBe(true);
    const cleared = [...tail];
    cleared[5] = plain[5]!;
    expect(hasParagraphFrames(cleared, undefined)).toBe(false);
    expect(hasParagraphFrames([...cleared, framed[1]!], undefined)).toBe(true);
    expect(hasParagraphFrames([], undefined)).toBe(false);
  });

  test('a style that sets `w:framePr` admits every list', () => {
    expect(hasParagraphFrames([plain[0]!], STYLES)).toBe(true);
    expect(hasParagraphFrames([plain[0]!], PLAIN_STYLES)).toBe(false);
  });
});

describe('positioned table anchors', () => {
  const prepared = (part: OoxmlPart) =>
    blocksOf(part).map((block) =>
      block.kind === 'table'
        ? ({ kind: 'table', table: block } as const)
        : ({
            kind: 'paragraph',
            paragraph: block,
            props:
              block.children.find((child) => child.kind === 'paragraphProperties')?.children ?? [],
          } as never)
    );
  const anchors = (body: string) =>
    positionedTableAnchors(prepared(load(body)), 450, undefined, 'all-markup', undefined, 15).map(
      (anchor) => [anchor.sourceIndex, anchor.float.vertAnchor]
    );

  test('a body without a positioned table has none', () => {
    expect(anchors(paragraph('a') + table() + paragraph('b', FRAME) + paragraph('c'))).toEqual([]);
  });

  test('a positioned table after an in-flow table anchors on the next block in flow', () => {
    expect(
      anchors(table() + paragraph('a') + table(FLOATING) + paragraph('b', FRAME) + table())
    ).toEqual([[2, 'text']]);
    expect(anchors(table(FLOATING) + table(FLOATING) + paragraph('a'))).toEqual([
      [0, 'text'],
      [1, 'text'],
    ]);
  });
});

interface LayoutCase {
  readonly name: string;
  readonly body: string;
  readonly styles: StyleCascadeTable;
  readonly edits: readonly ((store: TreeDocumentStore) => void)[];
  /** Whether the last layout places a text frame. */
  readonly framedAtEnd: boolean;
}

/** A complete layout, with frame admission reading every block. */
function completeLayout(part: OoxmlPart, styles: StyleCascadeTable, revision: number) {
  return withoutRecentBlockListsForTest(() => layout(structuredClone(part), styles, revision));
}

function layout(
  part: OoxmlPart,
  styles: StyleCascadeTable,
  revision: number,
  session?: LayoutSession
): readonly PageRecord[] {
  return layoutSemanticDocument(part, revision, {
    measurer,
    styleCascade: styles,
    compatibilityMode: 15,
    geometry: { width: 400, height: 300, margin: { top: 20, right: 20, bottom: 20, left: 20 } },
    ...(session ? { session } : {}),
  }).pages;
}

const paragraphId = (store: TreeDocumentStore, text: string) => {
  const found = bodyOf(store.part).children.find(
    (child) => child.kind === 'paragraph' && JSON.stringify(child).includes(text)
  );
  if (!found) throw new Error(`no paragraph ${text}`);
  return found.id;
};

const typeInto = (text: string) => (store: TreeDocumentStore) =>
  store.transact((tx) =>
    tx.apply({ op: 'insertText', paragraphId: paragraphId(store, text), offset: 0, text: 'x ' })
  );
const deleteFrom = (text: string) => (store: TreeDocumentStore) =>
  store.transact((tx) =>
    tx.apply({ op: 'deleteText', paragraphId: paragraphId(store, text), start: 0, end: 3 })
  );
/** Insert a framed paragraph after the paragraph that holds `text`. */
const addFrameAfter = (text: string, frameText: string) => (store: TreeDocumentStore) => {
  const host = paragraphId(store, text);
  const fragment = blocksOf(load(paragraph('') + paragraph(frameText, FRAME) + paragraph('')));
  const length = JSON.stringify(
    bodyOf(store.part).children.find((child) => child.id === host)
  ).match(new RegExp(`"(${text}[^"]*)"`))![1]!.length;
  store.transact((tx) =>
    tx.apply({ op: 'insertFragment', paragraphId: host, offset: length, blocks: fragment })
  );
  expect(framedByScan(blocksOf(store.part))).toBe(true);
};
const removeBlock = (text: string) => (store: TreeDocumentStore) => {
  store.transact((tx) => tx.apply({ op: 'deleteBlock', blockId: paragraphId(store, text) }));
  expect(framedByScan(blocksOf(store.part))).toBe(false);
};

const framedPages = (pages: readonly PageRecord[]) =>
  pages.some((page) =>
    page.fragments.some((fragment) => fragment.kind === 'paragraph' && fragment.positionedFrame)
  );

const CASES: readonly LayoutCase[] = [
  {
    name: 'a frame-free body that gains and loses a text frame',
    body:
      paragraph(words('alpha')) +
      table() +
      paragraph('anchor text') +
      paragraph(words('beta')) +
      paragraph(words('gamma')),
    styles: PLAIN_STYLES,
    edits: [
      typeInto('alpha'),
      addFrameAfter('anchor text', 'boxed one'),
      typeInto('beta'),
      typeInto('boxed one'),
      removeBlock('boxed one'),
      deleteFrom('gamma'),
      addFrameAfter('anchor text', 'boxed two'),
    ],
    framedAtEnd: true,
  },
  {
    name: 'a text frame, a floating table and their anchors',
    body:
      paragraph(words('alpha')) +
      paragraph('boxed text', FRAME) +
      paragraph(words('beta')) +
      table(FLOATING, 'floating cell') +
      paragraph(words('gamma')) +
      paragraph(words('delta')),
    styles: PLAIN_STYLES,
    edits: [
      typeInto('alpha'),
      typeInto('boxed text'),
      typeInto('gamma'),
      deleteFrom('beta'),
      removeBlock('boxed text'),
      typeInto('delta'),
    ],
    framedAtEnd: false,
  },
  {
    name: 'a frame from a paragraph style',
    body:
      paragraph(words('alpha')) +
      paragraph('styled box', '<w:pStyle w:val="Boxed"/>') +
      paragraph(words('beta')) +
      paragraph(words('gamma')),
    styles: STYLES,
    edits: [typeInto('alpha'), typeInto('styled box'), deleteFrom('gamma')],
    framedAtEnd: true,
  },
];

describe('an edited layout equals a complete layout', () => {
  for (const testCase of CASES)
    test(testCase.name, () => {
      const store = new TreeDocumentStore(load(testCase.body));
      const session = createLayoutSession();
      // Cold: the first layout of a session.
      expect(layout(store.part, testCase.styles, 1, session)).toEqual(
        completeLayout(store.part, testCase.styles, 1)
      );
      let pages: readonly PageRecord[] = [];
      for (const [index, edit] of testCase.edits.entries()) {
        edit(store);
        const revision = index + 2;
        // Warm: the session's previous pages and checkpoints.
        pages = layout(store.part, testCase.styles, revision, session);
        expect(pages).toEqual(completeLayout(store.part, testCase.styles, revision));
      }
      expect(framedPages(pages)).toBe(testCase.framedAtEnd);
    });
});
