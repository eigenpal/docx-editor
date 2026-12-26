import { describe, expect, test } from 'bun:test';
import type { FontSubstituteMatch as ContractMatch } from '../../contracts/editor.ts';
import type { FontSubstituteMatch as TableMatch } from '../font-substitution-table.ts';
import { readFileSync } from 'node:fs';
import {
  CJK_FALLBACK_FAMILY,
  CJK_SUBSTITUTED_FAMILIES,
  PACKAGED_SUBSTITUTE_FAMILIES,
  canonicalFontFamily,
  hasMetricCompatibleSubstitute,
  isGenericStandIn,
  fallbackMatch,
  isSimilarSubstitution,
  reportsSubstitution,
  namedSubstituteFamily,
  standInLineBox,
} from '../font-fallback-rules.ts';
import {
  FONT_SUBSTITUTIONS,
  fontSubstitutionFor,
  substituteFrom,
} from '../font-substitution-table.ts';

describe('the font substitution table', () => {
  test('each name answers to one row', () => {
    const names = FONT_SUBSTITUTIONS.flatMap((row) => [row.family, ...(row.aliases ?? [])]);
    const folded = names.map((name) => name.toLowerCase());
    expect(new Set(folded).size).toBe(folded.length);
  });

  test('a row names each source at most once', () => {
    for (const row of FONT_SUBSTITUTIONS) {
      const sources = row.substitutes.map((substitute) => substitute.source);
      expect(new Set(sources).size).toBe(sources.length);
    }
  });

  test('a packaged substitute keeps the widths, and a fallback substitute does not', () => {
    for (const row of FONT_SUBSTITUTIONS) {
      const own = substituteFrom(row, 'packaged');
      if (own) expect(['metric', 'near-metric']).toContain(own.match);
      // A fallback substitute that kept the widths would be a packaged one.
      const named = substituteFrom(row, 'fallback');
      if (named) expect(['similar', 'coverage']).toContain(named.match);
    }
  });

  test('an alias is served from a packaged face, which keeps its widths', () => {
    for (const row of FONT_SUBSTITUTIONS.filter((one) => one.aliases?.length)) {
      expect(substituteFrom(row, 'packaged')).toBeDefined();
    }
  });

  test('lookups fold case and reach aliases', () => {
    expect(fontSubstitutionFor('calibri')?.family).toBe('Calibri');
    expect(fontSubstitutionFor(' HELVETICA ')?.family).toBe('Arial');
    expect(fontSubstitutionFor('constructor')).toBeUndefined();
    expect(fontSubstitutionFor('__proto__')).toBeUndefined();
  });

  // The font package keeps a generated copy of this file, so that the published package needs
  // no other package at run time. An import would not resolve from the copy.
  test('the table module imports nothing', () => {
    const source = readFileSync(new URL('../font-substitution-table.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\bimport\(/);
  });
});

describe('the fallback rules read the table', () => {
  test('each packaged substitute', () => {
    expect([...PACKAGED_SUBSTITUTE_FAMILIES]).toEqual([
      ['Calibri', 'Carlito'],
      ['Cambria', 'Caladea'],
      ['Times New Roman', 'Liberation Serif'],
      ['Arial', 'Liberation Sans'],
      ['Courier New', 'Liberation Mono'],
      ['Century Gothic', 'TeX Gyre Adventor'],
      ['Segoe UI', 'Selawik'],
    ]);
  });

  test('a named substitute, for the name as written or with a style word', () => {
    expect(namedSubstituteFamily('Georgia')).toBe('Liberation Serif');
    expect(namedSubstituteFamily('Verdana')).toBe('Liberation Sans');
    expect(namedSubstituteFamily('Helvetica')).toBe('Liberation Sans');
    expect(namedSubstituteFamily('Cambria Math')).toBe('Noto Sans Math');
    for (const arabicFamily of [
      'Traditional Arabic',
      'Simplified Arabic',
      'Arabic Typesetting',
      'Sakkal Majalla',
      'Andalus',
    ]) {
      expect(namedSubstituteFamily(arabicFamily)).toBe('Noto Sans Arabic');
    }
    expect(namedSubstituteFamily('SimSun')).toBe(CJK_FALLBACK_FAMILY);
    expect(namedSubstituteFamily('宋体')).toBe(CJK_FALLBACK_FAMILY);
    // An exact packaged name is the font package's to serve; a style word resolves here.
    expect(namedSubstituteFamily('Arial')).toBeUndefined();
    expect(namedSubstituteFamily('Arial Bold')).toBe('Liberation Sans');
    expect(namedSubstituteFamily('Brand Serif')).toBeUndefined();
    // A face of similar widths, closer than the generic stand-in.
    expect(namedSubstituteFamily('Calibri Light')).toBe('Carlito');
    expect(namedSubstituteFamily('Corbel')).toBe('Carlito');
  });

  test('a face of similar widths is reported, a metric one is not', () => {
    expect(isSimilarSubstitution('Calibri Light', 'Carlito')).toBe(true);
    expect(isSimilarSubstitution('constantia', 'PT Serif')).toBe(true);
    expect(isSimilarSubstitution('Calibri', 'Carlito')).toBe(false);
    expect(isSimilarSubstitution('Georgia', 'Gelasio')).toBe(false);
    expect(isGenericStandIn('Corbel', 'Carlito')).toBe(true);
    expect(isGenericStandIn('Georgia', 'Liberation Serif')).toBe(false);
    expect(isGenericStandIn('Arial', 'Liberation Sans')).toBe(false);
  });

  test('only a substitute that keeps the widths is metric-compatible', () => {
    for (const family of ['Calibri', 'Arial', 'Helvetica', 'Century Gothic', 'Segoe UI'])
      expect(hasMetricCompatibleSubstitute(family)).toBe(true);
    for (const family of ['Georgia', 'Verdana', 'SimSun', 'Garamond', 'Calibri Light', 'Brand'])
      expect(hasMetricCompatibleSubstitute(family)).toBe(false);
  });

  test('the East Asian families of the portable CJK face', () => {
    expect(CJK_SUBSTITUTED_FAMILIES).toHaveLength(22);
    expect(CJK_SUBSTITUTED_FAMILIES).toContain('Malgun Gothic');
    // Families that only the regional Google faces answer for stay with the generic stand-in.
    expect(CJK_SUBSTITUTED_FAMILIES).not.toContain('Meiryo UI');
    expect(isGenericStandIn('Meiryo UI', 'Liberation Sans')).toBe(true);
  });

  test('a family with no named substitute keeps its own line box', () => {
    expect(standInLineBox('Garamond', 'Liberation Serif')).toEqual({
      heightEm: 2304 / 2048,
      baselineEm: 1765 / 2048,
    });
    expect(standInLineBox('Segoe UI Symbol', 'Noto Sans Symbols 2')?.heightEm).toBe(2724 / 2048);
    // A packaged substitute's box travels with its faces, not through the stand-in.
    expect(standInLineBox('Century Gothic', 'Liberation Sans')).toBeUndefined();
  });

  test('a localized name reaches its row', () => {
    expect(canonicalFontFamily('標楷體').family).toBe('DFKai-SB');
    expect(canonicalFontFamily('궁서').family).toBe('Gungsuh');
  });
});

// The contract's `match` and the table's are one set of values: a font source can state every
// match the table uses, and nothing else.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameMatches: Same<ContractMatch, TableMatch> = true;
test('the contract and the table name the same matches', () => expect(sameMatches).toBe(true));

test('one rule decides which substitutions every renderer reports', () => {
  // A stated match decides.
  expect(reportsSubstitution('Acme Sans', 'Brand Sans', 'similar')).toBe(true);
  expect(reportsSubstitution('Acme Sans', 'Brand Sans', 'coverage')).toBe(true);
  expect(reportsSubstitution('Corbel', 'Carlito', 'metric')).toBe(false);
  expect(reportsSubstitution('Acme Sans', 'Brand Sans', 'near-metric')).toBe(false);
  // Unmarked: a font source's substitution keeps the widths, unless the table lists the pair
  // as similar.
  expect(reportsSubstitution('Acme Sans', 'Brand Sans')).toBe(false);
  expect(reportsSubstitution('Georgia', 'Brand Serif')).toBe(false);
  expect(reportsSubstitution('Corbel', 'Carlito')).toBe(true);
  expect(reportsSubstitution('Acme Sans', 'acme sans ', 'coverage')).toBe(false);
});

test('each fallback face states how closely it keeps the widths', () => {
  expect(fallbackMatch('Times New Roman', 'Liberation Serif')).toBe('metric');
  expect(fallbackMatch('Times New Roman Bold', 'Liberation Serif')).toBe('metric');
  expect(fallbackMatch('Century Gothic', 'TeX Gyre Adventor')).toBe('near-metric');
  expect(fallbackMatch('Calibri Light', 'Carlito')).toBe('similar');
  expect(fallbackMatch('Georgia', 'Liberation Serif')).toBe('coverage');
  expect(fallbackMatch('宋体', CJK_FALLBACK_FAMILY)).toBe('coverage');
  expect(fallbackMatch('Acme Serif', 'Liberation Serif')).toBe('coverage');
  expect(fallbackMatch('Acme Serif', 'acme serif')).toBe('metric');
});

test('the table and the fallback rules name the same CJK fallback face', () => {
  // The table imports nothing, so it repeats the name; both copies must agree.
  for (const family of ['SimSun', 'MS Gothic', 'Malgun Gothic', 'PMingLiU']) {
    const row = fontSubstitutionFor(family);
    expect(row && substituteFrom(row, 'fallback')?.family).toBe(CJK_FALLBACK_FAMILY);
  }
});
