// The "Special" indent of the Paragraph dialog: the length a kind change leaves in "By". And
// the range of the "At" line-spacing value.

import { describe, expect, test } from 'bun:test';
import {
  changedFields,
  clampLineSpacingValue,
  DEFAULT_SPECIAL_INDENT_TWIPS,
  lineSpacingLimits,
  NO_MIXED_FIELDS,
  seedFields,
  signedFirstLineOf,
  specialByAfterKindChange,
} from '../paragraph-dialog-fields.ts';
import type { ParagraphFormatRead } from '../paragraph-dialog-types.ts';

describe('specialByAfterKindChange', () => {
  test('a first-line or hanging indent with no length starts at 0.5 in', () => {
    expect(DEFAULT_SPECIAL_INDENT_TWIPS).toBe(720);
    expect(specialByAfterKindChange('firstLine', 0)).toBe(720);
    expect(specialByAfterKindChange('hanging', 0)).toBe(720);
  });

  test('a switch between first line and hanging keeps the length', () => {
    expect(specialByAfterKindChange('hanging', 432)).toBe(432);
    expect(signedFirstLineOf('hanging', specialByAfterKindChange('hanging', 432))).toBe(-432);
  });

  test('a switch through none keeps a length the user typed', () => {
    expect(specialByAfterKindChange('none', 500)).toBe(500);
    expect(specialByAfterKindChange('hanging', 500)).toBe(500);
  });

  test('a hidden length under none writes nothing, and a shown one writes the indent', () => {
    const seed = seedFields({ indentFirstLineTwips: null } as ParagraphFormatRead);
    expect(seed.special).toBe('none');
    // First line, then back to none: the field kept 720, but the value is still no indent.
    const roundTrip = changedFields(seed, { ...seed, specialBy: 720 }, NO_MIXED_FIELDS);
    expect(roundTrip?.indentFirstLineTwips).toBeUndefined();
    const firstLine = changedFields(
      seed,
      { ...seed, special: 'firstLine', specialBy: 720 },
      NO_MIXED_FIELDS
    );
    expect(firstLine?.indentFirstLineTwips).toBe(720);
  });
});

describe('the At line-spacing value', () => {
  test('each rule has a range whose ends write a nonzero w:line no taller than 1584 pt', () => {
    expect(lineSpacingLimits('multiple')).toEqual({ min: 0.01, max: 132 });
    expect(lineSpacingLimits('exact')).toEqual({ min: 0.05, max: 1584 });
    expect(Math.round(lineSpacingLimits('multiple').min * 240)).toBeGreaterThan(0);
    expect(Math.round(lineSpacingLimits('atLeast').min * 20)).toBeGreaterThan(0);
    expect(lineSpacingLimits('multiple').max * 240).toBe(31_680);
    expect(lineSpacingLimits('atLeast').max * 20).toBe(31_680);
  });

  test('OK sends a value out of range as the nearest end of the range', () => {
    expect(clampLineSpacingValue('exact', 0)).toBe(0.05);
    expect(clampLineSpacingValue('multiple', -3)).toBe(0.01);
    expect(clampLineSpacingValue('multiple', 500)).toBe(132);
    expect(clampLineSpacingValue('atLeast', Number.NaN)).toBe(0.05);
    expect(clampLineSpacingValue('exact', 12)).toBe(12);
    const seed = seedFields({ lineSpacing: { rule: 'exact', value: 12 } } as ParagraphFormatRead);
    const update = changedFields(seed, { ...seed, lineValue: 0 }, NO_MIXED_FIELDS);
    expect(update?.lineSpacing).toEqual({ rule: 'exact', value: 0.05 });
  });
});
