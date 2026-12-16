import type { OoxmlElement, OoxmlProperty } from '@docx-editor.dev/core/store';
import { settingsChildNamed, settingsOnOff } from '../store/package/settings-onoff.ts';
import { applicationParagraphDefaults } from './application-paragraph-defaults.ts';
import { applicationRunDefaults } from './application-run-defaults.ts';

export interface TemplateProperties {
  readonly paragraphProperties: readonly OoxmlProperty[];
  readonly runProperties: readonly OoxmlProperty[];
}

// ECMA-376 Part 1, 17.3.2.26, w:rFonts (CT_Fonts). A style must select
// the body theme explicitly to override the document's default font slots.
const BODY_FONTS: OoxmlProperty = Object.freeze({
  localName: 'rFonts',
  attributes: Object.freeze({
    asciiTheme: 'minorHAnsi',
    hAnsiTheme: 'minorHAnsi',
    eastAsiaTheme: 'minorEastAsia',
    cstheme: 'minorBidi',
  }),
});

/**
 * ECMA-376 Part 1, 17.15.1.55, w:linkStyles (CT_OnOff) requests a style
 * update on open. Only an omitted w:attachedTemplate (CT_Rel, 17.15.1.6)
 * selects the application template. Never resolve a supplied relationship.
 *
 * Its Normal style uses the application defaults for w:spacing (CT_Spacing,
 * 17.3.1.33), w:kern, w:sz and w:szCs (CT_HpsMeasure, 17.3.2.19, 17.3.2.38
 * and 17.3.2.39). Keep this in the layout cascade so the file stays intact.
 */
export function linkedNormalStyle(
  settings: OoxmlElement | null,
  optionalLigatures: boolean
): TemplateProperties | undefined {
  if (
    !settings ||
    !settingsOnOff(settings, 'linkStyles') ||
    settingsChildNamed(settings, 'attachedTemplate')
  )
    return undefined;
  return {
    paragraphProperties: applicationParagraphDefaults(null),
    runProperties: [...applicationRunDefaults(null, optionalLigatures), BODY_FONTS],
  };
}
