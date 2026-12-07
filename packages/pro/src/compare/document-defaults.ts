/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The document defaults that each compared document shows, and property set helpers.
 *
 * The document defaults (`w:docDefaults`, `CT_DocDefaults`, §17.7.5.1) have two halves: the
 * default run properties (`w:rPrDefault`, `CT_RPrDefault`, §17.7.5.5) and the default paragraph
 * properties (`w:pPrDefault`, `CT_PPrDefault`, §17.7.5.3). A document that omits a half shows
 * the properties that the application supplies for it (`omittedDocDefaults`), as the engine
 * lays it out. A font slot of `w:rFonts` (`CT_Fonts`, §17.3.2.26) that the defaults do not name
 * takes the face the engine uses for it: the theme body faces under an omitted half, and the
 * format faces under a stated one.
 */
import {
  APPLICATION_PARAGRAPH_PROPERTIES,
  APPLICATION_RUN_PROPERTIES,
  FORMAT_DEFAULT_EAST_ASIAN_FAMILY,
  FORMAT_DEFAULT_LATIN_FAMILY,
  omittedDocDefaults,
  readOoxmlPart,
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
export const HALVES: readonly Half[] = ['pPr', 'rPr'];
const CONTAINER: Readonly<Record<Half, string>> = { rPr: 'rPrDefault', pPr: 'pPrDefault' };
export const RECORD: Readonly<Record<Half, string>> = { rPr: 'rPrChange', pPr: 'pPrChange' };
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

/** The WordprocessingML properties of a property set by name, without its record. */
export function propertiesOf(
  wrapper: ElementNode | undefined,
  half: Half
): Map<string, ElementNode> {
  const out = new Map<string, ElementNode>();
  for (const child of wrapper ? elementChildren(wrapper) : [])
    if (
      child.namespaceUri === W_NS &&
      !SKIPPED[half].has(child.localName) &&
      !out.has(child.localName)
    )
      out.set(child.localName, child);
  return out;
}

/** A property set of `inner`, the `w:`-prefixed properties, as elements. */
function readProperties(inner: string, half: Half): Map<string, ElementNode> {
  const read = readOoxmlPart(`<w:${half} xmlns:w="${W_NS}">${inner}</w:${half}>`, {
    name: '/defaults.xml',
    contentType: 'application/xml',
  });
  if (!read.ok) throw new Error('document defaults');
  return propertiesOf(read.part.root as ElementNode, half);
}

const wProperty = (name: string, attributes: Readonly<Record<string, string>>) =>
  `<w:${name}${Object.entries(attributes)
    .map(([key, value]) => ` w:${key}="${escapeAttribute(value)}"`)
    .join('')}/>`;

/** The faces the engine uses for font slots that no level names. */
const SLOT_FACES = {
  omitted: { asciiTheme: 'minorHAnsi', hAnsiTheme: 'minorHAnsi', eastAsiaTheme: 'minorEastAsia' },
  stated: {
    ascii: FORMAT_DEFAULT_LATIN_FAMILY,
    hAnsi: FORMAT_DEFAULT_LATIN_FAMILY,
    eastAsia: FORMAT_DEFAULT_EAST_ASIAN_FAMILY,
  },
} as const;
const FONT_SLOTS = [
  ['ascii', 'asciiTheme'],
  ['hAnsi', 'hAnsiTheme'],
  ['eastAsia', 'eastAsiaTheme'],
] as const;

/** The properties the application supplies for an omitted half, as elements. */
function applicationProperties(half: Half): Map<string, ElementNode> {
  const properties = half === 'rPr' ? APPLICATION_RUN_PROPERTIES : APPLICATION_PARAGRAPH_PROPERTIES;
  let inner = '';
  for (const property of properties)
    inner += wProperty(property.localName, property.attributes ?? {});
  if (half === 'rPr') inner += wProperty('rFonts', SLOT_FACES.omitted);
  return readProperties(inner, half);
}

/** Stated run defaults with the format faces in each font slot that they do not name. */
function withFormatFaces(properties: Map<string, ElementNode>): Map<string, ElementNode> {
  const fonts = properties.get('rFonts');
  const own = new Map<string, string>();
  for (const attribute of fonts?.attributes ?? []) {
    // A font attribute outside WordprocessingML is not read as a slot.
    if (attribute.namespaceUri !== W_NS) return properties;
    own.set(attribute.localName, attribute.value);
  }
  const added = new Map(own);
  for (const [explicit, theme] of FONT_SLOTS)
    if (!own.has(explicit) && !own.has(theme)) added.set(explicit, SLOT_FACES.stated[explicit]);
  if (added.size === own.size) return properties;
  const rFonts = readProperties(wProperty('rFonts', Object.fromEntries(added)), 'rPr').get(
    'rFonts'
  )!;
  return new Map([...properties, ['rFonts', rFonts]]);
}

/** The first `w:docDefaults` of a styles root, which the engine reads. */
function docDefaultsOf(styles: ElementNode | null): ElementNode | undefined {
  return styles
    ? elementChildren(styles).find(
        (child) => child.namespaceUri === W_NS && child.localName === 'docDefaults'
      )
    : undefined;
}

/**
 * One half of the defaults of `styles` (a `w:styles` root, or null for a package without a
 * styles part) as the engine resolves it: the stated properties, or the application's when
 * the half is omitted.
 */
export function effectiveDefaults(
  styles: ElementNode | null,
  half: Half
): Map<string, ElementNode> {
  const omitted = omittedDocDefaults(styles as OoxmlElement | null);
  if (half === 'rPr' ? omitted.run : omitted.paragraph) return applicationProperties(half);
  const defaults = docDefaultsOf(styles);
  const container = defaults && childNamed(defaults, CONTAINER[half]);
  const stated = propertiesOf(container && childNamed(container, half), half);
  return half === 'rPr' ? withFormatFaces(stated) : stated;
}

/** The order-free key of a property map. */
export const keyOfProperties = (properties: ReadonlyMap<string, ElementNode>): string =>
  [...properties.values()].map(keyOf).sort().join('');

/** One property set as text: `start`, `inner`, and `end`, and an order-free `key`. */
export interface PropertySet {
  readonly key: string;
  readonly start: string;
  readonly inner: string;
  readonly end: string;
}

/**
 * A `w:rPr` or `w:pPr` property set without its revision record, or an empty set when
 * `wrapper` is absent.
 */
export function propertySet(wrapper: ElementNode | undefined, half: Half): PropertySet {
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
  before: PropertySet,
  after: PropertySet,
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

/**
 * The default paragraph style of a `w:styles` root: the last paragraph style with `w:default`
 * on (§17.7.4.17).
 */
export function defaultParagraphStyle(root: ElementNode): ElementNode | undefined {
  return lastDefaultStyle(root, 'paragraph');
}

/** The last style of `type` with `w:default` on (§17.7.4.17). */
export function lastDefaultStyle(root: ElementNode, type: string): ElementNode | undefined {
  const styles = elementChildren(root);
  for (let index = styles.length - 1; index >= 0; index--) {
    const style = styles[index]!;
    if (
      style.localName === 'style' &&
      attributeValue(style, 'type') === type &&
      ['1', 'true', 'on'].includes(attributeValue(style, 'default') ?? '')
    )
      return style;
  }
  return undefined;
}

export function attributeValue(node: ElementNode, name: string): string | undefined {
  return node.attributes.find(
    (attribute) => attribute.localName === name && attribute.namespaceUri === W_NS
  )?.value;
}
