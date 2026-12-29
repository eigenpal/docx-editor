// The paragraph typography settings with the line-break rules the compatibility mode and
// options turn on (`compatibility/compatibility-rules.ts`).

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { CompatibilityProfile } from './compatibility/compatibility-profile.ts';
import { cjkTypographyFromSettings, type CjkTypographySettings } from './cjk-typography.ts';

/** The typography settings of a settings part read under its compatibility profile. */
export function typographyUnderCompatibility(
  settingsRoot: OoxmlElement | null,
  compatibility: CompatibilityProfile
): CjkTypographySettings {
  let typography = cjkTypographyFromSettings(settingsRoot);
  const turnOn = (flags: Partial<CjkTypographySettings>) =>
    (typography = Object.freeze({ ...typography, ...flags }));
  if (compatibility.has('lineEndPunctuationAtEveryAlignment'))
    turnOn({ legacyLineEndPunctuation: true });
  if (compatibility.has('alternateLineEndFit')) turnOn({ alternateLineEndFit: true });
  if (compatibility.has('breakAfterInitialHyphen')) turnOn({ breakAfterInitialHyphen: true });
  if (compatibility.has('noBreakSpaceJoinsSpaces')) turnOn({ noBreakSpaceJoinsSpaces: true });
  // Only a document with a settings part declares its mode; others keep the modern rule.
  if (settingsRoot && compatibility.has('spaceBreaksBeforeClosingMark'))
    turnOn({ spaceBreaksBeforeClosingMark: true });
  if (typography.balancedWidths && compatibility.has('balancedSpaceShrink'))
    turnOn({ balancedSpaceShrink: true });
  if (typography.balancedWidths && compatibility.has('balancedSpacesSpreadAsCharacters'))
    turnOn({ balancedSpaceCharacters: true });
  return typography;
}
