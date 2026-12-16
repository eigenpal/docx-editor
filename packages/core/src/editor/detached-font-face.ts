import type { FontSource } from '../contracts/editor.ts';
import type { EmbeddedFontFaceEnvironment, FontFaceLike } from './embedded-font-faces.ts';

// A w:embedRegular, w:embedBold, w:embedItalic or w:embedBoldItalic (CT_FontRel,
// ECMA-376 Part 1 §§17.8.3.6, 17.8.3.3, 17.8.3.5 and 17.8.3.4) identifies a
// particular font file. Only use the hash verified at admission, never a declared
// name, an alias alone, or an unverified FontSource supplied by a caller.
const verified = new WeakMap<FontSource, string>();

export function markAdmittedFace(source: FontSource): FontSource {
  verified.set(source, source.hash + ':' + source.faceIndex);
  return Object.freeze(source);
}

interface Entry {
  readonly face: WeakRef<FontFace>;
  readonly settings: string;
}

const recent = new WeakMap<FontFaceSet, Map<string, Entry>>();
const registrations = new WeakMap<
  FontFaceLike,
  { faces: Map<string, Entry>; key: string; entry: Entry }
>();
const MAX_FACES = 64;

export function noteDetachedFace(face: FontFaceLike): void {
  // The next registration replaces the old one only after it loads. Cache
  // faces on release so the incoming face cannot hide the one it replaces.
  const registration = registrations.get(face);
  if (!registration) return;
  const { faces, key, entry } = registration;
  faces.delete(key);
  if (faces.size >= MAX_FACES) faces.delete(faces.keys().next().value!);
  faces.set(key, entry);
}

// The host can change these values through document.fonts. Compare the browser's
// normalized settings to the original ones before putting the face back.
function settings(face: FontFace): string {
  return JSON.stringify([
    face.family,
    face.weight,
    face.style,
    face.stretch,
    face.unicodeRange,
    face.featureSettings,
    face.variationSettings,
    face.display,
    face.ascentOverride,
    face.descentOverride,
    face.lineGapOverride,
    (face as FontFace & { variant?: string }).variant,
  ]);
}

/**
 * Constructing a binary FontFace makes the browser decode the font. On a second
 * load in the same document, a released face can still be alive. Never share a
 * face with a live registration, even during the await between construction and
 * FontFaceSet.add. Keep only weak references to the browser resources.
 */
export function browserFaceFactory(
  set: FontFaceSet,
  Face: (Window & typeof globalThis)['FontFace']
): NonNullable<EmbeddedFontFaceEnvironment['createFontFace']> {
  return (alias, bytes, descriptors, source) => {
    const id = source && verified.get(source);
    if (!id || typeof WeakRef !== 'function' || typeof set.has !== 'function')
      return new Face(alias, bytes.slice().buffer, descriptors);
    let faces = recent.get(set);
    if (!faces) recent.set(set, (faces = new Map()));
    const key = JSON.stringify([
      id,
      alias,
      descriptors.weight,
      descriptors.style,
      descriptors.unicodeRange,
    ]);
    const entry = faces.get(key);
    // Reserve the face before the caller awaits load(). A second editor
    // must not be able to take the same face while it is still off the page.
    if (entry) faces.delete(key);
    const old = entry?.face.deref();
    if (
      entry &&
      old &&
      old.status === 'loaded' &&
      !set.has(old) &&
      settings(old) === entry.settings
    )
      return old;
    const face = new Face(alias, bytes.slice().buffer, descriptors);
    registrations.set(face, {
      faces,
      key,
      entry: { face: new WeakRef(face), settings: settings(face) },
    });
    return face;
  };
}
