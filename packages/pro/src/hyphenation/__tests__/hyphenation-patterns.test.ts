/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Liang's algorithm over the pattern package data, and the provider that installs it.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createHyphenator, type HyphenationPatternData } from '../liang-hyphenator.ts';
import { hyphenationProviderFor } from '../languages.ts';
import { PACKAGE_PATTERNS } from './package-patterns.ts';
import type { Hyphenator } from '@docx-editor.dev/core/layout';

function hyphenated(hyphenator: Hyphenator, word: string): string {
  let shown = '';
  let from = 0;
  for (const point of hyphenator.points(word)) {
    shown += `${word.slice(from, point)}-`;
    from = point;
  }
  return shown + word.slice(from);
}

const hyphenationProvider = hyphenationProviderFor(PACKAGE_PATTERNS);

const patternsOf = (tag: string) =>
  hyphenationProvider.load(hyphenationProvider.patternSetOf(tag)!);

test('patterns set odd values between letters, and the largest value wins', () => {
  const data: HyphenationPatternData = {
    leftMin: 1,
    rightMin: 1,
    patterns: 'a1b b2c .c1',
    exceptions: '',
  };
  const hyphenator = createHyphenator(data);
  expect(hyphenated(hyphenator, 'abab')).toBe('a-ba-b');
  // `b2c` holds the even value 2 between b and c: no break there.
  expect(hyphenated(hyphenator, 'abc')).toBe('a-bc');
});

test('minimum letters before and after a hyphen, and exceptions, apply', () => {
  const hyphenator = createHyphenator({
    leftMin: 2,
    rightMin: 3,
    patterns: '1b',
    exceptions: 'Ab-bb-bbb',
  });
  expect(hyphenated(hyphenator, 'abbbbb')).toBe('ab-b-bbb');
  expect(hyphenated(hyphenator, 'aBbbbb')).toBe('aB-b-bbb');
  // The exception word keeps its own points instead of the pattern points `ab-b-b-bbb`.
  expect(hyphenated(hyphenator, 'aBBBBBB')).toBe('aB-BB-BBB');
  expect(hyphenated(hyphenator, 'abbb')).toBe('abbb');
  // A word longer than 160 letters is not hyphenated.
  expect(hyphenator.points('x'.repeat(161))).toEqual([]);
});

test('the provider names one pattern set for each supplied language', async () => {
  expect(hyphenationProvider.patternSetOf('de-AT')).toBeString();
  // Keys that share a loader share one pattern set, so Norwegian patterns load once.
  const norwegian = hyphenationProvider.patternSetOf('nb-NO');
  expect(norwegian).toBeString();
  expect(hyphenationProvider.patternSetOf('nn_NO')).toBe(norwegian);
  expect(hyphenationProvider.patternSetOf('no')).toBe(norwegian);
  expect(hyphenationProvider.patternSetOf('da')).not.toBe(norwegian);
  expect(hyphenationProvider.patternSetOf('sv-SE')).toBeUndefined();
  expect(hyphenationProvider.patternSetOf('constructor')).toBeUndefined();
  await expect(hyphenationProvider.load('constructor')).rejects.toThrow();
});

test('German, Danish, and Norwegian patterns hyphenate long compounds', async () => {
  const german = await patternsOf('de-CH');
  expect(hyphenated(german, 'Bundesverfassungsgericht')).toBe('Bun-des-ver-fas-sungs-ge-richt');
  expect(hyphenated(german, 'Straße')).toBe('Stra-ße');
  // A compound of more than 64 letters still hyphenates.
  expect(
    hyphenated(german, 'Grundstücksverkehrsgenehmigungszuständigkeitsübertragungsverordnung')
  ).toBe('Grund-stücks-ver-kehrs-ge-neh-mi-gungs-zu-stän-dig-keits-über-tra-gungs-ver-ord-nung');
  expect(hyphenated(await patternsOf('da-DK'), 'arbejdsmarkedet')).toBe('ar-bejds-mar-ke-det');
  const norwegian = await patternsOf('nb-NO');
  expect(hyphenated(norwegian, 'utviklingen')).toBe('ut-vik-lin-gen');
  // A Norwegian exception word keeps its listed points.
  expect(hyphenated(norwegian, 'Antwerpen')).toBe('Ant-wer-pen');
});

test('each pattern file keeps its license notice and says that the Pro license does not apply', () => {
  for (const language of ['de', 'da', 'no']) {
    const data = JSON.parse(
      readFileSync(
        new URL(`../../../../hyphenation-patterns/src/${language}.json`, import.meta.url),
        'utf8'
      )
    );
    expect(data.copyright[0]).toStartWith('Copyright');
    expect(data.license).toBeString();
    expect(data.notice).toBe(
      'Third-party data: this file is not covered by the EigenPal Pro License.'
    );
    expect(data.source.upstream).toContain(data.source.file);
    expect(JSON.stringify(data)).not.toContain('Eigenpal, Inc.');
    const text = data.licenseText.join(' ');
    if (language === 'no') expect(text).toContain('this notice are preserved');
    else expect(text).toContain('Permission is hereby');
  }
});

test('the module source holds no pattern data and imports no pattern package', () => {
  for (const file of ['../index.ts', '../languages.ts'])
    expect(readFileSync(new URL(file, import.meta.url), 'utf8')).not.toContain(
      "import('@docx-editor.dev/hyphenation-patterns"
    );
});

test('each vendored source has a test loader, and each loads', async () => {
  const sources = JSON.parse(
    readFileSync(
      new URL('../../../../hyphenation-patterns/vendor/sources.json', import.meta.url),
      'utf8'
    )
  ) as { files: { module: string }[] };
  const modules = sources.files.map((entry) => entry.module);
  for (const module of modules) {
    expect(Object.keys(PACKAGE_PATTERNS)).toContain(module);
    expect(
      (await hyphenationProvider.load(hyphenationProvider.patternSetOf(module)!)).points(
        'Silbentrennung'
      )
    ).toBeArray();
  }
});
