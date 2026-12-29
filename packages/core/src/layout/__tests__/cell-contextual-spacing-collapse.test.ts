// `w:contextualSpacing` (CT_OnOff, ECMA-376 Part 1 §17.3.1.9) between two paragraphs of one style
// in one table cell. The space it removes is subtracted from the space between the paragraphs.
// When only the first paragraph sets it, the gap is the part of the next space before
// (`w:spacing`, CT_Spacing, Part 1 §17.3.1.33) that exceeds the removed space after.
//
// With `w:doNotUseHTMLParagraphAutoSpacing` (CT_OnOff, Part 4 §14.8.3.15) the gaps add up, so each
// removal is independent. In legacy modes (CT_CompatSetting, Part 1 §17.15.3.4),
// `w:allowSpaceOfSameStyleInTable` (CT_OnOff, Part 4 §14.8.3.2) ignores contextual spacing.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import type { BlockFragmentRecord, SemanticLayout } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = WML_NAMESPACE_URI;
const LINE = 14;
const measurer = createFixedMeasurer(6, LINE);

function read(xml: string, name: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const STYLES = read(
  `<w:styles xmlns:w="${W}"><w:docDefaults><w:pPrDefault><w:pPr>` +
    '<w:spacing w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Other"><w:name w:val="Other"/></w:style></w:styles>',
  '/word/styles.xml'
).root;
const ADDITIVE = '<w:doNotUseHTMLParagraphAutoSpacing/>';
const ALLOW = '<w:allowSpaceOfSameStyleInTable/>';
const cascade = (compat = '', mode?: number) =>
  buildStyleCascadeTable(
    STYLES,
    undefined,
    read(
      `<w:settings xmlns:w="${W}"><w:compat>${compat}` +
        (mode === undefined
          ? ''
          : '<w:compatSetting w:name="compatibilityMode" ' +
            `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/>`) +
        '</w:compat></w:settings>',
      '/word/settings.xml'
    ).root
  );

interface Para {
  readonly text: string;
  readonly before?: number;
  readonly after?: number;
  readonly on?: boolean;
  readonly style?: string;
}
/** The size at which the fixed measurer gives a line of `LINE`. */
const SIZED = '<w:rPr><w:sz w:val="22"/></w:rPr>';
/** Spacing in twips. */
const para = ({ text, before = 0, after = 0, on = false, style }: Para) =>
  `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}` +
  `<w:spacing w:before="${before}" w:after="${after}"/>${on ? '<w:contextualSpacing/>' : ''}` +
  `${SIZED}</w:pPr><w:r>${SIZED}<w:t>${text}</w:t></w:r></w:p>`;
const table = (...cells: readonly string[]) =>
  '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
  cells
    .map(
      (cell) => `<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${cell}</w:tc></w:tr>`
    )
    .join('') +
  '</w:tbl>';
const END = para({ text: 'end' });
const load = (body: string) =>
  read(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, '/word/document.xml');

let revision = 0;
function lay(
  part: OoxmlPart,
  options: {
    readonly styleCascade?: ReturnType<typeof cascade>;
    readonly mode?: number;
    readonly height?: number;
    readonly session?: ReturnType<typeof createLayoutSession>;
    readonly cache?: ReturnType<typeof createParagraphLayoutCache>;
  } = {}
): SemanticLayout {
  const { mode, height = 2000, styleCascade = cascade(), ...reuse } = options;
  return layoutSemanticDocument(part, ++revision, {
    measurer,
    styleCascade,
    ...(mode === undefined ? {} : { compatibilityMode: mode }),
    geometry: { width: 400, height, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    ...reuse,
  });
}

/** The top of each line by its text, through every nested table. */
function tops(blocks: readonly BlockFragmentRecord[], found = new Map<string, number>()) {
  for (const block of blocks) {
    if (block.kind === 'table') {
      for (const row of block.rows) for (const cell of row.cells) tops(cell.blocks, found);
    } else if (block.kind === 'paragraph') {
      for (const line of block.lines) {
        found.set(line.spans.map((span) => span.text).join(''), line.box.y);
      }
    }
  }
  return found;
}

function gap(layout: SemanticLayout, first: string, second: string): number {
  const at = tops(layout.pages[0]!.fragments);
  const from = at.get(first);
  const to = at.get(second);
  if (from === undefined || to === undefined) throw new Error(`No line reads ${first}, ${second}`);
  return Math.round((to - from - LINE) * 1000) / 1000;
}

/** Space before of the second paragraph and space after of the first one, in twips. */
const PAIRS = [
  [0, 0],
  [0, 120],
  [120, 0],
  [60, 120],
  [120, 120],
  [120, 60],
  [120, 240],
] as const;

type Flags = 'neither' | 'next' | 'previous' | 'both';
const pair = (id: string, flags: Flags, before: number, after: number) =>
  para({ text: `a${id}`, after, on: flags === 'previous' || flags === 'both' }) +
  para({ text: `b${id}`, before, on: flags === 'next' || flags === 'both' });

/** The gap of each pair, in points; each pair fills one cell. */
function pairGaps(flags: Flags, compat = '', mode?: number, wrap = (cell: string) => cell) {
  const cells = PAIRS.map(([before, after], index) =>
    wrap(pair(String(index), flags, before, after))
  );
  const layout = lay(load(table(...cells) + END), { styleCascade: cascade(compat, mode), mode });
  return PAIRS.map((_, index) => gap(layout, `a${index}`, `b${index}`));
}

const COLLAPSED: Record<Flags, readonly number[]> = {
  neither: [0, 6, 6, 6, 6, 6, 12],
  next: [0, 6, 0, 6, 6, 3, 12],
  previous: [0, 0, 6, 0, 0, 3, 0],
  both: [0, 0, 0, 0, 0, 0, 0],
};
const ADDED: Record<Flags, readonly number[]> = {
  neither: [0, 6, 6, 9, 12, 9, 18],
  next: [0, 6, 0, 6, 6, 3, 12],
  previous: [0, 0, 6, 3, 6, 6, 6],
  both: [0, 0, 0, 0, 0, 0, 0],
};
const FLAGS: readonly Flags[] = ['neither', 'next', 'previous', 'both'];
const LEGACY_MODES = [undefined, 11, 12, 14] as const;

describe('two paragraphs of one style in one cell', () => {
  for (const mode of [...LEGACY_MODES, 15]) {
    for (const flags of FLAGS) {
      test(`contextual spacing on ${flags}, mode ${mode ?? 'absent'}`, () => {
        expect(pairGaps(flags, '', mode)).toEqual([...COLLAPSED[flags]]);
        expect(pairGaps(flags, ADDITIVE, mode)).toEqual([...ADDED[flags]]);
        // Only legacy modes read the setting that ignores contextual spacing in cells.
        const allowed = mode === 15 ? flags : 'neither';
        expect(pairGaps(flags, ALLOW, mode)).toEqual([...COLLAPSED[allowed]]);
        expect(pairGaps(flags, ALLOW + ADDITIVE, mode)).toEqual([...ADDED[allowed]]);
      });
    }
  }

  test('applies in a nested table', () => {
    expect(pairGaps('previous', '', undefined, (cell) => table(cell) + END)).toEqual([
      ...COLLAPSED.previous,
    ]);
  });
});

describe('where the removed space does not apply', () => {
  test('a paragraph of another style keeps the larger space', () => {
    const cell =
      para({ text: 'a', after: 60, on: true }) + para({ text: 'b', before: 120, style: 'Other' });
    expect(gap(lay(load(table(cell) + END)), 'a', 'b')).toBe(6);
  });

  test('only the next paragraph collapses against it', () => {
    const cell =
      para({ text: 'a', after: 240, on: true }) +
      para({ text: 'b', before: 60 }) +
      para({ text: 'c', before: 120 });
    const layout = lay(load(table(cell) + END));
    expect(gap(layout, 'a', 'b')).toBe(0);
    expect(gap(layout, 'b', 'c')).toBe(6);
  });

  test('the next row starts without it', () => {
    const second = (after: number) => {
      const rows = table(para({ text: 'a', after, on: true }), para({ text: 'b', before: 120 }));
      return gap(lay(load(rows + END)), 'a', 'b');
    };
    expect(second(240)).toBe(second(0));
  });
});

test('a row that splits between the paragraphs keeps the remaining space before', () => {
  // One line fits on each 20pt page, so the second paragraph starts on the second page.
  const top = (before: number, after: number, flags: Flags) => {
    const layout = lay(load(table(pair('', flags, before, after)) + END), { height: 20 });
    const at = tops(layout.pages[1]!.fragments).get('b');
    if (at === undefined) throw new Error('The second paragraph is not on the second page');
    return at;
  };
  expect(top(120, 60, 'previous') - top(0, 0, 'previous')).toBeCloseTo(3, 6);
  expect(top(60, 120, 'previous') - top(0, 0, 'previous')).toBeCloseTo(0, 6);
});

test('edits to the first paragraph match a new layout', () => {
  function paragraphsOf(node: OoxmlNode): OoxmlElement[] {
    if (node.kind === 'textValue') return [];
    if (node.kind === 'paragraph') return [node];
    return node.children.flatMap(paragraphsOf);
  }
  const styleCascade = cascade();
  const reuse = { session: createLayoutSession(), cache: createParagraphLayoutCache() };
  let part = load(table(pair('0', 'previous', 120, 60), pair('1', 'previous', 120, 60)) + END);
  const paragraphId = paragraphsOf(part.root)[0]!.id;
  lay(part, { styleCascade, ...reuse });

  const spacing = (after: string) => ({ localName: 'spacing', attributes: { before: '0', after } });
  const on = { localName: 'contextualSpacing' };
  const steps = [
    { properties: [spacing('60')], expected: 6 },
    { properties: [spacing('60'), on], expected: 3 },
    { properties: [spacing('240'), on], expected: 0 },
    { properties: [spacing('0'), on], expected: 6 },
  ];
  for (const { properties, expected } of steps) {
    const edit = applyTreeOp(part, { op: 'setParagraphProperties', paragraphId, properties });
    if (!edit.ok) throw new Error(edit.reason);
    part = edit.part;
    const warm = lay(part, { styleCascade, ...reuse });
    expect(gap(warm, 'a0', 'b0')).toBe(expected);
    expect([...tops(warm.pages[0]!.fragments)]).toEqual([
      ...tops(lay(part, { styleCascade }).pages[0]!.fragments),
    ]);
  }
});
