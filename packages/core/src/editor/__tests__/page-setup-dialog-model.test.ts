import { describe, expect, test } from 'bun:test';
import { pageSetupDialogChanges, type PageSetupDialogDraft } from '../page-setup-dialog-model.ts';

const LETTER: PageSetupDialogDraft = {
  pageWidthTwips: 12240,
  pageHeightTwips: 15840,
  orientation: 'portrait',
  marginTopTwips: 1440,
  marginRightTwips: 1440,
  marginBottomTwips: 1440,
  marginLeftTwips: 1440,
};

describe('pageSetupDialogChanges', () => {
  test('returns no fields when nothing changed', () => {
    expect(pageSetupDialogChanges(LETTER, { ...LETTER })).toEqual({});
  });

  test('returns only the changed margin', () => {
    expect(pageSetupDialogChanges(LETTER, { ...LETTER, marginTopTwips: 1080 })).toEqual({
      marginTopTwips: 1080,
    });
  });

  test('an orientation change alone sends only the orientation', () => {
    const landscape = {
      ...LETTER,
      pageWidthTwips: 15840,
      pageHeightTwips: 12240,
      orientation: 'landscape' as const,
    };
    expect(pageSetupDialogChanges(LETTER, landscape)).toEqual({ orientation: 'landscape' });
  });

  test('a new page size sends the size and the orientation', () => {
    expect(
      pageSetupDialogChanges(LETTER, { ...LETTER, pageWidthTwips: 11906, pageHeightTwips: 16838 })
    ).toEqual({ pageWidthTwips: 11906, pageHeightTwips: 16838, orientation: 'portrait' });
  });
});
