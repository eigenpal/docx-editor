// The character formatting a table of contents row copies from its heading.
//
// A row takes its look from its TOC level style (`w:pStyle`, ECMA-376 Part 1, 17.3.1.27), so
// formatting that a heading gets from its own style stays out. Formatting applied directly to
// part of a heading, in the `w:rPr` of its runs (CT_RPr, 17.3.2.28), is part of what the author
// wrote, such as an italic title or a superscript, and the row keeps it.
//
// Like the symbols of a heading (`toc-heading-symbols.ts`), the formatting is read from the
// heading when the op applies. The op carries nothing new.

import { findNode } from '../package/ooxml-edit.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlParagraphNode,
  OoxmlPart,
} from '../package/ooxml-tree.ts';
import type { TocEntryPlan } from '../package/toc-build.ts';
import { TOC_ENTRY_TEXT_MAX } from '../package/toc-instruction.ts';
import type { TocRowPlan, TocTextFormat } from '../package/toc-text-format.ts';
import { markedHeadingPieces } from './toc-heading-symbols.ts';

/**
 * Direct run properties a row keeps. Size, color, underline, and highlight stay the row's own.
 *
 * `w:rtl` (17.3.2.30) and `w:cs` (17.3.2.7) select which of the others apply: a run with either
 * reads `w:bCs` and `w:iCs` in place of `w:b` and `w:i`.
 */
const KEPT: ReadonlySet<string> = new Set([
  'rFonts',
  'b',
  'bCs',
  'i',
  'iCs',
  'caps',
  'smallCaps',
  'strike',
  'dstrike',
  'vanish',
  'spacing',
  'w',
  'position',
  'vertAlign',
  'rtl',
  'cs',
]);

/** Heading characters read for one row. Only a flood of dropped characters needs more. */
const MAX_SCAN = TOC_ENTRY_TEXT_MAX * 2;

type Properties = readonly OoxmlNode[];
const NONE: Properties = [];

function keptProperties(run: OoxmlNode | null): Properties {
  if (!run || run.kind === 'textValue') return NONE;
  const holder = run.children.find(
    (child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === 'rPr'
  );
  if (!holder || holder.kind === 'textValue') return NONE;
  const kept = holder.children.flatMap((child) =>
    child.kind !== 'textValue' &&
    child.namespaceUri === WML_NAMESPACE_URI &&
    KEPT.has(child.localName)
      ? [detached(child)]
      : []
  );
  return kept.length === 0 ? NONE : kept;
}

/**
 * The property without anything that depends on where it was: a prefix or a foreign attribute
 * can use a namespace that only the heading declares. Every kept property is an empty element.
 */
function detached(property: OoxmlElement): OoxmlNode {
  return {
    ...property,
    prefix: 'w',
    namespaceBindings: [],
    attributes: property.attributes
      .filter((attribute) => attribute.namespaceUri === WML_NAMESPACE_URI)
      .map((attribute) => ({ ...attribute, prefix: 'w' })),
    children: [],
  } as unknown as OoxmlNode;
}

/** Whether two runs' kept properties write the same XML. */
function sameProperties(left: Properties, right: Properties): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((node, index) => {
    const other = right[index]!;
    if (node.kind === 'textValue' || other.kind === 'textValue') return false;
    return (
      node.localName === other.localName &&
      node.attributes.length === other.attributes.length &&
      node.attributes.every((attribute, at) => {
        const against = other.attributes[at]!;
        return (
          attribute.localName === against.localName &&
          attribute.namespaceUri === against.namespaceUri &&
          attribute.value === against.value
        );
      })
    );
  });
}

/**
 * Cut `text`, a row built from `heading`, where the heading's kept formatting changes.
 *
 * A row's text is its heading's text with some characters left out: symbols the row does not
 * hold, and whitespace that collapsed or was trimmed. So the two are read side by side. Null
 * when they differ in any other way, as for a TC entry with its own text.
 */
function formatsFor(
  part: OoxmlPart,
  heading: OoxmlParagraphNode,
  text: string
): readonly TocTextFormat[] | null {
  const byRun = new Map<string, Properties>();
  const propertiesOf = (runId: string): Properties => {
    let known = byRun.get(runId);
    if (!known) byRun.set(runId, (known = keptProperties(findNode(part, runId))));
    return known;
  };

  const formats: { end: number; properties: Properties }[] = [];
  let at = 0;
  let scanned = 0;
  // Characters that count toward the entry bound, which applies before whitespace collapses.
  let counted = 0;
  for (const piece of markedHeadingPieces(heading)) {
    const from = at;
    for (let offset = 0; offset < piece.text.length; offset += 1) {
      const char = piece.text[offset]!;
      if (at === text.length && counted >= TOC_ENTRY_TEXT_MAX - 1) break;
      if ((scanned += 1) > MAX_SCAN) return null;
      const blank = char.trim() === '';
      if (!piece.symbol && (counted > 0 || !blank)) counted += 1;
      if (at < text.length && char === text[at]) at += 1;
      else if (!piece.symbol && !blank) return null;
    }
    if (at === from) continue;
    const properties = propertiesOf(piece.runId);
    const last = formats.at(-1);
    if (last && sameProperties(last.properties, properties)) last.end = at;
    else formats.push({ end: at, properties });
  }
  if (at !== text.length) return null;
  return formats.some((format) => format.properties.length > 0) ? formats : null;
}

/** The entry with its heading's direct character formatting, when the heading has any. */
export function withHeadingFormats(part: OoxmlPart, entry: TocEntryPlan): TocRowPlan {
  const heading = findNode(part, entry.headingParagraphId);
  const formats = heading?.kind === 'paragraph' ? formatsFor(part, heading, entry.text) : null;
  // Set either way: a row's formatting comes from its heading, never from the op.
  return { ...entry, formats: formats ?? undefined };
}
