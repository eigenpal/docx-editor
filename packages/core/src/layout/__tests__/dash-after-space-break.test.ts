import { expect, test } from 'bun:test';
import { paragraphMinimumWidthPt } from '../table-autofit-widths.ts';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { COMPAT_SETTING_URI } from '../compatibility/compatibility-profile.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { wordBoundaries } from '../cjk-line-break.ts';

const words = (text: string) => {
  const out: string[] = [];
  let start = 0;
  for (const end of wordBoundaries(text, true)) {
    out.push(text.slice(start, end));
    start = end;
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
};

test('a dash after a space stays with its Latin word', () => {
  expect(words('alpha -beta')).toEqual(['alpha ', '-beta']);
});

test('a dash after a space may end the line before a right-to-left word', () => {
  expect(words('مرحبا -بالعالم')).toEqual(['مرحبا ', '-', 'بالعالم']);
  expect(words('שלום -עולם')).toEqual(['שלום ', '-', 'עולם']);
});

test('a dash inside a word still breaks after it', () => {
  expect(words('alpha-beta')).toEqual(['alpha-', 'beta']);
});

const run = (text: string) =>
  '<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">' + text + '</w:t></w:r>';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function fixture(content: string, compatibilityMode: number) {
  const source = readOoxmlPart(
    `<w:document xmlns:w="${W}">` + '<w:body><w:p>' + content + '</w:p></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!source.ok) throw new Error(source.reason);
  const settings = readOoxmlPart(
    `<w:settings xmlns:w="${W}">` +
      '<w:compat><w:compatSetting w:name="compatibilityMode" ' +
      `w:uri="${COMPAT_SETTING_URI}" w:val="${compatibilityMode}"/></w:compat></w:settings>`,
    { name: '/word/settings.xml', contentType: 'app/xml' }
  );
  if (!settings.ok) throw new Error(settings.reason);
  return {
    part: source.part,
    styleCascade: buildStyleCascadeTable(null, undefined, settings.part.root),
  };
}

function wrap(content: string, compatibilityMode = 15) {
  const { part, styleCascade } = fixture(content, compatibilityMode);
  const layout = layoutSemanticDocument(part, 1, {
    styleCascade,
    measurer: createFixedMeasurer(6, 12),
    geometry: { width: 42, height: 200, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    compatibilityMode,
  });
  return linesOf(layout).map((line) => line.spans.map((span) => span.text).join(''));
}

test('a hyphen after a space can end a modern line before a Latin letter, across runs too', () => {
  for (const content of [
    run('alpha -beta'),
    run('alpha ') + run('-beta'),
    run('alpha -') + run('beta'),
    run('alpha ') + run('-') + run('beta'),
  ]) {
    expect(wrap(content)).toEqual(['alpha -', 'beta']);
  }
  expect(wrap(run('alpha -écho'))).toEqual(['alpha -', 'écho']);
  expect(wrap(run('alpha -beta'), 14)).toEqual(['alpha ', '-beta']);
});

test('signs, dashes, and nonbreaking hyphens keep their following text', () => {
  for (const word of ['-100', '–beta', '—beta', '‑beta']) {
    expect(wrap(run('alpha ' + word))).toEqual(['alpha ', word]);
  }
});

test('a column minimum uses the same break as a line', () => {
  const minimum = (mode: number, content: string) => {
    const { part, styleCascade } = fixture(content, mode);
    const body = (part.root as OoxmlElement).children[0] as OoxmlElement;
    return paragraphMinimumWidthPt(body.children[0] as OoxmlElement, {
      context: { measurer: createFixedMeasurer(6, 12) },
      view: { styleCascade, displayMode: 'all-markup', readNested: () => null },
      tableCellStyle: undefined,
    });
  };
  for (const content of [run('a -orange'), run('a ') + run('-orange')]) {
    expect(minimum(15, content)).toBe(36);
    expect(minimum(14, content)).toBe(42);
  }
});
