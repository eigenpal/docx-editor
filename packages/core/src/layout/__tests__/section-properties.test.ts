// The page the document asks for (task 11.1 follow-through).
//
// Every value here comes from an attacker-controlled attribute, so the tests are as much
// about what is REFUSED as about what is read: a page size is a loop bound for pagination,
// and a document claiming a page a mile tall must not be able to make the engine try.

import { describe, expect, spyOn, test } from 'bun:test';
import * as breaks from '../../store/store/suggested-section-break.ts';
import { zipSync, strToU8, strFromU8, unzipSync } from 'fflate';
import {
  readOoxmlPackage,
  readOoxmlPart,
  writeOoxmlPackage,
  type OoxmlElement,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import {
  DEFAULT_SECTION_PROPERTIES,
  enumerateDocumentSections,
  geometryOfSection,
  readSectionProperties,
  storyBlocks,
  type SectionBreakType,
} from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const withSection = (sectPr: string) =>
  load(`<w:p><w:r><w:t>x</w:t></w:r></w:p><w:sectPr>${sectPr}</w:sectPr>`);

describe('a section is read from the document (task 11.1)', () => {
  test('a document with no sectPr gets the standard defaults, not zero', () => {
    expect(readSectionProperties(load('<w:p/>'))).toEqual(DEFAULT_SECTION_PROPERTIES);
  });

  test('A4 is read as A4, so it does not paginate as Letter', () => {
    // The reason this matters: the page size decides where the lines and the pages break,
    // so getting it wrong is wrong before anything is painted.
    const section = readSectionProperties(withSection('<w:pgSz w:w="11906" w:h="16838"/>'));
    expect(section.pageSize).toEqual({ widthTwips: 11906, heightTwips: 16838 });
  });

  test('margins are read, including header, footer and gutter', () => {
    const section = readSectionProperties(
      withSection(
        '<w:pgMar w:top="720" w:right="1080" w:bottom="720" w:left="1080" ' +
          'w:header="360" w:footer="360" w:gutter="180"/>'
      )
    );
    expect(section.margins).toEqual({
      topTwips: 720,
      rightTwips: 1080,
      bottomTwips: 720,
      leftTwips: 1080,
      headerTwips: 360,
      footerTwips: 360,
      gutterTwips: 180,
    });
  });

  test('landscape and a title page are read', () => {
    const section = readSectionProperties(
      withSection('<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:titlePg/>')
    );
    expect(section.landscape).toBe(true);
    expect(section.titlePage).toBe(true);
  });

  test('swapped dimensions without the attribute still read as landscape', () => {
    // Layout paginates against the dimensions, so a page wider than tall IS landscape
    // whatever `w:orient` says (or fails to say).
    const section = readSectionProperties(withSection('<w:pgSz w:w="15840" w:h="12240"/>'));
    expect(section.landscape).toBe(true);
  });

  test('columns are read, with a sane count', () => {
    const section = readSectionProperties(withSection('<w:cols w:num="3" w:space="540"/>'));
    expect(section.columns).toEqual({
      count: 3,
      gapTwips: 540,
      equalWidth: true,
      separator: false,
      definitions: [],
    });
  });

  test('a NEGATIVE margin is honoured, because content may bleed into it', () => {
    const section = readSectionProperties(withSection('<w:pgMar w:left="-720"/>'));
    expect(section.margins.leftTwips).toBe(-720);
  });
});

describe('hostile section values are refused, not honoured (task 11.1)', () => {
  test('an absurd page size falls back rather than becoming a pagination bound', () => {
    // A page size is a loop bound: honouring a million inches would paginate until memory
    // ran out.
    const section = readSectionProperties(withSection('<w:pgSz w:w="999999999" w:h="999999999"/>'));
    expect(section.pageSize).toEqual(DEFAULT_SECTION_PROPERTIES.pageSize);
  });

  test('a zero or negative page size falls back', () => {
    expect(readSectionProperties(withSection('<w:pgSz w:w="0" w:h="0"/>')).pageSize).toEqual(
      DEFAULT_SECTION_PROPERTIES.pageSize
    );
    expect(readSectionProperties(withSection('<w:pgSz w:w="-100" w:h="-100"/>')).pageSize).toEqual(
      DEFAULT_SECTION_PROPERTIES.pageSize
    );
  });

  test('a non-numeric value falls back rather than becoming NaN', () => {
    // NaN geometry produces NaN line positions, which paint as nothing and hit-test as
    // nowhere — a failure with no error attached to it.
    const section = readSectionProperties(withSection('<w:pgSz w:w="__proto__" w:h="abc"/>'));
    expect(section.pageSize).toEqual(DEFAULT_SECTION_PROPERTIES.pageSize);
    expect(Number.isFinite(section.margins.leftTwips)).toBe(true);
  });

  test('a hostile column count cannot divide the content width to nothing', () => {
    expect(readSectionProperties(withSection('<w:cols w:num="0"/>')).columns.count).toBe(1);
    expect(readSectionProperties(withSection('<w:cols w:num="99999"/>')).columns.count).toBe(12);
  });
});

describe('section properties become the geometry layout paginates against', () => {
  test('twips convert to points', () => {
    const geometry = geometryOfSection(DEFAULT_SECTION_PROPERTIES);
    expect(geometry).toEqual({
      width: 612,
      height: 792,
      margin: { top: 72, right: 72, bottom: 72, left: 72 },
      headerDistance: 36,
      footerDistance: 36,
    });
  });

  test('the gutter is added to the left margin, not taken out of the content', () => {
    // It is binding allowance on the inner edge. Folding it into the content width instead
    // would silently narrow every line without moving the text.
    const geometry = geometryOfSection({
      ...DEFAULT_SECTION_PROPERTIES,
      margins: { ...DEFAULT_SECTION_PROPERTIES.margins, gutterTwips: 720 },
    });
    expect(geometry.margin.left).toBe(108);
  });

  // `w:pgMar` (CT_PageMar, ECMA-376 Part 1 §17.6.11) with left 2in, right 0.5in, gutter 0.5in.
  const bound = {
    ...DEFAULT_SECTION_PROPERTIES,
    margins: {
      ...DEFAULT_SECTION_PROPERTIES.margins,
      leftTwips: 2880,
      rightTwips: 720,
      gutterTwips: 720,
    },
  };
  const sidesOf = (geometry: ReturnType<typeof geometryOfSection>) => ({
    odd: [geometry.margin.left, geometry.margin.right],
    even: geometry.evenPageMargin
      ? [geometry.evenPageMargin.left, geometry.evenPageMargin.right]
      : undefined,
  });

  test('no setting gives every page the same sides', () => {
    expect(sidesOf(geometryOfSection(bound))).toEqual({ odd: [180, 36], even: undefined });
    expect(sidesOf(geometryOfSection(bound, {}))).toEqual({ odd: [180, 36], even: undefined });
  });

  test('w:mirrorMargins swaps the sides of an even page and keeps the gutter inside', () => {
    // §17.15.1.57: the left and right margins swap on every second page.
    expect(sidesOf(geometryOfSection(bound, { mirrorMargins: true }))).toEqual({
      odd: [180, 36],
      even: [36, 180],
    });
  });

  test('w:evenAndOddHeaders moves only the gutter of an even page', () => {
    expect(sidesOf(geometryOfSection(bound, { evenAndOddHeaders: true }))).toEqual({
      odd: [180, 36],
      even: [144, 72],
    });
    const noGutter = { ...bound, margins: { ...bound.margins, gutterTwips: 0 } };
    expect(sidesOf(geometryOfSection(noGutter, { evenAndOddHeaders: true }))).toEqual({
      odd: [144, 36],
      even: undefined,
    });
  });

  test('w:rtlGutter puts the gutter on the right, and on the left of an even facing page', () => {
    // §17.6.16.
    const rtl = { ...bound, rtlGutter: true as const };
    expect(sidesOf(geometryOfSection(rtl))).toEqual({ odd: [144, 72], even: undefined });
    expect(sidesOf(geometryOfSection(rtl, { evenAndOddHeaders: true }))).toEqual({
      odd: [144, 72],
      even: [180, 36],
    });
    expect(sidesOf(geometryOfSection(rtl, { mirrorMargins: true }))).toEqual({
      odd: [144, 72],
      even: [72, 144],
    });
  });

  test('w:gutterAtTop adds the gutter to the top margin and leaves the sides alone', () => {
    // §17.15.1.50 says the element is not used with mirrored margins. A document that has
    // both keeps the gutter at the top, and its sides do not swap.
    for (const settings of [
      { gutterAtTop: true },
      { gutterAtTop: true, mirrorMargins: true, evenAndOddHeaders: true },
    ]) {
      const geometry = geometryOfSection({ ...bound, rtlGutter: true }, settings);
      expect(sidesOf(geometry)).toEqual({ odd: [144, 36], even: undefined });
      expect(geometry.margin.top).toBe(108);
    }
    // A negative top margin is an exact inset: the gutter adds to its size.
    const exact = { ...bound, margins: { ...bound.margins, topTwips: -1440 } };
    expect(geometryOfSection(exact, { gutterAtTop: true }).margin.top).toBe(-108);
    // The gutter is unsigned: a negative value from a file does not shrink the top margin.
    const negative = { ...bound, margins: { ...bound.margins, gutterTwips: -720 } };
    expect(geometryOfSection(negative, { gutterAtTop: true }).margin.top).toBe(72);
  });

  test('w:rtlGutter is read as an on/off element', () => {
    const read = (extra: string) =>
      readSectionProperties(
        load(`<w:p/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/>${extra}</w:sectPr>`)
      );
    expect(read('<w:rtlGutter/>').rtlGutter).toBe(true);
    expect(read('<w:rtlGutter w:val="0"/>').rtlGutter).toBeUndefined();
    expect(read('').rtlGutter).toBeUndefined();
  });

  test('margins that swallow the page fall back rather than producing a zero content area', () => {
    // Paginating into a column of zero height never terminates.
    const geometry = geometryOfSection({
      ...DEFAULT_SECTION_PROPERTIES,
      margins: {
        ...DEFAULT_SECTION_PROPERTIES.margins,
        leftTwips: 20000,
        rightTwips: 20000,
      },
    });
    expect(geometry.width).toBe(612);
  });
});

describe('multi-section documents enumerate every sectPr', () => {
  test('section layout skips the search for suggested breaks without a section change', () => {
    const part = load(
      '<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr></w:p>' +
        '<w:p/><w:sectPr><w:type w:val="continuous"/></w:sectPr>'
    );
    const search = spyOn(breaks, 'suggestedBreakStarts');
    try {
      expect(enumerateDocumentSections(part).map((s) => s.properties.breakType)).toEqual([
        'nextPage',
        'continuous',
      ]);
      expect(search).not.toHaveBeenCalled();
    } finally {
      search.mockRestore();
    }
  });

  // An inserted paragraph mark (w:ins, CT_TrackChange, ECMA-376 Part 1
  // §17.13.5.20) and the matching w:sectPrChange (CT_SectPrChange,
  // §17.13.5.32) can end either at a paragraph or at the body.
  for (const final of [false, true]) {
    test(`the original view keeps the earlier start when a break is hidden, final=${final}`, () => {
      const change = 'w:id="7" w:author="Ada"';
      const next =
        '<w:sectPr><w:type w:val="continuous"/>' +
        `<w:sectPrChange ${change}><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:sectPrChange></w:sectPr>`;
      const part = load(
        `<w:p><w:pPr><w:rPr><w:ins ${change}/></w:rPr><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr>` +
          '<w:r><w:t>One</w:t></w:r></w:p>' +
          (final
            ? `<w:p><w:r><w:t>Two</w:t></w:r></w:p>${next}`
            : `<w:p><w:pPr>${next}</w:pPr><w:r><w:t>Two</w:t></w:r></w:p><w:p/><w:sectPr/>`)
      );
      const rest = final ? [] : ['nextPage'];
      for (const mode of ['original', 'proposed', 'all-markup'] as const) {
        expect(enumerateDocumentSections(part, mode).map((s) => s.properties.breakType)).toEqual(
          mode === 'original' ? ['nextPage', ...rest] : ['nextPage', 'continuous', ...rest]
        );
      }
    });
  }

  test('a paragraph-level sectPr ends the preceding section; absent type is nextPage', () => {
    const part = load(
      '<w:p><w:r><w:t>cover</w:t></w:r></w:p>' +
        '<w:p><w:pPr><w:sectPr>' +
        '<w:pgMar w:top="2880" w:right="1440" w:bottom="1440" w:left="1440"/>' +
        '</w:sectPr></w:pPr></w:p>' +
        '<w:p><w:r><w:t>body</w:t></w:r></w:p>' +
        '<w:sectPr><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>'
    );
    const sections = enumerateDocumentSections(part);
    expect(sections).toHaveLength(2);
    expect(sections[0]!.properties.breakType).toBe('nextPage');
    expect(sections[0]!.properties.margins.topTwips).toBe(2880);
    expect(sections[0]!.blockEndExclusive - sections[0]!.blockStart).toBe(2);
    expect(sections[1]!.properties.margins.topTwips).toBe(1440);
    expect(sections[1]!.properties.breakType).toBe('nextPage');
  });

  test('an explicit continuous type is preserved', () => {
    const part = load(
      '<w:p><w:pPr><w:sectPr><w:type w:val="continuous"/></w:sectPr></w:pPr></w:p>' +
        '<w:sectPr><w:type w:val="nextPage"/></w:sectPr>'
    );
    const sections = enumerateDocumentSections(part);
    expect(sections[0]!.properties.breakType).toBe('continuous');
    expect(sections[1]!.properties.breakType).toBe('nextPage');
  });

  test('a trailing body-level sectPr after every block closed is an empty final section', () => {
    const part = load(
      '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr>' +
        '<w:r><w:t>only</w:t></w:r></w:p>' +
        '<w:sectPr><w:pgSz w:w="15840" w:h="12240"/><w:type w:val="nextPage"/></w:sectPr>'
    );
    const sections = enumerateDocumentSections(part);
    expect(sections).toHaveLength(2);
    expect(sections[0]!.blockEndExclusive - sections[0]!.blockStart).toBe(1);
    expect(sections[1]!.blockStart).toBe(sections[1]!.blockEndExclusive);
    expect(sections[1]!.properties.breakType).toBe('nextPage');
    expect(sections[1]!.properties.pageSize).toEqual({ widthTwips: 15840, heightTwips: 12240 });
  });
});

describe('titlePg on/off semantics', () => {
  test.each([
    ['omitted', '', false],
    ['empty element', '<w:titlePg/>', true],
    ['val=1', '<w:titlePg w:val="1"/>', true],
    ['val=true', '<w:titlePg w:val="true"/>', true],
    ['val=on', '<w:titlePg w:val="on"/>', true],
    ['val=0', '<w:titlePg w:val="0"/>', false],
    ['val=false', '<w:titlePg w:val="false"/>', false],
    ['val=off', '<w:titlePg w:val="off"/>', false],
  ] as const)('%s resolves titlePage=%s', (_label, titlePg, expected) => {
    const section = readSectionProperties(withSection(titlePg));
    expect(section.titlePage).toBe(expected);
  });

  test('titlePg does not inherit across adjacent sections', () => {
    const part = load(
      '<w:p><w:pPr><w:sectPr><w:titlePg/></w:sectPr></w:pPr><w:r><w:t>one</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>two</w:t></w:r></w:p>' +
        '<w:sectPr/>'
    );
    const sections = enumerateDocumentSections(part);
    expect(sections).toHaveLength(2);
    expect(sections[0]!.properties.titlePage).toBe(true);
    expect(sections[1]!.properties.titlePage).toBe(false);
  });

  test('titlePg turns on independently in a later section', () => {
    const part = load(
      '<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>one</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>two</w:t></w:r></w:p>' +
        '<w:sectPr><w:titlePg w:val="1"/></w:sectPr>'
    );
    const sections = enumerateDocumentSections(part);
    expect(sections[0]!.properties.titlePage).toBe(false);
    expect(sections[1]!.properties.titlePage).toBe(true);
  });

  test('explicit titlePg off in a later section does not inherit from the prior section', () => {
    const part = load(
      '<w:p><w:pPr><w:sectPr><w:titlePg/></w:sectPr></w:pPr><w:r><w:t>one</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>two</w:t></w:r></w:p>' +
        '<w:sectPr><w:titlePg w:val="0"/></w:sectPr>'
    );
    const sections = enumerateDocumentSections(part);
    expect(sections[0]!.properties.titlePage).toBe(true);
    expect(sections[1]!.properties.titlePage).toBe(false);
  });
});

describe('w:pgNumType authored vs default', () => {
  test('absent pgNumType leaves pageNumbering undefined', () => {
    const section = readSectionProperties(withSection('<w:pgSz w:w="12240" w:h="15840"/>'));
    expect(section.pageNumbering).toBeUndefined();
  });

  test('empty pgNumType reports no authored values', () => {
    const section = readSectionProperties(withSection('<w:pgNumType/>'));
    expect(section.pageNumbering).toEqual({});
  });

  test('start, fmt, chapStyle, and chapSep are read when authored', () => {
    const section = readSectionProperties(
      withSection(
        '<w:pgNumType w:start="3" w:fmt="lowerRoman" w:chapStyle="1" w:chapSep="period"/>'
      )
    );
    expect(section.pageNumbering).toEqual({
      start: 3,
      fmt: 'lowerRoman',
      chapStyle: 1,
      chapSep: 'period',
    });
  });

  test('hostile pgNumType attributes are dropped rather than invented', () => {
    const section = readSectionProperties(
      withSection(
        '<w:pgNumType w:start="-9" w:fmt="&lt;script&gt;" w:chapStyle="99" w:chapSep="boom"/>'
      )
    );
    expect(section.pageNumbering).toEqual({});
  });

  test('empty pgNumType round-trips as an empty element', () => {
    const bytes = zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>x</w:t></w:r></w:p>` +
          `<w:sectPr><w:pgNumType/></w:sectPr></w:body></w:document>`
      ),
    });
    const loaded = readOoxmlPackage(bytes);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
    expect(readSectionProperties(part).pageNumbering).toEqual({});
    const saved = writeOoxmlPackage(loaded.package);
    const reopened = unzipSync(saved);
    const xml = strFromU8(reopened['word/document.xml']!);
    expect(xml).toMatch(/<w:pgNumType\s*\/>/);
    expect(xml).not.toMatch(/<w:pgNumType[^>]+\w+=/);
  });
});

// A suggested break is an inserted paragraph mark (ECMA-376 Part 1 §17.13.5.20). Only a break that
// changes how the next section starts leaves a record there: `w:sectPrChange` (CT_SectPrChange,
// §17.13.5.32).
describe('sections after a suggested break', () => {
  const stamp = (id: number) => `w:id="${id}" w:author="Ada" w:date="2026-01-01T00:00:00Z"`;
  const section = (type: string, change?: { id: number; was: string }) =>
    `<w:sectPr><w:type w:val="${type}"/>` +
    (change
      ? `<w:sectPrChange ${stamp(change.id)}><w:sectPr><w:type w:val="${change.was}"/></w:sectPr></w:sectPrChange>`
      : '') +
    '</w:sectPr>';
  const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
  const closing = (value: string, sectPr: string, suggestion?: number) =>
    `<w:p><w:pPr>${suggestion ? `<w:rPr><w:ins ${stamp(suggestion)}/></w:rPr>` : ''}${sectPr}</w:pPr>${text(value)}</w:p>`;
  const starts = (part: OoxmlPart, mode?: 'original' | 'proposed') =>
    enumerateDocumentSections(part, mode).map(({ properties }) => properties.breakType);

  test('the original view starts each section as before the hidden breaks', () => {
    const kept = closing('Zero', section('evenPage'));
    const first = closing('One', section('oddPage'), 5);
    const two = section('continuous', { id: 5, was: 'oddPage' });
    const both = load(
      kept +
        first +
        closing('Two', two, 6) +
        `<w:p>${text('Three')}</w:p>` +
        section('nextPage', { id: 6, was: 'oddPage' })
    );
    const all: SectionBreakType[] = ['evenPage', 'oddPage', 'continuous', 'nextPage'];
    expect(starts(both)).toEqual(all);
    expect(starts(both, 'proposed')).toEqual(all);
    // Both breaks are hidden, so the last section starts where the first of them did.
    expect(starts(both, 'original')).toEqual(['evenPage', 'oddPage']);

    // The second break stays. Its paragraph holds the record of the hidden first break.
    const one = load(
      kept + first + closing('Two', two) + `<w:p>${text('Three')}</w:p>` + section('nextPage')
    );
    expect(starts(one)).toEqual(all);
    expect(starts(one, 'original')).toEqual(['evenPage', 'oddPage', 'nextPage']);
  });

  /** Reads of the second body child, a plain paragraph, while layout lists the sections. */
  const reads = (blocks: string, mode: 'all-markup' | 'original') => {
    const source = load(blocks);
    const body = source.root.children[0] as OoxmlElement;
    let count = 0;
    const children = [...body.children];
    const watched = children[1]!;
    Object.defineProperty(children, 1, { enumerable: true, get: () => (count++, watched) });
    const part = {
      ...source,
      root: { ...source.root, children: [{ ...body, children }] } as OoxmlElement,
    };
    expect(storyBlocks(part, mode)[1]).toBe(watched as OoxmlElement);
    count = 0;
    enumerateDocumentSections(part, mode);
    return count;
  };
  const start = closing('Zero', section('continuous')) + `<w:p>${text('Plain')}</w:p>`;

  test('sections without recorded changes start no search for suggested breaks', () => {
    for (const mode of ['all-markup', 'original'] as const) {
      // The lookup of the body-level `w:sectPr` (§17.6.17) is the only pass.
      expect(reads(start + section('oddPage'), mode)).toBe(1);
      const recorded = section('oddPage', { id: 5, was: 'nextPage' });
      expect(reads(start + recorded, mode)).toBeGreaterThan(1);
    }
  });

  test('a record in a hidden section changes no start in the original view', () => {
    // Both breaks are suggested. Only the first one changed how the section after it starts, and
    // that section ends at the second one, so the original view shows no section with a record.
    const blocks =
      start +
      closing('One', section('nextPage'), 5) +
      closing('Two', section('evenPage', { id: 5, was: 'nextPage' }), 6) +
      `<w:p>${text('Three')}</w:p>` +
      section('oddPage');
    const part = load(blocks);
    expect(starts(part)).toEqual(['continuous', 'nextPage', 'evenPage', 'oddPage']);
    expect(starts(part, 'original')).toEqual(['continuous', 'oddPage']);
    expect(reads(blocks, 'all-markup')).toBeGreaterThan(1);
    expect(reads(blocks, 'original')).toBe(1);
  });
});

describe('section enumeration and story blocks are memoized per part identity', () => {
  test('the same part returns the same references; a different part does not', () => {
    const part = withSection('<w:pgSz w:w="11906" w:h="16838"/>');
    expect(storyBlocks(part)).toBe(storyBlocks(part));
    expect(enumerateDocumentSections(part)).toBe(enumerateDocumentSections(part));

    // Parts are immutable — an edit publishes a NEW part object, so a re-parse of the
    // same bytes stands in for one here.
    const editedTwin = withSection('<w:pgSz w:w="11906" w:h="16838"/>');
    expect(storyBlocks(editedTwin)).not.toBe(storyBlocks(part));
    expect(enumerateDocumentSections(editedTwin)).not.toBe(enumerateDocumentSections(part));
    expect(enumerateDocumentSections(editedTwin)).toEqual(enumerateDocumentSections(part));
  });

  test('display modes get distinct, individually stable entries', () => {
    const part = load(
      '<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="a"/></w:rPr></w:pPr>' +
        '<w:del w:id="2" w:author="a"><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>' +
        '<w:p><w:r><w:t>kept</w:t></w:r></w:p>'
    );
    const allMarkup = storyBlocks(part, 'all-markup');
    const proposed = storyBlocks(part, 'proposed');
    expect(allMarkup).not.toBe(proposed);
    // The proposed view drops the revision-deleted paragraph; the memo must not
    // leak one mode's filtering into the other.
    expect(proposed.length).toBeLessThan(allMarkup.length);
    expect(storyBlocks(part, 'all-markup')).toBe(allMarkup);
    expect(storyBlocks(part, 'proposed')).toBe(proposed);
  });
});
