// Automatic hyphenation at line ends: `w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10),
// `w:hyphenationZone` (§17.15.1.53), `w:consecutiveHyphenLimit` (§17.15.1.22),
// `w:doNotHyphenateCaps` (§17.15.1.37), `w:suppressAutoHyphens` (§17.3.1.34), and the run
// language `w:lang` (§17.3.2.20). At 11pt the fixed measurer gives 6pt to each character.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { autoHyphenationFromSettings } from '../auto-hyphenation.ts';
import {
  installHyphenationProvider,
  loadHyphenationLanguages,
} from '../hyphenation/hyphenation-languages.ts';
import { caretAt } from '../semantic-interaction.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { LineRecord } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { testHyphenationProvider } from './hyphenation-test-provider.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const measurer = createFixedMeasurer(6, 14);
const MODE_15 =
  '<w:compat><w:compatSetting w:name="compatibilityMode" ' +
  'w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>';

beforeAll(() => {
  installHyphenationProvider(testHyphenationProvider);
  return loadHyphenationLanguages(['de-DE', 'da-DK', 'nb-NO']);
});
afterAll(() => installHyphenationProvider(null));

function part(xml: string, name: string) {
  const read = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

interface Options {
  readonly settings?: string;
  readonly lang?: string;
  readonly pPr?: string;
  readonly rPr?: string;
  /** The measure of the text column, in characters. */
  readonly chars?: number;
  /** The compatibility mode that the settings declare and that layout receives. */
  readonly mode?: 15;
}

function layoutOf(text: string, options: Options = {}) {
  const chars = options.chars ?? 16;
  const width = chars * 120;
  const lang = options.lang ?? 'de-DE';
  const rPr = `<w:rPr><w:sz w:val="22"/><w:lang w:val="${lang}"/>${options.rPr ?? ''}</w:rPr>`;
  const document = part(
    `<w:document xmlns:w="${W}"><w:body>` +
      `<w:p>${options.pPr ? `<w:pPr>${options.pPr}</w:pPr>` : ''}` +
      `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>` +
      `<w:sectPr><w:pgSz w:w="${width + 800}" w:h="9000"/>` +
      '<w:pgMar w:left="400" w:right="400" w:top="200" w:bottom="200"/></w:sectPr>' +
      '</w:body></w:document>',
    '/word/document.xml'
  );
  const settings = part(
    `<w:settings xmlns:w="${W}">${options.settings ?? '<w:autoHyphenation/>'}` +
      `${options.mode ? MODE_15 : ''}</w:settings>`,
    '/word/settings.xml'
  );
  return layoutSemanticDocument(document, 1, {
    measurer,
    ...(options.mode ? { compatibilityMode: options.mode } : {}),
    styleCascade: buildStyleCascadeTable(null, undefined, settings.root),
  });
}

function linesOf(text: string, options?: Options): readonly LineRecord[] {
  const paragraph = layoutOf(text, options).pages[0]!.fragments.find(
    (fragment) => fragment.kind === 'paragraph'
  )!;
  if (paragraph.kind !== 'paragraph') throw new Error('Missing paragraph');
  return paragraph.lines;
}

function shown(lines: readonly LineRecord[]): string[] {
  return lines.map((line) =>
    line.spans
      .map((span) => span.text)
      .join('')
      .trimEnd()
  );
}

test('a German word that does not fit breaks at a hyphenation point and shows a hyphen', () => {
  // 16 characters: "Die " takes 4, so "Silbentren-" (11) fits and "Silbentrennung" (14) does not.
  const lines = linesOf('Die Silbentrennung hilft');
  expect(shown(lines)).toEqual(['Die Silbentren-', 'nung hilft']);
  const hyphen = lines[0]!.spans.at(-1)!;
  expect(hyphen.optionalHyphenBreak).toBe(true);
  expect(hyphen.projected).toBe(true);
  // The hyphen holds no model text: the next line starts where the first part ends.
  expect(hyphen.range.start).toBe(hyphen.range.end);
  expect(hyphen.range.end).toBe(14);
  expect(lines[0]!.range.end).toBe(14);
  expect(lines[1]!.range.start).toBe(14);
  expect(hyphen.box.width).toBeCloseTo(6, 3);
});

test('every model character stays on exactly one line', () => {
  const text = 'Donaudampfschifffahrtsgesellschaftskapitän';
  const lines = linesOf(text, { chars: 12 });
  const model = lines
    .flatMap((line) => line.spans.filter((span) => !span.projected).map((span) => span.text))
    .join('');
  expect(model).toBe(text);
  for (const line of lines.slice(0, -1)) expect(line.spans.at(-1)!.optionalHyphenBreak).toBe(true);
  for (const line of shown(lines)) expect(line.length).toBeLessThanOrEqual(12);
});

test('Danish and Norwegian words hyphenate with their own patterns', () => {
  expect(shown(linesOf('Et forsikringsselskab', { lang: 'da-DK', chars: 16 }))).toEqual([
    'Et forsikrings-',
    'selskab',
  ]);
  expect(shown(linesOf('Et forsikringsselskap', { lang: 'nb-NO', chars: 16 }))).toEqual([
    'Et forsikrings-',
    'selskap',
  ]);
  expect(shown(linesOf('Et forsikringsselskap', { lang: 'nn-NO', chars: 16 }))).toEqual([
    'Et forsikrings-',
    'selskap',
  ]);
});

test('words stay whole without automatic hyphenation or patterns for the language', () => {
  const whole = ['Die', 'Silbentrennung', 'hilft'];
  expect(shown(linesOf('Die Silbentrennung hilft', { settings: '' }))).toEqual(whole);
  expect(
    shown(linesOf('Die Silbentrennung hilft', { settings: '<w:autoHyphenation w:val="0"/>' }))
  ).toEqual(whole);
  expect(shown(linesOf('Die Silbentrennung hilft', { lang: 'fr-FR' }))).toEqual(whole);
});

test('a paragraph with suppressAutoHyphens keeps its words whole', () => {
  expect(shown(linesOf('Die Silbentrennung hilft', { pPr: '<w:suppressAutoHyphens/>' }))).toEqual([
    'Die',
    'Silbentrennung',
    'hilft',
  ]);
  expect(
    shown(linesOf('Die Silbentrennung hilft', { pPr: '<w:suppressAutoHyphens w:val="0"/>' }))[0]
  ).toBe('Die Silbentren-');
});

test('a word is not hyphenated when the room left is less than the hyphenation zone', () => {
  // The room after "Die " is 12 characters, 72pt or 1440 twips.
  const settings = (zone: number) => `<w:autoHyphenation/><w:hyphenationZone w:val="${zone}"/>`;
  expect(shown(linesOf('Die Silbentrennung hilft', { settings: settings(1440) }))[0]).toBe(
    'Die Silbentren-'
  );
  expect(shown(linesOf('Die Silbentrennung hilft', { settings: settings(1460) }))[0]).toBe('Die');
});

test('compatibility mode 15 does not read the hyphenation zone', () => {
  const settings = '<w:autoHyphenation/><w:hyphenationZone w:val="1460"/>';
  expect(shown(linesOf('Die Silbentrennung hilft', { settings, mode: 15 }))[0]).toBe(
    'Die Silbentren-'
  );
});

test('the part of a word after the hyphen keeps at least three letters', () => {
  // "Verträge" breaks at "Ver-trä-ge". "Die Verträ-" fits in 11 characters, but "ge" is too short.
  expect(shown(linesOf('Die Verträge', { chars: 11 }))).toEqual(['Die Ver-', 'träge']);
});

test('a justified line shrinks its spaces to keep a longer first part', () => {
  // "a b c d e f Silben-" is 19 characters in a measure of 18. Its six spaces can give up 9pt.
  const text = 'a b c d e f Silbentrennung';
  const justified = { chars: 18, pPr: '<w:jc w:val="both"/>' };
  expect(shown(linesOf(text, { ...justified, mode: 15 }))[0]).toBe('a b c d e f Silben-');
  // Lines that keep natural spaces take the shorter part.
  expect(shown(linesOf(text, justified))[0]).toBe('a b c d e f Sil-');
  expect(shown(linesOf(text, { chars: 18, mode: 15 }))[0]).toBe('a b c d e f Sil-');
});

test('consecutiveHyphenLimit stops a hyphen on the line after the limit', () => {
  const text = 'Rechtschreibung Rechtschreibung Rechtschreibung Rechtschreibung';
  // In 18 characters, each line ends with "Recht-" after the rest of the word before it.
  const free = shown(linesOf(`xxxxxxx ${text}`, { chars: 18 }));
  expect(free.filter((line) => line.endsWith('-')).length).toBeGreaterThan(1);
  const limited = shown(
    linesOf(`xxxxxxx ${text}`, {
      chars: 18,
      settings: '<w:autoHyphenation/><w:consecutiveHyphenLimit w:val="1"/>',
    })
  );
  for (let index = 1; index < limited.length; index += 1)
    expect(limited[index - 1]!.endsWith('-') && limited[index]!.endsWith('-')).toBe(false);
});

test('doNotHyphenateCaps keeps words in capitals whole', () => {
  const settings = '<w:autoHyphenation/><w:doNotHyphenateCaps/>';
  expect(shown(linesOf('Die SILBENTRENNUNG hilft', { settings }))).toEqual([
    'Die',
    'SILBENTRENNUNG',
    'hilft',
  ]);
  expect(shown(linesOf('Die Silbentrennung hilft', { settings, rPr: '<w:caps/>' }))).toEqual([
    'Die',
    'Silbentrennung',
    'hilft',
  ]);
  expect(shown(linesOf('Die SILBENTRENNUNG hilft'))[0]).toBe('Die SILBENTREN-');
});

test('a justified line ends with its hyphen at the right edge', () => {
  const lines = linesOf('Die Silbentrennung hilft', { pPr: '<w:jc w:val="both"/>' });
  const hyphen = lines[0]!.spans.at(-1)!;
  // Span boxes count from the text column, which is 16 characters wide.
  expect(hyphen.box.x + hyphen.box.width).toBeCloseTo(16 * 6, 1);
  // Without justification the line ends after the hyphen, short of the edge.
  const ragged = linesOf('Die Silbentrennung hilft')[0]!.spans.at(-1)!;
  expect(ragged.box.x + ragged.box.width).toBeCloseTo(15 * 6, 1);
});

test('a word across three matching runs keeps its hyphenation points and offsets', () => {
  const boundary = '</w:t></w:r><w:r><w:rPr><w:sz w:val="22"/><w:lang w:val="de-DE"/></w:rPr><w:t>';
  const split = ['Die Si', 'l', 'bentrennung hilft'].join(boundary);
  const lines = linesOf(split);
  expect(shown(lines)).toEqual(['Die Silbentren-', 'nung hilft']);
  expect(lines[0]!.spans.at(-1)!.range.start).toBe(14);
  expect(lines[1]!.range.start).toBe(14);
  for (const options of [{ settings: '' }, { pPr: '<w:suppressAutoHyphens/>' }]) {
    expect(shown(linesOf(split, options))).toEqual(['Die', 'Silbentrennung', 'hilft']);
  }
  const mixed = split.replace('de-DE', 'da-DK');
  expect(shown(linesOf(mixed))).toEqual(['Die', 'Silbentrennung', 'hilft']);
});

test('a change of style or an optional hyphen prevents automatic hyphenation', () => {
  // "Silben" and "trennung" in two runs: the word stays whole.
  const split = linesOf(
    'Die Silben</w:t></w:r><w:r><w:rPr><w:sz w:val="22"/><w:b/></w:rPr><w:t>trennung hilft'
  );
  expect(shown(split)).toEqual(['Die', 'Silbentrennung', 'hilft']);
  // An optional hyphen is the only break in its word.
  const soft = linesOf(
    'Die Sil</w:t></w:r><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:softHyphen/></w:r>' +
      '<w:r><w:rPr><w:sz w:val="22"/><w:lang w:val="de-DE"/></w:rPr><w:t>bentrennung hilft'
  );
  expect(shown(soft)[0]!.replaceAll('\u00ad', '')).toBe('Die Sil');
});

test('a word whose run ends with a space after it hyphenates before the next run', () => {
  // The space ends "Silbentrennung", so the letters of the next run start another word.
  const lines = linesOf(
    'Die Silbentrennung </w:t></w:r><w:r><w:rPr><w:sz w:val="22"/><w:lang w:val="de-DE"/></w:rPr><w:t>hilft'
  );
  expect(shown(lines)).toEqual(['Die Silbentren-', 'nung hilft']);
});

test('the first part of a hyphenated word keeps the room of its run border', () => {
  // `w:bdr` (§17.3.2.4, `CT_Border`) puts room before the run; the first part starts after it.
  const bordered = linesOf(
    'Die </w:t></w:r><w:r><w:rPr><w:sz w:val="22"/><w:lang w:val="de-DE"/>' +
      '<w:bdr w:val="single" w:sz="4" w:space="4" w:color="000000"/></w:rPr><w:t>Silbentrennung'
  );
  expect(shown(bordered)[0]).toMatch(/-$/);
  const spans = bordered[0]!.spans;
  const part = spans.at(-2)!;
  const before = spans.at(-3)!;
  expect(part.box.x).toBeGreaterThan(before.box.x + before.box.width + 1);
  expect(bordered[0]!.box.width).toBeLessThanOrEqual(16 * 6 + 0.5);
  // A bordered word that fits on no line still hyphenates on its own line before a cut.
  const wide = linesOf(
    'Die </w:t></w:r><w:r><w:rPr><w:sz w:val="22"/><w:lang w:val="de-DE"/>' +
      '<w:bdr w:val="single" w:sz="4" w:space="4" w:color="000000"/></w:rPr><w:t>Donaudampfschifffahrt',
    { chars: 12 }
  );
  expect(shown(wide)[1]).toMatch(/-$/);
});

test('a word that fits on no line hyphenates on the next line before a cut at a character', () => {
  expect(shown(linesOf('schaft sowie Rechtsschutzversicherung'))).toEqual([
    'schaft sowie',
    'Rechtsschutzver-',
    'sicherung',
  ]);
  // A tab carries a word that does not fit after it to the next line. There the word hyphenates
  // after the tab, where without hyphenation it is cut at the margin.
  expect(shown(linesOf('Die</w:t><w:tab/><w:t>Silbentrennung hilft'))).toEqual([
    'Die',
    '\tSilben-',
    'trennung hilft',
  ]);
});

test('the rest of a word breaks only at the points of the whole word', () => {
  // "Urinstinkt" has one point, "Ur-instinkt". Its rest is cut at the margin, not at "in-".
  const lines = shown(linesOf('Urinstinkt', { chars: 6 }));
  expect(lines[0]).toBe('Ur-');
  expect(lines.slice(1).some((line) => line.endsWith('-'))).toBe(false);
  expect(shown(linesOf('Rechtsschutzversicherung', { chars: 12 }))).toEqual([
    'Rechts-',
    'schutzversi-',
    'cherung',
  ]);
});

test('the caret at the break offset sits on the next line', () => {
  const layout = layoutOf('Die Silbentrennung hilft');
  const paragraph = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'paragraph')!;
  if (paragraph.kind !== 'paragraph') throw new Error('Missing paragraph');
  const paragraphId = paragraph.paragraphId;
  const before = caretAt(layout, { paragraphId, offset: 13 }, measurer)!;
  const atBreak = caretAt(layout, { paragraphId, offset: 14 }, measurer)!;
  expect(atBreak.y).toBeGreaterThan(before.y);
});

test('settings read the zone in points and the limit above 0', () => {
  const read = (children: string) =>
    autoHyphenationFromSettings(
      part(`<w:settings xmlns:w="${W}">${children}</w:settings>`, '/word/settings.xml').root
    );
  expect(read('<w:hyphenationZone w:val="720"/>')).toEqual({});
  expect(
    read(
      '<w:autoHyphenation/><w:hyphenationZone w:val="720"/><w:consecutiveHyphenLimit w:val="2"/>'
    )
  ).toEqual({ autoHyphenation: true, hyphenationZonePt: 36, consecutiveHyphenLimit: 2 });
  expect(
    read('<w:autoHyphenation/><w:hyphenationZone w:val="x"/><w:consecutiveHyphenLimit w:val="0"/>')
  ).toEqual({ autoHyphenation: true });
  expect(read('<w:autoHyphenation/><w:hyphenationZone w:val="999999999"/>')).toEqual({
    autoHyphenation: true,
    hyphenationZonePt: 1584,
  });
});

// A float with `wp:wrapSquare wrapText="bothSides"` (§20.4.2.17) splits a line into two passages.
// A word that overflows the left passage moves whole into the right passage on the same line.
interface FloatOptions {
  readonly settings?: string;
  readonly pPr?: string;
  /** Where the float starts, in points from the column. */
  readonly left?: number;
  /** The compatibility mode that the settings declare and that layout receives. */
  readonly mode?: 15;
}

/** The lines of `text` beside a float at 60 pt with `floatWidth`, in a 240 pt column. */
function linesBesideFloat(
  floatWidth: number,
  text: string,
  { settings = '<w:autoHyphenation/>', pPr = '', left = 60, mode }: FloatOptions = {}
): readonly LineRecord[] {
  const emu = (pt: number) => Math.round(pt * 12_700);
  const xml =
    `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
    `<w:body><w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:drawing>` +
    '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    `<wp:positionH relativeFrom="column"><wp:posOffset>${emu(left)}</wp:posOffset></wp:positionH>` +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `<wp:extent cx="${emu(floatWidth)}" cy="${emu(60)}"/>` +
    '<wp:wrapSquare wrapText="bothSides" distT="0" distB="0" distL="0" distR="0"/>' +
    '<wp:docPr id="1" name="pic"/>' +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:ext cx="${emu(floatWidth)}" cy="${emu(60)}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic>` +
    '</wp:anchor></w:drawing></w:r>' +
    '<w:r><w:rPr><w:sz w:val="22"/><w:lang w:val="de-DE"/></w:rPr><w:t xml:space="preserve">' +
    `${text}</w:t></w:r></w:p>` +
    '<w:sectPr><w:pgSz w:w="5600" w:h="9000"/>' +
    '<w:pgMar w:left="400" w:right="400" w:top="200" w:bottom="200"/></w:sectPr></w:body></w:document>';
  const document = load(xml);
  const settingsPart = part(
    `<w:settings xmlns:w="${W}">${settings}${mode ? MODE_15 : ''}</w:settings>`,
    '/word/settings.xml'
  );
  const layout = layoutSemanticDocument(document, 1, {
    measurer,
    ...(mode ? { compatibilityMode: mode } : {}),
    inlineDrawingLayout: layoutContext(document),
    styleCascade: buildStyleCascadeTable(null, undefined, settingsPart.root),
  });
  const paragraph = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'paragraph')!;
  if (paragraph.kind !== 'paragraph') throw new Error('Missing paragraph');
  return paragraph.lines;
}

function besideFloat(floatWidth: number, text = 'Die Silbentrennung'): string[] {
  return linesBesideFloat(floatWidth, text).map((line) =>
    line.spans.map((span) => span.text).join('')
  );
}

test('a word that overflows a passage beside a float moves to the next passage whole', () => {
  // The passage right of the float is 120 pt: the whole word fits there.
  const text = besideFloat(60);
  expect(text[0]).toContain('Silbentrennung');
  expect(text.join('|')).not.toContain('-');
});

test('a word that fits in no later passage beside a float hyphenates at the passage end', () => {
  // The passage right of the float is 20 pt: too narrow for the word, so it hyphenates.
  expect(besideFloat(160)[0]).toContain('Sil-');
});

// A run can change only its paint inside a word: `w:color` (§17.3.2.6, `CT_Color`) or `w:u`
// (§17.3.2.40, `CT_Underline`). The word then breaks where the same word in one run breaks.
/** Text that starts another run (`w:r`, §17.3.2.25, `CT_R`) with the run properties `rPr`. */
const run = (rPr: string, lang = 'de-DE') =>
  `</w:t></w:r><w:r><w:rPr><w:sz w:val="22"/><w:lang w:val="${lang}"/>${rPr}</w:rPr>` +
  '<w:t xml:space="preserve">';
const RED = run('<w:color w:val="FF0000"/>');
const UNDERLINED = run('<w:u w:val="single"/>');
const PLAIN = run('');
const TEXT = 'Die Silbentrennung hilft';
/** `TEXT` with `seam` after its first `offset` characters. */
const seamAt = (seam: string, offset: number) => TEXT.slice(0, offset) + seam + TEXT.slice(offset);

/** Each line as its text, its model range, and its width. */
const geometry = (lines: readonly LineRecord[]) =>
  lines.map((line) => [
    line.spans.map((span) => span.text).join(''),
    line.range.start,
    line.range.end,
    Math.round(Math.max(...line.spans.map((span) => span.box.x + span.box.width)) * 100),
  ]);

const PAINT_OPTIONS: readonly Options[] = [
  {},
  { mode: 15 },
  { pPr: '<w:jc w:val="both"/>' },
  { pPr: '<w:jc w:val="both"/>', mode: 15 },
  { pPr: '<w:ind w:left="240" w:hanging="240"/><w:jc w:val="right"/>', mode: 15 },
];

test('a color or underline change inside a word keeps every line break of the plain text', () => {
  for (const options of PAINT_OPTIONS)
    for (let chars = 5; chars <= 26; chars += 1) {
      const intact = geometry(linesOf(TEXT, { ...options, chars }));
      for (let offset = 5; offset < 18; offset += 1)
        for (const seam of [RED, UNDERLINED])
          expect({
            ...{ options, chars, offset },
            lines: geometry(linesOf(seamAt(seam, offset), { ...options, chars })),
          }).toEqual({ options, chars, offset, lines: intact });
    }
});

test('a word that changes color at each letter breaks as the plain text does', () => {
  const text = 'a b c d Donaudampfschifffahrtsgesellschaftskapitän Rechtsschutzversicherung sowie';
  const letters = [...text].map((letter, at) => (at % 2 ? RED : PLAIN) + letter).join('');
  for (const options of PAINT_OPTIONS)
    for (let chars = 8; chars <= 50; chars += 3) {
      const intact = geometry(linesOf(text, { ...options, chars }));
      expect({ chars, lines: geometry(linesOf(letters, { ...options, chars })) }).toEqual({
        chars,
        lines: intact,
      });
    }
});

test('each part of a painted word keeps its own color, range, and caret', () => {
  const colors = (lines: readonly LineRecord[]) =>
    lines.map((line) => line.spans.map((span) => [span.text, span.range.start, span.style.color]));
  const red = expect.stringMatching(/FF0000/i);
  // The break is in the run that is already on the line, after "Silben".
  const early = linesOf(seamAt(RED, 12), { chars: 11 });
  expect(colors(early).map((line) => line.filter(([text]) => text !== ' '))).toEqual([
    [
      ['Die ', 0, null],
      ['Silben', 4, null],
      ['-', 10, null],
    ],
    [
      ['tr', 10, null],
      ['ennung ', 12, red],
    ],
    [['hilft', 19, red]],
  ]);
  // The break is at the color change: the hyphen has the color of the letters before it.
  const seam = linesOf(seamAt(RED, 10), { chars: 11 });
  expect(colors(seam)[0]!.at(-1)).toEqual(['-', 10, null]);
  expect(colors(seam)[1]![0]).toEqual(['trennung ', 10, red]);
  // The break is in the later run.
  const late = linesOf(seamAt(RED, 10));
  expect(colors(late)[0]!.slice(-3)).toEqual([
    ['Silben', 4, null],
    ['tren', 10, red],
    ['-', 14, red],
  ]);
  for (const lines of [early, seam, late]) {
    const hyphen = lines[0]!.spans.at(-1)!;
    expect(hyphen).toMatchObject({ projected: true, optionalHyphenBreak: true });
    expect(hyphen.range.start).toBe(hyphen.range.end);
  }
  // The caret at the break is on the next line, and the letters after it follow each other.
  const layout = layoutOf(seamAt(RED, 12), { chars: 11 });
  const paragraph = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'paragraph')!;
  if (paragraph.kind !== 'paragraph') throw new Error('Missing paragraph');
  const caret = (offset: number) =>
    caretAt(layout, { paragraphId: paragraph.paragraphId, offset }, measurer)!;
  expect(caret(10).y).toBeGreaterThan(caret(9).y);
  expect(caret(12).y).toBe(caret(10).y);
  expect(caret(12).x - caret(10).x).toBeCloseTo(12, 3);
  expect(caret(13).x - caret(12).x).toBeCloseTo(6, 3);
});

test('a painted word obeys the hyphenation settings of the plain word', () => {
  const painted = seamAt(RED, 10);
  const whole = ['Die', 'Silbentrennung', 'hilft'];
  expect(shown(linesOf(painted, { settings: '' }))).toEqual(whole);
  expect(shown(linesOf(painted, { pPr: '<w:suppressAutoHyphens/>' }))).toEqual(whole);
  expect(shown(linesOf(painted.replaceAll('de-DE', 'fr-FR'), { lang: 'fr-FR' }))).toEqual(whole);
  const zone = '<w:autoHyphenation/><w:hyphenationZone w:val="1460"/>';
  expect(shown(linesOf(painted, { settings: zone }))[0]).toBe('Die');
  const text = 'xxxxxxx Rechtschreibung Rechtschreibung Rechtschreibung';
  const settings = '<w:autoHyphenation/><w:consecutiveHyphenLimit w:val="1"/>';
  for (const options of [{}, { settings }])
    expect(
      geometry(linesOf(text.replaceAll('schr', `sch${RED}r`), { ...options, chars: 18 }))
    ).toEqual(geometry(linesOf(text, { ...options, chars: 18 })));
});

test('a change of more than color or underline keeps a painted word whole', () => {
  const whole = ['Die', 'Silbentrennung', 'hilft'];
  const color = '<w:color w:val="FF0000"/>';
  for (const seam of [
    run(`${color}<w:b/>`),
    run(`${color}<w:i/>`),
    run(`${color}<w:highlight w:val="yellow"/>`),
    run(`${color}<w:strike/>`),
    run(`${color}<w:spacing w:val="2"/>`),
    run(color, 'da-DK'),
  ])
    expect(shown(linesOf(seamAt(seam, 10)))).toEqual(whole);
  // An optional hyphen is the only break in its word, also beside a color change.
  const soft = `Die Sil</w:t><w:softHyphen/><w:t>ben${RED}trennung hilft`;
  expect(shown(linesOf(soft))[0]!.replaceAll('\u00ad', '')).toBe('Die Sil');
});

test('a painted word beside a float uses the passages of the plain word', () => {
  // At offset 10, the first run ends exactly where the passage left of the float ends.
  for (const width of [30, 60, 90, 120, 160])
    for (const offset of [6, 7, 8, 9, 10, 11, 12, 14])
      expect({ width, offset, lines: besideFloat(width, seamAt(RED, offset)) }).toEqual({
        width,
        offset,
        lines: besideFloat(width, TEXT),
      });
});

test('a paint change exactly at a float edge keeps the line breaks of the plain text', () => {
  const options: readonly FloatOptions[] = [
    {},
    { pPr: '<w:jc w:val="both"/>', mode: 15 },
    { settings: '<w:autoHyphenation/><w:hyphenationZone w:val="1460"/>' },
  ];
  // The last word has no hyphenation point.
  for (const text of [TEXT, 'Die Donaudampfschifffahrtsgesellschaft', 'Die xxxxxxxxxxxxxxxxxxxxxx'])
    for (const option of options)
      for (let offset = 5; offset < 18; offset += 1)
        for (const width of [60, 90, 120, 160]) {
          const at = { ...option, left: offset * 6 };
          const intact = geometry(linesBesideFloat(width, text, at));
          const letters = text.match(/\S\s*/g)!.map((letter, i) => (i % 2 ? RED : PLAIN) + letter);
          for (const painted of [
            text.slice(0, offset) + RED + text.slice(offset),
            text.slice(0, offset) + UNDERLINED + text.slice(offset),
            letters.join(''),
          ]) {
            const lines = geometry(linesBesideFloat(width, painted, at));
            expect({ painted, at, width, lines }).toEqual({ painted, at, width, lines: intact });
          }
        }
});

test('a painted word that breaks at a float edge keeps its colors, ranges, and caret', () => {
  const lines = linesBesideFloat(160, seamAt(RED, 10));
  const spans = lines.flatMap((line) => line.spans);
  const model = spans.filter((span) => !span.projected);
  expect(model.map((span) => span.text).join('')).toBe(TEXT);
  // The anchor of the float takes the first model offset.
  for (const span of model) expect(span.style.color !== null).toBe(span.range.start >= 11);
  const hyphen = lines[0]!.spans.at(-1)!;
  expect(hyphen).toMatchObject({ text: '-', projected: true, optionalHyphenBreak: true });
  expect(hyphen.range).toMatchObject({ start: 8, end: 8 });
  expect(lines[1]!.range.start).toBe(8);
});

test('a style change exactly at a float edge moves the word whole', () => {
  for (const seam of [run('<w:color w:val="FF0000"/><w:strike/>'), run('', 'da-DK')])
    expect(shown(linesBesideFloat(160, seamAt(seam, 10)))).toEqual(['Die', 'Silbentrennung hilft']);
});
