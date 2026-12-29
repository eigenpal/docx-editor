// The hyphenation patterns of the demo. The hyphenation module holds no pattern data, so the
// host passes a loader for each language. The demo loads the workspace pattern files, and the
// Vite config maps each specifier to its generated JSON file. Each language becomes a chunk of
// its own that the browser downloads only when a document needs it.
//
// The run language `w:lang` (ECMA-376 Part 1, 17.3.2.20, `CT_Language`) selects the loader. The
// longest matching key wins: `en-GB` text uses the British patterns, and all other English text
// uses `en`.
const norwegian = () => import('@docx-editor.dev/hyphenation-patterns/no');

/** Every language of the workspace pattern package. One object, so the module installs once. */
export const DEMO_HYPHENATION_PATTERNS = Object.freeze({
  da: () => import('@docx-editor.dev/hyphenation-patterns/da'),
  de: () => import('@docx-editor.dev/hyphenation-patterns/de'),
  en: () => import('@docx-editor.dev/hyphenation-patterns/en'),
  'en-GB': () => import('@docx-editor.dev/hyphenation-patterns/en-gb'),
  es: () => import('@docx-editor.dev/hyphenation-patterns/es'),
  fr: () => import('@docx-editor.dev/hyphenation-patterns/fr'),
  nb: norwegian,
  nn: norwegian,
  no: norwegian,
  pl: () => import('@docx-editor.dev/hyphenation-patterns/pl'),
});
