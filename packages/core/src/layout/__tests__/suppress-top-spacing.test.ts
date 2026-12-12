// `w:suppressTopSpacing` (ECMA-376 Part 4, 14.8.3.43): the body line that opens a page drops
// the space an exact or at-least line height (`w:spacing` `w:lineRule`, Part 1, 17.3.1.33)
// adds above its text. An exact line keeps at most 9.6 pt above its baseline, an at-least line
// of height H rises by H - 9.6 pt, and the lines below move up with it.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { compatibilityProfileFromSettings } from '../compatibility/compatibility-profile.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function part(xml: string, name: string) {
  const parsed = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

const settings = (compat: string) =>
  part(
    `<w:settings xmlns:w="${W}"><w:compat>${compat}</w:compat></w:settings>`,
    '/word/settings.xml'
  ).root;

const paragraph = (text: string, line: number, rule: string) =>
  `<w:p><w:pPr><w:spacing w:after="0" w:line="${line}" w:lineRule="${rule}"/></w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;
const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';

/** Line tops and baselines of the text lines on each page, by text. */
function linesByText(line: number, rule: string, suppress: boolean) {
  const body =
    paragraph('One', line, rule) +
    paragraph('Two', line, rule) +
    pageBreak +
    paragraph('Three', line, rule);
  const document = part(
    `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`,
    '/word/document.xml'
  );
  const styleCascade = buildStyleCascadeTable(
    null,
    undefined,
    settings(suppress ? '<w:suppressTopSpacing/>' : '')
  );
  const layout = layoutSemanticDocument(document, 1, {
    measurer: createFixedMeasurer(6, 14),
    styleCascade,
  });
  const lines = new Map<string, { top: number; baseline: number }>();
  for (const record of linesOf(layout)) {
    const text = record.spans.map((span) => span.text).join('');
    if (text) lines.set(text, { top: record.box.y, baseline: record.baseline });
  }
  return lines;
}

describe('suppressTopSpacing', () => {
  test('an exact line that opens a page keeps 9.6 pt above its baseline', () => {
    const on = linesByText(480, 'exact', true);
    const off = linesByText(480, 'exact', false);
    expect(off.get('One')!.baseline).toBeCloseTo(19.2, 6);
    expect(on.get('One')!.baseline).toBeCloseTo(9.6, 6);
    expect(on.get('Three')!.baseline).toBeCloseTo(9.6, 6);
    // The next line moves up with it.
    expect(on.get('Two')!.top - on.get('One')!.top).toBeCloseTo(24 - 9.6, 6);
    expect(off.get('Two')!.top - off.get('One')!.top).toBeCloseTo(24, 6);
  });

  test('an at-least line that opens a page rises by its height less 9.6 pt', () => {
    const on = linesByText(480, 'atLeast', true);
    const off = linesByText(480, 'atLeast', false);
    expect(off.get('One')!.baseline - on.get('One')!.baseline).toBeCloseTo(24 - 9.6, 6);
  });

  test('a short exact line and automatic spacing do not change', () => {
    expect(linesByText(200, 'exact', true).get('One')).toEqual(
      linesByText(200, 'exact', false).get('One')
    );
    expect(linesByText(480, 'auto', true).get('Two')).toEqual(
      linesByText(480, 'auto', false).get('Two')
    );
  });

  test('the rule follows the option', () => {
    expect(
      compatibilityProfileFromSettings(settings('<w:suppressTopSpacing/>')).has(
        'suppressTopSpacing'
      )
    ).toBe(true);
    expect(
      compatibilityProfileFromSettings(settings('<w:suppressTopSpacing w:val="0"/>')).has(
        'suppressTopSpacing'
      )
    ).toBe(false);
    expect(compatibilityProfileFromSettings(settings('')).has('suppressTopSpacing')).toBe(false);
  });
});
