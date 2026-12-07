/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The revised document's default look in the output's default paragraph style.
 *
 * The output keeps the original's document defaults (`w:docDefaults`, `CT_DocDefaults`,
 * §17.7.5.1) and takes the revised style definitions. The defaults apply first in the style
 * hierarchy (§17.7.2), beneath every style, so a revised default paragraph style over the
 * original's defaults can show a font, size, or spacing that neither document shows.
 *
 * When the two default paragraph styles (`w:style`, `CT_Style`, §17.7.4.17) differ in
 * formatting, the difference between the revised and the original defaults
 * (`w:rPrDefault`, `CT_RPrDefault`, §17.7.5.5; `w:pPrDefault`, `CT_PPrDefault`, §17.7.5.3) goes
 * into the output's default paragraph style. The style's own values win. A tracked property
 * change records the original style's properties: `w:rPrChange` (`CT_RPrChange`, §17.13.5.31)
 * in the style's `w:rPr` (`CT_RPr`), and `w:pPrChange` (`CT_PPrChange`, §17.13.5.29) in its
 * `w:pPr` (`CT_PPrGeneral`). Accepting gives the revised look; rejecting gives the original's.
 */
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import {
  childNamed,
  elementChildren,
  elementXml,
  escapeAttribute,
  isElement,
  type ElementNode,
} from './xml-fragments.ts';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

type Wrapper = 'pPr' | 'rPr';

/** `CT_PPrBase` children in schema order (§17.7.5.2 names the type). */
const PPR_ORDER = [
  'pStyle',
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'framePr',
  'widowControl',
  'numPr',
  'suppressLineNumbers',
  'pBdr',
  'shd',
  'tabs',
  'suppressAutoHyphens',
  'kinsoku',
  'wordWrap',
  'overflowPunct',
  'topLinePunct',
  'autoSpaceDE',
  'autoSpaceDN',
  'bidi',
  'adjustRightInd',
  'snapToGrid',
  'spacing',
  'ind',
  'contextualSpacing',
  'mirrorIndents',
  'suppressOverlap',
  'jc',
  'textDirection',
  'textAlignment',
  'textboxTightWrap',
  'outlineLvl',
  'divId',
  'cnfStyle',
];

/** `EG_RPrBase` children. The group is a choice, so the order is only for a stable output. */
const RPR_ORDER = [
  'rStyle',
  'rFonts',
  'b',
  'bCs',
  'i',
  'iCs',
  'caps',
  'smallCaps',
  'strike',
  'dstrike',
  'outline',
  'shadow',
  'emboss',
  'imprint',
  'noProof',
  'snapToGrid',
  'vanish',
  'webHidden',
  'color',
  'spacing',
  'w',
  'kern',
  'position',
  'sz',
  'szCs',
  'highlight',
  'u',
  'effect',
  'bdr',
  'shd',
  'fitText',
  'vertAlign',
  'rtl',
  'cs',
  'em',
  'lang',
  'eastAsianLayout',
  'specVanish',
  'oMath',
];

const ORDER: Readonly<Record<Wrapper, readonly string[]>> = { pPr: PPR_ORDER, rPr: RPR_ORDER };
const RECORD: Readonly<Record<Wrapper, string>> = { pPr: 'pPrChange', rPr: 'rPrChange' };

/**
 * Properties whose attributes inherit one by one, each list one slot: stating any attribute
 * of a slot replaces the whole slot. A theme font supersedes the explicit font of its slot
 * (§17.3.2.26), and `w:firstLine` and `w:hanging` are one first-line offset (§17.3.1.12).
 */
const SLOTS: Readonly<Record<Wrapper, Readonly<Record<string, readonly (readonly string[])[]>>>> = {
  pPr: {
    spacing: [
      ['before'],
      ['beforeLines'],
      ['beforeAutospacing'],
      ['after'],
      ['afterLines'],
      ['afterAutospacing'],
      ['line', 'lineRule'],
    ],
    ind: [
      ['left', 'start'],
      ['right', 'end'],
      ['firstLine', 'hanging'],
      ['leftChars', 'startChars'],
      ['rightChars', 'endChars'],
      ['firstLineChars', 'hangingChars'],
    ],
  },
  rPr: {
    rFonts: [
      ['ascii', 'asciiTheme'],
      ['hAnsi', 'hAnsiTheme'],
      ['eastAsia', 'eastAsiaTheme'],
      ['cs', 'cstheme'],
      ['hint'],
    ],
    lang: [['val'], ['eastAsia'], ['bidi']],
  },
};

/**
 * The value of a slot that no level of the style hierarchy states. §17.3.1.33: no space before
 * or after, single line spacing, automatic spacing off. §17.3.1.12: no indentation.
 */
const SLOT_RESETS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'spacing:before': { before: '0' },
  'spacing:after': { after: '0' },
  'spacing:beforeAutospacing': { beforeAutospacing: '0' },
  'spacing:afterAutospacing': { afterAutospacing: '0' },
  'spacing:line': { line: '240', lineRule: 'auto' },
  'ind:left': { left: '0' },
  'ind:right': { right: '0' },
  'ind:firstLine': { firstLine: '0' },
};

/**
 * Whole properties that no level of the style hierarchy states. §17.3.1.13: no alignment
 * (`start`, §17.18.44). §17.3.2.19: no kerning. §17.3.2.1 and the other toggles: off.
 * §17.3.2.38 and §17.3.2.39 leave the size to the application; 10 pt is the size the engine
 * lays out with when no level states one.
 */
const RESETS: Readonly<Record<Wrapper, Readonly<Record<string, string>>>> = {
  pPr: { jc: 'start' },
  rPr: {
    sz: '20',
    szCs: '20',
    kern: '0',
    b: '0',
    bCs: '0',
    i: '0',
    iCs: '0',
    caps: '0',
    smallCaps: '0',
    strike: '0',
    dstrike: '0',
  },
};

/** One property to write: whole XML, or attributes the style's element may merge with. */
type Fold =
  | { readonly kind: 'whole'; readonly xml: string }
  | { readonly kind: 'attributes'; readonly attributes: ReadonlyMap<string, string> };

const isW = (node: ElementNode) => node.namespaceUri === W_NS;
const isRsid = (name: string) => /^rsid/.test(name);

/** A comparison key of `node`: names, attributes in order, and content, without rsids. */
function keyOf(node: ElementNode | undefined): string {
  if (!node) return '';
  const attributes = node.attributes
    .filter((attribute) => !isRsid(attribute.localName))
    .map((attribute) => `${attribute.namespaceUri}|${attribute.localName}=${attribute.value}`)
    .sort()
    .join(' ');
  let content = '';
  for (const child of node.children) {
    if (!isElement(child)) content += child.value;
    else if (!(isW(child) && child.localName === 'rsid')) content += keyOf(child);
  }
  return `<${node.namespaceUri}|${node.localName} ${attributes}>${content}</>`;
}

/** WordprocessingML properties of a property set, by name, without revision records. */
function propertiesOf(wrapper: ElementNode | undefined, kind: Wrapper): Map<string, ElementNode> {
  const out = new Map<string, ElementNode>();
  for (const child of wrapper ? elementChildren(wrapper) : [])
    if (isW(child) && child.localName !== RECORD[kind] && !out.has(child.localName))
      out.set(child.localName, child);
  return out;
}

/** The default properties of `styles` (a `w:styles` root): `w:rPrDefault/w:rPr`, ... */
function defaultsOf(styles: ElementNode, kind: Wrapper): Map<string, ElementNode> {
  const defaults = childNamed(styles, 'docDefaults');
  const container = defaults && childNamed(defaults, `${kind}Default`);
  return propertiesOf(container && childNamed(container, kind), kind);
}

/** The default paragraph style of a `w:styles` root (§17.7.4.17, `w:default`). */
export function defaultParagraphStyle(styles: ElementNode): ElementNode | undefined {
  return elementChildren(styles).find(
    (style) =>
      style.localName === 'style' &&
      attributeValue(style, 'type') === 'paragraph' &&
      ['1', 'true', 'on'].includes(attributeValue(style, 'default') ?? '')
  );
}

function attributeValue(node: ElementNode, name: string): string | undefined {
  return node.attributes.find(
    (attribute) => attribute.localName === name && attribute.namespaceUri === W_NS
  )?.value;
}

/** The style's formatting: its properties and its parent style, without rsids. */
const formattingOf = (style: ElementNode | undefined) =>
  ['pPr', 'rPr', 'basedOn']
    .map((name) =>
      keyOf(style && elementChildren(style).find((c) => isW(c) && c.localName === name))
    )
    .join('|');

/** WordprocessingML attributes of `node` by local name, or null when it has any other one. */
function wAttributes(node: ElementNode): Map<string, string> | null {
  const out = new Map<string, string>();
  for (const attribute of node.attributes) {
    if (attribute.namespaceUri !== W_NS) return null;
    out.set(attribute.localName, attribute.value);
  }
  return out;
}

const slotOf = (slots: readonly (readonly string[])[], name: string) =>
  slots.find((slot) => slot.includes(name));

/**
 * What the output's default paragraph style needs so that the original's defaults under it
 * give the revised defaults: each revised property that differs, and a reset for each one only
 * the original states.
 */
function foldsOf(base: ElementNode, revised: ElementNode, kind: Wrapper): Map<string, Fold> {
  const ours = defaultsOf(base, kind);
  const theirs = defaultsOf(revised, kind);
  const out = new Map<string, Fold>();
  for (const name of new Set([...ours.keys(), ...theirs.keys()])) {
    const before = ours.get(name);
    const after = theirs.get(name);
    if (before && after && keyOf(before) === keyOf(after)) continue;
    const slots = SLOTS[kind][name];
    if (slots) {
      const fold = slotFold(name, slots, before, after);
      if (fold) out.set(name, fold);
      else if (after) out.set(name, { kind: 'whole', xml: elementXml(after) });
      continue;
    }
    if (after) out.set(name, { kind: 'whole', xml: elementXml(after) });
    else if (RESETS[kind][name] !== undefined)
      out.set(name, {
        kind: 'whole',
        xml: wElement(name, new Map([['val', RESETS[kind][name]!]])),
      });
  }
  return out;
}

/**
 * The revised slots of a property whose attributes inherit one by one, plus a reset for each
 * slot only the original states. Undefined when an attribute is outside WordprocessingML or
 * nothing is left to write.
 */
function slotFold(
  name: string,
  slots: readonly (readonly string[])[],
  before: ElementNode | undefined,
  after: ElementNode | undefined
): Fold | undefined {
  const theirs = after ? wAttributes(after) : new Map<string, string>();
  const ours = before ? wAttributes(before) : new Map<string, string>();
  if (!theirs || !ours) return undefined;
  const attributes = new Map(theirs);
  const stated = new Set([...theirs.keys()].map((key) => slotOf(slots, key)));
  for (const key of ours.keys()) {
    const slot = slotOf(slots, key);
    if (stated.has(slot) || !slot) continue;
    stated.add(slot);
    for (const [reset, value] of Object.entries(SLOT_RESETS[`${name}:${slot[0]}`] ?? {}))
      attributes.set(reset, value);
  }
  return attributes.size === 0 ? undefined : { kind: 'attributes', attributes };
}

function wElement(name: string, attributes: ReadonlyMap<string, string>): string {
  let out = `<w:${name}`;
  for (const [key, value] of attributes) out += ` w:${key}="${escapeAttribute(value)}"`;
  return `${out}/>`;
}

const rank = (kind: Wrapper, name: string) => {
  const index = ORDER[kind].indexOf(name);
  return index < 0 ? ORDER[kind].length : index;
};

/**
 * The content of one property set of the output style with `folds` merged in: the style's own
 * properties win, attribute by attribute for the slotted ones. `changed` says whether any
 * fold took effect.
 */
function mergedContent(
  current: ElementNode | undefined,
  folds: ReadonlyMap<string, Fold>,
  kind: Wrapper
): { readonly xml: string; readonly changed: boolean } {
  const entries: { name: string; xml: string }[] = [];
  let changed = false;
  const own = propertiesOf(current, kind);
  for (const child of current ? elementChildren(current) : []) {
    if (isW(child) && child.localName === RECORD[kind]) continue;
    const fold =
      isW(child) && own.get(child.localName) === child ? folds.get(child.localName) : undefined;
    const attributes = fold?.kind === 'attributes' ? wAttributes(child) : null;
    if (!fold || fold.kind === 'whole' || !attributes) {
      entries.push({ name: child.localName, xml: elementXml(child) });
      continue;
    }
    const slots = SLOTS[kind][child.localName]!;
    const stated = new Set([...attributes.keys()].map((key) => slotOf(slots, key)));
    const merged = new Map(attributes);
    for (const [key, value] of fold.attributes) {
      // An explicit font the style names beats a theme font of the same slot, and the reverse.
      if (stated.has(slotOf(slots, key)) || merged.has(key)) continue;
      merged.set(key, value);
    }
    const grew = merged.size > attributes.size;
    changed ||= grew;
    entries.push({
      name: child.localName,
      xml: grew ? wElement(child.localName, merged) : elementXml(child),
    });
  }
  for (const [name, fold] of folds) {
    if (own.has(name)) continue;
    entries.push({
      name,
      xml: fold.kind === 'whole' ? fold.xml : wElement(name, fold.attributes),
    });
    changed = true;
  }
  entries.sort((a, b) => rank(kind, a.name) - rank(kind, b.name));
  return { xml: entries.map((entry) => entry.xml).join(''), changed };
}

/** The original style's properties of one set, as a record holds them (`CT_PPrBase`, `CT_RPrOriginal`). */
function earlierContent(style: ElementNode, kind: Wrapper): string {
  const wrapper = elementChildren(style).find((child) => isW(child) && child.localName === kind);
  const skipped = kind === 'pPr' ? new Set(['pPrChange', 'rPr', 'sectPr']) : new Set(['rPrChange']);
  return (wrapper ? elementChildren(wrapper) : [])
    .filter((child) => !(isW(child) && skipped.has(child.localName)))
    .map(elementXml)
    .join('');
}

/** Style children that follow `w:pPr` and `w:rPr` in `CT_Style`. */
const AFTER: Readonly<Record<Wrapper, ReadonlySet<string>>> = {
  pPr: new Set(['rPr', 'tblPr', 'trPr', 'tcPr', 'tblStylePr']),
  rPr: new Set(['tblPr', 'trPr', 'tcPr', 'tblStylePr']),
};

export interface DefaultLookInput {
  /** The original's `w:styles` root. */
  readonly baseStyles: ElementNode;
  /** The revised document's `w:styles` root. */
  readonly revisedStyles: ElementNode;
  /** The output's default paragraph style, serialized. */
  readonly outputStyle: string;
  /** Revision attributes (`w:id w:author w:date`) for one record, or null to write none. */
  readonly record: (() => string) | null;
}

/**
 * The output's default paragraph style with the revised default look, or null when the
 * defaults agree, the default paragraph styles agree in formatting, or the style cannot take
 * the change.
 */
export function revisedDefaultLook(input: DefaultLookInput): string | null {
  const { baseStyles, revisedStyles, outputStyle, record } = input;
  const original = defaultParagraphStyle(baseStyles);
  const revised = defaultParagraphStyle(revisedStyles);
  if (!original || !revised) return null;
  const folds = {
    pPr: foldsOf(baseStyles, revisedStyles, 'pPr'),
    rPr: foldsOf(baseStyles, revisedStyles, 'rPr'),
  };
  if (folds.pPr.size === 0 && folds.rPr.size === 0) return null;
  // Equal formatting means the revised paragraphs already look as they did: a name or a
  // gallery flag is no reason to change the look.
  if (formattingOf(original) === formattingOf(revised)) return null;
  const read = readOoxmlPart(outputStyle, { name: '/style.xml', contentType: 'application/xml' });
  if (!read.ok) return null;
  const style = read.part.root as ElementNode;
  const start = /^<[^>]*?\/?>/.exec(outputStyle)?.[0];
  // New properties are written with the `w` prefix, so the style must bind it.
  if (!start || !start.includes(` xmlns:w="${W_NS}"`)) return null;
  const pieces: Record<Wrapper, string | null> = { pPr: null, rPr: null };
  for (const kind of ['pPr', 'rPr'] as const) {
    const current = elementChildren(style).find((child) => isW(child) && child.localName === kind);
    const { xml, changed } = mergedContent(current, folds[kind], kind);
    const before = elementChildren(original).find(
      (child) => isW(child) && child.localName === kind
    );
    const differs = changed || keyOf(current) !== keyOf(before);
    if (!differs) {
      pieces[kind] = current ? elementXml(current) : '';
      continue;
    }
    const change = record
      ? `<w:${RECORD[kind]}${record()}><w:${kind}>${earlierContent(original, kind)}</w:${kind}></w:${RECORD[kind]}>`
      : '';
    pieces[kind] = xml || change ? `<w:${kind}>${xml}${change}</w:${kind}>` : '';
  }
  const name = /^<([^\s/>]+)/.exec(start)![1];
  let inner = '';
  const placed: Record<Wrapper, boolean> = { pPr: false, rPr: false };
  const place = (kind: Wrapper) => {
    if (placed[kind]) return;
    placed[kind] = true;
    inner += pieces[kind] ?? '';
  };
  for (const child of elementChildren(style)) {
    const local = isW(child) ? child.localName : '';
    if (local === 'pPr' || local === 'rPr') {
      if (local === 'rPr') place('pPr');
      place(local);
      continue;
    }
    if (AFTER.pPr.has(local)) place('pPr');
    if (AFTER.rPr.has(local)) place('rPr');
    inner += elementXml(child);
  }
  place('pPr');
  place('rPr');
  return `${start.replace(/\/>$/, '>')}${inner}</${name}>`;
}
