// The page colour the document asks a print layout view to show.

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { DocumentThemeColorEntry } from '../binding/document-theme.ts';
import { pageBackgroundElement } from '../layout/background-furniture.ts';
import { resolveStrictHexFill } from '../layout/ooxml-shading.ts';
import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { settingsAttributeValue } from '../store/package/settings-onoff.ts';
import { readViewSettings } from '../store/package/view-settings.ts';
import { resolveThemeColorHex } from './color-value-lower.ts';

/** `ST_UcharHexNumber` (ECMA-376 Part 1 §17.18.98) as the share of the colour that stays. */
function themeModifier(raw: string | undefined): number | undefined {
  return raw !== undefined && /^[0-9A-Fa-f]{2}$/.test(raw)
    ? Number.parseInt(raw, 16) / 255
    : undefined;
}

/**
 * The solid colour of `w:background` (CT_Background, ECMA-376 Part 1 §17.2.1) as six hex
 * digits, or null when `w:displayBackgroundShape` (CT_OnOff, §17.15.1.26) does not ask to show
 * it, or it states no colour. A picture, gradient, or pattern background gives its `w:color`.
 *
 * As for shading, a hex `w:color` beside `w:themeColor` is the theme colour resolved when the
 * file was saved. The theme resolves only a background with no hex colour.
 */
export function documentPageColor(
  part: OoxmlPart,
  settingsRoot: OoxmlElement | null,
  themeColors: () => readonly DocumentThemeColorEntry[]
): string | null {
  const background = pageBackgroundElement(part);
  if (!background || !readViewSettings(settingsRoot).displayBackgroundShape) return null;
  const hex = resolveStrictHexFill(settingsAttributeValue(background, 'color'));
  if (hex) return hex;
  const slot = settingsAttributeValue(background, 'themeColor');
  if (slot === undefined) return null;
  const tint = themeModifier(settingsAttributeValue(background, 'themeTint'));
  const shade = themeModifier(settingsAttributeValue(background, 'themeShade'));
  const resolved = resolveThemeColorHex(
    {
      kind: 'theme',
      slot,
      ...(tint !== undefined ? { tint } : {}),
      ...(shade !== undefined ? { shade } : {}),
    },
    themeColors()
  );
  return resolved.ok ? resolved.hex : null;
}

/** {@link documentPageColor} of a session, read once per package revision. */
export function createPageColor(
  session: Pick<
    TreeDocxSessionView,
    'packageRevision' | 'part' | 'settingsRoot' | 'documentThemeColors'
  >
): () => string | null {
  let revision = -1;
  let color: string | null = null;
  return () => {
    const current = session.packageRevision();
    if (revision !== current) {
      revision = current;
      color = documentPageColor(session.part(), session.settingsRoot(), () =>
        session.documentThemeColors()
      );
    }
    return color;
  };
}
