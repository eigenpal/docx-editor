import { describe, expect, test } from 'bun:test';
import { FONT_SUBSTITUTIONS, LOCALIZED_FONT_FAMILIES } from '@docx-editor.dev/core/layout';
import { staleSubstitutionFiles } from '../../scripts/substitution-sync.ts';
import { FAMILY_PLANS, PACKAGED_ONLY_FAMILIES } from '../family-plans.ts';
import { GOOGLE_CJK_FAMILY_NAMES } from '../google-cjk.ts';
import { GOOGLE_FONT_FAMILIES, GOOGLE_METRIC_SUBSTITUTES } from '../google-fonts.ts';
import {
  ALL_DEFAULT_FONT_FAMILIES,
  PACKAGED_FAMILY_ALIASES,
  type DefaultFontSubstitution,
} from '../index.ts';
import type { FontSubstituteMatch } from '../font-substitution-table.generated.ts';
import type { FontSourceSubstitution } from '@docx-editor.dev/core/contracts/editor';

describe('the font package reads core substitution table', () => {
  test('a packaged plan for each row with a packaged substitute', () => {
    const rows = FONT_SUBSTITUTIONS.filter((row) =>
      row.substitutes.some((one) => one.source === 'packaged')
    );
    expect([...FAMILY_PLANS.keys()]).toEqual(rows.map((row) => row.family) as never);
    expect([...ALL_DEFAULT_FONT_FAMILIES].sort()).toEqual([...FAMILY_PLANS.keys()].sort());
    expect(PACKAGED_FAMILY_ALIASES).toEqual({ Helvetica: 'Arial' });
  });

  test('each Google substitute is in the pinned catalog', () => {
    for (const row of FONT_SUBSTITUTIONS) {
      for (const substitute of row.substitutes) {
        if (substitute.source !== 'google' || /^Noto Sans (JP|SC|TC|KR)$/.test(substitute.family))
          continue;
        expect(GOOGLE_FONT_FAMILIES).toContain(substitute.family);
      }
    }
  });

  test('a metric Google substitute, or the packaged face when the catalog has none', () => {
    expect(GOOGLE_METRIC_SUBSTITUTES.Calibri).toBe('Carlito');
    expect(GOOGLE_METRIC_SUBSTITUTES['Times New Roman']).toBe('Tinos');
    expect(GOOGLE_METRIC_SUBSTITUTES['Courier New']).toBe('Cousine');
    expect(GOOGLE_METRIC_SUBSTITUTES.Cambria).toBeUndefined();
    expect(PACKAGED_ONLY_FAMILIES).toContain('Cambria');
    expect(PACKAGED_ONLY_FAMILIES).not.toContain('Calibri');
  });

  test('the localized East Asian names agree with the engine', () => {
    const regional = new Map(GOOGLE_CJK_FAMILY_NAMES.map((entry) => [entry.family, entry.face]));
    for (const [localized, english] of LOCALIZED_FONT_FAMILIES) {
      expect(regional.get(localized)).toBe(regional.get(english));
      expect(regional.get(english)).toBeDefined();
    }
  });

  test('the package copy of the table and the docs are current', () => {
    expect(staleSubstitutionFiles()).toEqual([]);
  });
});

// The package's substitution `match` and the editor contract's are one set of values.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameMatches: Same<
  NonNullable<DefaultFontSubstitution['match']>,
  NonNullable<FontSourceSubstitution['match']>
> = true;
const sameAsTable: Same<NonNullable<DefaultFontSubstitution['match']>, FontSubstituteMatch> = true;
test('the package names the same substitution matches as the editor contract', () => {
  expect([sameMatches, sameAsTable]).toEqual([true, true]);
});
