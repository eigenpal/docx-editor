// Serialize a locale file. `JSON.stringify` writes bidirectional controls as raw characters,
// which are invisible in the source and in a diff. Locale values use them on purpose, for
// example a left-to-right isolate around a formula in Arabic text, so they stay escaped.

/** U+061C, U+200E, U+200F, U+202A to U+202E, and U+2066 to U+2069. */
const BIDI_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/g;

/** The locale as two-space JSON with a final newline, bidirectional controls escaped. */
export function serializeLocaleJson(value) {
  return (
    JSON.stringify(value, null, 2).replace(
      BIDI_CONTROLS,
      (char) => `\\u${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
    ) + '\n'
  );
}
