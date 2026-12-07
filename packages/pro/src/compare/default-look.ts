/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The revised document defaults in the output's default paragraph style, as a tracked change.
 *
 * The output keeps the original's document defaults (`w:docDefaults`, `CT_DocDefaults`,
 * §17.7.5.1) as they are, so deleted and unchanged original content keeps its look in the
 * markup view. The defaults apply first in the style hierarchy (§17.7.2). When the two
 * documents show different defaults (`w:rPrDefault`, `CT_RPrDefault`, §17.7.5.5;
 * `w:pPrDefault`, `CT_PPrDefault`, §17.7.5.3), the difference goes into the output's default
 * paragraph style (`w:style`, `CT_Style`, §17.7.4.17). The style's own values win. A property
 * that only the original's defaults state takes the value that applies when no level states
 * it. A tracked property change records the original style's properties: `w:pPrChange`
 * (`CT_PPrChange`, §17.13.5.29) and `w:rPrChange` (`CT_RPrChange`, §17.13.5.31). Accept gives
 * the revised look and reject gives the original look. The fold acts only when the default
 * paragraph style's own formatting also differs between the documents; when that style is the
 * same, all content keeps the original's defaults, so the output shows one look.
 *
 * A table style applies before the paragraph style (§17.7.2). A property that a table style in
 * use states (§17.7.6) is not moved into the default paragraph style, so cells keep the table
 * style's value. Styles without a parent style (`w:basedOn`, §17.7.4.3) and character styles
 * do not inherit from the default paragraph style, so they keep the original's defaults.
 */
import { readOoxmlPart, type OoxmlPackage } from '@docx-editor.dev/core/store';
import {
  attributeValue,
  declarationsOf,
  effectiveDefaults,
  HALVES,
  keyOf,
  keyOfProperties,
  lastDefaultStyle,
  propertiesOf,
  propertySet,
  recordedSet,
  withoutDeclarationsIn,
  type Half,
  type PropertySet,
} from './document-defaults.ts';
import { pushAll } from './arrays.ts';
import {
  childNamed,
  elementChildren,
  elementXml,
  escapeAttribute,
  type ElementNode,
} from './xml-fragments.ts';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** `CT_PPrBase` children in schema order. */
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

/** `EG_RPrBase` children, for a stable output order. */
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

const ORDER: Readonly<Record<Half, readonly string[]>> = { pPr: PPR_ORDER, rPr: RPR_ORDER };

/**
 * Properties whose attributes inherit one by one, each list one slot: stating any attribute
 * of a slot replaces the whole slot. A theme font supersedes the explicit font of its slot
 * (§17.3.2.26), and `w:firstLine` and `w:hanging` are one first-line offset (§17.3.1.12).
 */
const SLOTS: Readonly<Record<Half, Readonly<Record<string, readonly (readonly string[])[]>>>> = {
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

/** Toggle and on/off properties: off when no level states them. */
const OFF = (names: readonly string[]) => Object.fromEntries(names.map((name) => [name, '0']));

/**
 * Whole properties with the value that applies when no level states them. §17.3.1.13: start
 * alignment. §17.3.2.6: automatic color. §17.3.2.38 and §17.3.2.39 leave the size to the
 * application; 10 pt is the size the engine lays out with when the defaults state none.
 */
const RESETS: Readonly<Record<Half, Readonly<Record<string, string>>>> = {
  pPr: {
    jc: 'start',
    textAlignment: 'auto',
    ...OFF(['keepNext', 'keepLines', 'pageBreakBefore', 'contextualSpacing', 'mirrorIndents']),
  },
  rPr: {
    color: 'auto',
    sz: '20',
    szCs: '20',
    kern: '0',
    position: '0',
    spacing: '0',
    w: '100',
    u: 'none',
    highlight: 'none',
    vertAlign: 'baseline',
    effect: 'none',
    ...OFF([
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
      'vanish',
      'webHidden',
    ]),
  },
};

/** One property to write: whole XML, or attributes the style's element may merge with. */
type Fold =
  | { readonly kind: 'whole'; readonly xml: string }
  | { readonly kind: 'attributes'; readonly attributes: ReadonlyMap<string, string> };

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

function wElement(name: string, attributes: ReadonlyMap<string, string>): string {
  let out = `<w:${name}`;
  for (const [key, value] of attributes) out += ` w:${key}="${escapeAttribute(value)}"`;
  return `${out}/>`;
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
    if (!slot || stated.has(slot)) continue;
    stated.add(slot);
    for (const [reset, value] of Object.entries(SLOT_RESETS[`${name}:${slot[0]}`] ?? {}))
      attributes.set(reset, value);
  }
  return attributes.size === 0 ? undefined : { kind: 'attributes', attributes };
}

/**
 * What the default paragraph style needs so that the original's defaults under it give the
 * revised defaults: each revised property that differs, and a reset for each one only the
 * original states. `kept` names properties that stay out.
 */
function foldsOf(
  ours: ReadonlyMap<string, ElementNode>,
  theirs: ReadonlyMap<string, ElementNode>,
  half: Half,
  kept: ReadonlySet<string>
): Map<string, Fold> {
  const out = new Map<string, Fold>();
  for (const name of new Set([...ours.keys(), ...theirs.keys()])) {
    // A list in the defaults names a revised list id, which the style would not map.
    if (kept.has(name) || name === 'numPr') continue;
    const before = ours.get(name);
    const after = theirs.get(name);
    if (before && after && keyOf(before) === keyOf(after)) continue;
    const slots = SLOTS[half][name];
    const fold = slots ? slotFold(name, slots, before, after) : undefined;
    if (fold) out.set(name, fold);
    else if (after) out.set(name, { kind: 'whole', xml: wholeXml(after) });
    else if (RESETS[half][name] !== undefined)
      out.set(name, {
        kind: 'whole',
        xml: wElement(name, new Map([['val', RESETS[half][name]!]])),
      });
  }
  return out;
}

/** A property element with the `w` prefix, so it reads the same in any scope. */
function wholeXml(node: ElementNode): string {
  const attributes = wAttributes(node);
  return attributes && elementChildren(node).length === 0
    ? wElement(node.localName, attributes)
    : elementXml(node);
}

const rank = (half: Half, name: string) => {
  const index = ORDER[half].indexOf(name);
  return index < 0 ? ORDER[half].length : index;
};

/**
 * The properties of one set of the output style with `folds` merged in: the style's own
 * properties win, attribute by attribute for the slotted ones. `changed` says whether any fold
 * took effect.
 */
function mergedContent(
  current: ElementNode | undefined,
  folds: ReadonlyMap<string, Fold>,
  half: Half,
  scope: ReadonlyMap<string, string>
): { readonly xml: string; readonly changed: boolean } {
  const entries: { name: string; xml: string }[] = [];
  let changed = false;
  const own = propertiesOf(current, half);
  const ownXml = (node: ElementNode) => withoutDeclarationsIn(elementXml(node), scope);
  for (const child of current ? elementChildren(current) : []) {
    if (child.namespaceUri !== W_NS) {
      entries.push({ name: child.localName, xml: ownXml(child) });
      continue;
    }
    // The record is written again; a repeated property is left out.
    if (own.get(child.localName) !== child) continue;
    const fold = folds.get(child.localName);
    const attributes = fold?.kind === 'attributes' ? wAttributes(child) : null;
    if (!fold || fold.kind === 'whole' || !attributes) {
      entries.push({ name: child.localName, xml: ownXml(child) });
      continue;
    }
    const slots = SLOTS[half][child.localName]!;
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
      xml: grew ? wElement(child.localName, merged) : ownXml(child),
    });
  }
  for (const [name, fold] of folds) {
    if (own.has(name)) continue;
    entries.push({ name, xml: fold.kind === 'whole' ? fold.xml : wElement(name, fold.attributes) });
    changed = true;
  }
  entries.sort((a, b) => rank(half, a.name) - rank(half, b.name));
  return { xml: entries.map((entry) => entry.xml).join(''), changed };
}

/** Style children that follow `w:pPr` and `w:rPr` in `CT_Style`. */
const AFTER: Readonly<Record<Half, ReadonlySet<string>>> = {
  pPr: new Set(['rPr', 'tblPr', 'trPr', 'tcPr', 'tblStylePr']),
  rPr: new Set(['tblPr', 'trPr', 'tcPr', 'tblStylePr']),
};

/** Roots of the stories whose tables name table styles. */
const STORY_ROOTS = new Set(['document', 'hdr', 'ftr', 'footnotes', 'endnotes']);
/** The longest `w:basedOn` chain of table styles that is read. */
const MAX_CHAIN = 32;

function styleById(root: ElementNode, id: string): ElementNode | undefined {
  let found: ElementNode | undefined;
  for (const style of elementChildren(root))
    if (style.localName === 'style' && attributeValue(style, 'styleId') === id) found = style;
  return found;
}

/**
 * The properties that a table style in use states, by half: in its own `w:pPr` and `w:rPr`
 * and in its conditional formatting (`w:tblStylePr`, §17.7.6.6), up its `w:basedOn` chain. A
 * table without `w:tblStyle` (§17.4.62) takes the default table style.
 */
export function tableStyleProperties(
  packages: readonly OoxmlPackage[],
  roots: readonly (ElementNode | null)[]
): Record<Half, Set<string>> {
  const ids = new Set<string>();
  let unstyled = false;
  for (const pkg of packages)
    for (const part of pkg.parts.values()) {
      const root = part.root as ElementNode;
      if (root.namespaceUri !== W_NS || !STORY_ROOTS.has(root.localName)) continue;
      const stack: ElementNode[] = [root];
      while (stack.length > 0) {
        const node = stack.pop()!;
        if (node.namespaceUri === W_NS && node.localName === 'tbl') {
          const tblPr = childNamed(node, 'tblPr');
          const named = tblPr && childNamed(tblPr, 'tblStyle');
          const id = named && attributeValue(named, 'val');
          if (id === undefined) unstyled = true;
          else ids.add(id);
        }
        pushAll(stack, elementChildren(node));
      }
    }
  const out: Record<Half, Set<string>> = { pPr: new Set(), rPr: new Set() };
  for (const root of roots) {
    if (!root) continue;
    const start = [...ids];
    const fallback = unstyled ? lastDefaultStyle(root, 'table') : undefined;
    const fallbackId = fallback && attributeValue(fallback, 'styleId');
    if (fallbackId !== undefined) start.push(fallbackId);
    for (const id of start) {
      let style = styleById(root, id);
      const seen = new Set<string>();
      while (style && seen.size < MAX_CHAIN && attributeValue(style, 'type') === 'table') {
        const own = attributeValue(style, 'styleId') ?? '';
        if (seen.has(own)) break;
        seen.add(own);
        const sources = [
          style,
          ...elementChildren(style).filter((c) => c.localName === 'tblStylePr'),
        ];
        for (const source of sources)
          for (const half of HALVES)
            for (const name of propertiesOf(childNamed(source, half), half).keys())
              out[half].add(name);
        const parent = childNamed(style, 'basedOn');
        const parentId = parent && attributeValue(parent, 'val');
        style = parentId === undefined ? undefined : styleById(root, parentId);
      }
    }
  }
  return out;
}

/**
 * Whether the formatting of the default paragraph style (its `w:pPr`, `w:rPr`, and
 * `w:basedOn`, §17.7.4.17) differs between the two documents. When it is the same, the output
 * keeps the original's defaults for all content: every paragraph shows one look, the original
 * one, and no record is written.
 */
function defaultStyleFormattingDiffers(
  originalStyle: ElementNode,
  revisedStyles: ElementNode | null
): boolean {
  const revised = revisedStyles ? lastDefaultStyle(revisedStyles, 'paragraph') : undefined;
  if (!revised) return false;
  const parentOf = (style: ElementNode) => {
    const basedOn = childNamed(style, 'basedOn');
    return basedOn ? (attributeValue(basedOn, 'val') ?? '') : '';
  };
  if (parentOf(originalStyle) !== parentOf(revised)) return true;
  return HALVES.some(
    (half) =>
      propertySet(childNamed(originalStyle, half), half).key !==
      propertySet(childNamed(revised, half), half).key
  );
}

export interface DefaultLookInput {
  /** The original's `w:styles` root, or null when it has no styles part. */
  readonly baseStyles: ElementNode | null;
  /** The revised document's `w:styles` root, or null when it has no styles part. */
  readonly revisedStyles: ElementNode | null;
  /** The original's default paragraph style, which the output keeps by id. */
  readonly originalStyle: ElementNode;
  /** The output's default paragraph style, serialized. */
  readonly outputStyle: string;
  /** The namespace declarations of the output's styles root. */
  readonly scope: ReadonlyMap<string, string>;
  /** Properties that a table style in use states, which stay out of the style. */
  readonly kept: () => Readonly<Record<Half, ReadonlySet<string>>>;
  /** Revision attributes (`w:id w:author w:date`) for one record, or null to write none. */
  readonly record: (() => string) | null;
}

/**
 * The output's default paragraph style with the revised default look and records of the
 * original style's properties, or null when the documents show the same defaults or no
 * property needs to move.
 */
export function revisedDefaultLook(input: DefaultLookInput): string | null {
  const { baseStyles, revisedStyles, originalStyle, outputStyle, record } = input;
  if (!defaultStyleFormattingDiffers(originalStyle, revisedStyles)) return null;
  const folds = {} as Record<Half, Map<string, Fold>>;
  let kept: Readonly<Record<Half, ReadonlySet<string>>> | undefined;
  for (const half of HALVES) {
    const ours = effectiveDefaults(baseStyles, half);
    const theirs = effectiveDefaults(revisedStyles, half);
    if (keyOfProperties(ours) === keyOfProperties(theirs)) folds[half] = new Map();
    else folds[half] = foldsOf(ours, theirs, half, (kept ??= input.kept())[half]);
  }
  if (folds.pPr.size === 0 && folds.rPr.size === 0) return null;
  const read = readOoxmlPart(outputStyle, { name: '/style.xml', contentType: 'application/xml' });
  if (!read.ok) return null;
  const style = read.part.root as ElementNode;
  let start = /^<[^>]*?\/?>/.exec(outputStyle)![0];
  const scope = new Map(input.scope);
  for (const [prefix, uri] of declarationsOf(start)) scope.set(prefix, uri);
  // The moved properties use the `w` prefix.
  if (scope.get('w') === undefined) {
    start = start.replace(/(\/?>)$/, ` xmlns:w="${W_NS}"$1`);
    scope.set('w', W_NS);
  } else if (scope.get('w') !== W_NS) return null;
  const pieces = {} as Record<Half, string>;
  let changedAny = false;
  for (const half of HALVES) {
    const current = elementChildren(style).find(
      (child) => child.namespaceUri === W_NS && child.localName === half
    );
    const { xml, changed } = mergedContent(current, folds[half], half, scope);
    changedAny ||= changed;
    const before = propertySet(childNamed(originalStyle, half), half);
    const differs = changed || (current ? propertySet(current, half).key : '') !== before.key;
    if (!differs) {
      pieces[half] = current ? withoutDeclarationsIn(elementXml(current), scope) : '';
      continue;
    }
    const after: PropertySet = { key: '', start: `<w:${half}>`, inner: xml, end: `</w:${half}>` };
    pieces[half] = recordedSet(before, after, half, record, scope);
  }
  if (!changedAny) return null;
  const name = /^<([^\s/>]+)/.exec(start)![1];
  let inner = '';
  const placed: Record<Half, boolean> = { pPr: false, rPr: false };
  const place = (half: Half) => {
    if (placed[half]) return;
    placed[half] = true;
    inner += pieces[half];
  };
  for (const child of elementChildren(style)) {
    const local = child.namespaceUri === W_NS ? child.localName : '';
    if (local === 'pPr' || local === 'rPr') {
      if (local === 'rPr') place('pPr');
      place(local);
      continue;
    }
    if (AFTER.pPr.has(local)) place('pPr');
    if (AFTER.rPr.has(local)) place('rPr');
    inner += withoutDeclarationsIn(elementXml(child), scope);
  }
  place('pPr');
  place('rPr');
  return `${start.replace(/\/>$/, '>')}${inner}</${name}>`;
}
