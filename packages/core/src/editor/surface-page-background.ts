// The page colour the document asks a print layout view to show.

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import { pageBackgroundElement } from '../layout/background-furniture.ts';
import { resolveStrictHexFill } from '../layout/ooxml-shading.ts';
import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { settingsAttributeValue } from '../store/package/settings-onoff.ts';
import { createPackageShapeThemeResolvers } from '../store/package/theme-color-resolution.ts';
import { readViewSettings } from '../store/package/view-settings.ts';
import { applyThemeShade, applyThemeTint } from './color-value-lower.ts';

/** `ST_ThemeColor` (ECMA-376 Part 1 §17.18.97) as the scheme colour it names. */
const SCHEME_COLORS: ReadonlyMap<string, string> = new Map([
  ['background1', 'bg1'],
  ['text1', 'tx1'],
  ['background2', 'bg2'],
  ['text2', 'tx2'],
  ['light1', 'lt1'],
  ['dark1', 'dk1'],
  ['light2', 'lt2'],
  ['dark2', 'dk2'],
  ['accent1', 'accent1'],
  ['accent2', 'accent2'],
  ['accent3', 'accent3'],
  ['accent4', 'accent4'],
  ['accent5', 'accent5'],
  ['accent6', 'accent6'],
  ['hyperlink', 'hlink'],
  ['followedHyperlink', 'folHlink'],
]);

/** `ST_UcharHexNumber` (ECMA-376 Part 1 §17.18.98) as the share of the colour that stays. */
function themeModifier(raw: string | undefined): number | undefined {
  return raw !== undefined && /^[0-9A-Fa-f]{2}$/.test(raw)
    ? Number.parseInt(raw, 16) / 255
    : undefined;
}

function themeColor(
  background: OoxmlElement,
  schemeColor: (token: string) => string | null
): string | null {
  const token = SCHEME_COLORS.get(settingsAttributeValue(background, 'themeColor') ?? '');
  const base = token === undefined ? null : schemeColor(token);
  if (base === null) return null;
  const tint = themeModifier(settingsAttributeValue(background, 'themeTint'));
  if (tint !== undefined) return applyThemeTint(base, tint);
  const shade = themeModifier(settingsAttributeValue(background, 'themeShade'));
  return shade !== undefined ? applyThemeShade(base, shade) : base;
}

/**
 * The solid colour of `w:background` (CT_Background, ECMA-376 Part 1 §17.2.1) as six hex
 * digits, or null when `w:displayBackgroundShape` (CT_OnOff, §17.15.1.26) does not ask to show
 * it, or it states no colour. A picture, gradient, or pattern background gives its base colour.
 *
 * `w:themeColor` wins over `w:color`, which only stands in when the theme has no such colour.
 */
export function documentPageColor(
  part: OoxmlPart,
  settingsRoot: OoxmlElement | null,
  schemeColor: (token: string) => string | null
): string | null {
  const background = pageBackgroundElement(part);
  if (!background || !readViewSettings(settingsRoot).displayBackgroundShape) return null;
  return (
    themeColor(background, schemeColor) ??
    resolveStrictHexFill(settingsAttributeValue(background, 'color')) ??
    null
  );
}

/** {@link documentPageColor} of a session, read once per package revision. */
export function createPageColor(
  session: Pick<TreeDocxSessionView, 'packageRevision' | 'part' | 'settingsRoot' | 'currentPackage'>
): () => string | null {
  let revision = -1;
  let color: string | null = null;
  return () => {
    const current = session.packageRevision();
    if (revision !== current) {
      revision = current;
      color = documentPageColor(session.part(), session.settingsRoot(), (token) =>
        createPackageShapeThemeResolvers(session.currentPackage()).resolveSchemeColor(token)
      );
    }
    return color;
  };
}
