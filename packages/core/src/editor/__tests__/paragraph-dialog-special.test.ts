// The "Special" indent of the Paragraph dialog: the length a kind change leaves in "By".

import { describe, expect, test } from 'bun:test';
import {
  changedFields,
  DEFAULT_SPECIAL_INDENT_TWIPS,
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
