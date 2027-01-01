// Many floating tables or text frames move each other: text that wraps around one moves the next.
// A pass over every page settled two or three pages of such a chain, so the work grew with the
// square of the page count. A long document reached the pass limit, and then each edit ran to the
// limit again. The pages now settle a few at a time (`exclusion-window-settle.ts`).

import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test';
import { WML_NAMESPACE_URI, type OoxmlElement } from '../../store/package/ooxml-tree.ts';
import { knownDrawingFreeBlocks } from '../inline-drawing-source.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import type { LayoutBox } from '../semantic-records.ts';
import {
  createFixedMeasurer,
  layoutSemanticDocument,
  observeExclusionLayoutPassesForTest,
} from '../semantic-layout.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

type Kind = 'table' | 'frame' | 'page-table';

/** A repeatable sequence of numbers below `limit`. */
function sequence(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * limit);
  };
}

function words(count: number, next: (limit: number) => number): string {
  return Array.from({ length: count }, () => 'abcdefghij'.slice(0, 2 + next(8))).join(' ');
}

function cell(next: (limit: number) => number): string {
  return `<w:tc><w:tcPr><w:tcW w:w="1200" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${words(2, next)}</w:t></w:r></w:p></w:tc>`;
}

/**
 * A w:tblpPr table (CT_TblPPr, ECMA-376 Part 1 §17.4.57) or a w:framePr frame (CT_FramePr,
 * §17.3.1.11). In a `page-table` document each ninth table sits at a fixed place on the page of
 * its anchor. Such a table can push the anchor to the next page and follow it there.
 */
function floating(kind: Kind, index: number, next: (limit: number) => number): string {
  const side = index % 3 ? 'right' : 'left';
  if (kind === 'frame')
    return (
      `<w:p><w:pPr><w:framePr w:w="2400" w:hSpace="180" w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="${side}" w:y="1"/></w:pPr>` +
      `<w:r><w:t>${words(9, next)}</w:t></w:r></w:p>`
    );
  const onPage = kind === 'page-table' && index % 9 === 0;
  return (
    '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" ' +
    `w:vertAnchor="${onPage ? 'page' : 'text'}" w:horzAnchor="margin" w:tblpXSpec="${side}" w:tblpY="${onPage ? 4000 + next(5000) : 1}"/>` +
    '<w:tblW w:w="3600" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>' +
    `<w:tr>${cell(next)}${cell(next)}</w:tr><w:tr>${cell(next)}${cell(next)}</w:tr></w:tbl>`
  );
}

interface Block {
  readonly before: string;
  readonly text: string;
}

function blocksOf(kind: Kind, count: number, seed: number): Block[] {
  const next = sequence(seed);
  return Array.from({ length: count }, (_, index) => ({
    before: index % 4 === 0 ? floating(kind, index, next) : '',
    text: words(40 + next(60), next),
  }));
}

const partOf = (blocks: readonly Block[]) =>
  load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${blocks
      .map(({ before, text }) => `${before}<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
      .join('')}</w:body></w:document>`
  );

const cache = createParagraphLayoutCache();
const measurer = createFixedMeasurer(6, 14);
const layout = (
  blocks: readonly Block[],
  revision: number,
  session = createLayoutSession()
): ReturnType<typeof layoutSemanticDocument> => {
  const part = partOf(blocks);
  // An editor gives the drawing context for every document, also without a drawing.
  return layoutSemanticDocument(part, revision, {
    measurer,
    cache,
    compatibilityMode: 15,
    inlineDrawingLayout: layoutContext(part),
    session,
  });
};

function countPasses<T>(run: () => T): { result: T; passes: number } {
  let passes = 0;
  const stop = observeExclusionLayoutPassesForTest(() => {
    passes += 1;
  });
  try {
    return { result: run(), passes };
  } finally {
    stop();
  }
}

describe('a long document whose floating objects move each other', () => {
  let warnings: Mock<typeof console.warn>;
  beforeEach(() => {
    warnings = spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warnings.mockRestore());

  /** The pieces of text that a first layout measures. No cache hides a repeated line break. */
  const measuredText = (count: number): number => {
    let measured = 0;
    layoutSemanticDocument(partOf(blocksOf('table', count, 1)), 1, {
      measurer: {
        ...measurer,
        measure: (text, style) => {
          measured += 1;
          return measurer.measure(text, style);
        },
      },
      compatibilityMode: 15,
      session: createLayoutSession(),
    });
    return measured;
  };

  test('takes work in proportion to its length', () => {
    const short = measuredText(100);
    const long = measuredText(300);
    expect(short).toBeGreaterThan(0);
    // Three times the text. A pass over every page for each few pages takes about nine times.
    expect(long / short).toBeLessThan(4.5);
  }, 30_000);

  for (const kind of ['table', 'frame', 'page-table'] as const) {
    test(`settles, and lays an edit out as a fresh layout does (${kind})`, () => {
      const blocks = blocksOf(kind, 240, 5);
      const session = createLayoutSession();
      expect(layout(blocks, 1, session).pages.length).toBeGreaterThan(25);
      const next = sequence(3);
      for (let edit = 0; edit < 3; edit += 1) {
        const at = next(blocks.length);
        blocks[at] = { ...blocks[at]!, text: `${blocks[at]!.text} ${words(1 + next(12), next)}` };
        const edited = layout(blocks, edit + 2, session);
        expect(edited.pages).toEqual(layout(blocks, edit + 2).pages);
      }
      expect(warnings).not.toHaveBeenCalled();
    }, 30_000);
  }

  /**
   * Tables below their anchors, and tables that a negative `w:tblpY` lifts over the lines before
   * their anchors. `first` starts each paragraph, and changes no width.
   */
  function raised(seed: number, first: string): Block[] {
    const next = sequence(seed);
    const pick = <T>(values: readonly T[]): T => values[next(values.length)]!;
    const table = (): string => {
      const position =
        `w:topFromText="${pick([0, 0, 200])}" w:bottomFromText="${pick([0, 100])}" ` +
        `w:tblpXSpec="${pick(['left', 'right'])}" w:tblpY="${pick([1, 300, -300, -700])}"`;
      return (
        '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" ' +
        `w:vertAnchor="text" w:horzAnchor="margin" ${position}/>` +
        '<w:tblW w:w="2400" w:type="dxa"/></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>' +
        `${`<w:tr>${cell(next)}${cell(next)}</w:tr>`.repeat(1 + next(4))}</w:tbl>`
      );
    };
    return Array.from({ length: 100 }, (_, index) => ({
      before: index % 4 === 0 ? table() : '',
      text: `${first} ${words(40 + next(60), next)}`,
    }));
  }

  // Parts of five documents, so that each part stays far below the time limit on a slow machine.
  test.each([1, 6, 11, 16])(
    'settles on lines that a pass over every page keeps (documents from %i)',
    (from) => {
      // Pages that move together add one rounded distance to each line.
      const place = ({ x, y, width, height }: LayoutBox) =>
        [x, y, width, height].map((value) => value.toFixed(6)).join(' ');
      const lines = (pages: ReturnType<typeof layout>['pages']) =>
        pages.map((page) =>
          page.fragments.map((block) => [
            place(block.box),
            ...(block.kind === 'paragraph' ? block.lines.map((line) => place(line.box)) : []),
          ])
        );
      for (let seed = from; seed < from + 5; seed += 1) {
        const session = createLayoutSession();
        const settled = layout(raised(seed, 'x'), 1, session);
        expect(settled.pages.length).toBeGreaterThan(10);
        // Each paragraph is new and as wide as before, so no pass can start in the middle.
        const again = countPasses(() => layout(raised(seed, 'y'), 2, session));
        expect(lines(again.result.pages)).toEqual(lines(settled.pages));
        expect(again.passes).toBe(1);
      }
    },
    30_000
  );

  test('an object near the end changes no page before it', () => {
    // The first windows end before this object. It is still later than every table in them.
    for (let seed = 1; seed <= 3; seed += 1) {
      const blocks = blocksOf('table', 100, seed);
      const before = layout(blocks, 1).pages;
      const late = blocks[94]!;
      blocks[94] = { ...late, before: late.before + floating('frame', 0, sequence(seed)) };
      const after = layout(blocks, 1).pages;
      expect(before.length).toBeGreaterThan(10);
      expect(after.slice(0, 10)).toEqual(before.slice(0, 10));
    }
  }, 30_000);

  test('keeps the layout after an edit that moves no line', () => {
    const blocks = blocksOf('table', 240, 1);
    const session = createLayoutSession();
    layout(blocks, 1, session);
    const text = blocks[100]!.text;
    blocks[100] = { ...blocks[100]!, text: `${text.startsWith('b') ? 'c' : 'b'}${text.slice(1)}` };
    expect(countPasses(() => layout(blocks, 2, session)).passes).toBe(1);
  }, 30_000);
});

test('a table that an edit made new still counts as a table without a picture', () => {
  const table = (cellContent: string): OoxmlElement => {
    const body = load(
      `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body><w:tbl><w:tr><w:tc><w:p><w:r>${cellContent}</w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`
    ).root.children[0] as OoxmlElement;
    return body.children[0] as OoxmlElement;
  };
  const wp = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
  const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const PICTURE = `<w:drawing><wp:inline xmlns:wp="${wp}"><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="p"/><a:graphic xmlns:a="${a}"><a:graphicData uri="x"/></a:graphic></wp:inline></w:drawing>`;
  // An edit copies the nodes from the table down to the edited text.
  const copied = (node: OoxmlElement): OoxmlElement =>
    ({
      ...node,
      children: node.children.map((child) => ('children' in child ? copied(child) : child)),
    }) as OoxmlElement;
  expect(knownDrawingFreeBlocks([copied(table('<w:t>text</w:t>'))])).toBe(true);
  expect(knownDrawingFreeBlocks([copied(table(PICTURE))])).toBe(false);
});
