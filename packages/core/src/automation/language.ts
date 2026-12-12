// The language of the text in a span: `w:lang/@w:val` (`CT_Language`, ECMA-376 Part 1,
// §17.3.2.20), resolved through the style cascade.
//
// INTERNAL. This read is different from the font read in `formatting.ts`, which reads only the
// direct values. A language that comes from `w:docDefaults` or from a paragraph style decides how
// the text hyphenates and how proofing tools check it, so a caller must see it. A write of the
// value that this read answers states the same language directly, and the text keeps its
// meaning. Thus the hazard that the font read prevents does not apply here.
//
// `@w:val` is the language of Latin and other non-complex-script text. The `@w:eastAsia` and
// `@w:bidi` attributes have their own Office.js members, which this lane does not read.

import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import { runsCovering } from '../store/store/direct-properties.ts';
import {
  DEFAULT_FORMATTING_DISPLAY_MODE,
  type FormattingDisplayMode,
} from '../store/store/formattable-runs.ts';
import { runPropertiesOf } from '../layout/field-run-text.ts';
import { languageTag } from '../layout/run-proofing.ts';
import {
  buildStyleCascadeTable,
  cascadeParagraphFormatting,
  cascadeRunProperties,
  type StyleCascadeTable,
} from '../layout/style-cascade.ts';

/** One cascade table for each styles root, so a read does not index the styles part again. */
const tables = new WeakMap<OoxmlElement, StyleCascadeTable>();

function tableFor(stylesRoot: OoxmlElement | null): StyleCascadeTable | undefined {
  if (!stylesRoot) return undefined;
  let table = tables.get(stylesRoot);
  if (!table) tables.set(stylesRoot, (table = buildStyleCascadeTable(stylesRoot)));
  return table;
}

/** The last `w:lang/@w:val` of cascaded run properties that has the shape of a language tag. */
function cascadedLanguage(
  run: OoxmlNode,
  inherited: readonly import('../store/store/tree-ops.ts').OoxmlProperty[],
  table: StyleCascadeTable | undefined
): string | null {
  const props = runPropertiesOf(
    run,
    inherited,
    table ? (base, direct) => cascadeRunProperties(base, direct, table) : undefined
  );
  let language: string | null = null;
  for (const property of props) {
    if (property.localName === 'lang') language = languageTag(property.attributes?.val) ?? language;
  }
  return language;
}

/**
 * The BCP 47 tag that every run in the span resolves to, or null. Null when the runs do not
 * agree, when no level of the cascade states a language, or when the span covers no run.
 *
 * Paragraphs in a table cell do not read the table style here. A language in a table style is
 * not common, and the read then answers the language of the levels below it.
 */
export function languageRead(
  part: OoxmlPart,
  spans: readonly { readonly paragraphId: string; readonly start: number; readonly end: number }[],
  stylesRoot: OoxmlElement | null,
  displayMode: FormattingDisplayMode = DEFAULT_FORMATTING_DISPLAY_MODE
): string | null {
  const table = tableFor(stylesRoot);
  let agreed: string | undefined;
  for (const span of spans) {
    const paragraph = findNode(part, span.paragraphId);
    if (!paragraph || paragraph.kind !== 'paragraph') continue;
    const pPr = paragraph.children.find((child) => child.kind === 'paragraphProperties');
    const inherited = table ? cascadeParagraphFormatting(table, pPr).runProperties : [];
    for (const run of runsCovering(part, span.paragraphId, span.start, span.end, displayMode)) {
      const language = cascadedLanguage(run, inherited, table);
      if (language === null) return null;
      if (agreed === undefined) agreed = language;
      else if (agreed.toLowerCase() !== language.toLowerCase()) return null;
    }
  }
  return agreed ?? null;
}

/** A language tag a caller may write, or null when the value is not one. */
export function writableLanguageTag(value: unknown): string | null {
  return languageTag(value);
}
