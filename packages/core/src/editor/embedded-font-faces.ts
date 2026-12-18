// Paint-side twin of embedded-font auto-wiring, done safely (issue #78).
//
// Measurement never touches the browser's font machinery: HarfBuzz shapes the admitted
// bytes directly. But painted pages are ordinary DOM, so a font that exists only inside
// the DOCX renders in a platform substitute unless the SAME bytes are registered as a
// `FontFace`.
//
// The naive version of that — register under the family the DOCUMENT declares — is a
// zero-click UI-redressing hole, and was reverted once already. `FontFaceSet` is
// per-DOCUMENT, not per-subtree: a face added for a family name hides the installed font
// of that name for the WHOLE page. A file fully controls `w:font/@w:name`, so a document
// naming its face `Segoe UI` would repaint the host application's own chrome with
// attacker-chosen glyphs. CSS-quoting the name stops CSS injection, not shadowing —
// quoting is not namespacing.
//
// So faces register under an ENGINE-MINTED alias derived from the admitted face's content
// hash, and the painter emits `font-family: "<alias>", "<declared family>"`. Document text
// gets the embedded glyphs; the declared name keeps whatever it means to the host page.

import type {
  FontConfiguration,
  FontFaceRequest,
  FontSource,
  FontSourceSubstitution,
} from '../contracts/editor.ts';
import {
  boundedStructuralFontValidator,
  FontResolutionError,
  type FontResourceSnapshot,
} from '../layout/font-resource.ts';
import { documentUnavailableFaces } from '../layout/document-font-substitution.ts';
import { isOwnFamilyHostFace } from '../layout/served-font-families.ts';
import { isFailedSlotStandIn } from '../layout/failed-slot-stand-ins.ts';
import { sfntFaceIsBold } from '../layout/synthetic-bold.ts';
import { readFontVariationAxes, variableFaceIsBold } from '../layout/font-variation-axes.ts';
import { faceBytesDeclareScript } from '../layout/font-script-support.ts';
import {
  TEXT_GLYPH_FALLBACK_FAMILY,
  TEXT_GLYPH_FALLBACK_RANGE,
} from '../layout/font-fallback-rules.ts';
import { browserFaceFactory, markAdmittedFace, noteDetachedFace } from './detached-font-face.ts';
import { materializeCollectionFace } from './font-collection-face.ts';

/** The slice of `FontFace` this module needs; injectable for tests. */
export interface FontFaceLike {
  load(): Promise<unknown>;
}

/** The slice of `FontFaceSet` this module needs; injectable for tests. */
export interface FontFaceSetLike {
  add(face: FontFaceLike): unknown;
  delete(face: FontFaceLike): unknown;
}

export interface EmbeddedFontFaceEnvironment {
  readonly fontSet?: FontFaceSetLike | undefined;
  readonly createFontFace?: (
    family: string,
    bytes: Uint8Array,
    descriptors: FaceDescriptors,
    source?: FontSource
  ) => FontFaceLike;
}

/** Faces registered for one document load; disposing removes exactly those faces. */
export interface EmbeddedFontFaceRegistration {
  /** Faces actually admitted into the set (per-face failures are dropped silently). */
  readonly installed: number;
  /**
   * Declared family -> alias, for the painter. Empty when nothing registered, which makes
   * painting fall back to the declared family alone.
   */
  readonly alias: (family: string) => string | undefined;
  /**
   * Whether the face under `alias` declares GSUB lookups for an ISO 15924 `script`, read from
   * its first registered face, so the painter can order glyph fallback faces as the shaper does.
   */
  readonly declaresScript: (alias: string, script: string) => boolean;
  /**
   * The alias of the text glyph fallback face (`TEXT_GLYPH_FALLBACK_FAMILY`) registered for the
   * Latin letters, digits, and punctuation only (`TEXT_GLYPH_FALLBACK_RANGE`), or undefined when
   * no face answers that family. Its faces are the same bytes as the family's own alias.
   */
  readonly textFallbackAlias: () => string | undefined;
  /** An upright face that covers Arabic where its italic counterpart cannot. */
  readonly arabicUprightAlias?: (alias: string, weight: number) => string | undefined;
  /**
   * Register the same faces in another document's `FontFaceSet`, once per document. A set is
   * per document, so a surface that moves to a pop-out window or an iframe paints in
   * fallback glyphs until its new document has them too.
   */
  showIn(document: Document): void;
  dispose(): void;
}

const NO_REGISTRATION: EmbeddedFontFaceRegistration = Object.freeze({
  installed: 0,
  alias: () => undefined,
  declaresScript: () => false,
  textFallbackAlias: () => undefined,
  showIn() {},
  dispose() {},
});

type FaceDescriptors = {
  readonly weight: string;
  readonly style: 'normal' | 'italic';
  /** Set only on a placeholder (`PLACEHOLDER_RANGE`). */
  readonly unicodeRange?: string;
};

/**
 * The range of a placeholder face: one noncharacter that text never draws.
 *
 * A placeholder holds the slot of a face that failed. CSS font matching selects the face by
 * weight and style before it looks at characters, so the placeholder wins the slot over another
 * weight or style of the family. It then covers no character, so the browser takes the next
 * family in the stack, for DOM text and for canvas measurement alike (CSS Fonts Level 4, font
 * matching algorithm, and the `unicode-range` descriptor).
 */
const PLACEHOLDER_RANGE = 'U+10FFFF';

/**
 * The weight descriptor of a face.
 *
 * A face in a bold slot whose own outlines are not bold registers at 599, below the CSS bold
 * threshold of 600. Bold text still selects it before the regular face, and the browser then
 * synthesizes the bold. At 700, the face matched bold text exactly, so the browser drew it at
 * its own regular weight. `bytes` holds the face first, as the browser gets it.
 *
 * A face with a `wght` axis is bold when its instance at `weight` is bold. The browser sets
 * that axis from the registered weight, as shaping does (`font-variation-axes.ts`), so the
 * face keeps `weight` unless the axis stops below bold.
 */
function weightDescriptor(weight: number, bytes: Uint8Array): string {
  if (weight < 600) return String(weight);
  const bold =
    variableFaceIsBold(readFontVariationAxes(bytes, 0), weight) ?? sfntFaceIsBold(bytes, 0);
  return bold ? String(weight) : '599';
}

/**
 * The alias for one document's face set.
 *
 * Derived from content hashes, so it is engine-minted and a document cannot collide with
 * a host family name — the whole point. The `docx-embedded-` prefix keeps it recognisable
 * in devtools, and the alias is per-FAMILY (not per-face) because CSS selects weight and
 * style through the descriptors, not the name.
 */
function aliasForFamily(hashes: readonly string[]): string {
  let digest = 0;
  for (const hash of hashes) {
    for (let index = 0; index < hash.length; index += 1) {
      digest = (digest * 31 + hash.charCodeAt(index)) >>> 0;
    }
  }
  return `docx-embedded-${digest.toString(36)}`;
}

/** Match the family normalization used by measurement's fontRequestKey. */
const familyKey = (family: string): string => family.trim().toLowerCase();

const isRegular = (face: FontSourceSubstitution['from']): boolean =>
  face.weight === 400 && face.style === 'normal';

/**
 * CSS selects a style before testing glyph coverage. Give the upright
 * face a separate alias so CSS can slant it for w:iCs (CT_OnOff, ECMA-376
 * Part 1, 17.3.2.17) when the italic face lacks Arabic. Match the same
 * w:bCs weight (CT_OnOff, §17.3.2.2) as the whole-run fallback in layout.
 * The browser bytes always expose the requested face at index zero.
 */
function arabicUprights(faces: ReadonlyMap<FontSource, Uint8Array>): FontSource[] {
  const weights = new Set<number>();
  for (const [{ request }, bytes] of faces) {
    if (request.style === 'italic' && !faceBytesDeclareScript(bytes, 0)('Arab')) {
      weights.add(request.weight);
    }
  }
  const uprights: FontSource[] = [];
  for (const [face, bytes] of faces) {
    const { style, weight } = face.request;
    if (style === 'normal' && weights.has(weight) && faceBytesDeclareScript(bytes, 0)('Arab')) {
      uprights.push(face);
    }
  }
  return uprights;
}

/**
 * The font machinery of `doc`, or of the script's own document when none is given.
 *
 * Both halves come from the SAME window: a `FontFace` made by one window's constructor is
 * refused by another window's `FontFaceSet`.
 */
export function fontFaceEnvironmentOf(doc?: Document | null): EmbeddedFontFaceEnvironment {
  const target =
    doc ?? (typeof globalThis.document !== 'undefined' ? globalThis.document : undefined);
  const fontSet = target?.fonts;
  const FontFaceCtor = (target?.defaultView as (Window & typeof globalThis) | null | undefined)
    ?.FontFace;
  if (!fontSet || typeof FontFaceCtor !== 'function') return {};
  return {
    fontSet,
    createFontFace: browserFaceFactory(fontSet, FontFaceCtor),
  };
}

/**
 * Register admitted faces under engine-minted aliases and return the lookup the painter
 * uses. Resolves after every face has either loaded into the set or failed; per-face
 * failure only lowers `installed`.
 *
 * Callers MUST pass faces that survived validation — these bytes reach the browser's own
 * font loader.
 *
 * `substitutions` extends the lookup to the names runs actually write: a document says
 * `Calibri` while the registered face is `Carlito`, so without the map the text measures
 * shaped and then paints in a platform substitute. Aliasing the `from` name is what makes
 * app-supplied stand-ins paintable WITHOUT registering a face called "Calibri" globally —
 * the shadowing hole this module exists to avoid applies to standard family names just as
 * much as to a document's own.
 */
export async function registerEmbeddedFontFaces(
  sources: readonly FontSource[],
  environment: EmbeddedFontFaceEnvironment = fontFaceEnvironmentOf(),
  substitutions: readonly FontSourceSubstitution[] = [],
  unavailable: readonly FontFaceRequest[] = [],
  yieldForInput?: () => Promise<void>
): Promise<EmbeddedFontFaceRegistration> {
  const { fontSet, createFontFace } = environment;
  if (!fontSet || !createFontFace || sources.length === 0) return NO_REGISTRATION;

  // One alias per declared family, covering all of that family's faces.
  const byFamily = new Map<string, FontSource[]>();
  for (const source of sources) {
    const family = familyKey(source.request.family);
    const list = byFamily.get(family);
    if (list) list.push(source);
    else byFamily.set(family, [source]);
  }

  const aliases = new Map<string, string>();
  const added: { readonly set: FontFaceSetLike; readonly face: FontFaceLike }[] = [];
  /**
   * What each accepted face was made from, so `showIn` can make it again elsewhere. The SOURCE,
   * not its bytes: a source can hand out a fresh copy on each read, and keeping one copy per
   * face for a window that may never open held every document font once more.
   */
  const accepted: { alias: string; source: FontSource; descriptors: FaceDescriptors }[] = [];
  /** The slots (`slotKey`) that each alias holds, and the slots whose face failed to load. */
  const held = new Map<string, Set<string>>();
  const refused = new Map<string, Set<string>>();
  const note = (into: Map<string, Set<string>>, alias: string, slot: string): void => {
    const slots = into.get(alias);
    if (slots) slots.add(slot);
    else into.set(alias, new Set([slot]));
  };
  const browserBytesOf = (face: FontSource): Uint8Array => {
    const bytes = face.bytes;
    const isCollection =
      bytes.length >= 4 &&
      bytes[0] === 0x74 &&
      bytes[1] === 0x74 &&
      bytes[2] === 0x63 &&
      bytes[3] === 0x66;
    if (isCollection && face.faceIndex === 0 && !boundedStructuralFontValidator(bytes, 0).valid)
      throw new Error('Invalid collection face');
    if (!isCollection && face.faceIndex !== 0)
      throw new Error('Font face index requires a collection');
    // FontFace selects the first face from an unchanged collection. Keep its signature and
    // all tables; only other faces require materialization.
    return isCollection && face.faceIndex !== 0
      ? materializeCollectionFace(bytes, face.faceIndex)
      : bytes;
  };
  /** Register `face` under `alias` as the face `as` of the alias; false when it fails. */
  const register = async (
    alias: string,
    face: FontSource,
    as: FontSourceSubstitution['from'] = face.request,
    paired?: Map<FontSource, Uint8Array>
  ): Promise<boolean> => {
    try {
      const browserBytes = paired?.get(face) ?? browserBytesOf(face);
      const descriptors: FaceDescriptors = {
        weight: weightDescriptor(as.weight, browserBytes),
        style: as.style,
      };
      const fontFace = createFontFace(alias, browserBytes, descriptors, face);
      await fontFace.load();
      fontSet.add(fontFace);
      added.push({ set: fontSet, face: fontFace });
      accepted.push({ alias, source: face, descriptors });
      note(held, alias, slotKey(as));
      paired?.set(face, browserBytes);
      return true;
    } catch {
      // Paint fidelity is best-effort; the face still measures shaped.
      note(refused, alias, slotKey(as));
      return false;
    }
  };
  /**
   * Register the faces of the text glyph fallback family once more, under their own alias and
   * for the Latin letters, digits, and punctuation only (`unicode-range`). The painter names
   * that alias first among the glyph fallback faces, so a Latin character that a run's face
   * lacks draws in the text face, as the shaper measured it, while a symbol still reaches the
   * symbol faces. The family's own alias keeps every character: a run in that family, or a
   * formula in its math face, paints as before.
   */
  async function registerTextFallbackFaces(): Promise<string | undefined> {
    const alias = aliases.get(familyKey(TEXT_GLYPH_FALLBACK_FAMILY));
    if (alias === undefined) return undefined;
    const faces = accepted.filter(
      (entry) => entry.alias === alias && !entry.descriptors.unicodeRange
    );
    if (faces.length === 0) return undefined;
    const textAlias = `${alias}-latin`;
    let registered = false;
    for (const { source, descriptors } of faces) {
      try {
        const ranged: FaceDescriptors = { ...descriptors, unicodeRange: TEXT_GLYPH_FALLBACK_RANGE };
        const fontFace = createFontFace!(textAlias, browserBytesOf(source), ranged, source);
        await fontFace.load();
        fontSet!.add(fontFace);
        added.push({ set: fontSet!, face: fontFace });
        accepted.push({ alias: textAlias, source, descriptors: ranged });
        registered = true;
      } catch {
        // Best-effort, as for every face: without it the stack keeps the family's own order.
      }
    }
    return registered ? textAlias : undefined;
  }
  /**
   * Hold the slot of each face that failed in the alias that paints its family: a face that a
   * source declared but did not supply (`unavailable`), or one the browser refused to load. A
   * slot that the alias already fills keeps its face.
   */
  async function registerPlaceholders(): Promise<void> {
    const wanted = new Map<string, Map<string, FontFaceRequest>>();
    const want = (alias: string, face: FontFaceRequest): void => {
      if (held.get(alias)?.has(slotKey(face))) return;
      const slots = wanted.get(alias);
      if (slots) slots.set(slotKey(face), face);
      else wanted.set(alias, new Map([[slotKey(face), face]]));
    };
    for (const face of unavailable) {
      const alias = aliases.get(familyKey(face.family));
      if (alias !== undefined) want(alias, face);
    }
    for (const alias of new Set(aliases.values()))
      for (const slot of refused.get(alias) ?? []) {
        const [weight, style] = slot.split('|');
        want(alias, { family: alias, weight: Number(weight), style: style as 'normal' | 'italic' });
      }
    await Promise.all(
      [...wanted].map(async ([alias, slots]) => {
        // Any face that the alias holds: the placeholder draws no glyph, so its bytes never show.
        const holder = accepted.find((entry) => entry.alias === alias)?.source;
        if (!holder) return;
        for (const face of slots.values()) {
          try {
            const descriptors: FaceDescriptors = {
              weight: String(face.weight),
              style: face.style,
              unicodeRange: PLACEHOLDER_RANGE,
            };
            const placeholder = createFontFace!(alias, browserBytesOf(holder), descriptors, holder);
            await placeholder.load();
            fontSet!.add(placeholder);
            added.push({ set: fontSet!, face: placeholder });
            accepted.push({ alias, source: holder, descriptors });
            note(held, alias, slotKey(face));
          } catch {
            // Best-effort, as for every face: without it the slot keeps CSS font matching.
          }
        }
      })
    );
  }
  const uprightAliases = new Map<string, string>();
  const registerFamily = async (family: string, faces: FontSource[]) => {
    const alias = aliasForFamily(faces.map((face) => `${face.hash}:face:${face.faceIndex}`));
    // Reuse the bytes only while matching the accepted faces of this family.
    const paired = faces.some((face) => face.request.style === 'italic')
      ? new Map<FontSource, Uint8Array>()
      : undefined;
    const loaded = await Promise.all(
      faces.map((face) => register(alias, face, face.request, paired))
    );
    // Only advertise an alias the browser actually accepted: pointing the painter at a
    // family with no registered face would push text to the generic fallback instead of
    // the declared family behind it.
    if (loaded.includes(true)) aliases.set(family, alias);
    if (!paired) return;
    const name = `${alias}-upright`;
    await Promise.all(
      arabicUprights(paired).map(async (face) => {
        if (await register(name, face, face.request, paired)) {
          uprightAliases.set(`${alias}:${face.request.weight}`, name);
        }
      })
    );
  };
  // Constructing binary FontFace objects decodes their files synchronously.
  // Leave time for input between families when several arrive during editing.
  const loading: Promise<void>[] = [];
  let started = performance.now();
  for (const [family, faces] of byFamily) {
    loading.push(registerFamily(family, faces));
    if (yieldForInput && performance.now() - started >= 8) {
      // Finish this group before decoding more families to bound concurrent byte copies.
      await Promise.all(loading.splice(0));
      await yieldForInput();
      started = performance.now();
    }
  }
  await Promise.all(loading);
  if (added.length === 0) return NO_REGISTRATION;

  // A substituted-from name only borrows an alias that its target actually earned, and
  // never displaces a face registered under that name directly — a real Calibri beats a
  // stand-in for Calibri, the same precedence composition already applies to bytes.
  // One alias holds every face of a family, so a family whose faces stand in through
  // different families paints through the one its regular face measures with. When that
  // face's target earned no alias, the family borrows none: its regular text would otherwise
  // paint in a bold or italic face.
  // The fallback face of a failed slot fills that slot only: the family borrows the alias of
  // its other faces, and `registerHostFacesOfOwnFamilies` adds the slot to it.
  const borrowing = substitutions.filter((substitution) => !isFailedSlotStandIn(substitution));
  const withRegular = new Set(
    borrowing
      .filter((substitution) => isRegular(substitution.from))
      .map((s) => familyKey(s.from.family))
  );
  /** The family whose alias each substituted-from family borrows. */
  const borrowed = new Map<string, string>();
  for (const substitution of borrowing) {
    const from = familyKey(substitution.from.family);
    if (aliases.has(from) || (withRegular.has(from) && !isRegular(substitution.from))) continue;
    const alias = aliases.get(familyKey(substitution.to.family));
    if (alias === undefined) continue;
    aliases.set(from, alias);
    borrowed.set(from, familyKey(substitution.to.family));
  }
  await registerHostFacesOfOwnFamilies(byFamily, aliases, substitutions, register, borrowed);
  const textAlias = await registerTextFallbackFaces();
  const installed = added.length;
  await registerPlaceholders();

  let disposed = false;
  const shownIn = new WeakSet<object>([fontSet]);
  const scriptReaders = new Map<string, (script: string) => boolean>();
  return {
    installed,
    alias: (family) => (disposed ? undefined : aliases.get(familyKey(family))),
    textFallbackAlias: () => (disposed ? undefined : textAlias),
    arabicUprightAlias: (alias, weight) =>
      disposed ? undefined : uprightAliases.get(`${alias}:${weight}`),
    declaresScript(alias, script) {
      if (disposed) return false;
      let reader = scriptReaders.get(alias);
      if (!reader) {
        // An upright face speaks for its family: faces land here in load order.
        const faces = accepted.filter((entry) => entry.alias === alias);
        const face = (faces.find((entry) => entry.descriptors.style === 'normal') ?? faces[0])
          ?.source;
        try {
          reader = face ? faceBytesDeclareScript(face.bytes, face.faceIndex) : () => false;
        } catch {
          reader = () => false; // unreadable tables keep the face in its place, read once
        }
        scriptReaders.set(alias, reader);
      }
      return reader(script);
    },
    showIn(doc) {
      if (disposed) return;
      const target = fontFaceEnvironmentOf(doc);
      if (!target.fontSet || !target.createFontFace || shownIn.has(target.fontSet)) return;
      shownIn.add(target.fontSet);
      for (const { alias, source, descriptors } of accepted) {
        try {
          const face = target.createFontFace(alias, browserBytesOf(source), descriptors, source);
          // Added before it loads: a set renders a face as soon as its bytes parse, and text
          // already painted under the alias re-renders then.
          target.fontSet.add(face);
          added.push({ set: target.fontSet, face });
          void face.load().catch(() => {});
        } catch {
          // Paint fidelity is best-effort; the face still measures shaped.
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const { set, face } of added) {
        try {
          if (set.delete(face)) noteDetachedFace(face);
        } catch {
          /* removing from a torn-down set is not an error */
        }
      }
    },
  };
}

/**
 * Give a family with faces of its own the faces a host substitutes for it.
 *
 * A family that borrows the alias of another family (`borrowed`) gets the fallback face of each
 * failed slot the same way (`isFailedSlotStandIn`): its alias holds the faces of the family it
 * borrows, plus the fallback face in each failed slot that it fills.
 *
 * A host can substitute one exact face of a family that also has its own bytes (an embedded
 * regular face, and a bold face from the host's resolver). Measurement then uses the host's
 * face for that face. The family's own alias holds only its own faces, so paint would draw
 * that face as a synthesized style of an own face instead. Such a family therefore paints
 * through an alias of its own: its own faces, plus each substituted face under the weight and
 * style of the document face that it answers. A face that stands in through another style
 * stays out. Measurement takes its stand-ins from the same faces by the same rule
 * (`isOwnFamilyHostFace`), so CSS font matching picks the same nearest face.
 *
 * The family's first alias stays as it was: another family that borrows it measures through
 * the family's own faces only.
 */
async function registerHostFacesOfOwnFamilies(
  byFamily: ReadonlyMap<string, readonly FontSource[]>,
  aliases: Map<string, string>,
  substitutions: readonly FontSourceSubstitution[],
  register: (
    alias: string,
    face: FontSource,
    as?: FontSourceSubstitution['from']
  ) => Promise<boolean>,
  borrowed: ReadonlyMap<string, string> = new Map()
): Promise<void> {
  const sourceOf = new Map<string, FontSource>();
  for (const faces of byFamily.values())
    for (const face of faces) {
      const key = faceKey(face.request);
      if (!sourceOf.has(key)) sourceOf.set(key, face);
    }
  const hostFaces = new Map<string, { as: FontSourceSubstitution['from']; source: FontSource }[]>();
  /** The faces under each family's alias: its own, or those of the family it borrows. */
  const facesUnder = (family: string): readonly FontSource[] | undefined =>
    byFamily.get(family) ??
    (borrowed.has(family) ? byFamily.get(borrowed.get(family)!) : undefined);
  for (const substitution of substitutions) {
    const { from, to } = substitution;
    const family = familyKey(from.family);
    if (!aliases.has(family) || !isOwnFamilyHostFace(from, to)) continue;
    if (!byFamily.has(family) && !(borrowed.has(family) && isFailedSlotStandIn(substitution)))
      continue;
    const source = sourceOf.get(faceKey(to));
    if (!source) continue;
    const list = hostFaces.get(family);
    if (list) list.push({ as: from, source });
    else hostFaces.set(family, [{ as: from, source }]);
  }
  await Promise.all(
    [...hostFaces].map(async ([family, extra]) => {
      const own = facesUnder(family) ?? [];
      const alias = aliasForFamily([
        ...own.map((face) => `${face.hash}:face:${face.faceIndex}`),
        ...extra.map(
          ({ as, source }) => `${source.hash}:face:${source.faceIndex}:as:${as.weight}${as.style}`
        ),
      ]);
      const loaded = await Promise.all([
        ...own.map((face) => register(alias, face)),
        ...extra.map(({ as, source }) => register(alias, source, as)),
      ]);
      // Every face, or none: a partial alias would draw a face in another family's style.
      if (!loaded.includes(false)) aliases.set(family, alias);
    })
  );
}

const faceKey = (face: FontSourceSubstitution['from']): string =>
  `${familyKey(face.family)}|${face.weight}|${face.style}`;

/** The weight and style of a face: its slot in a family alias. */
const slotKey = (face: Pick<FontFaceRequest, 'weight' | 'style'>): string =>
  `${face.weight}|${face.style}`;

/**
 * The sources a shaping snapshot admitted, as the validated, owned copies it holds — never the
 * raw file view. A refused source, or one the snapshot answered with another face, is left out.
 */
export function admittedFontSources(
  sources: readonly FontSource[],
  snapshot: FontResourceSnapshot
): FontSource[] {
  const admitted: FontSource[] = [];
  for (const source of sources) {
    const resolved = snapshot.resolve(source.request);
    if (resolved instanceof FontResolutionError || resolved.id !== source.id) continue;
    const { id, hash, faceIndex } = resolved;
    admitted.push(
      markAdmittedFace({
        request: source.request,
        id,
        // Read when a face is registered: the owned copy is handed out fresh then, and nothing
        // keeps a second copy of every font for the document's lifetime.
        get bytes() {
          return resolved.bytes;
        },
        hash,
        faceIndex,
      })
    );
  }
  return admitted;
}

/**
 * Register only the validated copies accepted for measurement. This includes
 * app faces so the browser paints w:rFonts (CT_Fonts, ECMA-376 Part 1
 * §17.3.2.26) with the same files that supplied the text widths.
 */
export async function registerDocumentFontFaces(
  fonts: FontConfiguration,
  snapshot: FontResourceSnapshot,
  doc: Document | undefined,
  yieldForInput?: () => Promise<void>
) {
  const admitted = admittedFontSources(fonts.sources, snapshot);
  const registration = await registerEmbeddedFontFaces(
    admitted,
    fontFaceEnvironmentOf(doc),
    fonts.substitutions ?? [],
    documentUnavailableFaces(fonts),
    yieldForInput
  );
  return { admitted, registration };
}
