// A headless report of what automatic hyphenation needs and what this process supplies.
//
// `w:autoHyphenation` in the settings part (ECMA-376 Part 1, §17.15.1.10, `CT_OnOff`; the part
// is §11.3.3) turns hyphenation on. `w:lang` (§17.3.2.20, `CT_Language`) names the language of
// a run in `w:val` and of complex-script text in `w:bidi`, each an `ST_Lang` tag (§22.9.2.6,
// BCP 47). The report reads `w:lang` in the document defaults (`w:docDefaults`, §17.7.5.1;
// `w:rPrDefault`, §17.7.5.5) and the styles of the style definitions part (§11.3.12), and in
// the story parts: the main document (§11.3.10), headers (§11.3.9), footers (§11.3.6),
// footnotes (§11.3.7), and endnotes (§11.3.4). Each tag is checked against the installed
// hyphenation provider (`hyphenation-languages.ts`).
//
// Every tag is file data. The scan is bounded in elements and in distinct tags, a tag must
// have the shape that layout accepts (`languageTag`), and tags are kept in a `Map`, never as
// object keys.

import {
  settingsPartOf,
  stylesPartOf,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import { autoHyphenationFromSettings } from '../auto-hyphenation.ts';
import { languageTag } from '../run-proofing.ts';
import {
  hyphenationProviderInstalled,
  supportsHyphenationLanguage,
} from './hyphenation-languages.ts';

/**
 * One language tag that a document uses, in a {@link HyphenationSupportReport}.
 *
 * @public
 */
export interface HyphenationLanguageSupport {
  /**
   * The language tag as the document first writes it, such as `de-DE`. The document can write
   * the same tag in other letter cases; the report lists it once.
   */
  readonly tag: string;
  /** Whether the installed hyphenation module has patterns for the language. */
  readonly supported: boolean;
}

/**
 * What automatic hyphenation needs for one document, and whether this process supplies it.
 * Read it from {@link inspectHyphenationSupport}.
 *
 * @public
 */
export interface HyphenationSupportReport {
  /** Whether the settings part turns on automatic hyphenation (`w:autoHyphenation`). */
  readonly autoHyphenation: boolean;
  /**
   * Whether a hyphenation module is installed in this process, such as
   * `hyphenationModule()` or `installHyphenation()` from `@docx-editor.dev/pro/hyphenation`.
   * Without one, words stay whole.
   */
  readonly moduleInstalled: boolean;
  /**
   * The distinct language tags in `w:lang` (`w:val` and `w:bidi`) of the document defaults,
   * the styles, and the body, headers, footers, footnotes, and endnotes: the styles first,
   * then the body, then the other parts. A style that no text uses still adds its tags. Values that are not language
   * tags are left out. Without a module, no language is `supported`.
   */
  readonly languages: readonly HyphenationLanguageSupport[];
  /**
   * The language of text that names no language of its own: the `w:lang/@w:val` of the run
   * defaults (`w:docDefaults`), or else of the default paragraph style. Null when neither names
   * one. Text without a language then uses the `defaultLanguage` option of the hyphenation
   * module or the export, or keeps its words whole.
   */
  readonly defaultLanguage: string | null;
  /** False when a scan budget stopped the scan, so `languages` can be incomplete. */
  readonly complete: boolean;
}

/** The most elements that one report visits, over every part. */
const MAX_ELEMENTS = 1_000_000;
/** The most distinct language tags that one report lists. */
const MAX_TAGS = 64;
/** The roots of the story parts. */
const STORIES = new Set(['document', 'hdr', 'ftr', 'footnotes', 'endnotes']);
/** The `w:lang` attributes that name the language of text that can hyphenate. */
const LANGUAGE_ATTRIBUTES = new Set(['val', 'bidi']);

/** The child elements of `node` in the `w:` namespace with the name `localName`. */
const childrenNamed = (node: OoxmlElement | undefined, localName: string): OoxmlElement[] =>
  (node?.children ?? []).filter(
    (child): child is OoxmlElement =>
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === localName
  );

/** The `w:` attribute `localName` of `node`. */
const attributeOf = (node: OoxmlElement | undefined, localName: string): string | undefined =>
  node?.attributes.find(
    (attribute) => attribute.namespaceUri === WML_NAMESPACE_URI && attribute.localName === localName
  )?.value;

/** The `w:lang/@w:val` of the run properties in `parent`, when it is a language tag. */
const runLanguageIn = (parent: OoxmlElement | undefined): string | null =>
  languageTag(attributeOf(childrenNamed(childrenNamed(parent, 'rPr')[0], 'lang')[0], 'val'));

/** The language of the run defaults (§17.7.5.1), or else of the default paragraph style (§17.7.4.17). */
function documentDefaultLanguage(styles: OoxmlElement | undefined): string | null {
  const defaults = childrenNamed(childrenNamed(styles, 'docDefaults')[0], 'rPrDefault')[0];
  const fromDefaults = runLanguageIn(defaults);
  if (fromDefaults) return fromDefaults;
  // The last default paragraph style wins, as for a duplicate style.
  const style = childrenNamed(styles, 'style')
    .filter(
      (candidate) =>
        attributeOf(candidate, 'type') === 'paragraph' &&
        ['1', 'true', 'on'].includes(attributeOf(candidate, 'default') ?? '')
    )
    .at(-1);
  return runLanguageIn(style);
}

/**
 * Report whether a document turns on automatic hyphenation, whether a hyphenation module is
 * installed, and which of the document's languages that module supports. The report reads the
 * parsed package only: it does not lay out, load patterns, or fetch anything.
 *
 * Use it on a server before a conversion, or in a test that checks your setup. In the editor,
 * the diagnostics `hyphenation.module-required` and `hyphenation.unsupported-language` report
 * the same facts.
 *
 * @example
 * ```ts
 * const report = inspectHyphenationSupport(pkg);
 * if (report.autoHyphenation && !report.moduleInstalled) {
 *   // Install hyphenation from @docx-editor.dev/pro/hyphenation, or words stay whole.
 * }
 * const missing = report.languages.filter((language) => !language.supported);
 * ```
 *
 * @param pkg - A package from `readOoxmlPackage`. Its contents are untrusted.
 * @returns A frozen report.
 * @public
 */
export function inspectHyphenationSupport(pkg: OoxmlPackage): HyphenationSupportReport {
  const tags = new Map<string, string>();
  let visited = 0;
  let complete = true;

  const scan = (root: OoxmlElement): void => {
    const stack: OoxmlElement[] = [root];
    while (stack.length > 0) {
      if (++visited > MAX_ELEMENTS) {
        complete = false;
        return;
      }
      const node = stack.pop()!;
      if (node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'lang') {
        for (const attribute of node.attributes) {
          if (
            attribute.namespaceUri !== WML_NAMESPACE_URI ||
            !LANGUAGE_ATTRIBUTES.has(attribute.localName)
          )
            continue;
          const tag = languageTag(attribute.value);
          // `languageTag` also refuses private-use tags such as `x-none` (no language).
          if (tag === null) continue;
          const key = tag.toLowerCase();
          if (tags.has(key)) continue;
          if (tags.size >= MAX_TAGS) {
            complete = false;
            continue;
          }
          tags.set(key, tag);
        }
        continue;
      }
      for (let index = node.children.length - 1; index >= 0; index--) {
        const child = node.children[index]!;
        if (child.kind !== 'textValue') stack.push(child);
      }
    }
  };

  // The styles first, then the main document, then the other stories in package order.
  const styles = stylesPartOf(pkg);
  if (styles) scan(styles.root);
  const main = pkg.parts.get(pkg.mainDocumentPart);
  if (main) scan(main.root);
  for (const part of pkg.parts.values()) {
    if (visited > MAX_ELEMENTS) break;
    const root = part.root;
    if (part !== main && root.namespaceUri === WML_NAMESPACE_URI && STORIES.has(root.localName))
      scan(root);
  }

  const languages = [...tags.values()].map((tag) =>
    Object.freeze({ tag, supported: supportsHyphenationLanguage(tag) })
  );
  return Object.freeze({
    autoHyphenation:
      autoHyphenationFromSettings(settingsPartOf(pkg)?.root ?? null).autoHyphenation === true,
    moduleInstalled: hyphenationProviderInstalled(),
    languages: Object.freeze(languages),
    defaultLanguage: documentDefaultLanguage(styles?.root),
    complete,
  });
}
