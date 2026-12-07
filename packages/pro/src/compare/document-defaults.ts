/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The revised document defaults in the compare output, as a tracked change.
 *
 * The output takes the original's styles part with the revised style definitions. The document
 * defaults (`w:docDefaults`, `CT_DocDefaults`, §17.7.5.1) apply first in the style hierarchy
 * (§17.7.2), beneath table, paragraph, numbering, and character styles. Under the original's
 * defaults, the revised styles can show a font, size, or spacing that neither document shows.
 *
 * Each half of the defaults that differs takes the revised properties: the default run
 * properties (`w:rPrDefault`, `CT_RPrDefault`, §17.7.5.5, with `w:rPr`, `CT_RPr`, §17.7.5.4)
 * and the default paragraph properties (`w:pPrDefault`, `CT_PPrDefault`, §17.7.5.3, with
 * `w:pPr`, `CT_PPrGeneral`, §17.7.5.2). A tracked property change keeps the original's complete
 * set: `w:rPrChange` (`CT_RPrChange`, §17.13.5.31) and `w:pPrChange` (`CT_PPrChange`,
 * §17.13.5.29). Accepting gives the revised defaults and rejecting gives the original's. Every
 * style, table, and story inherits the result, so no level above the defaults needs a change.
 *
 * A document that omits a half shows the properties that the application supplies for it
 * (`omittedDocDefaults`). The output states those properties, so each side keeps its look.
 */
import {
  APPLICATION_PARAGRAPH_PROPERTIES,
  APPLICATION_RUN_PROPERTIES,
  omittedDocDefaults,
  type OoxmlElement,
} from '@docx-editor.dev/core/store';
import {
  childNamed,
  elementChildren,
  elementXml,
  escapeAttribute,
  isElement,
  type ElementNode,
} from './xml-fragments.ts';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

export type Half = 'rPr' | 'pPr';
const HALVES: readonly Half[] = ['rPr', 'pPr'];
const CONTAINER: Readonly<Record<Half, string>> = { rPr: 'rPrDefault', pPr: 'pPrDefault' };
const RECORD: Readonly<Record<Half, string>> = { rPr: 'rPrChange', pPr: 'pPrChange' };
/** Children that are not properties of the set: its record, and what `CT_PPrBase` excludes. */
const SKIPPED: Readonly<Record<Half, ReadonlySet<string>>> = {
  rPr: new Set(['rPrChange']),
  pPr: new Set(['pPrChange', 'rPr', 'sectPr']),
};

const isRsid = (name: string) => /^rsid/.test(name);

/** A comparison key of `node`: names, attributes in any order, and content, without rsids. */
export function keyOf(node: ElementNode): string {
  const attributes = node.attributes
    .filter((attribute) => !isRsid(attribute.localName))
    .map((attribute) => `${attribute.namespaceUri}|${attribute.localName}=${attribute.value}`)
    .sort()
    .join(' ');
  let content = '';
  for (const child of node.children) content += isElement(child) ? keyOf(child) : child.value;
  return `<${node.namespaceUri}|${node.localName} ${attributes}>${content}</>`;
}

/** One half as a document shows it. */
export interface EffectiveHalf {
  /** The properties, order-free, for comparison. */
  readonly key: string;
  /** The `w:rPr` or `w:pPr` to write, without a record: `start`, `inner`, and `end`. */
  readonly start: string;
  readonly inner: string;
  readonly end: string;
}

/** The first `w:docDefaults` of a styles root, which the engine reads. */
function docDefaultsOf(styles: ElementNode | null): ElementNode | undefined {
  return styles
    ? elementChildren(styles).find(
        (child) => child.namespaceUri === W_NS && child.localName === 'docDefaults'
      )
    : undefined;
}

function applicationHalf(half: Half): EffectiveHalf {
  const properties = half === 'rPr' ? APPLICATION_RUN_PROPERTIES : APPLICATION_PARAGRAPH_PROPERTIES;
  const keys: string[] = [];
  let inner = '';
  for (const property of properties) {
    const entries = Object.entries(property.attributes ?? {});
    keys.push(
      `<${W_NS}|${property.localName} ${entries
        .map(([name, value]) => `${W_NS}|${name}=${value}`)
        .sort()
        .join(' ')}></>`
    );
    inner += `<w:${property.localName}${entries
      .map(([name, value]) => ` w:${name}="${escapeAttribute(value)}"`)
      .join('')}/>`;
  }
  return { key: keys.sort().join(''), start: `<w:${half}>`, inner, end: `</w:${half}>` };
}

/**
 * One half of the defaults of `styles` (a `w:styles` root, or null for a package without a
 * styles part), as the engine resolves it: the stated properties, or the application's when
 * the half is omitted.
 */
function effectiveHalf(styles: ElementNode | null, half: Half): EffectiveHalf {
  const omitted = omittedDocDefaults(styles as OoxmlElement | null);
  if (half === 'rPr' ? omitted.run : omitted.paragraph) return applicationHalf(half);
  const defaults = docDefaultsOf(styles);
  const container = defaults && childNamed(defaults, CONTAINER[half]);
  return propertySet(container && childNamed(container, half), half);
}

/**
 * A `w:rPr` or `w:pPr` property set without its revision record, or an empty set when
 * `wrapper` is absent.
 */
export function propertySet(wrapper: ElementNode | undefined, half: Half): EffectiveHalf {
  if (!wrapper) return { key: '', start: `<w:${half}>`, inner: '', end: `</w:${half}>` };
  const properties = elementChildren(wrapper).filter(
    (child) => !(child.namespaceUri === W_NS && SKIPPED[half].has(child.localName))
  );
  // Serialized once as a whole, so the namespace declarations sit on the wrapper only.
  const xml = elementXml({ ...wrapper, children: properties } as ElementNode);
  const start = /^<[^>]*?\/?>/.exec(xml)![0];
  const name = /^<([^\s/>]+)/.exec(start)![1];
  const empty = start.endsWith('/>');
  return {
    key: properties.map(keyOf).sort().join(''),
    start: start.replace(/\/>$/, '>'),
    inner: empty ? '' : xml.slice(start.length, xml.lastIndexOf('</')),
    end: `</${name}>`,
  };
}

/**
 * The `after` property set with a record of `before` inside it: `w:rPrChange` (§17.13.5.31) in
 * a `w:rPr`, `w:pPrChange` (§17.13.5.29) in a `w:pPr`. `scope` is the namespace declarations in
 * scope where the set goes; `inner` maps the revised properties, such as their list ids. No
 * record when `record` is null.
 */
export function recordedSet(
  before: EffectiveHalf,
  after: EffectiveHalf,
  half: Half,
  record: (() => string) | null,
  scope: ReadonlyMap<string, string>,
  inner: (xml: string) => string = (xml) => xml
): string {
  const start = withoutInScope(after.start, scope);
  const own = new Map(scope);
  for (const [prefix, uri] of declarationsOf(start)) own.set(prefix, uri);
  const bindsW = own.get('w') === W_NS;
  own.set('w', W_NS);
  const change = record
    ? `<w:${RECORD[half]}${bindsW ? '' : ` xmlns:w="${W_NS}"`}${record()}>${withoutInScope(before.start, own)}${before.inner}${before.end}</w:${RECORD[half]}>`
    : '';
  return `${start}${inner(after.inner)}${change}${after.end}`;
}

/** Whether the two documents show different document defaults. */
export function documentDefaultsDiffer(
  baseStyles: ElementNode | null,
  revisedStyles: ElementNode | null
): boolean {
  return HALVES.some(
    (half) => effectiveHalf(baseStyles, half).key !== effectiveHalf(revisedStyles, half).key
  );
}

const DECLARATION = /\sxmlns(?::([A-Za-z_][\w.-]*))?="([^"]*)"/g;

/** The namespace declarations of a start tag, by prefix (empty for the default namespace). */
export function declarationsOf(start: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of start.matchAll(DECLARATION)) out.set(match[1] ?? '', match[2]!);
  return out;
}

/** `start` without the declarations that `scope` already makes the same way. */
function withoutInScope(start: string, scope: ReadonlyMap<string, string>): string {
  return start.replace(DECLARATION, (whole, prefix: string | undefined, uri: string) =>
    scope.get(prefix ?? '') === uri ? '' : whole
  );
}

/**
 * A serialized element without the declarations on its start tag that `scope`, the scope of
 * its parent, already makes the same way.
 */
export function withoutDeclarationsIn(xml: string, scope: ReadonlyMap<string, string>): string {
  const start = /^<[^<>]*>/.exec(xml)?.[0];
  return start ? withoutInScope(start, scope) + xml.slice(start.length) : xml;
}

export interface DocumentDefaultsInput {
  /** The original's `w:styles` root, or null when it has no styles part. */
  readonly baseStyles: ElementNode | null;
  /** The revised document's `w:styles` root, or null when it has no styles part. */
  readonly revisedStyles: ElementNode | null;
  /** The namespace declarations in scope where the output places `w:docDefaults`. */
  readonly scope: ReadonlyMap<string, string>;
  /** Revision attributes (`w:id w:author w:date`) for one record, or null to write none. */
  readonly record: (() => string) | null;
}

/**
 * The output's `w:docDefaults`: the revised properties of each half that differs, with a
 * record of the original's, and the original's own element for each half that agrees. Null
 * when the two documents show the same defaults.
 */
export function outputDocumentDefaults(input: DocumentDefaultsInput): string | null {
  const { baseStyles, revisedStyles, record } = input;
  if (!documentDefaultsDiffer(baseStyles, revisedStyles)) return null;
  const scope = new Map(input.scope);
  // The written elements use the `w` prefix.
  const bindsW = scope.get('w') === W_NS;
  scope.set('w', W_NS);
  const original = docDefaultsOf(baseStyles);
  let inner = '';
  for (const half of HALVES) {
    const before = effectiveHalf(baseStyles, half);
    const after = effectiveHalf(revisedStyles, half);
    if (before.key === after.key) {
      // The original's element as it is: an omitted half stays omitted.
      const own = original && childNamed(original, CONTAINER[half]);
      if (own) inner += withoutInScope(elementXml(own), scope);
      continue;
    }
    inner += `<w:${CONTAINER[half]}>${recordedSet(before, after, half, record, scope)}</w:${CONTAINER[half]}>`;
  }
  return `<w:docDefaults${bindsW ? '' : ` xmlns:w="${W_NS}"`}>${inner}</w:docDefaults>`;
}

/**
 * The default paragraph style of a `w:styles` root: the last paragraph style with `w:default`
 * on (§17.7.4.17).
 */
export function defaultParagraphStyle(root: ElementNode): ElementNode | undefined {
  const styles = elementChildren(root);
  for (let index = styles.length - 1; index >= 0; index--) {
    const style = styles[index]!;
    if (
      style.localName === 'style' &&
      attributeValue(style, 'type') === 'paragraph' &&
      ['1', 'true', 'on'].includes(attributeValue(style, 'default') ?? '')
    )
      return style;
  }
  return undefined;
}

function attributeValue(node: ElementNode, name: string): string | undefined {
  return node.attributes.find(
    (attribute) => attribute.localName === name && attribute.namespaceUri === W_NS
  )?.value;
}
