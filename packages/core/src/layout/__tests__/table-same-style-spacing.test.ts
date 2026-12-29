// `w:allowSpaceOfSameStyleInTable` (CT_OnOff in CT_Compat, ECMA-376 Part 4 §14.8.3.2): in legacy
// modes (CT_CompatSetting, Part 1 §17.15.3.4), paragraphs in table cells ignore
// `w:contextualSpacing` (CT_OnOff, Part 1 §17.3.1.9), from a style or direct. Mode 15 ignores the
// setting. Paragraphs outside tables, and documents without the setting, keep contextual spacing.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { compatibilityProfileFromSettings } from '../compatibility/compatibility-profile.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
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
const FLAG = '<w:allowSpaceOfSameStyleInTable/>';
const flagged = (value: string) => `<w:allowSpaceOfSameStyleInTable w:val="${value}"/>`;
/** The modes that read the setting; `undefined` declares no mode. */
const LEGACY_MODES = [undefined, 11, 12, 14] as const;

function read(xml: string, name: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const CS = '<w:contextualSpacing/>';
const SIZED = '<w:rPr><w:sz w:val="22"/></w:rPr>';
const STYLES = read(
  `<w:styles xmlns:w="${W}"><w:docDefaults><w:pPrDefault><w:pPr>` +
    '<w:spacing w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/>' +
    `<w:basedOn w:val="Normal"/><w:pPr>${CS}</w:pPr></w:style></w:styles>`,
  '/word/styles.xml'
).root;

const abstractBullets = (id: number) =>
  `<w:abstractNum w:abstractNumId="${id}"><w:lvl w:ilvl="0"><w:start w:val="1"/>` +
  '<w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>';
const NUMBERING = buildNumberingIndex(
  read(
    `<w:numbering xmlns:w="${W}">${abstractBullets(1)}${abstractBullets(2)}` +
      '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>' +
      '<w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num></w:numbering>',
    '/word/numbering.xml'
  ).root
);

const settings = (compat: string, mode?: number) =>
  read(
    `<w:settings xmlns:w="${W}"><w:compat>${compat}` +
      (mode === undefined
        ? ''
        : '<w:compatSetting w:name="compatibilityMode" ' +
          `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/>`) +
      '</w:compat></w:settings>',
    '/word/settings.xml'
  ).root;
const cascade = (compat = '', mode?: number) =>
  buildStyleCascadeTable(STYLES, undefined, settings(compat, mode));

const SIX = 'w:before="120" w:after="120"';
const AUTO = 'w:before="100" w:beforeAutospacing="1" w:after="100" w:afterAutospacing="1"';

/** A list item whose contextual spacing comes from its style or from the paragraph itself. */
type Source = 'style' | 'direct';
const SOURCES: readonly Source[] = ['style', 'direct'];
const item = (text: string, source: Source, spacing = SIX, numId = 1) =>
  `<w:p><w:pPr>${source === 'style' ? '<w:pStyle w:val="ListParagraph"/>' : ''}` +
  `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>` +
  `<w:spacing ${spacing}/>${source === 'direct' ? CS : ''}${SIZED}</w:pPr>` +
  `<w:r>${SIZED}<w:t>${text}</w:t></w:r></w:p>`;
const items = (source: Source) =>
  ['one', 'two', 'three', 'four'].map((text) => item(text, source)).join('');

/** One column; each argument is the content of one row's cell. */
const table = (...cells: readonly string[]) =>
  '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
  cells
    .map(
      (cell) => `<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${cell}</w:tc></w:tr>`
    )
    .join('') +
  '</w:tbl>';
const END = `<w:p><w:pPr>${SIZED}</w:pPr><w:r>${SIZED}<w:t>end</w:t></w:r></w:p>`;

const load = (body: string) =>
  read(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, '/word/document.xml');

let revision = 0;
function lay(
  part: OoxmlPart,
  styleCascade: ReturnType<typeof cascade>,
  options: {
    readonly mode?: number;
    readonly session?: ReturnType<typeof createLayoutSession>;
    readonly cache?: ReturnType<typeof createParagraphLayoutCache>;
  } = {}
): SemanticLayout {
  const { mode, ...reuse } = options;
  return layoutSemanticDocument(part, ++revision, {
    measurer,
    numberingIndex: NUMBERING,
    styleCascade,
    ...(mode === undefined ? {} : { compatibilityMode: mode }),
    geometry: { width: 400, height: 800, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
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

/** Space between consecutive lines, without the line height itself. */
function gaps(blocks: readonly BlockFragmentRecord[], ...texts: readonly string[]): number[] {
  const at = tops(blocks);
  return texts.slice(1).map((text, index) => {
    const from = at.get(texts[index]!);
    const to = at.get(text);
    if (from === undefined || to === undefined) throw new Error(`No line reads ${text}`);
    return Math.round((to - from - LINE) * 1000) / 1000;
  });
}
const NAMES = ['one', 'two', 'three', 'four'] as const;
const bodyGaps = (body: string, compat: string, ...texts: readonly string[]) =>
  gaps(lay(load(body), cascade(compat)).pages[0]!.fragments, ...texts);

describe('reading the setting', () => {
  const on = (compat: string, mode?: number) =>
    compatibilityProfileFromSettings(settings(compat, mode)).has('allowSpaceOfSameStyleInTable');

  test('presence, and every ST_OnOff spelling', () => {
    expect(on('')).toBe(false);
    expect(on(FLAG)).toBe(true);
    for (const value of ['1', 'true', 'on']) expect(on(flagged(value))).toBe(true);
    for (const value of ['0', 'false', 'off']) expect(on(flagged(value))).toBe(false);
  });

  test('only a compat child of settings counts', () => {
    const outside = read(`<w:settings xmlns:w="${W}">${FLAG}</w:settings>`, '/word/settings.xml');
    for (const root of [outside.root, null]) {
      expect(compatibilityProfileFromSettings(root).has('allowSpaceOfSameStyleInTable')).toBe(
        false
      );
    }
  });

  test('mode 15 ignores the enabled setting', () => {
    for (const mode of LEGACY_MODES) expect(on(FLAG, mode)).toBe(true);
    for (const compat of [FLAG, flagged('1')]) expect(on(compat, 15)).toBe(false);
  });

  test('only a setting that applies changes the layout identity', () => {
    for (const mode of LEGACY_MODES) {
      expect(cascade(FLAG, mode).cacheToken).not.toBe(cascade('', mode).cacheToken);
      expect(cascade(flagged('0'), mode).cacheToken).toBe(cascade('', mode).cacheToken);
    }
    for (const compat of [FLAG, flagged('1'), flagged('0')]) {
      expect(cascade(compat, 15).cacheToken).toBe(cascade('', 15).cacheToken);
    }
  });
});

for (const source of SOURCES) {
  describe(`contextual spacing from ${source === 'style' ? 'a style' : 'the paragraph'}`, () => {
    const modeGaps = (body: string, compat: string, mode: number | undefined) =>
      gaps(lay(load(body), cascade(compat, mode), { mode }).pages[0]!.fragments, ...NAMES);

    for (const mode of LEGACY_MODES) {
      test(`only the enabled setting keeps the space in a cell, mode ${mode ?? 'absent'}`, () => {
        const body = table(items(source)) + END;
        expect(modeGaps(body, FLAG, mode)).toEqual([6, 6, 6]);
        expect(modeGaps(body, flagged('1'), mode)).toEqual([6, 6, 6]);
        expect(modeGaps(body, '', mode)).toEqual([0, 0, 0]);
        expect(modeGaps(body, flagged('0'), mode)).toEqual([0, 0, 0]);
      });
    }

    test('mode 15 drops the space in a cell, also with the setting on', () => {
      for (const compat of [FLAG, flagged('1'), flagged('0'), '']) {
        expect(modeGaps(table(items(source)) + END, compat, 15)).toEqual([0, 0, 0]);
      }
    });

    test('applies in a nested table', () => {
      const body = table(table(items(source)) + END) + END;
      expect(bodyGaps(body, FLAG, ...NAMES)).toEqual([6, 6, 6]);
      expect(bodyGaps(body, '', ...NAMES)).toEqual([0, 0, 0]);
    });

    test('does not apply to body paragraphs', () => {
      for (const mode of [...LEGACY_MODES, 15]) {
        for (const compat of [FLAG, '']) {
          expect(modeGaps(items(source) + END, compat, mode)).toEqual([0, 0, 0]);
        }
      }
    });

    test('in a header, applies to table cells only', () => {
      const header = (content: string, compat: string) =>
        gaps(
          layoutHeaderFooterStory(
            read(`<w:hdr xmlns:w="${W}">${content}</w:hdr>`, '/word/header1.xml'),
            400,
            measurer,
            'test',
            undefined,
            cascade(compat)
          ).fragments,
          ...NAMES
        );
      expect(header(items(source) + END, FLAG)).toEqual([0, 0, 0]);
      expect(header(table(items(source)) + END, FLAG)).toEqual([6, 6, 6]);
      expect(header(table(items(source)) + END, '')).toEqual([0, 0, 0]);
    });

    test('leaves automatic spacing inside one list alone', () => {
      const body =
        table(
          item('one', source, AUTO) + item('two', source, AUTO) + item('three', source, AUTO, 2)
        ) + END;
      // Items of one list have no automatic space between them. The next list has 14pt.
      expect(bodyGaps(body, FLAG, 'one', 'two', 'three')).toEqual([0, 14]);
      expect(bodyGaps(body, '', 'one', 'two', 'three')).toEqual([0, 0]);
    });
  });
}

test('keeps the space at the edge between two rows', () => {
  // A row end mark is in the Normal style, so contextual spacing drops the space on each side.
  const body = table(item('one', 'direct'), item('two', 'direct')) + END;
  const kept = bodyGaps(body, FLAG, 'one', 'two')[0]!;
  const dropped = bodyGaps(body, '', 'one', 'two')[0]!;
  expect(kept - dropped).toBeCloseTo(12, 6);
});

test('paragraphs without contextual spacing do not change', () => {
  const plain = (text: string) =>
    `<w:p><w:pPr><w:spacing ${SIX}/>${SIZED}</w:pPr><w:r>${SIZED}<w:t>${text}</w:t></w:r></w:p>`;
  const part = load(table(plain('one') + plain('two')) + plain('three') + plain('four'));
  const placed = (compat: string) => [...tops(lay(part, cascade(compat)).pages[0]!.fragments)];
  expect(placed(FLAG)).toEqual(placed(''));
});

describe('incremental layout', () => {
  function paragraphsOf(node: OoxmlNode): OoxmlElement[] {
    if (node.kind === 'textValue') return [];
    if (node.kind === 'paragraph') return [node];
    return node.children.flatMap(paragraphsOf);
  }
  const rows = Array.from({ length: 12 }, (_, row) =>
    row % 2 === 0
      ? item(`a${row}`, 'style') + item(`b${row}`, 'direct') + item(`c${row}`, 'direct')
      : item(`a${row}`, 'style')
  );
  const original = load(table(...rows) + END);
  const pages = (layout: SemanticLayout) => layout.pages.map((page) => [...tops(page.fragments)]);

  for (const mode of [undefined, 14, 15]) {
    const name = `mode ${mode ?? 'absent'}`;

    test(`typing in a cell matches a new layout, ${name}`, () => {
      for (const compat of [FLAG, '']) {
        const styleCascade = cascade(compat, mode);
        const reuse = { session: createLayoutSession(), cache: createParagraphLayoutCache() };
        lay(original, styleCascade, { mode, ...reuse });
        let part = original;
        for (const index of [1, 1, 3, 4]) {
          const paragraphId = paragraphsOf(part.root)[index]!.id;
          const edit = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 1, text: 'x' });
          if (!edit.ok) throw new Error(edit.reason);
          part = edit.part;
          expect(pages(lay(part, styleCascade, { mode, ...reuse }))).toEqual(
            pages(lay(part, styleCascade, { mode }))
          );
        }
      }
    });

    test(`a change of the setting matches a new layout, ${name}`, () => {
      const fresh = (compat: string) => pages(lay(original, cascade(compat, mode), { mode }));
      const reuse = { session: createLayoutSession(), cache: createParagraphLayoutCache() };
      for (const compat of ['', FLAG, flagged('0'), FLAG]) {
        const warm = lay(original, cascade(compat, mode), { mode, ...reuse });
        expect(pages(warm)).toEqual(fresh(compat));
      }
      if (mode === 15) expect(fresh(FLAG)).toEqual(fresh(''));
      else expect(fresh(FLAG)).not.toEqual(fresh(''));
    });
  }
});
