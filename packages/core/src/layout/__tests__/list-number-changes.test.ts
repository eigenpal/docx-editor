// In All Markup, a list number that tracked changes move shows the number of the Original view
// struck, then the number of the Proposed view underlined. A deleted paragraph
// mark (`w:del`, CT_TrackChange, ECMA-376 Part 1 §17.13.5.15) takes its paragraph out of the
// Proposed view's count, and an inserted one (§17.13.5.20) out of the Original view's. The
// numbers are `w:lvlText` (CT_LevelText, §17.9.11) for the paragraph's `w:numPr` (CT_NumPr,
// §17.3.1.19).

import { describe, expect, test } from 'bun:test';
import { usedParaIds } from '../../store/package/para-id.ts';
import { resolveRevisionMarkup } from '../../contracts/revision-markup.ts';
import { readOoxmlPart, type OoxmlElement, type OoxmlPart } from '../../store/index.ts';
import { createLayoutSession } from '../layout-session.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import {
  revisionAuthorFilter,
  type RevisionAuthorFilter,
  type RevisionDisplayMode,
} from '../revision-projection.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import {
  paragraphFragmentsOf,
  type ListMarkerRecord,
  type SemanticLayout,
} from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STAMP = 'w:author="Reviewer" w:date="2026-12-16T10:00:00Z"';
const measurer = createFixedMeasurer(6, 14);

function part(xml: string, name = '/word/document.xml'): OoxmlPart {
  const parsed = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!parsed.ok) throw Error(parsed.reason);
  return parsed.part;
}

const numberingIndex = buildNumberingIndex(
  part(
    `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0">` +
      '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/>' +
      '<w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>' +
      '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/>' +
      '<w:lvlText w:val="%2)"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl>' +
      '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
    '/word/numbering.xml'
  ).root
);

const numPr = (level: number) =>
  `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`;
const bidi = (rtl: boolean) => (rtl ? '<w:bidi/>' : '');

/** A list paragraph with no tracked change. */
const item = (text: string, level = 0, rtl = false) =>
  `<w:p><w:pPr>${bidi(rtl)}${numPr(level)}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

/** A list paragraph deleted whole: its text and its mark. */
const deleted = (id: number, text: string, level = 0, rtl = false) =>
  `<w:p><w:pPr>${bidi(rtl)}${numPr(level)}<w:rPr><w:del w:id="${id}" ${STAMP}/></w:rPr></w:pPr>` +
  `<w:del w:id="${id + 1}" ${STAMP}><w:r><w:delText>${text}</w:delText></w:r></w:del></w:p>`;

/** A list paragraph inserted whole: its text and its mark. */
const inserted = (id: number, text: string, level = 0) =>
  `<w:p><w:pPr>${numPr(level)}<w:rPr><w:ins w:id="${id}" ${STAMP}/></w:rPr></w:pPr>` +
  `<w:ins w:id="${id + 1}" ${STAMP}><w:r><w:t>${text}</w:t></w:r></w:ins></w:p>`;

const table = (style: string, ...rows: string[]) =>
  `<w:tbl><w:tblPr>${style ? `<w:tblStyle w:val="${style}"/>` : ''}` +
  '<w:tblW w:w="5000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  `<w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>${rows.join('')}</w:tbl>`;
const row = (cell: string) => `<w:tr><w:tc>${cell}</w:tc></w:tr>`;

const document = (...blocks: string[]) =>
  part(`<w:document xmlns:w="${W}"><w:body>${blocks.join('')}<w:p/></w:body></w:document>`);

/** A right-to-left list whose complex-script face (`w:rFonts` `w:cs`, §17.3.2.26) is `Wide`. */
const complexNumbering = (hanging: number) =>
  buildNumberingIndex(
    part(
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0">` +
        '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
        '<w:rPr><w:rFonts w:ascii="Latin" w:hAnsi="Latin" w:cs="Wide"/></w:rPr>' +
        `<w:pPr><w:ind w:left="1440" w:hanging="${hanging}"/></w:pPr></w:lvl>` +
        '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
      '/word/numbering.xml'
    ).root
  );

/** The fixed measurer, with the `Wide` face three times as wide. */
const wide = {
  ...measurer,
  measure: (text: string, style: Parameters<typeof measurer.measure>[1]) =>
    measurer.measure(text, style) * (style.fontFamily === 'Wide' ? 3 : 1),
};

/** A filter that only carries revision markup settings. */
const markupFilter = (
  settings: Parameters<typeof resolveRevisionMarkup>[0],
  key: string
): RevisionAuthorFilter => ({
  hiddenAuthors: new Set(),
  revisionMarkup: resolveRevisionMarkup(settings),
  cacheKey: `|markup:${key}`,
});

interface LayoutOptions {
  readonly displayMode?: RevisionDisplayMode;
  readonly hidden?: readonly string[];
  readonly filter?: RevisionAuthorFilter;
  readonly numbering?: ReturnType<typeof buildNumberingIndex>;
  readonly measurer?: typeof measurer;
  readonly session?: ReturnType<typeof createLayoutSession>;
  readonly styleCascade?: ReturnType<typeof buildStyleCascadeTable>;
}

function layout(source: OoxmlPart, options: LayoutOptions = {}): SemanticLayout {
  const filter =
    options.filter ?? (options.hidden ? revisionAuthorFilter(options.hidden) : undefined);
  return layoutSemanticDocument(source, 1, {
    measurer: options.measurer ?? measurer,
    numberingIndex: options.numbering ?? numberingIndex,
    displayMode: options.displayMode ?? 'all-markup',
    geometry: { width: 400, height: 2000, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    ...(filter ? { revisionAuthorFilter: filter } : {}),
    ...(options.session ? { session: options.session } : {}),
    ...(options.styleCascade ? { styleCascade: options.styleCascade } : {}),
  });
}

/** Each numbered paragraph's marker, by paragraph id, in reading order. */
function markersOf(laid: SemanticLayout): Map<string, ListMarkerRecord> {
  const markers = new Map<string, ListMarkerRecord>();
  for (const page of laid.pages)
    for (const fragment of paragraphFragmentsOf(page))
      if (fragment.marker) markers.set(fragment.paragraphId, fragment.marker);
  return markers;
}

/** What each marker shows: `c.→a.` for a change, `~a.` for a removed side alone. */
function shown(laid: SemanticLayout): string[] {
  return [...markersOf(laid).values()].map(({ text, change }) =>
    !change
      ? text
      : change.added === undefined
        ? `~${change.removed}`
        : change.removed === undefined
          ? `+${change.added}`
          : `${change.removed}→${change.added}`
  );
}

describe('list numbers that tracked changes move, in All Markup', () => {
  test('a deleted item shows its number struck, and later items show both numbers', () => {
    const source = document(deleted(1, 'First'), deleted(3, 'Second'), item('Third'));
    expect(shown(layout(source))).toEqual(['~a.', '~b.', 'c.→a.']);
    const third = [...markersOf(layout(source)).values()][2]!;
    // `text` holds both numbers, which is what the marker box measures.
    expect(third.text).toBe('c.a.');
    expect(third.pieces!.map((piece) => [piece.text, piece.change])).toEqual([
      ['c.', 'removed'],
      ['a.', 'added'],
    ]);
    const [removed, added] = third.pieces!;
    expect(removed!.box.x).toBe(third.box.x);
    expect(added!.box.x).toBe(removed!.box.x + removed!.box.width);
    expect(removed!.box.width + added!.box.width).toBe(third.box.width);
  });

  test('an inserted item shows its number underlined, and later items show both numbers', () => {
    const source = document(item('One'), inserted(1, 'New'), item('Two'), item('Three'));
    expect(shown(layout(source))).toEqual(['a.', '+b.', 'b.→c.', 'c.→d.']);
  });

  test('a number both views agree on shows once, without a change', () => {
    // The Original view counts One and Three, the Proposed view New and Three. The All Markup
    // walk counts all three paragraphs, but no view gives Three the letter c.
    const source = document(deleted(1, 'One'), inserted(3, 'New'), item('Three'));
    expect(shown(layout(source))).toEqual(['~a.', '+a.', 'b.']);
  });

  test('a nested level renumbers on its own', () => {
    const source = document(
      item('Parent'),
      item('Child one', 1),
      deleted(1, 'Child two', 1),
      item('Child three', 1),
      item('Next parent')
    );
    expect(shown(layout(source))).toEqual(['a.', '1)', '~2)', '3)→2)', 'b.']);
  });

  test('a paragraph whose own numbering changed shows its new marker plain', () => {
    // A `w:pPrChange` (§17.13.5.29) holds the `w:pPr` the paragraph had before. A change to
    // the paragraph's own `w:numPr` shows as formatting, and the items after it move.
    const changedTo = (level: number, old: string) =>
      `<w:p><w:pPr>${numPr(level)}<w:pPrChange w:id="1" ${STAMP}><w:pPr>${old}</w:pPr>` +
      '</w:pPrChange></w:pPr><w:r><w:t>Changed</w:t></w:r></w:p>';
    const demoted = document(item('One'), changedTo(1, numPr(0)), item('Three'));
    expect(shown(layout(demoted))).toEqual(['a.', '1)', 'c.→b.']);
    const numbered = document(item('One'), changedTo(0, ''), item('Three'));
    expect(shown(layout(numbered))).toEqual(['a.', 'b.', 'b.→c.']);
  });

  test('a list item in a table cell moves with the changes before it', () => {
    const styleCascade = buildStyleCascadeTable(
      part(
        `<w:styles xmlns:w="${W}"><w:style w:type="table" w:styleId="Probe">` +
          '<w:name w:val="Probe"/><w:rPr><w:sz w:val="16"/></w:rPr></w:style></w:styles>',
        '/word/styles.xml'
      ).root
    );
    const source = document(deleted(1, 'Gone'), table('Probe', row(item('In styled cell'))));
    const laid = layout(source, { styleCascade });
    expect(shown(laid)).toEqual(['~a.', 'b.→a.']);
    const cell = [...markersOf(laid).values()][1]!;
    expect(cell.style.fontSizePt).toBe(8);
    expect(cell.pieces!.every((piece) => piece.style.fontSizePt === 8)).toBe(true);
  });

  test('a paragraph that becomes numbered shows its Proposed number', () => {
    // The paragraph is numbered only by a tracked `w:pPrChange` (§17.13.5.29). In the Proposed
    // view it is a., so it never shows the All Markup count b.
    const numberedLater =
      `<w:p><w:pPr>${numPr(0)}<w:pPrChange w:id="5" ${STAMP}><w:pPr/></w:pPrChange></w:pPr>` +
      '<w:r><w:t>Now numbered</w:t></w:r></w:p>';
    const source = document(deleted(1, 'Gone'), numberedLater, item('Kept'));
    expect(shown(layout(source))).toEqual(['~a.', 'a.', 'b.']);
  });

  test('a paragraph that changes from a picture bullet shows its Proposed number', () => {
    // The `w:pPrChange` (§17.13.5.29) holds the old `w:numPr`: a list whose level draws a
    // picture (`w:lvlPicBulletId`, §17.9.9). The paragraph shows its new number plainly.
    const pictureNumbering = buildNumberingIndex(
      part(
        `<w:numbering xmlns:w="${W}" xmlns:v="urn:schemas-microsoft-com:vml"` +
          ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' +
          ' xmlns:o="urn:schemas-microsoft-com:office:office">' +
          '<w:numPicBullet w:numPicBulletId="0"><w:pict><v:shape id="b" type="#_x0000_t75"' +
          ' style="width:9pt;height:9pt" o:bullet="t"><v:imagedata r:id="rId1"/></v:shape>' +
          '</w:pict></w:numPicBullet>' +
          '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/>' +
          '<w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1."/>' +
          '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
          '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/>' +
          '<w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlPicBulletId w:val="0"/>' +
          '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
          '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
          '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
        '/word/numbering.xml'
      ).root
    );
    const wasPicture =
      `<w:p><w:pPr>${numPr(0)}<w:pPrChange w:id="5" ${STAMP}><w:pPr><w:numPr>` +
      '<w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr></w:pPrChange></w:pPr>' +
      '<w:r><w:t>Was a picture</w:t></w:r></w:p>';
    const source = document(deleted(1, 'Gone'), wasPicture, item('Kept'));
    const options = { numbering: pictureNumbering };
    expect(shown(layout(source, options))).toEqual(['~a.', 'a.', 'b.']);
  });

  test('a removed number follows the deletion mark of the revision markup settings', () => {
    const source = document(deleted(1, 'Gone'), item('Kept'));
    const withMark = (mark: 'hidden' | 'caret' | 'pound'): RevisionAuthorFilter => ({
      hiddenAuthors: new Set(),
      revisionMarkup: resolveRevisionMarkup({ deletions: { mark } }),
      cacheKey: `|markup:${mark}`,
    });
    expect(shown(layout(source, { filter: withMark('caret') }))).toEqual(['~^', '^→a.']);
    expect(shown(layout(source, { filter: withMark('pound') }))).toEqual(['~#', '#→a.']);
    // A hidden deletion shows no removed number: the deleted item has no marker at all.
    expect(shown(layout(source, { filter: withMark('hidden') }))).toEqual(['+a.']);
  });

  test('the pieces of a changed right-to-left marker fill its box exactly', () => {
    // The complex-script face (`w:rFonts` `w:cs`, §17.3.2.26) draws the right-to-left
    // characters of the marker. A period between two numbers joins the numbers, but a period
    // at the end of a side does not, so `2.1.` measured whole is not its sides measured apart.
    const source = document(deleted(1, 'First', 0, true), item('Second', 0, true));
    const laid = layout(source, { numbering: complexNumbering(1080), measurer: wide });
    const marker = [...markersOf(laid).values()][1]!;
    expect(marker.change).toEqual({ removed: '2.', added: '1.' });
    const width = marker.pieces!.reduce((sum, piece) => sum + piece.box.width, 0);
    expect(width).toBeCloseTo(marker.box.width, 5);
    const left = Math.min(...marker.pieces!.map((piece) => piece.box.x));
    expect(left).toBeCloseTo(marker.box.x, 5);
  });

  test('a changed right-to-left marker keeps clear of the text after it', () => {
    // With a narrow hanging indent (`w:ind` `w:hanging`, §17.3.1.12) both numbers outgrow the
    // slot, so the first line has to measure them as they paint to place the text past them.
    const source = document(deleted(1, 'First', 0, true), item('Second', 0, true));
    const laid = layout(source, { numbering: complexNumbering(540), measurer: wide });
    const page = laid.pages[0]!;
    const fragment = [...paragraphFragmentsOf(page)][1]!;
    const marker = fragment.marker!;
    const textRight = Math.max(
      ...fragment.lines[0]!.spans.filter((span) => span.text.trim()).map(
        (s) => s.box.x + s.box.width
      )
    );
    const markerLeft = Math.min(...marker.pieces!.map((piece) => piece.box.x));
    expect(textRight).toBeLessThanOrEqual(markerLeft + 1e-6);
  });

  test('a changed number takes the bold or italic face of its revision markup', () => {
    const source = document(deleted(1, 'Gone'), item('Kept'));
    const filter = markupFilter(
      { deletions: { mark: 'bold' }, insertions: { mark: 'italic' } },
      'bold-italic'
    );
    const marker = [...markersOf(layout(source, { filter })).values()][1]!;
    const [removed, added] = marker.pieces!;
    expect([removed!.change, removed!.style.bold, removed!.style.italic]).toEqual([
      'removed',
      true,
      false,
    ]);
    expect([added!.change, added!.style.bold, added!.style.italic]).toEqual(['added', false, true]);
    expect(removed!.box.width + added!.box.width).toBeCloseTo(marker.box.width, 5);
  });

  test('a table cell that a tracked change numbers moves the numbers after the table', () => {
    // The cell paragraph is numbered only by its `w:pPrChange` (§17.13.5.29), which the
    // Original view undoes. An unrelated tracked change after the table changes nothing.
    const numberedLater =
      `<w:p><w:pPr>${numPr(0)}<w:pPrChange w:id="5" ${STAMP}><w:pPr/></w:pPrChange></w:pPr>` +
      '<w:r><w:t>Cell</w:t></w:r></w:p>';
    const realigned =
      `<w:p><w:pPr><w:jc w:val="center"/><w:pPrChange w:id="7" ${STAMP}><w:pPr/></w:pPrChange>` +
      '</w:pPr><w:r><w:t>Centered</w:t></w:r></w:p>';
    const plain = document(table('', row(numberedLater)), item('After'));
    usedParaIds(plain.root); // Exercise the row summary before the tracked list walk.
    const withOther = document(table('', row(numberedLater)), item('After'), realigned);
    expect(shown(layout(plain))).toEqual(['a.', 'a.→b.']);
    expect(shown(layout(withOther))).toEqual(shown(layout(plain)));
  });

  test('a hidden paragraph that a tracked change numbers moves the numbers after it', () => {
    // The empty paragraph's mark is hidden (`w:vanish`, §17.3.2.41), so it has no line, but it
    // still counts. Its numbering comes only from its `w:pPrChange` (§17.13.5.29).
    const hiddenNumbered =
      `<w:p><w:pPr>${numPr(0)}<w:rPr><w:vanish/></w:rPr>` +
      `<w:pPrChange w:id="5" ${STAMP}><w:pPr/></w:pPrChange></w:pPr></w:p>`;
    const source = document(hiddenNumbered, item('Visible'));
    expect(shown(layout(source)).at(-1)).toBe('a.→b.');
  });

  test('a changed number keeps its revision face on a centered line', () => {
    // A line that centers its runs (`w:textAlignment`, §17.3.1.39) drops a larger marker onto
    // the text's baseline. The dropped marker keeps the bold and italic of its numbers.
    const largeNumbering = buildNumberingIndex(
      part(
        `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0">` +
          '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1."/>' +
          '<w:rPr><w:sz w:val="48"/></w:rPr><w:pPr><w:ind w:left="1440" w:hanging="1080"/></w:pPr>' +
          '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
        '/word/numbering.xml'
      ).root
    );
    const centered =
      `<w:p><w:pPr><w:textAlignment w:val="center"/>${numPr(0)}</w:pPr>` +
      '<w:r><w:t>Centered</w:t></w:r></w:p>';
    const source = document(deleted(1, 'Gone'), centered);
    const filter = markupFilter(
      { deletions: { mark: 'bold' }, insertions: { mark: 'italic' } },
      'bold-italic'
    );
    const marker = [
      ...markersOf(layout(source, { filter, numbering: largeNumbering })).values(),
    ][1]!;
    expect(
      marker.pieces!.map((piece) => [piece.change, piece.style.bold, piece.style.italic])
    ).toEqual([
      ['removed', true, false],
      ['added', false, true],
    ]);
  });

  test('a centered marker uses the height of its bold number', () => {
    const source = document(
      deleted(1, 'Gone'),
      `<w:p><w:pPr><w:textAlignment w:val="center"/>${numPr(0)}</w:pPr><w:r><w:t>Kept</w:t></w:r></w:p>`
    );
    const filter = markupFilter({ deletions: { mark: 'bold' } }, 'bold');
    const metrics = {
      ...measurer,
      lineMetrics: (style: Parameters<typeof measurer.lineMetrics>[0]) =>
        style.bold ? { height: 30, baseline: 24 } : { height: 10, baseline: 8 },
    };
    const marker = [...markersOf(layout(source, { filter, measurer: metrics })).values()][1]!;
    // The marker center is 9 pt above its baseline. The text center is 3 pt above its baseline.
    expect(marker.style.baselineShiftPt).toBeCloseTo(-6);
  });

  test('a changed number reserves the height of its revision face', () => {
    // A bold face that stands taller than the regular one sets the marker's ascent.
    const tallBold = {
      ...measurer,
      lineMetrics: (style: Parameters<typeof measurer.lineMetrics>[0]) => {
        const metrics = measurer.lineMetrics(style);
        return style.bold
          ? { height: metrics.height * 3, baseline: metrics.baseline * 3 }
          : metrics;
      },
    };
    const source = document(deleted(1, 'Gone'), item('Kept'));
    const lineHeight = (filter?: RevisionAuthorFilter) => {
      const laid = layout(source, { measurer: tallBold, ...(filter ? { filter } : {}) });
      return [...paragraphFragmentsOf(laid.pages[0]!)][1]!.lines[0]!.box.height;
    };
    const bold = markupFilter({ deletions: { mark: 'bold' } }, 'bold');
    expect(lineHeight(bold)).toBeGreaterThan(lineHeight() * 2);
  });

  test('a list item in a table cell says its changed numbers in the cell language', () => {
    // The table style sets the language (`w:lang`, §17.3.2.20) that an ordinal number
    // (`w:numFmt` ordinal, §17.18.59) is said in.
    const ordinalNumbering = buildNumberingIndex(
      part(
        `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0">` +
          '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="ordinal"/>' +
          '<w:lvlText w:val="%1"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>' +
          '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
        '/word/numbering.xml'
      ).root
    );
    const styleCascade = buildStyleCascadeTable(
      part(
        `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
          '<w:lang w:val="en-US"/></w:rPr></w:rPrDefault></w:docDefaults>' +
          '<w:style w:type="table" w:styleId="French"><w:name w:val="French"/>' +
          '<w:rPr><w:sz w:val="16"/><w:lang w:val="fr-FR"/></w:rPr></w:style></w:styles>',
        '/word/styles.xml'
      ).root
    );
    const before = document(
      item('Remove me'),
      deleted(1, 'Gone'),
      table('French', row(item('In a French cell')))
    );
    const body = before.root.children[0] as OoxmlElement;
    const source = {
      ...before,
      root: { ...before.root, children: [{ ...body, children: body.children.slice(1) }] },
    };
    const options = { numbering: ordinalNumbering, styleCascade };
    const cellText = (mode: RevisionDisplayMode) =>
      [...markersOf(layout(source, { ...options, displayMode: mode })).values()].at(-1)!.text;
    const removed = cellText('original');
    const added = cellText('proposed');
    expect(removed).not.toBe('2nd');
    const marker = [...markersOf(layout(source, options)).values()].at(-1)!;
    expect(marker.change).toEqual({ removed, added });
    expect(marker.text).toBe(removed + added);
    // The English labels keep their width after the edit. The French ones change from 3e2e to 2e1er.
    for (const displayMode of ['all-markup', 'original', 'proposed'] as const) {
      const session = createLayoutSession();
      const initial = layout(before, { ...options, displayMode, session });
      expect(shown(initial)).toEqual(shown(layout(before, { ...options, displayMode })));
      const sessionLayout = layout(source, { ...options, displayMode, session });
      const fresh = layout(source, { ...options, displayMode });
      expect([...markersOf(sessionLayout).values()].at(-1)).toEqual(
        [...markersOf(fresh).values()].at(-1)
      );
    }
  });

  test('the numbers agree with the Original and Proposed views of the same document', () => {
    const source = document(
      item('a'),
      deleted(1, 'b'),
      inserted(3, 'c'),
      item('d'),
      item('d.1', 1),
      inserted(5, 'd.2', 1),
      deleted(7, 'd.3', 1),
      item('d.4', 1),
      table('', row(item('e'))),
      deleted(11, 'g'),
      item('h')
    );
    const original = markersOf(layout(source, { displayMode: 'original' }));
    const proposed = markersOf(layout(source, { displayMode: 'proposed' }));
    const markup = markersOf(layout(source));
    expect(shown(layout(source))).toEqual([
      'a.',
      '~b.',
      '+b.',
      'c.',
      '1)',
      '+2)',
      '~2)',
      '3)',
      'd.',
      '~e.',
      'f.→e.',
    ]);
    for (const [id, marker] of markup) {
      const removed = original.get(id)?.text;
      const added = proposed.get(id)?.text;
      if (removed === added) {
        expect(marker.change).toBeUndefined();
        if (removed !== undefined) expect(marker.text).toBe(removed);
      } else {
        expect(marker.change).toEqual({
          ...(removed === undefined ? {} : { removed }),
          ...(added === undefined ? {} : { added }),
        });
        expect(marker.text).toBe((removed ?? '') + (added ?? ''));
      }
    }
  });

  test('the other views and a document without tracked changes show one number', () => {
    const source = document(deleted(1, 'First'), item('Second'));
    expect(shown(layout(source, { displayMode: 'proposed' }))).toEqual(['a.']);
    expect(shown(layout(source, { displayMode: 'original' }))).toEqual(['a.', 'b.']);
    expect(shown(layout(document(item('One'), item('Two'))))).toEqual(['a.', 'b.']);
  });

  test("a hidden author's changes move no number", () => {
    const source = document(deleted(1, 'First'), item('Second'));
    expect(shown(layout(source, { hidden: ['Reviewer'] }))).toEqual(['a.']);
  });

  test('a right-to-left paragraph shows the Original number on the right', () => {
    const source = document(deleted(1, 'First', 0, true), item('Second', 0, true));
    const marker = [...markersOf(layout(source)).values()][1]!;
    expect(marker.change).toEqual({ removed: 'b.', added: 'a.' });
    const pieces = marker.pieces!;
    // Visual order: the Proposed number's pieces, then the Original number's.
    const sides = pieces.map((piece) => piece.change);
    expect(sides.indexOf('removed')).toBeGreaterThan(sides.lastIndexOf('added'));
    for (let index = 1; index < pieces.length; index += 1)
      expect(pieces[index]!.box.x).toBeGreaterThanOrEqual(pieces[index - 1]!.box.x);
    const right = Math.max(...pieces.map((piece) => piece.box.x + piece.box.width));
    expect(right).toBeCloseTo(marker.box.x + marker.box.width, 5);
    expect(Math.min(...pieces.map((piece) => piece.box.x))).toBeGreaterThanOrEqual(
      marker.box.x - 1e-9
    );
  });

  test('a session keeps its view walks across an edit and agrees with a fresh layout', () => {
    // The relabel of reused pages is in `editor/__tests__/list-number-changes-relabel.test.ts`.
    const before = document(item('Removed later'), deleted(1, 'Deleted'), item('Kept'));
    // The same nodes without the first paragraph, as an edit leaves them.
    const body = before.root.children[0] as OoxmlElement;
    const after = {
      ...before,
      root: { ...before.root, children: [{ ...body, children: body.children.slice(1) }] },
    };
    const session = createLayoutSession();
    expect(shown(layout(before, { session }))).toEqual(['a.', '~b.', 'c.→b.']);
    const warm = layout(after, { session });
    expect(shown(warm)).toEqual(['~a.', 'b.→a.']);
    expect(shown(warm)).toEqual(shown(layout(after)));
    const marker = [...markersOf(warm).values()][1]!;
    expect(marker.pieces!.map((piece) => [piece.text, piece.change])).toEqual([
      ['b.', 'removed'],
      ['a.', 'added'],
    ]);
  });

  test('a session finds the changes that edits add and remove, in the body and in a cell', () => {
    // Each step replaces one body block and keeps the other nodes, as an edit does. The new
    // block has the same node IDs, and the old and new blocks both hold a tracked change.
    const insertedText = (id: number, text: string) =>
      `<w:p><w:pPr>${numPr(0)}</w:pPr><w:ins w:id="${id}" ${STAMP}><w:r><w:t>${text}</w:t>` +
      '</w:r></w:ins></w:p>';
    const numberedLater =
      `<w:p><w:pPr>${numPr(0)}<w:pPrChange w:id="5" ${STAMP}><w:pPr/></w:pPrChange></w:pPr>` +
      '<w:r><w:t>Cell</w:t></w:r></w:p>';
    const blocks = (first: string, cell: string) =>
      document(first, table('', row(cell)), item('Two'), item('Three'));
    const plain = blocks(insertedText(1, 'One'), insertedText(3, 'Cell'));
    const withBlock = (source: OoxmlPart, index: number, from: OoxmlPart): OoxmlPart => {
      const body = source.root.children[0] as OoxmlElement;
      const children = [...body.children];
      children[index] = (from.root.children[0] as OoxmlElement).children[index]!;
      return { ...source, root: { ...source.root, children: [{ ...body, children }] } };
    };
    const session = createLayoutSession();
    let current = plain;
    const step = (index: number, from: OoxmlPart, expected: string[]) => {
      current = withBlock(current, index, from);
      const warm = layout(current, { session });
      expect(shown(warm)).toEqual(expected);
      expect(shown(warm)).toEqual(shown(layout(current)));
    };
    expect(shown(layout(current, { session }))).toEqual(['a.', 'b.', 'c.', 'd.']);
    step(1, blocks(insertedText(1, 'One'), numberedLater), ['a.', 'b.', 'b.→c.', 'c.→d.']);
    step(1, plain, ['a.', 'b.', 'c.', 'd.']);
    step(0, blocks(deleted(1, 'One'), insertedText(3, 'Cell')), ['~a.', 'b.→a.', 'c.→b.', 'd.→c.']);
    step(0, plain, ['a.', 'b.', 'c.', 'd.']);
  });
});
