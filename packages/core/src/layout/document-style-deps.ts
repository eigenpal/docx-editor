// Shared style/numbering assembly for browser layout and headless exporters.

import type { HeadlessDocumentView, OoxmlElement } from '@docx-editor.dev/core/store';
import type { NumberingIndex } from './numbering-index.ts';
import { pictureBulletPixelHeights } from './picture-bullet-pixels.ts';
import { automaticTabIntervalFromSettings } from './paragraph-tabs.ts';
import { compatibilityModeFromSettings } from './compatibility/compatibility-profile.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import { languageTag } from './run-proofing.ts';
import { styleBuildScopeOf } from './style-build-scope.ts';

/** Memoized style inputs shared by every story in one document view. @public */
export interface DocumentStyleDependencies {
  readonly styleCascade: () => StyleCascadeTable | undefined;
  readonly defaultTabStopPt: () => number;
  readonly compatibilityMode?: () => number | undefined;
  /** The index shares read-only definitions with the list marker font reader. */
  readonly numberingIndex: () => NumberingIndex;
}

/** Options of {@link createDocumentStyleDependencies}. @public */
export interface DocumentStyleOptions {
  /**
   * The language of text whose `w:lang` (ECMA-376 Part 1, §17.3.2.20) names none at any level
   * of the style hierarchy, such as `de-DE`. Automatic hyphenation uses it. Absent, that text
   * keeps its words whole.
   */
  readonly defaultLanguage?: string | null;
}

/** Build the cascade and numbering projections layout consumes. @public */
export function createDocumentStyleDependencies(
  view: HeadlessDocumentView,
  options: DocumentStyleOptions = {}
): DocumentStyleDependencies {
  const defaultLanguage = languageTag(options.defaultLanguage);
  let numberingRoot: OoxmlElement | null | undefined;
  let numbering: NumberingIndex | undefined;
  let stylesRoot: OoxmlElement | null | undefined;
  let styleThemeMajor: string | null | undefined;
  let styleThemeMinor: string | null | undefined;
  let styleThemeMajorEastAsia: string | null | undefined;
  let styleThemeMinorEastAsia: string | null | undefined;
  let styleThemeMajorBidi: string | null | undefined;
  let styleThemeMinorBidi: string | null | undefined;
  let majorSupplemental: Readonly<Record<string, string>> | undefined;
  let minorSupplemental: Readonly<Record<string, string>> | undefined;
  let styles: StyleCascadeTable | undefined;
  let typographyRoot: OoxmlElement | null | undefined;
  let settingsRoot: OoxmlElement | null | undefined;
  let defaultTabStopPt: number | undefined;
  let compatibilityRoot: OoxmlElement | null | undefined;
  let compatibilityMode: number | undefined;
  return {
    styleCascade() {
      const current = view.stylesRoot();
      const theme = view.documentThemeFonts();
      const currentSettings = view.settingsRoot();
      if (
        styles === undefined ||
        current !== stylesRoot ||
        currentSettings !== typographyRoot ||
        theme.major !== styleThemeMajor ||
        theme.minor !== styleThemeMinor ||
        theme.majorEastAsia !== styleThemeMajorEastAsia ||
        theme.minorEastAsia !== styleThemeMinorEastAsia ||
        theme.majorBidi !== styleThemeMajorBidi ||
        theme.minorBidi !== styleThemeMinorBidi ||
        theme.majorSupplemental !== majorSupplemental ||
        theme.minorSupplemental !== minorSupplemental
      ) {
        stylesRoot = current;
        styleThemeMajor = theme.major;
        styleThemeMinor = theme.minor;
        styleThemeMajorEastAsia = theme.majorEastAsia;
        styleThemeMinorEastAsia = theme.minorEastAsia;
        styleThemeMajorBidi = theme.majorBidi;
        styleThemeMinorBidi = theme.minorBidi;
        majorSupplemental = theme.majorSupplemental;
        minorSupplemental = theme.minorSupplemental;
        typographyRoot = currentSettings;
        // Font discovery and list marker faces of the same view read this table too.
        styles = styleBuildScopeOf(view).layoutStyleCascade(current, theme, defaultLanguage);
      }
      return styles;
    },
    defaultTabStopPt() {
      const current = view.settingsRoot();
      if (defaultTabStopPt === undefined || current !== settingsRoot) {
        settingsRoot = current;
        defaultTabStopPt = automaticTabIntervalFromSettings(current);
      }
      return defaultTabStopPt;
    },
    compatibilityMode() {
      const current = view.settingsRoot();
      if (current !== compatibilityRoot) {
        compatibilityRoot = current;
        compatibilityMode = compatibilityModeFromSettings(current);
      }
      return compatibilityMode;
    },
    numberingIndex() {
      const current = view.numberingRoot();
      if (numbering === undefined || current !== numberingRoot) {
        numberingRoot = current;
        // List marker faces of the same view parse this w:numbering too (style-build-scope.ts).
        numbering = styleBuildScopeOf(view).numberingIndex(
          current,
          pictureBulletPixelHeights(view.currentPackage(), current)
        );
      }
      return numbering;
    },
  };
}
