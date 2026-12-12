// A space before a closing mark such as `:` (UAX #14 LB13) by compatibility mode
// (`w:compatSetting` `compatibilityMode`, ECMA-376 Part 1, 17.15.3.4) and by run language
// (`w:lang` `w:eastAsia`, 17.3.2.20).
//
// In Latin text, modes 14 and 15 hold the word, the space, and the mark together; mode 12 and a
// document without a mode break at the space, and the mark opens the next line. With an East
// Asian language, the mark may not open a line (`w:kinsoku`, 17.3.1.16), so the space before
// it is no break either, in every mode.

import { COMPAT_SETTING_URI } from '../compatibility/compatibility-profile.ts';
import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { breakParagraph } from '../paragraph-flow.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { resolveCjkTypography } from '../cjk-typography.ts';
import { buildStyleCascadeTable, resolveParagraphLayoutInputs } from '../style-cascade.ts';
import { NO_THEME_FONTS } from '../run-style.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);

function root(xml: string): OoxmlElement {
  const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part.root;
}

/** The lines of one paragraph, 6pt a character, in a 60pt measure. */
function lines(text: string, mode: number | null, language = '', jc = 'left'): string[] {
  const compat =
    mode === null
      ? ''
      : `<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="${mode}"/></w:compat>`;
  const settings = root(`<w:settings xmlns:w="${W}">${compat}</w:settings>`);
  const styles = root(
    `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Test CJK"/>${language}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
  );
  const cascade = buildStyleCascadeTable(
    styles,
    { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
    settings
  );
  const paragraph = root(
    `<w:p xmlns:w="${W}"><w:pPr><w:jc w:val="${jc}"/></w:pPr><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
  );
  const inputs = resolveParagraphLayoutInputs(paragraph, 60, cascade);
  return breakParagraph(
    paragraph,
    'p',
    0,
    60,
    measurer,
    undefined,
    null,
    inputs.inheritedRunProperties,
    undefined,
    undefined,
    undefined,
    { typography: resolveCjkTypography(inputs.props, cascade.typography) }
  ).map((line) => line.spans.map((span) => span.text).join(''));
}

const CHINESE = '<w:lang w:val="fr-FR" w:eastAsia="zh-CN"/>';

test('modes 14 and 15 hold a space to the closing mark after it', () => {
  for (const mode of [14, 15])
    expect(lines('Alpha Bet : Next', mode)).toEqual(['Alpha ', 'Bet : Next']);
});

test('mode 12 and a document without a mode break at the space before the mark', () => {
  for (const mode of [12, null])
    expect(lines('Alpha Bet : Next', mode)).toEqual(['Alpha Bet ', ': Next']);
});

test('in a run with an East Asian language the word, the space, and the mark move together', () => {
  for (const jc of ['left', 'center'])
    expect(lines('Alpha Bet : Next', 15, CHINESE, jc)).toEqual(['Alpha ', 'Bet : Next']);
});

test('a legacy mode hangs that mark past the margin, after the space too', () => {
  for (const mode of [12, 14, null])
    for (const jc of ['left', 'center'])
      expect(lines('Alpha Bet : Next', mode, CHINESE, jc)).toEqual(['Alpha Bet :', ' Next']);
  // One more letter and the mark would need more room than it has: the group moves.
  expect(lines('Alpha Beta : Next', 12, CHINESE)).toEqual(['Alpha ', 'Beta : ', 'Next']);
});
