import { isSymbolEncodedFamily } from '../store/package/symbol-encoding.ts';
import {
  genericStandInFamily,
  SYMBOL_STAND_IN_FAMILY,
  TEXT_GLYPH_FALLBACK_FAMILY,
} from '../layout/font-fallback-rules.ts';
import {
  FontResolutionError,
  substituteAdmittedFont,
  type FontRequest,
  type FontResourceSnapshot,
} from '../layout/font-resource.ts';

// ECMA-376 Part 1 §17.3.2.26 w:rFonts (CT_Fonts), §17.8.2 Font Substitution.
// A resolver request can fill before all document families fit. Reuse admitted
// bytes on demand, without allocating another four substitutions per family.
export function withOverflowFonts(
  fonts: FontResourceSnapshot,
  overflow: ReadonlyMap<string, string>,
  defaultFamily: string
): FontResourceSnapshot {
  return Object.freeze({
    epoch: fonts.epoch,
    resolve(request: FontRequest) {
      const answer = fonts.resolve(request);
      if (!(answer instanceof FontResolutionError) || answer.code !== 'missing') return answer;
      const wanted = answer.request;
      if (!overflow.has(wanted.family.trim().toLowerCase())) return answer;
      // Keep legacy symbol codes on the glyph path. Text substitutes cannot decode them.
      if (isSymbolEncodedFamily(wanted.family)) return answer;
      const target = genericStandInFamily(wanted.family);
      const candidates =
        target === SYMBOL_STAND_IN_FAMILY
          ? [target]
          : [target, defaultFamily, TEXT_GLYPH_FALLBACK_FAMILY];
      for (const family of candidates) {
        const styled = fonts.resolve({ ...wanted, family });
        if (!(styled instanceof FontResolutionError)) return substituteAdmittedFont(styled, wanted);
        if (wanted.weight === 400 && wanted.style === 'normal') continue;
        const regular = fonts.resolve({ family, weight: 400, style: 'normal' });
        if (!(regular instanceof FontResolutionError))
          return substituteAdmittedFont(regular, wanted);
      }
      return answer;
    },
  });
}
