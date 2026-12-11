// The hyphenation patterns of the demo. The hyphenation module holds no pattern data, so the
// host passes a loader for each language. The demo loads the workspace pattern files, and the
// Vite config maps each specifier to its generated JSON file. Each language becomes a chunk of
// its own that the browser downloads only when a document needs it.
const norwegian = () => import('@docx-editor.dev/hyphenation-patterns/no');

/** Danish, German, and Norwegian (`nb`, `nn`, and `no`). One object, so the module installs once. */
export const DEMO_HYPHENATION_PATTERNS = Object.freeze({
  da: () => import('@docx-editor.dev/hyphenation-patterns/da'),
  de: () => import('@docx-editor.dev/hyphenation-patterns/de'),
  nb: norwegian,
  nn: norwegian,
  no: norwegian,
});
