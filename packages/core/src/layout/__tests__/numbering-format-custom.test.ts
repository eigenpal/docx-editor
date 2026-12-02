// `w:numFmt w:val="custom"` with `w:format` (CT_NumFmt; ECMA-376 Part 1, 17.9.17, 17.11.17,
// and 17.11.18; the `custom` value of ST_NumberFormat, 17.18.59).

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { readOoxmlPackage, readOoxmlPart, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import {
  parseAuthoredNoteProperties,
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import {
  composeFullContextNumber,
  createListCounterState,
  expandCountersOf,
  numberLevelsOf,
} from '../list-counters.ts';
import { deriveNoteDisplayMarks } from '../note-numbering.ts';
import { expandLvlText, formatCustomNumFmt, formatNumFmt } from '../numbering-format.ts';
import { buildNumberingIndex } from '../numbering-index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const ROOT_NS = `xmlns:w="${W}" xmlns:mc="${MC}" xmlns:w14="${W14}" mc:Ignorable="w14"`;

function wrapped(choice: string, fallback = '<w:numFmt w:val="decimal"/>', requires = 'w14') {
  return (
    `<mc:AlternateContent><mc:Choice Requires="${requires}">${choice}</mc:Choice>` +
    `<mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`
  );
}

function level(ilvl: number, numFmt: string, lvlText: string, extra = '') {
  return (
    `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/>${numFmt}${extra}<w:suff w:val="tab"/>` +
    `<w:lvlText w:val="${lvlText}"/><w:lvlJc w:val="left"/></w:lvl>`
  );
}

function numbering(
  levels: string,
  num = '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>'
) {
  const result = readOoxmlPart(
    `<w:numbering ${ROOT_NS}><w:abstractNum w:abstractNumId="1">${levels}</w:abstractNum>${num}</w:numbering>`,
    { name: '/word/numbering.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return buildNumberingIndex(result.part.root);
}

function markers(levels: string, steps: readonly number[], num?: string): string[] {
  const state = createListCounterState(numbering(levels, num));
  return steps.map((ilvl) => state.advance('1', ilvl)?.markerText ?? '');
}

const SAMPLE_4 = '<w:numFmt w:val="custom" w:format="0001, 0002, 0003, ..."/>';

describe('custom number format text', () => {
  test('pads the decimal number to the width of a zero-padded sample', () => {
    expect(formatCustomNumFmt('01, 02, 03, ...', 7)).toBe('07');
    expect(formatCustomNumFmt('001, 002, 003, ...', 98)).toBe('098');
    expect(formatCustomNumFmt('0001, 0002, 0003, ...', 1)).toBe('0001');
    expect(formatCustomNumFmt('00001, 00002, 00003, ...', 42)).toBe('00042');
    expect(formatCustomNumFmt('001, 002, 003, ...', 0)).toBe('000');
  });

  test('shows every digit of a number wider than the sample', () => {
    expect(formatCustomNumFmt('0001, 0002, 0003, ...', 10_000)).toBe('10000');
    expect(formatCustomNumFmt('001, 002, 003, ...', 5_000_000)).toBe('999999');
  });

  test('shows the decimal number for a missing or unrecognized format', () => {
    for (const format of [
      undefined,
      '001',
      '001, 002, 003',
      '001,002,003,...',
      ' 001, 002, 003, ...',
      '000001, 000002, 000003, ...',
      'a, b, c, ...',
      'I, II, III, ...',
      'ア',
      '(001)',
      '0'.repeat(10_000),
    ]) {
      expect([format?.slice(0, 32), formatCustomNumFmt(format, 12)]).toEqual([
        format?.slice(0, 32),
        '12',
      ]);
    }
  });

  test('shows no number for an empty format', () => {
    expect(formatCustomNumFmt('', 3)).toBe('');
  });

  test('applies only to the custom value', () => {
    expect(formatNumFmt('custom', 3, '001, 002, 003, ...')).toBe('003');
    expect(formatNumFmt('upperRoman', 3, '001, 002, 003, ...')).toBe('III');
    expect(formatNumFmt('custom', 3)).toBe('3');
    expect(expandLvlText('[%1]', [3], [{ numFmt: 'custom', format: '01, 02, 03, ...' }])).toBe(
      '[03]'
    );
  });
});

describe('custom list levels', () => {
  test('read the format from the supported branch of mc:AlternateContent', () => {
    expect(markers(level(0, wrapped(SAMPLE_4), '[%1]'), [0, 0, 0])).toEqual([
      '[0001]',
      '[0002]',
      '[0003]',
    ]);
  });

  test('read a direct custom format', () => {
    const direct = '<w:numFmt w:val="custom" w:format="001, 002, 003, ..."/>';
    expect(markers(level(0, direct, '%1.'), [0, 0])).toEqual(['001.', '002.']);
  });

  test('use the fallback when the choice requires an unsupported namespace', () => {
    const unsupported = `<mc:AlternateContent xmlns:x9="urn:example:unsupported"><mc:Choice Requires="x9">${SAMPLE_4}</mc:Choice><mc:Fallback><w:numFmt w:val="upperRoman"/></mc:Fallback></mc:AlternateContent>`;
    expect(markers(level(0, unsupported, '%1.'), [0, 0])).toEqual(['I.', 'II.']);
  });

  test('use the last number format that a level holds', () => {
    const roman = '<w:numFmt w:val="upperRoman"/>';
    expect(markers(level(0, wrapped(SAMPLE_4) + roman, '%1'), [0])).toEqual(['I']);
    expect(markers(level(0, roman + wrapped(SAMPLE_4), '%1'), [0])).toEqual(['0001']);
  });

  test('format every level that the level text names', () => {
    const top = level(
      0,
      wrapped('<w:numFmt w:val="custom" w:format="001, 002, 003, ..."/>'),
      '%1.'
    );
    const sub = level(1, wrapped('<w:numFmt w:val="custom" w:format="01, 02, 03, ..."/>'), '%1.%2');
    expect(markers(top + sub, [0, 1, 1, 0, 1])).toEqual([
      '001.',
      '001.01',
      '001.02',
      '002.',
      '002.01',
    ]);
  });

  test('show decimal under legal numbering', () => {
    const top = level(0, wrapped(SAMPLE_4), '%1.');
    const sub = level(1, wrapped(SAMPLE_4), '%1.%2', '<w:isLgl/>');
    expect(markers(top + sub, [0, 1])).toEqual(['0001.', '1.1']);
  });

  test('read a custom format from a replacement level of a list', () => {
    const num =
      '<w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0">' +
      `${level(0, wrapped(SAMPLE_4), '(%1)')}</w:lvlOverride></w:num>`;
    expect(markers(level(0, '<w:numFmt w:val="decimal"/>', '%1.'), [0], num)).toEqual(['(0001)']);
  });

  test('compose a cross-reference number in the custom format', () => {
    const index = numbering(level(0, wrapped(SAMPLE_4), '[%1]'));
    const state = createListCounterState(index);
    state.advance('1', 0);
    const second = state.advance('1', 0)!;
    const text = composeFullContextNumber({
      levels: numberLevelsOf(index, '1'),
      ilvl: 0,
      expandCounters: expandCountersOf(second),
    });
    expect(text).toBe('[0002]');
  });

  test('keep the format that a level reads, and drop a format longer than the limit', () => {
    const index = numbering(
      level(0, wrapped(SAMPLE_4), '%1') +
        level(1, `<w:numFmt w:val="custom" w:format="${'0'.repeat(65)}"/>`, '%2') +
        level(2, '<w:numFmt w:val="decimal" w:format="001, 002, 003, ..."/>', '%3')
    );
    const levels = index.abstractNums.get('1')!.levels;
    expect(levels.get(0)).toMatchObject({ numFmt: 'custom', format: '0001, 0002, 0003, ...' });
    expect(levels.get(1)!.numFmt).toBe('custom');
    expect(levels.get(1)!.format).toBeUndefined();
    expect(levels.get(2)!.format).toBeUndefined();
  });
});

describe('custom note number formats', () => {
  function notePr(xml: string) {
    const result = readOoxmlPart(`<w:footnotePr xmlns:w="${W}">${xml}</w:footnotePr>`, {
      name: '/word/document.xml',
      contentType: 'app/xml',
    });
    if (!result.ok) throw new Error(result.reason);
    return parseAuthoredNoteProperties(result.part.root)!;
  }

  test('number footnote and endnote marks in the custom format', () => {
    const authored = notePr('<w:numFmt w:val="custom" w:format="001, 002, 003, ..."/>');
    expect(authored).toEqual({ numFmt: 'custom', format: '001, 002, 003, ...' });
    const sites = [
      { noteId: 1, sectionIndex: 0 },
      { noteId: 2, sectionIndex: 0 },
    ];
    const footnotes = deriveNoteDisplayMarks(
      'footnote',
      sites,
      resolveFootnoteProperties(authored)
    );
    expect(footnotes.map((mark) => mark.mark)).toEqual(['001', '002']);
    const endnotes = deriveNoteDisplayMarks('endnote', sites, resolveEndnoteProperties(authored));
    expect(endnotes.map((mark) => mark.mark)).toEqual(['001', '002']);
  });

  test('ignore the format of a value other than custom', () => {
    expect(notePr('<w:numFmt w:val="lowerRoman" w:format="001, 002, 003, ..."/>')).toEqual({
      numFmt: 'lowerRoman',
    });
  });
});

describe('saving a custom list level', () => {
  test('keeps the mc:AlternateContent block and its format', () => {
    const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const numberingXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${ROOT_NS}>` +
      `<w:abstractNum w:abstractNumId="1">${level(0, wrapped(SAMPLE_4), '[%1]')}</w:abstractNum>` +
      '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
    const bytes = zipSync({
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          `<Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/>` +
          `<Override PartName="/word/numbering.xml" ContentType="${CT}.numbering+xml"/></Types>`
      ),
      '_rels/.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId1" Type="${R}/numbering" Target="numbering.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}"><w:body><w:p><w:pPr>` +
          '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Item</w:t></w:r></w:p>' +
          '</w:body></w:document>'
      ),
      'word/numbering.xml': strToU8(numberingXml),
    });
    const loaded = readOoxmlPackage(bytes);
    if (!loaded.ok) throw new Error(loaded.reason);
    const saved = strFromU8(unzipSync(writeOoxmlPackage(loaded.package))['word/numbering.xml']!);
    expect(saved).toContain('<mc:AlternateContent>');
    expect(saved).toContain('<mc:Choice Requires="w14">');
    // Modeled parts re-emit normalized, so the attributes come out in name order.
    expect(saved).toContain('<w:numFmt w:format="0001, 0002, 0003, ..." w:val="custom"/>');
    expect(saved).toContain('<mc:Fallback><w:numFmt w:val="decimal"/></mc:Fallback>');
  });
});
