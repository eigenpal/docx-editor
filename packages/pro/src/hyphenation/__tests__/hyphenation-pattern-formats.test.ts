/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `parseTexPatterns` and `parseHyphenDic`: the two common pattern files, read into the data of
// the `patterns` option. A feature that the engine cannot apply is refused, never dropped.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseHyphenDic, parseTexPatterns } from '../pattern-formats.ts';
import { createHyphenator } from '../liang-hyphenator.ts';
import { hyphenationProviderFor } from '../languages.ts';

const vendored = (file: string) =>
  readFileSync(new URL(`../../../../hyphenation-patterns/vendor/${file}`, import.meta.url), 'utf8');
const bundled = (module: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../../hyphenation-patterns/src/${module}.json`, import.meta.url),
      'utf8'
    )
  );

test('a vendored TeX file reads into the same data as the workspace pattern file', () => {
  for (const [file, module] of [
    ['hyph-de-1996.tex', 'de'],
    ['hyph-da.tex', 'da'],
    ['hyph-no.tex', 'no'],
  ] as const) {
    const parsed = parseTexPatterns(vendored(file));
    const data = bundled(module);
    expect(parsed).toEqual({
      leftMin: data.leftMin,
      rightMin: data.rightMin,
      patterns: data.patterns,
      exceptions: data.exceptions,
    });
  }
});

test('a TeX file without a hyphenmins header takes the TeX letter counts, and options win', () => {
  const text =
    '% Own test patterns. A comment with a brace } and \\patterns{ does not count.\n' +
    '\\patterns{ % first group\n.ab1c a1b\n}\n\\patterns{b1c}\n' +
    '\\hyphenation{ab-cab-c}\n\\endinput 100\\% sure\n';
  expect(parseTexPatterns(text)).toEqual({
    leftMin: 2,
    rightMin: 3,
    patterns: '.ab1c a1b b1c',
    exceptions: 'ab-cab-c',
  });
  expect(parseTexPatterns(text, { leftMin: 1, rightMin: 2 })).toMatchObject({
    leftMin: 1,
    rightMin: 2,
  });
});

test('a pattern that holds only an apostrophe keeps the letters beside it together', () => {
  expect(parseTexPatterns("\\patterns{2'2 a1b}").patterns).toBe("2'2 a1b");
  expect(() => parseTexPatterns('\\patterns{212}')).toThrow(/unsupported pattern/);
});

test('a TeX file that the engine cannot apply is refused', () => {
  expect(() => parseTexPatterns('% no patterns\n\\hyphenation{ab-c}')).toThrow(/no \\patterns/);
  expect(() => parseTexPatterns('\\patterns{^^e4b1c}')).toThrow(/\^\^ escapes/);
  expect(() => parseTexPatterns('\\patterns{a\\b1c}')).toThrow(/unsupported pattern/);
  expect(() => parseTexPatterns('\\patterns{a1b}\\hyphenation{a=b}')).toThrow(/exception word/);
  expect(() => parseTexPatterns('\\patterns{\uFFFDb1c}')).toThrow(/U\+FFFD/);
  expect(() => parseTexPatterns(7 as unknown as string)).toThrow(/must be a string/);
  expect(() => parseTexPatterns('\\patterns{a1b}', { leftMin: 0 })).toThrow(/leftMin/);
  expect(() => parseTexPatterns('\\patterns{a1b}', { rightMin: 11 })).toThrow(/rightMin/);
  expect(() => parseTexPatterns('\\patterns{a1b c1d')).toThrow(/closing brace/);
  expect(() => parseTexPatterns('\\patterns{A1B}')).toThrow(/unsupported pattern/);
  expect(() => parseTexPatterns('\\patterns{a.b1c}')).toThrow(/unsupported pattern/);
  expect(() => parseTexPatterns('\\patterns{8-7}')).toThrow(/unsupported pattern/);
});

test('a TeX group with a space before its brace counts, and a large group reads', () => {
  expect(
    parseTexPatterns('\\patterns{a1b}\n\\patterns {c1d}\n\\hyphenation {ta-ble}')
  ).toMatchObject({ patterns: 'a1b c1d', exceptions: 'ta-ble' });
  const many = Array.from({ length: 300_000 }, (_, index) => `a${index % 9}b`).join(' ');
  expect(parseTexPatterns(`\\patterns{${many}}`).patterns.length).toBe(many.length);
});

test('a hyphen dictionary reads its patterns and its letter counts', () => {
  const text =
    '\uFEFFUTF-8\r\nLEFTHYPHENMIN 1\r\nRIGHTHYPHENMIN 3\r\n% comment\r\n\r\n.ab1c\r\na1b\r\nä1b\r\n';
  expect(parseHyphenDic(text)).toEqual({
    leftMin: 1,
    rightMin: 3,
    patterns: '.ab1c a1b ä1b',
    exceptions: '',
  });
  expect(parseHyphenDic('ISO8859-1\na1b\n')).toMatchObject({ leftMin: 2, rightMin: 2 });
  expect(parseHyphenDic('UTF-8\na1b\n', { rightMin: 4 }).rightMin).toBe(4);
});

test('a hyphen dictionary with the workspace patterns hyphenates like the workspace pattern file', () => {
  const data = bundled('da');
  const dic = `UTF-8\nLEFTHYPHENMIN ${data.leftMin}\nRIGHTHYPHENMIN ${data.rightMin}\n${data.patterns.split(' ').join('\n')}\n`;
  const fromDic = createHyphenator(parseHyphenDic(dic));
  const fromBundle = createHyphenator(data);
  for (const word of ['forsikringsselskabet', 'arbejdsmarkedet', 'beskæftigelsesministeriet'])
    expect(fromDic.points(word)).toEqual(fromBundle.points(word));
});

test('a hyphen dictionary feature that the engine cannot apply is refused', () => {
  expect(() => parseHyphenDic('UTF-8\na1b\nNEXTLEVEL\nb1c\n')).toThrow(/NEXTLEVEL/);
  expect(() => parseHyphenDic("UTF-8\nNOHYPHEN ',-\na1b\n")).toThrow(/NOHYPHEN/);
  expect(() => parseHyphenDic('UTF-8\nCOMPOUNDLEFTHYPHENMIN 2\na1b\n')).toThrow(/COMPOUND/);
  expect(() => parseHyphenDic('UTF-8\nssz/sz=,1,2\n')).toThrow(/non-standard pattern/);
  expect(() => parseHyphenDic('UTF-8\n% only a comment\n')).toThrow(/no patterns/);
  expect(() => parseHyphenDic('UTF-8\na1b\n\uFFFD1c\n')).toThrow(/U\+FFFD/);
  expect(() => parseHyphenDic('UTF-8\nLEFTHYPHENMIN x\na1b\n')).toThrow(/leftMin/);
  // Without a character set line, the first pattern would be lost.
  expect(() => parseHyphenDic('a1b\nc1d\n')).toThrow(/character set/);
  expect(() => parseHyphenDic('UTF-8\nnexTlevel\na1b\n')).toThrow(/NEXTLEVEL/);
  expect(() => parseHyphenDic('UTF-8\nHYPHENCHAR x\na1b\n')).toThrow(/unknown line/);
  expect(() => parseHyphenDic('UTF-8\nSOMEFLAG\na1b\n')).toThrow(/unknown line/);
  expect(() => parseHyphenDic('UTF-8\nA1B\n')).toThrow(/unsupported pattern/);
  expect(() => parseHyphenDic('UTF-8\n# note\na1b\n')).toThrow(/unknown line/);
});

test('parsed data plugs into the patterns option', async () => {
  const provider = hyphenationProviderFor({
    sv: () => parseHyphenDic('UTF-8\nLEFTHYPHENMIN 2\nRIGHTHYPHENMIN 2\ns1b\n'),
  });
  expect(provider.patternSetOf('sv-SE')).toBeString();
  expect((await provider.load(provider.patternSetOf('sv')!)).points('lasbil')).toEqual([3]);
});
